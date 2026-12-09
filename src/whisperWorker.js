const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

const MODELS_DIR = process.env.WHISPER_MODELS_DIR || null;

let transformersModulePromise = null;
let loadedPipeline = null;
let loadedKey = null;

async function getTransformers() {
  if (!transformersModulePromise) {
    transformersModulePromise = import('@huggingface/transformers').then((mod) => {
      if (MODELS_DIR) {
        mod.env.cacheDir = MODELS_DIR;
      }
      mod.env.allowLocalModels = true;
      mod.env.allowRemoteModels = true;
      return mod;
    });
  }
  return transformersModulePromise;
}

/**
 * Decode any WAV/audio file into 16 kHz mono Float32Array PCM using ffmpeg-static.
 */
function decodeAudioToFloat32Mono16k(filePath) {
  return new Promise((resolve, reject) => {
    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', filePath,
      '-ar', '16000',
      '-ac', '1',
      '-f', 'f32le',
      'pipe:1',
    ];

    const proc = spawn(ffmpegPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const chunks = [];
    const stderrChunks = [];

    proc.stdout.on('data', (chunk) => chunks.push(chunk));
    proc.stderr.on('data', (chunk) => stderrChunks.push(chunk));
    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (code !== 0) {
        const errText = Buffer.concat(stderrChunks).toString('utf8').trim();
        return reject(new Error(errText || `ffmpeg audio decode exited with code ${code}`));
      }
      const raw = Buffer.concat(chunks);
      const alignedByteLength = Math.floor(raw.length / 4) * 4;
      const arrayBuffer = new ArrayBuffer(alignedByteLength);
      new Uint8Array(arrayBuffer).set(raw.subarray(0, alignedByteLength));
      const float32 = new Float32Array(arrayBuffer);
      resolve(float32);
    });
  });
}

async function loadPipeline({ modelId, dtype = 'q8', device = 'cpu' }) {
  const key = `${modelId}|${dtype}|${device}`;
  if (loadedPipeline && loadedKey === key) {
    return loadedPipeline;
  }

  if (loadedPipeline && typeof loadedPipeline.dispose === 'function') {
    try {
      await loadedPipeline.dispose();
    } catch (_err) {
      // ignore dispose errors
    }
  }
  loadedPipeline = null;
  loadedKey = null;

  const { pipeline } = await getTransformers();

  const transcriber = await pipeline('automatic-speech-recognition', modelId, {
    dtype,
    device,
  });

  loadedPipeline = transcriber;
  loadedKey = key;
  return transcriber;
}

process.on('message', async (msg) => {
  const { id, type, payload } = msg || {};

  try {
    if (type === 'unload') {
      if (loadedPipeline && typeof loadedPipeline.dispose === 'function') {
        await loadedPipeline.dispose();
      }
      loadedPipeline = null;
      loadedKey = null;
      if (process.send) process.send({ id, ok: true, result: { unloaded: true } });
      return;
    }

    if (type === 'transcribe') {
      const { filePath, filename, config } = payload;
      const startTime = Date.now();

      const transcriber = await loadPipeline({
        modelId: config.modelId,
        dtype: config.dtype,
        device: config.device,
      });

      const audio = await decodeAudioToFloat32Mono16k(filePath);
      const audioDurationMs = Math.round((audio.length / 16000) * 1000);

      if (audio.length < 1600) {
        if (process.send) {
          process.send({
            id,
            ok: true,
            result: {
              filename,
              text: '',
              chunks: [],
              audioDurationMs,
              processingMs: Date.now() - startTime,
              modelId: config.modelId,
              device: config.device,
            },
          });
        }
        return;
      }

      const isEnglishOnly = config.modelId.endsWith('.en');
      const opts = {
        chunk_length_s: config.chunkLengthS || 30,
        stride_length_s: config.strideLengthS ?? 5,
        return_timestamps: Boolean(config.returnTimestamps),
      };

      if (!isEnglishOnly) {
        opts.task = config.task || 'transcribe';
        if (config.language && config.language !== 'auto') {
          opts.language = config.language;
        }
      }

      const output = await transcriber(audio, opts);
      const text = (output && typeof output.text === 'string' ? output.text : '').trim();
      const chunks = Array.isArray(output?.chunks)
        ? output.chunks.map((c) => ({
            timestamp: c.timestamp,
            text: (c.text || '').trim(),
          }))
        : [];

      if (process.send) {
        process.send({
          id,
          ok: true,
          result: {
            filename,
            text,
            chunks,
            audioDurationMs,
            processingMs: Date.now() - startTime,
            modelId: config.modelId,
            device: config.device,
          },
        });
      }
      return;
    }

    throw new Error(`Unknown worker message type: ${type}`);
  } catch (err) {
    if (process.send) {
      process.send({
        id,
        ok: false,
        error: err && err.message ? err.message : String(err),
      });
    }
  }
});
