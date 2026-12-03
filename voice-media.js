(function () {
  'use strict';

  const voiceDom = globalThis.WaVoiceDom;
  if (!voiceDom) return;

  const REQUEST_ID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
  const MAX_AUDIO_BYTES = 9 * 1024 * 1024;
  const PLAYER_TIMEOUT = 12000;
  const READ_TIMEOUT = 14000;
  const RETRY_PLAY = '没能读取这条语音，请先下载或播放本条，暂停后点击重试。';
  let active;

  function source(media) {
    const url = media?.currentSrc || media?.src || media?.querySelector('source')?.src;
    return url?.startsWith(`blob:${location.origin}/`) ? url : '';
  }

  function sameRow(descriptor, row) {
    return descriptor?.row === row && row.contains(descriptor.bubble) && row.contains(descriptor.anchor);
  }

  function attached(task) {
    return task.row.isConnected && task.row.dataset.wacVoiceRequest === task.id &&
      document.getElementById('main') === task.main && task.main.contains(task.row) &&
      voiceDom.messageId(task.row) === task.messageId &&
      (Boolean(task.messageId) || task.row.contains(task.anchor) && task.row.contains(task.bubble));
  }

  function describeTask(task) {
    if (!attached(task)) return null;
    const descriptor = voiceDom.describe(task.row);
    if (!sameRow(descriptor, task.row)) return null;
    if (!task.messageId && (descriptor.anchor !== task.anchor || descriptor.bubble !== task.bubble)) return null;
    return descriptor;
  }

  function isPlaying(media) {
    return media instanceof HTMLAudioElement && !media.paused && !media.ended;
  }

  function anotherPlayback(task) {
    return Array.from(document.querySelectorAll('audio')).some(audio => !task.row.contains(audio) && isPlaying(audio)) ||
      Array.from(voiceDom.find(task.main)).some(note => note.row !== task.row && note.pause);
  }

  function watchPlayback(shouldTrack, players) {
    const prototype = HTMLMediaElement.prototype;
    const original = prototype.play;
    // WhatsApp may create a detached player after the selected row finishes loading.
    function wrapped(...args) {
      if (this instanceof HTMLAudioElement && this.paused && shouldTrack()) players.add(this);
      return Reflect.apply(original, this, args);
    }
    if (typeof original === 'function') {
      try { prototype.play = wrapped; } catch { /* Same-row media can still load. */ }
    }
    return () => {
      if (prototype.play === wrapped) prototype.play = original;
    };
  }

  async function readBlob(url, signal, stopPlayback) {
    const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' }).finally(stopPlayback);
    if (!response.ok || !response.body) throw new Error(RETRY_PLAY);
    const mimeType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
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
    const { row, signal } = task;
    return new Promise((resolve, reject) => {
      const players = new Set();
      let requestedLoad = false;
      let started = false;
      let settled = false;
      let pressing = false;
      let stopWatching = () => {};

      function finish(error, url, media) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(interval);
        signal.removeEventListener('abort', cancel);
        document.removeEventListener('pointerdown', otherInput, true);
        document.removeEventListener('keydown', otherInput, true);
        stopWatching();
        const stopPlayback = () => {
          if (!started) return;
          const note = describeTask(task);
          if (note?.pause && row.contains(note.pause)) note.pause.click();
          else if (note && isPlaying(media) && row.contains(media) && source(media) === url) media.pause();
          else if (isPlaying(media) && !media.isConnected && players.has(media) && source(media) === url) media.pause();
        };
        if (error) {
          stopPlayback();
          reject(error);
        } else {
          resolve({ url, stopPlayback });
        }
      }

      function cancel() {
        finish(new Error(signal.reason?.name === 'TimeoutError' ? RETRY_PLAY : '已取消语音翻译。'));
      }

      function otherInput(event) {
        if (event.isTrusted && !row.contains(event.target)) finish(new Error('语音读取已中断，请在目标语音旁重试。'));
      }

      function inspect() {
        if (settled) return;
        if (!attached(task) || signal.aborted) return cancel();
        const note = describeTask(task);
        if (!note) return;
        if (note.audio instanceof HTMLAudioElement && row.contains(note.audio)) {
          const url = source(note.audio);
          if (url) return finish(null, url, note.audio);
        }
        if (note.pause && row.contains(note.pause)) {
          if (!started) return;
          if (players.size > 1 || anotherPlayback(task)) return finish(new Error('检测到多条语音播放，请暂停后重试。'));
          if (players.size !== 1) return;
          const [media] = players;
          const url = source(media);
          if (!media.isConnected && isPlaying(media) && url) return finish(null, url, media);
          return;
        }
        if (started) return;
        const play = note.play && row.contains(note.play) ? note.play : null;
        const download = !requestedLoad && task.messageId && note.download && row.contains(note.download) ? note.download : null;
        if (!play && !download) return;
        if (anotherPlayback(task)) return finish(new Error('请先暂停另一条语音，再翻译这条。'));
        try {
          if (play) {
            started = true;
            stopWatching = watchPlayback(() => !settled && (pressing || Boolean(task.messageId) && attached(task)), players);
            document.addEventListener('pointerdown', otherInput, true);
            document.addEventListener('keydown', otherInput, true);
            pressing = true;
            try { play.click(); } finally { pressing = false; }
          } else {
            requestedLoad = true;
            download.click();
          }
          queueMicrotask(inspect);
        } catch {
          finish(new Error(RETRY_PLAY));
        }
      }

      const timer = setTimeout(() => finish(new Error(RETRY_PLAY)), PLAYER_TIMEOUT);
      const interval = setInterval(inspect, 75);
      signal.addEventListener('abort', cancel, { once: true });
      inspect();
    });
  }

  async function read(task) {
    try {
      const { url, stopPlayback } = await findVoiceSource(task);
      const data = await readBlob(url, task.signal, stopPlayback);
      if (active === task && describeTask(task)) {
        window.postMessage({ type: 'wac:audio-result', id: task.id, ...data }, location.origin, [data.audio]);
      }
    } catch (error) {
      if (active === task && attached(task)) {
        const detail = error?.name === 'TimeoutError' || error instanceof TypeError ? RETRY_PLAY : error?.message || RETRY_PLAY;
        window.postMessage({ type: 'wac:audio-result', id: task.id, error: detail }, location.origin);
      }
    } finally {
      if (active === task) active = null;
    }
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin ||
        typeof data?.id !== 'string' || !REQUEST_ID.test(data.id)) return;
    if (data.type === 'wac:audio-cancel' && active?.id === data.id) {
      active.controller.abort();
      return;
    }
    if (data.type !== 'wac:audio-read' || active?.id === data.id) return;
    const main = document.getElementById('main');
    const row = main?.querySelector(`[data-wac-voice-request="${data.id}"]`);
    if (!row) return;
    const descriptor = voiceDom.describe(row);
    if (!sameRow(descriptor, row)) {
      window.postMessage({ type: 'wac:audio-result', id: data.id, error: RETRY_PLAY }, location.origin);
      return;
    }
    active?.controller.abort();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(READ_TIMEOUT)]);
    active = { id: data.id, row, main, messageId: voiceDom.messageId(row), anchor: descriptor.anchor,
      bubble: descriptor.bubble, controller, signal };
    read(active);
  });
})();
