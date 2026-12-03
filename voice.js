(function () {
  'use strict';

  const PANEL = '.wac-voice';
  const ROW = '.message-in, [data-testid="incoming-message"], [data-id^="false_"]';
  const VOICE = [
    'audio', '[data-testid="audio-player"]', '[data-testid="ptt-player"]',
    '[data-testid="audio-play"]', '[data-testid="ptt-play"]',
    '[data-icon="audio-play"]', '[data-icon="audio-pause"]',
    '[data-icon="ptt-play"]', '[data-icon="ptt-pause"]',
    'button[aria-label*="voice message" i]', 'button[aria-label*="播放语音"]',
    'button[aria-label*="语音消息"]'
  ].join(', ');
  const MAX_AUDIO_BYTES = 9 * 1024 * 1024;
  const panels = new WeakMap();
  let enabled = false;
  let scheduled = false;
  let active;

  function messageId(row, anchor) {
    return (anchor.closest('[data-id]') || row.querySelector('[data-id]'))?.getAttribute('data-id') || '';
  }

  function incomingRow(node) {
    return node.closest('.message-in') || node.closest(ROW);
  }

  function current(task) {
    const state = task.state;
    return active === task && enabled && document.getElementById('main')?.contains(state.panel) &&
      state.row.contains(state.panel) && state.anchor.isConnected &&
      state.row.contains(state.anchor) && messageId(state.row, state.anchor) === state.messageId;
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

  function result(state, translation) {
    const details = make('details');
    details.append(make('summary', '', '查看语音原文'), make('div', 'wac-voice-transcript', state.transcript));
    state.result.replaceChildren(make('div', 'wac-voice-translation', translation), details);
    state.result.hidden = false;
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

  async function translateVoice(state) {
    if (!enabled || active?.state === state) return;
    if (active) {
      if (current(active)) return status(state, '正在翻译另一条语音。');
      active.abort.abort();
    }
    const localEngine = globalThis.WaLocalTranslation;
    const task = { state, abort: new AbortController(), local: localEngine?.isPreferred?.() };
    active = task;
    state.button.disabled = true;
    state.panel.setAttribute('aria-busy', 'true');
    try {
      if (!state.transcript) {
        status(state, '正在读取这条语音…');
        const media = await audioFromRow(task);
        if (!current(task)) return;
        status(state, '正在准备本地语音识别…');
        const speech = await transcribe(task, media);
        if (!current(task)) return;
        state.transcript = speech.transcript;
        state.detected = speech.detected;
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
      result(state, reply.text);
      status(state, '');
      state.button.hidden = true;
    } catch (error) {
      if (!current(task)) return;
      status(state, error?.message || '语音翻译失败，请重试。', true);
      state.button.textContent = state.transcript ? '重试翻译' : '重试语音翻译';
    } finally {
      if (active === task) active = null;
      state.button.disabled = false;
      state.panel.removeAttribute('aria-busy');
    }
  }

  function addPanel(row, anchor) {
    const panel = make('div', 'wac-voice');
    const button = make('button', 'wac-voice-button', '语音翻译');
    button.type = 'button';
    const liveStatus = make('div', 'wac-voice-status');
    liveStatus.setAttribute('role', 'status');
    const resultNode = make('div', 'wac-voice-result');
    resultNode.setAttribute('aria-live', 'polite');
    resultNode.hidden = true;
    panel.append(button, liveStatus, resultNode);
    const state = { row, anchor, panel, button, status: liveStatus, result: resultNode, messageId: messageId(row, anchor) };
    button.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      event.stopPropagation();
      translateVoice(state);
    });
    const bubble = anchor.closest('[data-testid="msg-container"]');
    (bubble && row.contains(bubble) ? bubble : row).append(panel);
    panels.set(row, state);
  }

  function messageAnchor(row, indicator) {
    const bubble = indicator.closest('[data-testid="msg-container"]');
    return bubble && row.contains(bubble) ? bubble : row;
  }

  function scan() {
    scheduled = false;
    if (active && !current(active)) active.abort.abort();
    if (!enabled) return;
    const chat = document.getElementById('main');
    if (!chat) return;
    for (const panel of chat.querySelectorAll(PANEL)) {
      const row = incomingRow(panel);
      const state = row && panels.get(row);
      if (state?.panel !== panel || !row.contains(state.anchor) || !state.anchor.querySelector(VOICE) ||
          messageId(row, state.anchor) !== state.messageId) {
        panel.remove();
      }
    }
    for (const indicator of chat.querySelectorAll(VOICE)) {
      const row = incomingRow(indicator);
      if (!row || row.closest('.message-out, [data-id^="true_"]') || panels.get(row)?.panel.isConnected) continue;
      if (row.querySelector('video, [data-icon="media-play"]') && indicator.localName === 'audio') continue;
      addPanel(row, messageAnchor(row, indicator));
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
      active?.abort.abort();
      for (const panel of document.querySelectorAll(PANEL)) panel.remove();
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
    attributeFilter: ['data-id', 'data-icon', 'data-testid', 'aria-label']
  });
})();
