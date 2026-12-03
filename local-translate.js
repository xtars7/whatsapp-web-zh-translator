(function () {
  'use strict';

  const api = globalThis.Translator;
  const supported = typeof api?.availability === 'function' && typeof api?.create === 'function';
  const models = new Map();

  function languageCode(value) {
    const lower = typeof value === 'string' ? value.toLowerCase().replaceAll('_', '-') : '';
    if (/^zh-(?:hant|tw|hk|mo)(?:-|$)/.test(lower)) return 'zh-Hant';
    const primary = lower.split('-')[0];
    if (primary === 'iw') return 'he';
    if (primary === 'in') return 'id';
    return /^[a-z]{2,3}$/.test(primary) && primary !== 'und' ? primary : '';
  }

  async function detect(text) {
    if (typeof text !== 'string' || !text.trim()) return null;
    try {
      const result = await chrome.i18n.detectLanguage(text);
      const first = result?.languages?.[0];
      return result?.isReliable && first?.percentage >= 70 ? languageCode(first.language) || null : null;
    } catch {
      return null;
    }
  }

  function pairKey({ sourceLanguage, targetLanguage }) {
    return `${sourceLanguage}:${targetLanguage}`;
  }

  function createModel(options) {
    const key = pairKey(options);
    if (models.has(key)) return models.get(key);
    const state = { progress: 0, observers: new Set(), instance: null };
    models.set(key, state);

    function report(value) {
      state.progress = Math.max(state.progress, Math.min(100, Math.round(value)));
      for (const observer of state.observers) observer();
    }

    let creating;
    try {
      creating = api.create({
        ...options,
        signal: AbortSignal.timeout(90000),
        monitor(monitor) {
          monitor.addEventListener('downloadprogress', (event) => {
            if (Number.isFinite(event.loaded)) report(event.loaded * 100 / (event.total || 1));
          });
        }
      });
    } catch (error) {
      creating = Promise.reject(error);
    }

    state.promise = Promise.resolve(creating).then((instance) => {
      state.instance = instance;
      report(100);
      return instance;
    }, (error) => {
      models.delete(key);
      throw error;
    });
    return state;
  }

  async function prepare(language, onProgress) {
    if (!supported) throw new Error('当前浏览器不支持本地翻译，请使用新版 Chrome。');
    const other = languageCode(language);
    if (!other) throw new Error('请先选择要下载的回复语言。');
    if (other === 'zh') return other;
    // Start both native model requests before yielding the trusted click.
    const directions = [
      { sourceLanguage: other, targetLanguage: 'zh' },
      { sourceLanguage: 'zh', targetLanguage: other }
    ];
    const states = directions.map(createModel);
    const report = () => {
      try {
        onProgress?.(Math.floor((states[0].progress + states[1].progress) / 2));
      } catch {
        // A status callback should not interrupt installation.
      }
    };
    for (const state of states) state.observers.add(report);
    report();
    try {
      const results = await Promise.allSettled(states.map((state) => state.promise));
      for (let index = 0; index < results.length; index++) {
        const result = results[index];
        if (result.status === 'fulfilled') continue;
        if (result.reason?.name !== 'NotAllowedError') throw result.reason;
        const direction = directions[index];
        if (await api.availability(direction) !== 'available') {
          if (results.some((item) => item.status === 'fulfilled')) {
            const pending = new Error('一个翻译方向已准备好，请再点一次准备另一方向。');
            pending.name = 'AdditionalActivationError';
            throw pending;
          }
          throw result.reason;
        }
        states[index].observers.delete(report);
        states[index] = createModel(direction);
        states[index].observers.add(report);
        await states[index].promise;
        report();
      }
      return other;
    } catch (error) {
      if (error?.name === 'AdditionalActivationError') throw error;
      if (error?.name === 'NotAllowedError') throw new Error('请在聊天页点击准备本地语言包。');
      if (error?.name === 'NotSupportedError') throw new Error('当前 Chrome 不支持这个本地翻译方向。');
      throw new Error('本地语言包准备失败，请检查网络后重试。');
    } finally {
      for (const state of states) state.observers.delete(report);
    }
  }

  async function translate(text, source, target) {
    if (!supported || typeof text !== 'string' || !text.trim()) return null;
    const sourceLanguage = source === 'auto' ? await detect(text) : languageCode(source);
    const targetLanguage = languageCode(target);
    if (!sourceLanguage || !targetLanguage) return null;
    if (sourceLanguage === targetLanguage) return { ok: true, text, detected: sourceLanguage };

    const options = { sourceLanguage, targetLanguage };
    const key = pairKey(options);
    try {
      let state = models.get(key);
      if (!state) {
        if (await api.availability(options) !== 'available') return null;
        state = createModel(options);
        await state.promise;
      }
      if (!state.instance) return null;
      const translated = await state.instance.translate(text);
      return typeof translated === 'string' && translated.trim()
        ? { ok: true, text: translated, detected: sourceLanguage }
        : null;
    } catch {
      return null;
    }
  }

  globalThis.WaLocalTranslation = { supported, detect, prepare, translate };
})();
