const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const ffmpegPath = require('ffmpeg-static');
const { getDiarizationPaths, alignChunksWithSpeakers } = require('./diarizer');

const MODELS_DIR = process.env.WHISPER_MODELS_DIR || null;

let transformersModulePromise = null;
let loadedPipeline = null;
let loadedKey = null;

let loadedDiarizer = null;
let loadedDiarizerKey = null;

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

function getDiarizer({ numSpeakers = 0, threshold = 0.5 }) {
  const paths = getDiarizationPaths();
  if (!fs.existsSync(paths.segmentation) || !fs.existsSync(paths.embedding)) {
    throw new Error('Speaker diarization models are not downloaded yet.');
  }

  const numClusters = Number(numSpeakers) > 0 ? Math.round(Number(numSpeakers)) : -1;
  const clusterThreshold = Number.isFinite(Number(threshold)) ? Number(threshold) : 0.5;
  const key = `${paths.segmentation}|${paths.embedding}`;

  if (loadedDiarizer && loadedDiarizerKey === key) {
    loadedDiarizer.setConfig({
      clustering: {
        numClusters,
        threshold: clusterThreshold,
      },
    });
    return loadedDiarizer;
  }

  const sherpa = require('sherpa-onnx-node');
  const threads = Math.max(1, Math.min(4, Math.floor((os.cpus()?.length || 2) / 2)));

  loadedDiarizer = new sherpa.OfflineSpeakerDiarization({
    segmentation: {
      pyannote: {
        model: paths.segmentation,
      },
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
    embedding: {
      model: paths.embedding,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
    clustering: {
      numClusters,
      threshold: clusterThreshold,
    },
    minDurationOn: 0.3,
    minDurationOff: 0.5,
  });
  loadedDiarizerKey = key;
  return loadedDiarizer;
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
      loadedDiarizer = null;
      loadedDiarizerKey = null;
      if (process.send) process.send({ id, ok: true, result: { unloaded: true } });
      return;
    }

    if (type === 'diarize') {
      const { filePath, chunks, config } = payload;
      const diarStart = Date.now();
      const audio = await decodeAudioToFloat32Mono16k(filePath);
      const diarizer = getDiarizer({
        numSpeakers: config.diarizationNumSpeakers,
        threshold: config.diarizationThreshold,
      });
      const rawSegments = diarizer.process(audio);
      const aligned = alignChunksWithSpeakers(chunks || [], rawSegments);
      if (process.send) {
        process.send({
          id,
          ok: true,
          result: {
            chunks: aligned.chunks,
            speakers: aligned.speakers,
            diarizationSegments: aligned.diarizationSegments,
            diarizationMs: Date.now() - diarStart,
          },
        });
      }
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
              speakers: [],
              diarizationSegments: [],
              diarizationMs: 0,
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
      const needTimestamps = Boolean(config.returnTimestamps || config.diarizationEnabled);
      const opts = {
        chunk_length_s: config.chunkLengthS || 30,
        stride_length_s: config.strideLengthS ?? 5,
        return_timestamps: needTimestamps,
      };

      if (!isEnglishOnly) {
        opts.task = config.task || 'transcribe';
        if (config.language && config.language !== 'auto') {
          opts.language = config.language;
        }
      }

      const output = await transcriber(audio, opts);
      const text = (output && typeof output.text === 'string' ? output.text : '').trim();
      let chunks = Array.isArray(output?.chunks)
        ? output.chunks.map((c) => ({
            timestamp: c.timestamp,
            text: (c.text || '').trim(),
          }))
        : [];

      let speakers = [];
      let diarizationSegments = [];
      let diarizationMs = 0;
      let diarizationError = null;

      // Optional pure-ONNX speaker diarization (sherpa-onnx-node) on the same 16kHz Float32Array
      if (config.diarizationEnabled) {
        const diarStart = Date.now();
        try {
          const diarizer = getDiarizer({
            numSpeakers: config.diarizationNumSpeakers,
            threshold: config.diarizationThreshold,
          });
          const rawSegments = diarizer.process(audio);
          const aligned = alignChunksWithSpeakers(chunks, rawSegments);
          chunks = aligned.chunks;
          speakers = aligned.speakers;
          diarizationSegments = aligned.diarizationSegments;
          diarizationMs = Date.now() - diarStart;
        } catch (dErr) {
          diarizationError = dErr && dErr.message ? dErr.message : String(dErr);
        }
      }

      if (process.send) {
        process.send({
          id,
          ok: true,
          result: {
            filename,
            text,
            chunks,
            speakers,
            diarizationSegments,
            diarizationMs,
            diarizationError,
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
