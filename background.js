import { translateText, TranslationRateLimitError, validateTranslation } from "./translate.js";

const SPEECH_DOCUMENT = "speech/offscreen.html";
const COOLDOWN_KEY = "googleTranslationCooldown";
const GOOGLE_REQUEST_GAP = 500;
const MAX_PENDING_TRANSLATIONS = 8;
const MAX_CACHED_TRANSLATIONS = 300;
const QUEUE_WAIT_LIMIT = 12000;
const LIMIT_HISTORY_WINDOW = 120000;
const DISABLED = { ok: false, error: "请先在扩展面板开启翻译。" };
const AUTOMATIC_OFF = { ok: false, error: "自动来信翻译已关闭。" };
const BUSY = { ok: false, error: "翻译请求较多，请稍后重试。" };

let preparingSpeech;
let cooldown = { until: 0, lastLimitAt: 0, strikes: 0 };
let cooldownReady;
let activeTranslation;
let nextGoogleRequest = 0;
let disabledGeneration = 0;
const pendingTranslations = [];
const translations = new Map();
const completedTranslations = new Map();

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

function loadCooldown() {
  cooldownReady ??= chrome.storage.session.get(COOLDOWN_KEY).then(values => {
    const state = values[COOLDOWN_KEY];
    if (Number.isFinite(state?.until) && Number.isFinite(state.lastLimitAt) &&
        Number.isInteger(state.strikes)) cooldown = state;
  }).catch(() => {});
  return cooldownReady;
}

function limitedReply(error = "Google 翻译暂时限流，请稍后重试。") {
  return { ok: false, error, retryAfter: cooldown.until, rateLimited: true };
}

function finishTranslation(job, result) {
  clearTimeout(job.timer);
  if (translations.get(job.key) === job) translations.delete(job.key);
  job.resolve(result);
}

function clearTranslationQueue(result) {
  for (const job of pendingTranslations.splice(0)) finishTranslation(job, result);
}

function rememberTranslation(key, result) {
  completedTranslations.delete(key);
  completedTranslations.set(key, result);
  if (completedTranslations.size > MAX_CACHED_TRANSLATIONS) {
    completedTranslations.delete(completedTranslations.keys().next().value);
  }
}

async function pacedGoogleFetch(job, url, options) {
  const wait = Math.ceil(nextGoogleRequest - performance.now());
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  const { enabled, autoIncoming } = await chrome.storage.local.get({ enabled: false, autoIncoming: false });
  if (!enabled) job.cancel.abort(DISABLED);
  else if (!autoIncoming && !job.interactive) job.cancel.abort(AUTOMATIC_OFF);
  options.signal?.throwIfAborted();
  nextGoogleRequest = performance.now() + GOOGLE_REQUEST_GAP;
  return fetch(url, options);
}

async function runTranslation(job) {
  try {
    const fetcher = (url, options) => pacedGoogleFetch(job, url, options);
    const result = await translateText(job.text, job.source, job.target, fetcher, job.cancel.signal);
    return job.cancel.signal.aborted ? job.cancel.signal.reason : { ok: true, ...result };
  } catch (error) {
    if (error instanceof TranslationRateLimitError) {
      const now = Date.now();
      const strikes = now - cooldown.lastLimitAt < LIMIT_HISTORY_WINDOW ? Math.min(5, cooldown.strikes + 1) : 1;
      const fallback = now + Math.min(60000, 5000 * 2 ** (strikes - 1));
      cooldown = {
        until: Math.max(now + GOOGLE_REQUEST_GAP, error.retryAfter ?? fallback),
        lastLimitAt: now,
        strikes
      };
      const result = limitedReply(error.message);
      clearTranslationQueue(result);
      // Persist only timing and retry counts so a suspended worker can resume the same wait.
      await chrome.storage.session.set({ [COOLDOWN_KEY]: cooldown }).catch(() => {});
      return job.cancel.signal.aborted ? job.cancel.signal.reason : result;
    }
    if (job.cancel.signal.aborted) return job.cancel.signal.reason;
    return { ok: false, error: error instanceof Error ? error.message : "翻译暂不可用。" };
  }
}

async function dispatchTranslations() {
  if (activeTranslation || pendingTranslations.length === 0) return;
  if (Date.now() < cooldown.until) {
    clearTranslationQueue(limitedReply());
    return;
  }
  const priorityIndex = pendingTranslations.findIndex(job => job.interactive);
  const [job] = pendingTranslations.splice(Math.max(0, priorityIndex), 1);
  activeTranslation = job;
  clearTimeout(job.timer);
  try {
    const result = await runTranslation(job);
    if (result.ok && !job.cancel.signal.aborted) rememberTranslation(job.key, result);
    finishTranslation(job, result);
  } catch {
    finishTranslation(job, { ok: false, error: "翻译暂不可用。" });
  } finally {
    activeTranslation = undefined;
    void dispatchTranslations();
  }
}

function queueTranslation({ text, source, target, priority }) {
  try {
    validateTranslation(text, source, target);
  } catch (error) {
    return { ok: false, error: error.message };
  }
  text = text.toWellFormed();
  const key = JSON.stringify([text, source.toLowerCase(), target.toLowerCase()]);
  const cached = completedTranslations.get(key);
  if (cached) {
    rememberTranslation(key, cached);
    return cached;
  }
  if (Date.now() < cooldown.until) return limitedReply();

  const interactive = priority !== "incoming";
  const existing = translations.get(key);
  if (existing) {
    if (interactive) existing.interactive = true;
    return existing.promise;
  }
  if (translations.size >= MAX_PENDING_TRANSLATIONS) {
    const waiting = interactive ? pendingTranslations.findLastIndex(job => !job.interactive) : -1;
    if (waiting < 0) return BUSY;
    const [displaced] = pendingTranslations.splice(waiting, 1);
    finishTranslation(displaced, BUSY);
  }

  const job = { key, text, source, target, interactive, cancel: new AbortController() };
  job.promise = new Promise(resolve => { job.resolve = resolve; });
  job.timer = setTimeout(() => {
    const index = pendingTranslations.indexOf(job);
    if (index !== -1) {
      pendingTranslations.splice(index, 1);
      finishTranslation(job, BUSY);
    }
  }, QUEUE_WAIT_LIMIT);
  translations.set(key, job);
  pendingTranslations.push(job);
  void dispatchTranslations();
  return job.promise;
}

async function handleRequest(request, sender) {
  if (!isWhatsAppContent(sender)) return { ok: false, error: "请在 WhatsApp 网页版使用翻译。" };
  const generation = disabledGeneration;
  const { enabled, autoIncoming } = await chrome.storage.local.get({ enabled: false, autoIncoming: false });
  if (!enabled || generation !== disabledGeneration) return DISABLED;
  if (request.kind === "voice-ready") {
    try {
      await openSpeechDocument();
      return { ok: true };
    } catch {
      return { ok: false, error: "本地语音组件未能启动，请重开 WhatsApp 标签页后再试。" };
    }
  }
  if (request.priority === "incoming" && !autoIncoming) return AUTOMATIC_OFF;
  await loadCooldown();
  return generation === disabledGeneration ? queueTranslation(request) : DISABLED;
}

chrome.storage.onChanged.addListener((changes, scope) => {
  if (scope !== "local") return;
  if (changes.enabled && changes.enabled.newValue !== true) {
    disabledGeneration++;
    completedTranslations.clear();
    clearTranslationQueue(DISABLED);
    activeTranslation?.cancel.abort(DISABLED);
    if (activeTranslation) translations.delete(activeTranslation.key);
  } else if (changes.autoIncoming && changes.autoIncoming.newValue !== true) {
    for (let index = pendingTranslations.length - 1; index >= 0; index--) {
      const job = pendingTranslations[index];
      if (!job.interactive) {
        pendingTranslations.splice(index, 1);
        finishTranslation(job, AUTOMATIC_OFF);
      }
    }
    if (activeTranslation && !activeTranslation.interactive) {
      activeTranslation.cancel.abort(AUTOMATIC_OFF);
      translations.delete(activeTranslation.key);
    }
  }
});

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (request?.kind !== "translate" && request?.kind !== "voice-ready") return false;
  handleRequest(request, sender).then(respond, () => respond({ ok: false, error: "操作未完成，请重试。" }));
  return true;
});
