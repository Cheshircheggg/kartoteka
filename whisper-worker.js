// Расшифровка аудио на устройстве (Whisper). Голос никуда не отправляется:
// из интернета один раз скачиваются только библиотека и модель, дальше всё офлайн.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

env.allowLocalModels = false;
let asr, loaded;

self.onmessage = async ({ data }) => {
  try {
    if (loaded !== data.model) {
      asr = await pipeline('automatic-speech-recognition', `onnx-community/whisper-${data.model}`, {
        dtype: 'q8', device: 'wasm',
        progress_callback: p => self.postMessage({ type: 'progress', ...p }),
      });
      loaded = data.model;
    }
    self.postMessage({ type: 'ready' });
    const out = await asr(data.audio, { language: 'russian', task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 });
    self.postMessage({ type: 'done', text: out.text.trim() });
  } catch (e) {
    self.postMessage({ type: 'error', message: String(e?.message || e) });
  }
};
