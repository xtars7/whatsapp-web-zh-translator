import { maskContactDetails, retryDeadline, TranslationRateLimitError } from "./translate.js";

const ENDPOINT = "https://m.youdao.com/translate";
const MAX_INPUT = 700;
const MAX_RESPONSE_BYTES = 160 * 1024;
const TIMEOUT = 10000;

// Direction codes shown by the mobile form or confirmed directly against that form.
const LATIN = /\p{Script=Latin}/u;
const HAN = /\p{Script=Han}/u;
const FORM_LANGUAGES = new Map([
  ["en", { code: "EN", script: LATIN }],
  ["fr", { code: "FR", script: LATIN }],
  ["ja", { code: "JA", script: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u }],
  ["ko", { code: "KR", script: /\p{Script=Hangul}/u }],
  ["ru", { code: "RU", script: /\p{Script=Cyrillic}/u }],
  ["es", { code: "SP", script: LATIN }],
  ["pt", { code: "PT", script: LATIN, unlisted: true }],
  ["ar", { code: "AR", script: /\p{Script=Arabic}/u, unlisted: true }],
  ["de", { code: "DE", script: LATIN, unlisted: true }],
  ["hi", { code: "HI", script: /\p{Script=Devanagari}/u, unlisted: true }],
  ["id", { code: "ID", script: LATIN, unlisted: true }]
]);

function canonicalLanguage(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (/^zh(?:-cn|-chs|-hans(?:-[a-z]{2})?)?$/.test(normalized)) return "zh-CN";
  const primary = /^([a-z]{2,3})(?:-[a-z0-9]{2,8})*$/.exec(normalized)?.[1];
  if (!primary || primary === "und") return null;
  return primary === "zh" ? normalized : primary;
}

export function eligibleYoudaoType(source, target) {
  const from = canonicalLanguage(source);
  const to = canonicalLanguage(target);
  if (to === "zh-CN") {
    if (from?.startsWith("zh-") || from === "yue" || from === "cmn") return null;
    const explicit = FORM_LANGUAGES.get(from);
    return explicit ? `${explicit.code}2ZH_CN` : "AUTO";
  }
  const explicit = FORM_LANGUAGES.get(to);
  return from === "zh-CN" && explicit ? `ZH_CN2${explicit.code}` : null;
}

const ENTITIES = new Map(Object.entries({
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
  ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  laquo: "«", raquo: "»", iexcl: "¡", iquest: "¿", aacute: "á", agrave: "à",
  acirc: "â", aelig: "æ", ccedil: "ç", eacute: "é", egrave: "è", ecirc: "ê",
  euml: "ë", iacute: "í", icirc: "î", iuml: "ï", ntilde: "ñ", oacute: "ó",
  ocirc: "ô", oelig: "œ", uacute: "ú", ugrave: "ù", ucirc: "û", uuml: "ü"
}));

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (literal, name) => {
    if (name.startsWith("#")) {
      const hex = name[1].toLowerCase() === "x";
      const code = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code) : "\uFFFD";
    }
    const decoded = ENTITIES.get(name.toLowerCase());
    if (!decoded) return literal;
    return name[0] === name[0].toUpperCase() ? decoded.toUpperCase() : decoded;
  });
}

function tagContent(html, tag, attribute, value) {
  const match = new RegExp(
    `<${tag}\\b[^<>]*?\\s${attribute}\\s*=\\s*(?:"${value}"|'${value}'|${value})(?=[\\s>])[^<>]*>([\\s\\S]*?)<\\/${tag}\\s*>`,
    "gi"
  );
  const blocks = [...html.matchAll(match)];
  return blocks.length === 1 ? blocks[0][1] : "";
}

function optionValue(attributes) {
  const value = /\svalue\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/i.exec(attributes);
  return value && (value[1] ?? value[2] ?? value[3]);
}

function extractTranslation(html, type, mayOmitSelection) {
  // The service worker has no DOM. Accept only the mobile form's text result and never interpret HTML.
  const markup = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "");
  const options = tagContent(markup, "select", "name", "type");
  const attributes = [...options.matchAll(/<option\b([^<>]*)>/gi)].map(match => match[1]);
  const selected = attributes.filter(attrs => /\sselected(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s]+))?(?=\s|$)/i.test(attrs));
  const exactSelection = selected.length === 1 && optionValue(selected[0]) === type;
  const omittedSelection = mayOmitSelection && selected.length === 0 && attributes.some(attrs => optionValue(attrs) === "AUTO");
  if (!exactSelection && !omittedSelection) return "";

  const items = tagContent(markup, "ul", "id", "translateResult");
  const lines = [];
  const remainder = items.replace(/<li(?:\s[^<>]*)?>([\s\S]*?)<\/li\s*>/gi, (item, contents) => {
    const text = contents.replace(/<br\s*\/?\s*>/gi, "\n");
    if (text.includes("<")) return item;
    lines.push(decodeEntities(text).trim());
    return "";
  });
  return remainder.trim() || lines.some(line => !line) ? "" : lines.join("\n");
}

async function readHtml(response) {
  const type = response.headers.get("Content-Type");
  if (!/^text\/html(?:\s*;|$)/i.test(type ?? "") ||
      Number(response.headers.get("Content-Length")) > MAX_RESPONSE_BYTES || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new Error("有道翻译返回了无法读取的页面。");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let html = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return html + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new Error("Response too large");
      html += decoder.decode(value, { stream: true });
    }
  } catch {
    void reader.cancel().catch(() => {});
    throw new Error("有道翻译页面读取失败，请稍后重试。");
  }
}

function comparable(text) {
  return text.normalize("NFKC").replace(/[\s\p{P}]+/gu, "").toLowerCase();
}

async function matchesDetectedLanguage(text, target) {
  try {
    const detection = await globalThis.chrome?.i18n?.detectLanguage?.(text);
    const best = detection?.languages?.[0];
    const detected = canonicalLanguage(best?.language);
    return detection?.isReliable !== true || !(best?.percentage >= 70) || !detected || detected === target;
  } catch {
    return true;
  }
}

export async function translateYoudao(text, source, target, type, fetcher = fetch, cancellation) {
  if (!type || type !== eligibleYoudaoType(source, target)) {
    throw new Error("有道翻译暂不支持这个翻译方向。");
  }
  if (typeof text !== "string" || !text.trim() || text.length > MAX_INPUT) {
    throw new Error(`有道翻译每次支持 ${MAX_INPUT} 个字符以内的文本。`);
  }
  const original = text.toWellFormed().trim();
  const redaction = maskContactDetails(original);
  if (redaction.masked.length > MAX_INPUT) {
    throw new Error(`有道翻译对隐去联系方式后的文本最多支持 ${MAX_INPUT} 个字符。`);
  }
  const timeout = AbortSignal.timeout(TIMEOUT);
  const signal = cancellation ? AbortSignal.any([timeout, cancellation]) : timeout;
  cancellation?.throwIfAborted();

  let response;
  try {
    response = await fetcher(new URL(ENDPOINT), {
      method: "POST",
      body: new URLSearchParams({ inputtext: redaction.masked, type }),
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal
    });
  } catch {
    cancellation?.throwIfAborted();
    throw new Error("无法连接有道翻译，请检查网络后重试。");
  }
  if (response.redirected || (response.url && response.url !== ENDPOINT)) {
    void response.body?.cancel().catch(() => {});
    throw new Error("有道翻译返回了无法验证的页面。");
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (response.status === 429) {
      const deadline = retryDeadline(response.headers.get("Retry-After"), Date.now());
      throw new TranslationRateLimitError(deadline, "有道翻译暂时限流，请稍后重试。");
    }
    throw new Error("有道翻译暂不可用，请稍后重试。");
  }

  const sourceLanguage = canonicalLanguage(source);
  const targetLanguage = canonicalLanguage(target);
  const formLanguage = FORM_LANGUAGES.get(targetLanguage) ?? FORM_LANGUAGES.get(sourceLanguage);
  const translated = extractTranslation(await readHtml(response), type, type !== "AUTO" && formLanguage?.unlisted === true);
  cancellation?.throwIfAborted();
  const withoutContacts = translated.replace(/Z\s*X\s*Q(?:\s*[A-F0-9]){8}\s*X(?:\s*\d)+\s*Q\s*X\s*Z/gi, " ");
  const targetScript = targetLanguage === "zh-CN" ? HAN : formLanguage.script;
  if (!targetScript.test(withoutContacts) || comparable(translated) === comparable(redaction.masked) ||
      (formLanguage?.unlisted && targetScript === LATIN && !await matchesDetectedLanguage(withoutContacts, targetLanguage))) {
    throw new Error("有道翻译没有返回符合目标语言的译文。");
  }
  cancellation?.throwIfAborted();
  try {
    return { text: redaction.restore(translated), detected: sourceLanguage };
  } catch {
    throw new Error("有道翻译未完整保留联系方式保护标记，已弃用该译文。");
  }
}
