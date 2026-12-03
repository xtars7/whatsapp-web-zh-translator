(function () {
  'use strict';

  const dom = globalThis.WaVoiceDom;
  if (!dom) return;
  const providerNames = { youdao: '有道', google: 'Google' };
  const MAX_AUDIO_BYTES = 9 * 1024 * 1024;
  const panels = new Map();
  let enabled = false;
  let scheduled = false;
  let active;

  function current(task) {
    const state = task.state;
    return active === task && enabled && panels.get(state.row) === state &&
      document.getElementById('main') === state.root && state.root.contains(state.row) &&
      state.row.contains(state.panel) && dom.messageId(state.row) === state.messageId &&
      (!state.recordingAnchor || state.row.contains(state.recordingAnchor));
  }

  function status(state, text, error = false) {
    state.status.textContent = text;
    state.status.classList.toggle('wac-voice-error', error);
  }

  function make(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content) node.textContent = content;
    return node;
  }

  function showResult(state, visible) {
    state.result.hidden = !visible;
    state.button.setAttribute('aria-expanded', String(visible));
  }

  function showTranscript(state) {
    state.transcriptNode.textContent = state.transcript;
    state.details.hidden = false;
    showResult(state, true);
  }

  function audioFromRow(task) {
    const row = task.state.row;
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      function finish(error, data) {
        clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        task.abort.signal.removeEventListener('abort', cancel);
        if (row.dataset.wacVoiceRequest === requestId) delete row.dataset.wacVoiceRequest;
        if (error) reject(error); else resolve(data);
      }

      function onMessage(event) {
        const data = event.data;
        if (event.source !== window || event.origin !== location.origin ||
            data?.type !== 'wac:audio-result' || data.id !== requestId) return;
        if (typeof data.error === 'string') return finish(new Error(data.error));
        if (!(data.audio instanceof ArrayBuffer) || !data.audio.byteLength || data.audio.byteLength > MAX_AUDIO_BYTES) {
          return finish(new Error('没有读到可处理的语音文件。'));
        }
        finish(null, { audio: data.audio, mimeType: data.mimeType || 'audio/ogg' });
      }

      function cancel() {
        window.postMessage({ type: 'wac:audio-cancel', id: requestId }, location.origin);
        finish(new Error('已取消语音翻译。'));
      }

      const timer = setTimeout(() => {
        window.postMessage({ type: 'wac:audio-cancel', id: requestId }, location.origin);
        finish(new Error('没能读取这条语音，请先播放一下再重试。'));
      }, 15000);
      row.dataset.wacVoiceRequest = requestId;
      task.abort.signal.addEventListener('abort', cancel, { once: true });
      window.addEventListener('message', onMessage);
      window.postMessage({ type: 'wac:audio-read', id: requestId }, location.origin);
    });
  }

  function base64(buffer) {
    const bytes = new Uint8Array(buffer);
    if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
    const parts = [];
    const size = 24 * 1024;
    for (let index = 0; index < bytes.length; index += size) {
      parts.push(btoa(String.fromCharCode(...bytes.subarray(index, index + size))));
    }
    return parts.join('');
  }

  async function transcribe(task, { audio, mimeType }) {
    const ready = await chrome.runtime.sendMessage({ kind: 'voice-ready' });
    if (!current(task)) throw new Error('已切换聊天或消息。');
    if (!ready?.ok) throw new Error(ready?.error || '语音识别未能启动，请重试。');
    return new Promise((resolve, reject) => {
      const port = chrome.runtime.connect({ name: 'wa-speech' });
      let settled = false;

      function finish(error, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        task.abort.signal.removeEventListener('abort', cancel);
        port.onDisconnect.removeListener(disconnect);
        port.disconnect();
        if (error) reject(error); else resolve(value);
      }

      function cancel() {
        finish(new Error('已取消语音翻译。'));
      }

      function disconnect() {
        finish(new Error('语音识别连接已断开，请重试。'));
      }

      const timer = setTimeout(() => finish(new Error('语音识别超时，请重试。')), 10 * 60 * 1000);
      task.abort.signal.addEventListener('abort', cancel, { once: true });
      port.onDisconnect.addListener(disconnect);
      port.onMessage.addListener((message) => {
        if (!current(task)) return cancel();
        if (message.kind === 'progress') {
          status(task.state, message.text || '正在识别语音…');
        } else if (message.kind === 'result') {
          const transcript = message.ok && typeof message.text === 'string' ? message.text.trim() : '';
          if (transcript) {
            finish(null, { transcript, detected: message.detected });
          } else {
            finish(new Error(message.error || '没有识别到可翻译的语音。'));
          }
        }
      });

      try {
        port.postMessage({ kind: 'transcribe', audioBase64: base64(audio), mimeType });
      } catch (error) {
        finish(error);
      }
    });
  }

  async function translateVoice(state, retry = false) {
    if (!enabled || active?.state === state) return;
    if (state.translation && !retry) {
      showResult(state, state.result.hidden);
      return;
    }
    if (active) {
      if (current(active)) return status(state, '正在翻译另一条语音。');
      active.abort.abort();
    }
    const localEngine = globalThis.WaLocalTranslation;
    const task = { state, abort: new AbortController(), local: localEngine?.isPreferred?.() };
    active = task;
    state.button.disabled = true;
    state.retry.disabled = true;
    state.panel.setAttribute('aria-busy', 'true');
    try {
      if (!state.transcript) {
        status(state, '正在读取这条语音…');
        const media = await audioFromRow(task);
        if (!current(task)) return;
        if (!state.messageId) {
          state.recordingAnchor = dom.describe(state.row)?.anchor;
          if (!state.recordingAnchor) throw new Error('这条语音已移出聊天窗口，请重新点击「译」。');
        }
        status(state, '正在准备本地语音识别…');
        const speech = await transcribe(task, media);
        if (!current(task)) return;
        state.transcript = speech.transcript;
        state.detected = speech.detected;
        showTranscript(state);
      }
      status(state, '正在翻译成中文…');
      const source = typeof state.detected === 'string' && /^[a-z]{2}(?:-[a-z]{2,4})?$/i.test(state.detected)
        ? state.detected : 'auto';
      let reply;
      if (task.local || localEngine?.isPreferred?.()) {
        reply = await localEngine.translate(state.transcript, source, 'zh-CN');
        if (!reply) throw new Error('这条语音的本地语言包未就绪，可在回复栏准备对应语言。');
      } else {
        reply = await chrome.runtime.sendMessage({ kind: 'translate', text: state.transcript, source, target: 'zh-CN' });
        if (current(task) && reply?.rateLimited && localEngine) {
          reply = await localEngine.translate(state.transcript, source, 'zh-CN') || reply;
        }
      }
      if (!current(task)) return;
      if (!reply?.ok || typeof reply.text !== 'string' || !reply.text.trim()) {
        throw new Error(reply?.error || '未收到中文译文，请重试。');
      }
      state.translation = reply.text;
      state.translationNode.textContent = reply.variants?.length > 1
        ? reply.variants.map(variant => `${providerNames[variant.provider]}\n${variant.text || variant.error}`).join('\n\n')
        : reply.text;
      state.translationNode.hidden = false;
      state.retry.hidden = !reply.variants?.some(variant => variant.error && !variant.unavailable);
      showResult(state, true);
      status(state, '');
      state.button.title = '展开或收起语音译文';
    } catch (error) {
      if (!current(task)) return;
      status(state, error?.message || '语音翻译失败，请重试。', true);
      if (state.transcript) {
        state.details.open = true;
        state.button.title = '重试中文翻译';
      } else state.button.title = '重试语音翻译';
    } finally {
      if (active === task) active = null;
      state.button.disabled = false;
      state.retry.disabled = false;
      state.panel.removeAttribute('aria-busy');
    }
  }

  function createPanel(root, row, messageId) {
    const panel = make('div', 'wac-voice');
    panel.setAttribute('data-wa-combined', 'voice-panel');
    const button = make('button', 'wac-message-translate wac-voice-button', '译');
    button.type = 'button';
    button.setAttribute('data-wa-combined', 'voice-action');
    button.setAttribute('aria-label', '语音翻译');
    button.title = '将这条语音译成中文';
    const liveStatus = make('div', 'wac-voice-status');
    liveStatus.setAttribute('role', 'status');
    const resultNode = make('div', 'wac-voice-result');
    resultNode.setAttribute('aria-live', 'polite');
    resultNode.id = 'wac-voice-result-' + crypto.randomUUID();
    button.setAttribute('aria-controls', resultNode.id);
    const translationNode = make('div', 'wac-voice-translation');
    translationNode.hidden = true;
    const retry = make('button', 'wac-voice-retry', '重试未完成的译文');
    retry.type = 'button';
    retry.hidden = true;
    const details = make('details');
    details.hidden = true;
    const transcriptNode = make('div', 'wac-voice-transcript');
    details.append(make('summary', '', '查看语音原文'), transcriptNode);
    resultNode.append(translationNode, retry, details);
    panel.append(liveStatus, resultNode);
    const state = { root, row, panel, button, retry, status: liveStatus, result: resultNode, messageId,
      translationNode, transcriptNode, details, translation: '' };
    showResult(state, false);
    button.addEventListener('click', (event) => {
      if (!event.isTrusted || panels.get(row) !== state || dom.messageId(row) !== state.messageId) return;
      event.stopPropagation();
      translateVoice(state);
    });
    retry.addEventListener('click', event => {
      if (!event.isTrusted || panels.get(row) !== state || dom.messageId(row) !== state.messageId) return;
      event.stopPropagation();
      translateVoice(state, true);
    });
    panels.set(row, state);
    return state;
  }

  function positionPanel(state, { row, bubble, anchor, play, pause, audio }) {
    const target = row.contains(bubble) ? bubble : row;
    if (state.panel.parentElement !== target) target.append(state.panel);
    const control = play || pause || audio || anchor;
    const beside = control?.closest('button, [role="button"], audio') || control;
    if (beside instanceof HTMLElement && beside !== row && beside !== target && row.contains(beside) &&
        !beside.parentElement?.closest('button, [role="button"]')) {
      if (beside.nextSibling !== state.button) beside.after(state.button);
    } else if (state.panel.previousSibling !== state.button) state.panel.before(state.button);
  }

  function removePanel(state) {
    if (active?.state === state) active.abort.abort();
    panels.delete(state.row);
    state.panel.remove();
    state.button.remove();
  }

  function scan() {
    scheduled = false;
    if (!enabled) return;
    const root = document.getElementById('main');
    const seen = new Set();
    for (const descriptor of root ? dom.find(root) : []) {
      const row = descriptor.row;
      const id = dom.messageId(row);
      let state = panels.get(row);
      if (state && (state.root !== root || state.messageId !== id ||
          (state.recordingAnchor && !row.contains(state.recordingAnchor)))) {
        removePanel(state);
        state = null;
      }
      positionPanel(state || createPanel(root, row, id), descriptor);
      seen.add(row);
    }
    for (const [row, state] of panels) {
      if (!seen.has(row) && !(active?.state === state && current(active))) removePanel(state);
    }
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(scan);
  }

  function setEnabled(value) {
    enabled = Boolean(value);
    if (!enabled) {
      for (const state of panels.values()) removePanel(state);
    }
    schedule();
  }

  let settingChanged = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) {
      settingChanged = true;
      setEnabled(changes.enabled.newValue);
    }
  });
  chrome.storage.local.get({ enabled: false }).then((settings) => {
    if (!settingChanged) setEnabled(settings.enabled);
  }).catch(() => {});
  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-id', 'data-icon', 'data-testid', 'aria-label', 'title', 'role', 'src']
  });
})();
