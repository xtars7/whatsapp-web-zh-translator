export const MAX_TEXT = 6000;
const MAX_ENCODED_CHUNK = 4900;
const GOOGLE_CHUNK_TIMEOUT = 10000;
const MULTI_CHUNK_TIMEOUT = 25000;

export class TranslationRateLimitError extends Error {
  constructor(retryAfter, message = "Google 翻译暂时限流，请稍后重试。") {
    super(message);
    this.retryAfter = retryAfter;
  }
}

export function retryDeadline(header, now) {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Math.min(now + Number(value) * 1000, Number.MAX_SAFE_INTEGER);
  if (!/[a-z]{3}.*\d\d:\d\d:\d\d/i.test(value)) return undefined;
  const date = Date.parse(value);
  return Number.isFinite(date) ? date : undefined;
}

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

async function translateChunk(text, source, target, fetcher, cancellation) {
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
    const timeout = AbortSignal.timeout(GOOGLE_CHUNK_TIMEOUT);
    response = await fetcher(url, {
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: cancellation ? AbortSignal.any([timeout, cancellation]) : timeout
    });
  } catch {
    throw new Error("无法连接 Google 翻译，请检查网络后重试。");
  }
  if (response.status === 429) {
    const deadline = retryDeadline(response.headers.get("Retry-After"), Date.now());
    // Fetch resolves at headers. End the error stream before another request can start.
    await response.body?.cancel().catch(() => {});
    throw new TranslationRateLimitError(deadline);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error("Google 翻译暂不可用，请稍后重试。");
  }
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

export function validateTranslation(text, source, target) {
  if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT ||
      typeof source !== "string" || typeof target !== "string" ||
      !/^(?:auto|[a-z]{2,3}(?:-[a-z]{2,8})?)$/i.test(source) ||
      !/^[a-z]{2,3}(?:-[a-z]{2,8})?$/i.test(target) || target.toLowerCase() === "auto") {
    throw new Error("文本过长或语言设置无效。");
  }
}

export async function translateText(text, source, target, fetcher = fetch, cancellation) {
  validateTranslation(text, source, target);

  // Keep private contact tokens intact across request boundaries.
  const redaction = maskContactDetails(text.toWellFormed());
  const chunks = splitQuery(redaction.masked);
  let signal = cancellation;
  if (chunks.length > 1) {
    const timeout = AbortSignal.timeout(MULTI_CHUNK_TIMEOUT);
    signal = cancellation ? AbortSignal.any([timeout, cancellation]) : timeout;
  }
  const sourceVotes = new Map();
  const translated = [];
  for (const chunk of chunks) {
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
