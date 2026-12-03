(function () {
  'use strict';

  const PLAY = [
    '[data-testid="audio-play"]', '[data-testid="ptt-play"]',
    '[data-icon="audio-play"]', '[data-icon="ptt-play"]',
    'button[aria-label*="Play voice" i]', 'button[aria-label*="播放语音"]',
    'button[aria-label*="Reproducir mensaje de voz" i]', 'button[aria-label*="Reproduzir mensagem de voz" i]',
    'button[aria-label*="Lire le message vocal" i]'
  ].join(', ');
  const PAUSE = [
    '[data-testid="audio-pause"]', '[data-testid="ptt-pause"]',
    '[data-icon="audio-pause"]', '[data-icon="ptt-pause"]',
    'button[aria-label*="Pause voice" i]', 'button[aria-label*="暂停语音"]',
    'button[aria-label*="Pausar mensaje de voz" i]', 'button[aria-label*="Pausar mensagem de voz" i]',
    'button[aria-label*="Mettre en pause le message vocal" i]'
  ].join(', ');
  const MAX_AUDIO_BYTES = 9 * 1024 * 1024;
  let active;

  function button(row, selector) {
    const indicator = row.querySelector(selector);
    return indicator?.closest('button, [role="button"]') || indicator;
  }

  function source(media) {
    return [media?.src, media?.currentSrc, media?.querySelector('source')?.src]
      .find((url) => url?.startsWith(`blob:${location.origin}/`)) || '';
  }

  function messageNode(row) {
    return row.closest('[data-id]') || row.querySelector('[data-id]');
  }

  function attached(task) {
    return task.row.isConnected && task.row.dataset.wacVoiceRequest === task.id &&
      document.getElementById('main')?.contains(task.row) &&
      messageNode(task.row)?.getAttribute('data-id') === task.messageId;
  }

  async function readBlob(url, signal, stopPlayback) {
    const response = await fetch(url, { signal, credentials: 'omit' }).finally(stopPlayback);
    if (!response.ok) throw new Error('无法读取这条语音。');
    const mimeType = (response.headers.get('content-type') || '').split(';')[0];
    if (mimeType && !mimeType.startsWith('audio/') &&
        !['application/octet-stream', 'application/ogg', 'application/opus'].includes(mimeType)) {
      throw new Error('该消息没有提供支持的语音文件。');
    }
    if (Number(response.headers.get('content-length')) > MAX_AUDIO_BYTES) {
      throw new Error('这条语音超过 9 MB，暂时无法在扩展中处理。');
    }
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_AUDIO_BYTES) throw new Error('这条语音超过 9 MB，暂时无法在扩展中处理。');
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (!length) throw new Error('这条语音还没有载入。');
    const audio = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      audio.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { audio: audio.buffer, mimeType: mimeType.startsWith('audio/') ? mimeType : 'audio/ogg' };
  }

  function findVoiceSource(task) {
    const { row, controller } = task;
    const signal = controller.signal;
    return new Promise((resolve, reject) => {
      const players = new Set();
      const original = HTMLMediaElement.prototype.play;
      let started = false;
      let settled = false;

      function finish(error, url, media) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(interval);
        document.removeEventListener('play', observe, true);
        signal.removeEventListener('abort', cancel);
        if (HTMLMediaElement.prototype.play === wrapped) HTMLMediaElement.prototype.play = original;
        const stopPlayback = () => {
          if (!started || !attached(task)) return;
          const pauseButton = button(row, PAUSE);
          if (pauseButton) pauseButton.click();
          else if (media && row.contains(media) && !media.paused) media.pause();
        };
        if (error) {
          stopPlayback();
          reject(error);
        } else {
          resolve({ url, stopPlayback });
        }
      }

      function cancel() {
        finish(new Error('已取消语音翻译。'));
      }

      function observe(event) {
        if (event.target instanceof HTMLAudioElement) players.add(event.target);
      }

      function wrapped() {
        if (this instanceof HTMLAudioElement) players.add(this);
        return Reflect.apply(original, this, arguments);
      }

      function inspect() {
        if (settled) return;
        if (!attached(task) || signal.aborted) return cancel();
        for (const media of row.querySelectorAll('audio')) {
          const url = source(media);
          if (url) return finish(null, url, media);
        }
        const pause = button(row, PAUSE);
        if (pause) {
          if (!started) return;
          const chat = document.getElementById('main');
          const otherVoice = Array.from(chat.querySelectorAll(PAUSE)).some((control) => !row.contains(control));
          if (otherVoice) return;
          const detachedMatches = [...players].filter((media) => !media.isConnected && !media.paused && source(media));
          if (detachedMatches.length === 1) return finish(null, source(detachedMatches[0]), detachedMatches[0]);
          return;
        }
        if (!started) {
          const play = button(row, PLAY);
          if (!play) return;
          const chat = document.getElementById('main');
          if (Array.from(chat.querySelectorAll(PAUSE)).some((control) => !row.contains(control))) {
            return finish(new Error('请先暂停另一条语音，再翻译这条。'));
          }
          started = true;
          play.click();
        }
      }

      if (typeof original === 'function') HTMLMediaElement.prototype.play = wrapped;
      document.addEventListener('play', observe, true);
      signal.addEventListener('abort', cancel, { once: true });
      const timer = setTimeout(() => finish(new Error('没能读取这条语音，请先播放一下再重试。')), 12000);
      const interval = setInterval(inspect, 75);
      inspect();
    });
  }

  async function read(task) {
    try {
      const { url, stopPlayback } = await findVoiceSource(task);
      const data = await readBlob(url, task.controller.signal, stopPlayback);
      if (active === task && attached(task)) {
        window.postMessage({ type: 'wac:audio-result', id: task.id, ...data }, location.origin, [data.audio]);
      }
    } catch (error) {
      if (active === task && attached(task)) {
        window.postMessage({ type: 'wac:audio-result', id: task.id, error: error?.message || '无法读取这条语音。' }, location.origin);
      }
    } finally {
      if (active === task) active = null;
    }
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin ||
        typeof data?.id !== 'string' || !/^[a-f\d-]{36}$/i.test(data.id)) return;
    if (data.type === 'wac:audio-cancel' && active?.id === data.id) {
      active.controller.abort();
      return;
    }
    if (data.type !== 'wac:audio-read' || active?.id === data.id) return;
    const row = document.querySelector(`#main [data-wac-voice-request="${data.id}"]`);
    if (!row) return;
    active?.controller.abort();
    active = { id: data.id, row, messageId: messageNode(row)?.getAttribute('data-id'), controller: new AbortController() };
    read(active);
  });
})();
