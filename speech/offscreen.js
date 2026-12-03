const PortName = 'wa-speech';
const WhatsApp = 'https://web.whatsapp.com';
const SampleRate = 16000;
const MaxAudioBytes = 9 * 1024 * 1024;
const MaxSamples = 300 * SampleRate;
const MaxJobTime = 240000;

let worker;
let job;
let nextId = 0;

function validSender(sender) {
  if (sender?.id !== chrome.runtime.id || sender.frameId !== 0) return false;
  try {
    return new URL(sender.url).origin === WhatsApp && (!sender.origin || sender.origin === WhatsApp);
  } catch {
    return false;
  }
}

function stopWorker() {
  worker?.terminate();
  worker = undefined;
}

function finish(task, payload, resetWorker = false) {
  if (job !== task) return;
  job = undefined;
  clearTimeout(task.timer);
  if (resetWorker) stopWorker();
  if (payload) task.port.postMessage({ kind: 'result', ...payload });
}

function showProgress(task, text) {
  if (job !== task || task.lastProgress === text) return;
  task.lastProgress = text;
  task.port.postMessage({ kind: 'progress', text });
}

function startWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.addEventListener('message', ({ data }) => {
    const task = job;
    if (!task || data.id !== task.id) return;
    if (data.progress) {
      if (data.progress.stage === 'loading') {
        showProgress(task, '首次使用会下载约 77 MB 的离线语音模型…');
      } else if (data.progress.stage === 'download') {
        showProgress(task, `正在加载离线语音模型（${data.progress.percent}%）…`);
      } else {
        showProgress(task, '正在本地识别语音…');
      }
    } else if (data.result) {
      finish(task, { ok: true, ...data.result });
    } else {
      finish(task, { ok: false, error: data.error || '本地语音识别失败。' });
    }
  });
  worker.addEventListener('error', () => {
    if (job) finish(job, { ok: false, error: '本地语音模块无法启动，请重试。' }, true);
    else stopWorker();
  });
  return worker;
}

function base64Bytes(value, maxBytes) {
  if (typeof value !== 'string' || !value.length || value.length > 4 * Math.ceil(maxBytes / 3)) {
    throw new Error('语音数据为空或超出大小限制。');
  }
  const bytes = typeof Uint8Array.fromBase64 === 'function' ? Uint8Array.fromBase64(value) :
    Uint8Array.from(atob(value), char => char.charCodeAt(0));
  if (!bytes.length || bytes.length > maxBytes) throw new Error('语音数据超出大小限制。');
  return bytes;
}

function checkDuration(samples) {
  if (samples > MaxSamples) throw new Error('语音超过 5 分钟，请分段翻译。');
}

function mono(channels) {
  if (channels.length === 1) return channels[0];
  const result = new Float32Array(channels[0]?.length ?? 0);
  for (const channel of channels) {
    for (let index = 0; index < result.length; index++) result[index] += channel[index] / channels.length;
  }
  return result;
}

async function decodeAudio(bytes) {
  if (bytes[0] === 79 && bytes[1] === 103 && bytes[2] === 103 && bytes[3] === 83) {
    const { OggOpusDecoder } = await import('./runtime/opus.js');
    const decoder = new OggOpusDecoder();
    await decoder.ready;
    try {
      const { channelData, samplesDecoded, sampleRate } = await decoder.decodeFile(bytes);
      if (!channelData.length || !samplesDecoded) throw new Error('无法解码这条 WhatsApp 语音。');
      checkDuration(Math.ceil(samplesDecoded * SampleRate / sampleRate));
      const pcm = mono(channelData);
      const ratio = sampleRate / SampleRate;
      const output = new Float32Array(Math.floor(pcm.length / ratio));
      // The WhatsApp Opus decoder always emits 48 kHz. Average each group of three samples.
      for (let i = 0, offset = 0; i < output.length; i++, offset += ratio) {
        output[i] = (pcm[offset] + pcm[offset + 1] + pcm[offset + 2]) / 3;
      }
      return output;
    } finally {
      decoder.free();
    }
  }

  const context = new OfflineAudioContext(1, 1, SampleRate);
  const audio = await context.decodeAudioData(bytes.buffer);
  checkDuration(audio.length);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
  return mono(channels);
}

async function handleRequest(port, message) {
  if (message?.kind !== 'transcribe') return;
  if (job) {
    port.postMessage({ kind: 'result', ok: false, error: '另一条语音正在识别，请稍后再试。' });
    return;
  }

  const task = { id: ++nextId, port, timer: undefined, lastProgress: '' };
  job = task;
  task.timer = setTimeout(() => finish(task,
    { ok: false, error: '语音识别超时，请检查首次模型下载是否正常，或改用较短的语音。' }, true), MaxJobTime);

  try {
    showProgress(task, '正在读取语音…');
    let pcm;
    if (typeof message.pcmBase64 === 'string') {
      const data = base64Bytes(message.pcmBase64, MaxSamples * 4);
      if (data.byteLength % 4) throw new Error('语音采样格式无效。');
      pcm = new Float32Array(data.buffer);
    } else {
      pcm = await decodeAudio(base64Bytes(message.audioBase64, MaxAudioBytes));
    }
    if (job !== task) return;
    checkDuration(pcm.length);
    startWorker().postMessage({ id: task.id, pcm }, [pcm.buffer]);
  } catch (error) {
    finish(task, { ok: false, error: error?.message || '无法读取这条语音。' });
  }
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== PortName) return;
  if (!validSender(port.sender)) {
    port.disconnect();
    return;
  }
  port.onDisconnect.addListener(() => {
    if (job?.port === port) finish(job, null, true);
  });
  port.onMessage.addListener(message => void handleRequest(port, message));
});
