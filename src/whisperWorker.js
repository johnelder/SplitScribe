const { parentPort, workerData } = require('worker_threads');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

let transformersModulePromise = null;
let loadedPipeline = null;
let loadedKey = null;

async function getTransformers() {
  if (!transformersModulePromise) {
    transformersModulePromise = import('@huggingface/transformers').then((mod) => {
      if (workerData && workerData.modelsDir) {
        mod.env.cacheDir = workerData.modelsDir;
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

async function loadPipeline({ modelId, dtype = 'q8', device = 'cpu', jobId, onProgress }) {
  const key = `${modelId}|${dtype}|${device}`;
  if (loadedPipeline && loadedKey === key) {
    return loadedPipeline;
  }

  // Dispose previous pipeline to free memory before loading a new model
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
  const fileProgress = new Map();

  const transcriber = await pipeline('automatic-speech-recognition', modelId, {
    dtype,
    device,
    progress_callback: (info) => {
      if (!info) return;
      const file = info.file || info.name || 'model';
      if (info.status === 'progress' || info.status === 'done' || info.status === 'initiate') {
        const pct =
          info.status === 'done'
            ? 100
            : typeof info.progress === 'number'
              ? info.progress
              : 0;
        fileProgress.set(file, {
          loaded: info.loaded || 0,
          total: info.total || 0,
          progress: pct,
          status: info.status,
        });

        // Compute aggregate progress across tracked files
        let sumLoaded = 0;
        let sumTotal = 0;
        let pctSum = 0;
        for (const entry of fileProgress.values()) {
          if (entry.total > 0) {
            sumLoaded += entry.loaded;
            sumTotal += entry.total;
          }
          pctSum += entry.progress;
        }
        const overallPct =
          sumTotal > 0
            ? Math.min(100, Math.round((sumLoaded / sumTotal) * 100))
            : Math.min(100, Math.round(pctSum / Math.max(1, fileProgress.size)));

        if (onProgress) {
          onProgress({
            jobId,
            modelId,
            status: info.status,
            file,
            progress: Number(pct.toFixed(1)),
            loaded: info.loaded || 0,
            total: info.total || 0,
            overallPct,
          });
        }
      }
    },
  });

  loadedPipeline = transcriber;
  loadedKey = key;
  return transcriber;
}

parentPort.on('message', async (msg) => {
  const { id, type, payload } = msg || {};

  try {
    if (type === 'unload') {
      if (loadedPipeline && typeof loadedPipeline.dispose === 'function') {
        await loadedPipeline.dispose();
      }
      loadedPipeline = null;
      loadedKey = null;
      parentPort.postMessage({ id, ok: true, result: { unloaded: true } });
      return;
    }

    if (type === 'download') {
      const { modelId, dtype, device } = payload;
      await loadPipeline({
        modelId,
        dtype,
        device,
        jobId: id,
        onProgress: (progress) => {
          parentPort.postMessage({ type: 'downloadProgress', progress });
        },
      });
      parentPort.postMessage({
        id,
        ok: true,
        result: { modelId, dtype, device, ready: true },
      });
      return;
    }

    if (type === 'transcribe') {
      const { filePath, filename, config } = payload;
      const startTime = Date.now();

      const transcriber = await loadPipeline({
        modelId: config.modelId,
        dtype: config.dtype,
        device: config.device,
        jobId: id,
        onProgress: (progress) => {
          parentPort.postMessage({ type: 'downloadProgress', progress });
        },
      });

      const audio = await decodeAudioToFloat32Mono16k(filePath);
      const audioDurationMs = Math.round((audio.length / 16000) * 1000);

      if (audio.length < 1600) {
        parentPort.postMessage({
          id,
          ok: true,
          result: {
            filename,
            text: '',
            chunks: [],
            audioDurationMs,
            processingMs: Date.now() - startTime,
            modelId: config.modelId,
          },
        });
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

      parentPort.postMessage({
        id,
        ok: true,
        result: {
          filename,
          text,
          chunks,
          audioDurationMs,
          processingMs: Date.now() - startTime,
          modelId: config.modelId,
        },
      });
      return;
    }

    throw new Error(`Unknown worker message type: ${type}`);
  } catch (err) {
    parentPort.postMessage({
      id,
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
});
