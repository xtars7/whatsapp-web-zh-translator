import { transcribe } from './whisper.js';

self.addEventListener('message', async ({ data }) => {
  const { id, pcm } = data;
  try {
    const result = await transcribe(pcm, progress => self.postMessage({ id, progress }));
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: error?.message || '本地语音识别失败。' });
  }
});
