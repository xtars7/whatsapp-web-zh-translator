import { translateText } from "./translate.js";

const SPEECH_DOCUMENT = "speech/offscreen.html";
let preparingSpeech;
let retryAfter = 0;

function isWhatsAppContent(sender) {
  return Number.isInteger(sender.tab?.id) && sender.frameId === 0 &&
    (sender.url === "https://web.whatsapp.com" || sender.url?.startsWith("https://web.whatsapp.com/"));
}

async function openSpeechDocument() {
  if (preparingSpeech) return preparingSpeech;
  preparingSpeech = (async () => {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [chrome.runtime.getURL(SPEECH_DOCUMENT)]
    });
    if (!existing.length) {
      await chrome.offscreen.createDocument({
        url: SPEECH_DOCUMENT,
        reasons: ["BLOBS"],
        justification: "在本机加载 Whisper 模型并处理用户主动选中的 WhatsApp 语音。"
      });
    }
  })().finally(() => { preparingSpeech = undefined; });
  return preparingSpeech;
}

async function handleRequest(request, sender) {
  if (!isWhatsAppContent(sender)) return { ok: false, error: "请在 WhatsApp 网页版使用翻译。" };
  const { enabled } = await chrome.storage.local.get({ enabled: false });
  if (!enabled) return { ok: false, error: "请先在扩展面板开启翻译。" };
  if (request.kind === "voice-ready") {
    try {
      await openSpeechDocument();
      return { ok: true };
    } catch {
      return { ok: false, error: "本地语音组件未能启动，请重开 WhatsApp 标签页后再试。" };
    }
  }
  if (Date.now() < retryAfter) return { ok: false, error: "Google 翻译暂时限流，请稍后重试。", retryAfter };
  try {
    return { ok: true, ...await translateText(request.text, request.source, request.target) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "翻译暂不可用。";
    if (Number.isFinite(error?.retryAfter)) retryAfter = Math.max(retryAfter, error.retryAfter);
    return { ok: false, error: message, retryAfter };
  }
}

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (request?.kind !== "translate" && request?.kind !== "voice-ready") return false;
  handleRequest(request, sender).then(respond, () => respond({ ok: false, error: "操作未完成，请重试。" }));
  return true;
});
