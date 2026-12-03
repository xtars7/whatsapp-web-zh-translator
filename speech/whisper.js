import { env, pipeline, Tensor } from './runtime/asr.js';

// Whisper language-token detection is adapted from Roberto Reale's
// Voice-Message-Transcriber (MIT). See LICENSE-voice-message-transcriber.txt.
const Model = 'onnx-community/whisper-base';
const ModelRevision = '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c';
const ModelBytes = 77000000;
const SampleRate = 16000;

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = new URL('./runtime/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = globalThis.crossOriginIsolated ?
  Math.min(globalThis.navigator?.hardwareConcurrency || 2, 4) : 1;

let modelPromise;
const subscribers = new Set();

export async function prepare(onProgress = () => {}) {
  subscribers.add(onProgress);
  try {
    if (!modelPromise) {
      onProgress({ stage: 'loading' });
      const fileProgress = new Map();
      modelPromise = pipeline('automatic-speech-recognition', Model, {
        revision: ModelRevision,
        device: 'wasm',
        dtype: 'q8',
        progress_callback(event) {
          if (event.status !== 'progress' || !Number.isFinite(event.loaded)) return;
          fileProgress.set(event.file, event.loaded);
          const loadedBytes = [...fileProgress.values()].reduce((total, bytes) => total + bytes, 0);
          const percent = Math.min(99, Math.floor(loadedBytes * 100 / ModelBytes));
          for (const notify of subscribers) notify({ stage: 'download', percent });
        }
      }).catch(error => {
        modelPromise = undefined;
        throw error;
      });
    }
    return await modelPromise;
  } finally {
    subscribers.delete(onProgress);
  }
}

async function detectLanguage(transcriber, audio) {
  const { lang_to_id: languages, decoder_start_token_id: startToken } =
    transcriber.model.generation_config;
  if (!languages || !Number.isInteger(startToken)) return undefined;

  const { input_features: features } = await transcriber.processor(audio.slice(0, 30 * SampleRate));
  const decoderInput = new Tensor('int64', BigInt64Array.of(BigInt(startToken)), [1, 1]);
  let outputs;
  try {
    outputs = await transcriber.model.forward({ input_features: features, decoder_input_ids: decoderInput });
    const scores = outputs.logits.data;
    let bestScore = -Infinity;
    let bestToken;
    for (const [token, id] of Object.entries(languages)) {
      if (scores[id] > bestScore) {
        bestScore = scores[id];
        bestToken = token;
      }
    }
    return /^<\|([a-z]{2,3}(?:-[a-z]+)?)\|>$/.exec(bestToken ?? '')?.[1];
  } finally {
    features.dispose();
    decoderInput.dispose();
    for (const tensor of Object.values(outputs ?? {})) tensor?.dispose?.();
  }
}

export async function transcribe(pcmFloat32, onProgress = () => {}) {
  if (!(pcmFloat32 instanceof Float32Array) || pcmFloat32.length < SampleRate / 10) {
    throw new Error('这段语音太短，无法识别。');
  }
  if (!pcmFloat32.some(sample => Number.isFinite(sample) && Math.abs(sample) > 0.0005)) {
    throw new Error('这段语音没有检测到可识别的声音。');
  }

  const transcriber = await prepare(onProgress);
  onProgress({ stage: 'transcribing' });
  const detected = await detectLanguage(transcriber, pcmFloat32);
  const useChunks = pcmFloat32.length > 25 * SampleRate;
  const result = await transcriber(pcmFloat32, {
    language: detected ?? 'en',
    task: 'transcribe',
    ...(useChunks ? { chunk_length_s: 30, stride_length_s: 5, return_timestamps: true } : {}),
    num_beams: 1,
    temperature: 0,
    repetition_penalty: 1.1
  });
  const text = result.text?.trim();
  if (!text || /^(?:\[[^\]]+\]|\([^()]+\)|[♪♫\s.。…])+$/u.test(text)) {
    throw new Error('这段语音没有识别出可翻译的内容。');
  }
  return { text, detected };
}
