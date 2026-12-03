export const MAX_TEXT = 6000;
const MAX_ENCODED_CHUNK = 4900;

export function maskContactDetails(text) {
  const originals = [];
  const prefix = `ZXQ${crypto.randomUUID().slice(0, 8).toUpperCase()}X`;
  const contact = /https?:\/\/[^\s<>"'，。！？；、]+|www\.[^\s<>"'，。！？；、]+|[\w.+%-]+@[\w.-]+\.[a-z]{2,}|(?<![\p{L}\p{N}])\+?\d[\d(). \u00a0-]{5,28}\d(?![\p{L}\p{N}])/giu;
  const masked = text.replace(contact, (original) => {
    if (/^\+?\d/.test(original) && original.replace(/\D/g, "").length < 7) {
      return original;
    }
    const token = `${prefix}${originals.length}QXZ`;
    originals.push({ token, original });
    return token;
  });

  return {
    masked,
    restore(translated) {
      let result = translated;
      for (const { token, original } of originals) {
        const pattern = new RegExp(token.split("").join("\\s*"), "gi");
        const matches = result.match(pattern);
        if (matches?.length !== 1) {
          throw new Error("联系方式保护标记未完整保留，未使用该译文。");
        }
        result = result.replace(pattern, () => original);
      }
      return result;
    }
  };
}

function splitQuery(text) {
  const units = text.match(/ZXQ[A-F0-9]{8}X\d+QXZ|(?:(?!ZXQ[A-F0-9]{8}X\d+QXZ)\S){1,120}|\s{1,120}/gu) || [];
  const chunks = [];
  let chunk = "";
  let encodedLength = 0;
  for (const unit of units) {
    const length = encodeURIComponent(unit).length;
    if (chunk && encodedLength + length > MAX_ENCODED_CHUNK) {
      chunks.push(chunk);
      chunk = "";
      encodedLength = 0;
    }
    chunk += unit;
    encodedLength += length;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

async function translateChunk(text, source, target, fetcher, signal) {
  const url = new URL("https://translate.googleapis.com/translate_a/single");
  url.search = new URLSearchParams({
    client: "gtx",
    sl: source,
    tl: target,
    dt: "t",
    q: text
  });

  let response;
  try {
    response = await fetcher(url, {
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal
    });
  } catch {
    throw new Error("无法连接 Google 翻译，请检查网络后重试。");
  }
  if (response.status === 429) {
    const error = new Error("Google 翻译暂时限流，请稍后重试。");
    const retry = response.headers.get("Retry-After");
    const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : NaN;
    const retryDate = Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(retry);
    error.retryAfter = Math.max(Date.now() + 45_000, Number.isFinite(retryDate) ? retryDate : 0);
    throw error;
  }
  if (!response.ok) throw new Error("Google 翻译暂不可用，请稍后重试。");
  const payload = await response.json().catch(() => null);
  if (!Array.isArray(payload?.[0])) throw new Error("没有收到可用译文。");
  const translated = payload[0]
    .map((part) => typeof part?.[0] === "string" ? part[0] : "")
    .join("")
    .trim();
  if (!translated) throw new Error("没有收到可用译文。");
  return {
    text: translated,
    detected: typeof payload[2] === "string" ? payload[2] : ""
  };
}

export async function translateText(text, source, target, fetcher = fetch) {
  if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT ||
      typeof source !== "string" || typeof target !== "string" ||
      !/^(?:auto|[a-z]{2,3}(?:-[a-z]{2,8})?)$/i.test(source) ||
      !/^[a-z]{2,3}(?:-[a-z]{2,8})?$/i.test(target) || target.toLowerCase() === "auto") {
    throw new Error("文本过长或语言设置无效。");
  }

  // Keep private contact tokens intact across request boundaries.
  const redaction = maskContactDetails(text.toWellFormed());
  const signal = AbortSignal.timeout(25000);
  const sourceVotes = new Map();
  const translated = [];
  for (const chunk of splitQuery(redaction.masked)) {
    if (!chunk.trim()) {
      translated.push(chunk);
      continue;
    }
    const res = await translateChunk(chunk.trim(), source, target, fetcher, signal);
    if (res.detected) sourceVotes.set(res.detected, (sourceVotes.get(res.detected) || 0) + chunk.length);
    translated.push(chunk.match(/^\s*/u)[0], res.text, chunk.match(/\s*$/u)[0]);
  }
  const detected = [...sourceVotes].sort((left, right) => right[1] - left[1])[0]?.[0] || "";
  return { text: redaction.restore(translated.join("")), detected };
}
