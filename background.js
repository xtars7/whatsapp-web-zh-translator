import { translateText, TranslationRateLimitError, validateTranslation } from "./translate.js";
import { eligibleYoudaoType, translateYoudao } from "./youdao.js";

const SPEECH_DOCUMENT = "speech/offscreen.html";
const PROVIDER_REQUEST_GAP = 500;
const MAX_PENDING_TRANSLATIONS = 8;
const MAX_CACHED_TRANSLATIONS = 300;
const QUEUE_WAIT_LIMIT = 12000;
const LIMIT_HISTORY_WINDOW = 120000;
const DETECTION_CONTACT = /(?:https?:\/\/|www\.)[^\s<>"'，。！？；、]+|[\w.+%-]+@[\w.-]+\.[a-z]{2,}/giu;
const DISABLED = { ok: false, error: "请先在扩展面板开启翻译。" };
const AUTOMATIC_OFF = { ok: false, error: "自动来信翻译已关闭。" };
const BUSY = { ok: false, error: "翻译请求较多，请稍后重试。" };
const google = {
  name: "google", label: "Google 翻译", key: "googleTranslationCooldown",
  nextRequestAt: 0, cooldown: { until: 0, lastLimitAt: 0, strikes: 0 }
};
const youdao = {
  name: "youdao", label: "有道翻译", key: "youdaoTranslationCooldown",
  nextRequestAt: 0, cooldown: { until: 0, lastLimitAt: 0, strikes: 0 }
};

let preparingSpeech;
let cooldownReady;
let activeTranslation;
let disabledGeneration = 0;
let automaticGeneration = 0;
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
  cooldownReady ??= Promise.all([google, youdao].map(provider =>
    chrome.storage.session.get(provider.key).then(values => {
      const state = values[provider.key];
      if (Number.isFinite(state?.until) && Number.isFinite(state.lastLimitAt) &&
          Number.isInteger(state.strikes)) provider.cooldown = state;
    }).catch(() => {})));
  return cooldownReady;
}

function limitedReply(provider, error = `${provider.label}暂时限流，请稍后重试。`) {
  return { ok: false, provider: provider.name, error, retryAfter: provider.cooldown.until, rateLimited: true };
}

function isChineseDraft(text) {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) return false;
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  return han > 0 && (han === letters || (han >= 4 && han * 4 >= letters * 3));
}

async function makeTranslationPlans({ text, source, target }) {
  let concreteSource = source;
  if (source.toLowerCase() === "auto") {
    const sample = text.replace(DETECTION_CONTACT, " ").trim();
    concreteSource = "";
    if (sample && chrome.i18n?.detectLanguage) {
      try {
        const detection = await chrome.i18n.detectLanguage(sample);
        const best = detection?.languages?.[0];
        const guess = typeof best?.language === "string" ? best.language : "";
        if (detection?.isReliable === true && best?.percentage >= 70) {
          concreteSource = guess;
        } else {
          // Short, numeric-heavy Chinese drafts can have an unreliable Chinese guess.
          const chineseType = eligibleYoudaoType("zh-CN", target);
          if (chineseType && (!guess || eligibleYoudaoType(guess, target) === chineseType) && isChineseDraft(sample)) {
            concreteSource = "zh-CN";
          }
        }
      } catch {
        // Google can still perform its own detection when local detection is unavailable.
      }
    }
  }
  const type = eligibleYoudaoType(concreteSource, target);
  return [{ provider: youdao, source: concreteSource, type }, { provider: google, source }];
}

function translationReply(results) {
  const variants = results.map(({provider, ok, text, error, unavailable}) => ok ? {provider, text}
    : unavailable ? {provider, error, unavailable: true} : {provider, error});
  const preferred = results.find(result => result.ok);
  if (preferred) {
    const detected = preferred.detected || results.find(result => result.ok && result.detected)?.detected || "";
    return { ...preferred, detected, variants };
  }
  // Google is always attempted or independently reported as limited.
  const { provider, ...googleReply } = results.at(-1);
  return { ...googleReply, variants };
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

function providerCacheKey(key, plan) {
  return `${plan.provider.name}:${plan.type ?? ""}:${key}`;
}

function knownOutcome(key, plan) {
  if (plan.provider === youdao && !plan.type) {
    return {ok: false, provider: youdao.name, error: "有道简版暂不支持这个翻译方向。", unavailable: true};
  }
  const cacheKey = providerCacheKey(key, plan);
  const cached = completedTranslations.get(cacheKey);
  if (cached) {
    rememberTranslation(cacheKey, cached);
    return cached;
  }
  return Date.now() < plan.provider.cooldown.until ? limitedReply(plan.provider) : null;
}

function settleReadyTranslations() {
  for (let index = pendingTranslations.length - 1; index >= 0; index--) {
    const job = pendingTranslations[index];
    const outcomes = job.plans.map(plan => knownOutcome(job.key, plan));
    if (outcomes.every(Boolean)) {
      pendingTranslations.splice(index, 1);
      finishTranslation(job, translationReply(outcomes));
    }
  }
}

async function pacedFetch(job, provider, url, options = {}) {
  const signal = job.cancel.signal;
  signal.throwIfAborted();
  const wait = Math.ceil(provider.nextRequestAt - performance.now());
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  const { enabled, autoIncoming } = await chrome.storage.local.get({ enabled: false, autoIncoming: false });
  if (!enabled) job.cancel.abort(DISABLED);
  else if (!autoIncoming && !job.interactive) job.cancel.abort(AUTOMATIC_OFF);
  signal.throwIfAborted();
  options.signal?.throwIfAborted();
  provider.nextRequestAt = performance.now() + PROVIDER_REQUEST_GAP;
  return fetch(url, { ...options, signal: options.signal ?? signal });
}

async function runProvider(job, plan) {
  const known = knownOutcome(job.key, plan);
  if (known) return known;
  const { provider, source, type } = plan;
  try {
    const fetcher = (url, options) => pacedFetch(job, provider, url, options);
    const signal = job.cancel.signal;
    const { text, detected } = provider === youdao
      ? await translateYoudao(job.text, source, job.target, type, fetcher, signal)
      : await translateText(job.text, source, job.target, fetcher, signal);
    const result = { ok: true, text, detected, provider: provider.name };
    if (!signal.aborted) rememberTranslation(providerCacheKey(job.key, plan), result);
    return result;
  } catch (error) {
    if (error instanceof TranslationRateLimitError) {
      const now = Date.now();
      const cooldown = provider.cooldown;
      const strikes = now - cooldown.lastLimitAt < LIMIT_HISTORY_WINDOW ? Math.min(5, cooldown.strikes + 1) : 1;
      const fallback = now + Math.min(60000, 5000 * 2 ** (strikes - 1));
      provider.cooldown = {
        until: Math.max(now + PROVIDER_REQUEST_GAP, error.retryAfter ?? fallback),
        lastLimitAt: now,
        strikes
      };
      const result = limitedReply(provider, error.message);
      settleReadyTranslations();
      // Persist only timing and retry counts so a suspended worker can resume the same wait.
      await chrome.storage.session.set({ [provider.key]: provider.cooldown }).catch(() => {});
      return result;
    }
    return { ok: false, provider: provider.name, error: error instanceof Error ? error.message : "翻译暂不可用。" };
  }
}

async function dispatchTranslations() {
  settleReadyTranslations();
  if (activeTranslation || pendingTranslations.length === 0) return;
  const priorityIndex = pendingTranslations.findIndex(job => job.interactive);
  const [job] = pendingTranslations.splice(Math.max(0, priorityIndex), 1);
  activeTranslation = job;
  clearTimeout(job.timer);
  try {
    const outcomes = await Promise.all(job.plans.map(plan => runProvider(job, plan)));
    finishTranslation(job, job.cancel.signal.aborted ? job.cancel.signal.reason : translationReply(outcomes));
  } catch {
    finishTranslation(job, { ok: false, error: "翻译暂不可用。" });
  } finally {
    activeTranslation = undefined;
    void dispatchTranslations();
  }
}

function queueTranslation({ text, source, target, priority }, plans) {
  const key = JSON.stringify([text, source.toLowerCase(), target.toLowerCase()]);
  const interactive = priority !== "incoming";
  const existing = translations.get(key);
  if (existing) {
    if (interactive) existing.interactive = true;
    return existing.promise;
  }
  const outcomes = plans.map(plan => knownOutcome(key, plan));
  if (outcomes.every(Boolean)) return translationReply(outcomes);
  if (translations.size >= MAX_PENDING_TRANSLATIONS) {
    const waiting = interactive ? pendingTranslations.findLastIndex(job => !job.interactive) : -1;
    if (waiting < 0) return BUSY;
    const [displaced] = pendingTranslations.splice(waiting, 1);
    finishTranslation(displaced, BUSY);
  }

  const job = { key, text, target, plans, interactive, cancel: new AbortController() };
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
  const automatic = automaticGeneration;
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
  const incoming = request.priority === "incoming";
  if (incoming && (!autoIncoming || automatic !== automaticGeneration)) return AUTOMATIC_OFF;
  try {
    validateTranslation(request.text, request.source, request.target);
  } catch (error) {
    return { ok: false, error: error.message };
  }
  const normalized = { ...request, text: request.text.toWellFormed() };
  const [, plans] = await Promise.all([loadCooldown(), makeTranslationPlans(normalized)]);
  if (generation !== disabledGeneration) return DISABLED;
  if (incoming && automatic !== automaticGeneration) return AUTOMATIC_OFF;
  return queueTranslation(normalized, plans);
}

chrome.storage.onChanged.addListener((changes, scope) => {
  if (scope !== "local") return;
  if (changes.autoIncoming && changes.autoIncoming.newValue !== true) automaticGeneration++;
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
