const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { fork } = require('child_process');
const {
  MODELS_DIR,
  LANGUAGES,
  loadWhisperConfig,
  saveWhisperConfig,
  getModelDir,
  listModelsWithStatus,
  deleteDownloadedModel,
} = require('./whisperConfig');
const { detectHardware, resolveWhisperDevice } = require('./hardware');
const {
  getDiarizationModelStatus,
  downloadDiarizationModels,
  deleteDiarizationModels,
} = require('./diarizer');
const {
  resolveRecordingPath,
  getTargetRecordingPath,
} = require('./recordingPaths');

const DTYPE_SUFFIX = {
  fp32: '',
  fp16: '_fp16',
  q8: '_quantized',
  q4: '_q4',
};

const METADATA_FILES = [
  'config.json',
  'generation_config.json',
  'preprocessor_config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'vocab.json',
  'merges.txt',
  'normalizer.json',
  'added_tokens.json',
  'special_tokens_map.json',
];

const WORKER_IDLE_UNLOAD_MS = 45 * 1000;

function formatSrtTimestamp(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const hrs = String(Math.floor(safe / 3600)).padStart(2, '0');
  const mins = String(Math.floor((safe % 3600) / 60)).padStart(2, '0');
  const secs = String(Math.floor(safe % 60)).padStart(2, '0');
  const ms = String(Math.round((safe % 1) * 1000)).padStart(3, '0');
  return `${hrs}:${mins}:${secs},${ms}`;
}

function getTranscriptJsonPath(recordingsDir, wavFilename, { forWrite = false } = {}) {
  const safeWav = path.basename(String(wavFilename || ''));
  const base = safeWav.replace(/\.wav$/i, '');
  const jsonName = `${base}.transcript.json`;
  if (forWrite) {
    const existingWav = resolveRecordingPath(recordingsDir, safeWav);
    if (existingWav) return path.join(existingWav.dir, jsonName);
    return getTargetRecordingPath(recordingsDir, jsonName);
  }
  const existing = resolveRecordingPath(recordingsDir, jsonName);
  if (existing) return existing.fullPath;
  return getTargetRecordingPath(recordingsDir, jsonName);
}

function getTranscriptTxtPath(recordingsDir, wavFilename, { forWrite = false } = {}) {
  const safeWav = path.basename(String(wavFilename || ''));
  const base = safeWav.replace(/\.wav$/i, '');
  const txtName = `${base}.transcript.txt`;
  if (forWrite) {
    const existingWav = resolveRecordingPath(recordingsDir, safeWav);
    if (existingWav) return path.join(existingWav.dir, txtName);
    return getTargetRecordingPath(recordingsDir, txtName);
  }
  const existing = resolveRecordingPath(recordingsDir, txtName);
  if (existing) return existing.fullPath;
  return getTargetRecordingPath(recordingsDir, txtName);
}

function isModelDtypeDownloaded(modelId, dtype = 'q8') {
  const modelDir = getModelDir(modelId);
  const suffix = DTYPE_SUFFIX[dtype] !== undefined ? DTYPE_SUFFIX[dtype] : '_quantized';
  const required = [
    path.join(modelDir, 'config.json'),
    path.join(modelDir, 'tokenizer.json'),
    path.join(modelDir, 'onnx', `encoder_model${suffix}.onnx`),
    path.join(modelDir, 'onnx', `decoder_model_merged${suffix}.onnx`),
  ];
  return required.every((p) => fs.existsSync(p) && fs.statSync(p).size > 0);
}

/**
 * Resolve the exact set of Whisper files to stream from Hugging Face for a model + dtype.
 */
async function resolveModelFiles(modelId, dtype = 'q8') {
  const apiUrl = `https://huggingface.co/api/models/${modelId}?blobs=true`;
  const res = await fetch(apiUrl);
  if (!res.ok) {
    throw new Error(`Could not fetch model manifest for ${modelId} (HTTP ${res.status})`);
  }
  const data = await res.json();
  const siblings = Array.isArray(data.siblings) ? data.siblings : [];
  const byName = new Map(siblings.map((s) => [s.rfilename, s]));

  const suffix = DTYPE_SUFFIX[dtype] !== undefined ? DTYPE_SUFFIX[dtype] : '_quantized';
  const wantedNames = [
    ...METADATA_FILES,
    `onnx/encoder_model${suffix}.onnx`,
    `onnx/encoder_model${suffix}.onnx_data`,
    `onnx/decoder_model_merged${suffix}.onnx`,
    `onnx/decoder_model_merged${suffix}.onnx_data`,
  ];

  const files = [];
  for (const name of wantedNames) {
    const info = byName.get(name);
    if (info) {
      files.push({
        rfilename: name,
        size: Number(info.size || info.lfs?.size || 0),
      });
    }
  }

  const hasEncoder = files.some((f) => f.rfilename.startsWith('onnx/encoder_model'));
  const hasDecoder = files.some((f) => f.rfilename.startsWith('onnx/decoder_model_merged'));
  if (!hasEncoder || !hasDecoder) {
    throw new Error(`Model ${modelId} does not contain ONNX weights for precision "${dtype}". Try q8 or fp32.`);
  }

  return files;
}

/**
 * Stream a single file directly from Hugging Face to disk with minimal RAM usage.
 */
async function streamFileToDisk(url, destPath, { expectedSize = 0, onChunk } = {}) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });

  // Skip download if file already exists with exact expected size
  if (expectedSize > 0 && fs.existsSync(destPath)) {
    const stat = fs.statSync(destPath);
    if (stat.size === expectedSize) {
      if (onChunk) onChunk(stat.size, stat.size, true);
      return stat.size;
    }
  }

  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`Failed downloading ${url} (HTTP ${res.status})`);
  }

  const totalBytes = Number(res.headers.get('content-length')) || expectedSize || 0;
  const tmpPath = `${destPath}.part`;

  const nodeReadable = Readable.fromWeb(res.body);
  const writeStream = fs.createWriteStream(tmpPath);

  let downloadedBytes = 0;

  await new Promise((resolve, reject) => {
    const cleanupAndReject = (err) => {
      writeStream.destroy();
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch (_e) {
        // ignore cleanup error
      }
      reject(err);
    };

    nodeReadable.on('data', (chunk) => {
      downloadedBytes += chunk.length;
      if (onChunk) onChunk(downloadedBytes, totalBytes, false);
    });

    nodeReadable.on('error', cleanupAndReject);
    writeStream.on('error', cleanupAndReject);
    writeStream.on('finish', resolve);

    nodeReadable.pipe(writeStream);
  });

  fs.renameSync(tmpPath, destPath);
  if (onChunk) onChunk(downloadedBytes, totalBytes || downloadedBytes, true);
  return downloadedBytes;
}

class WhisperService extends EventEmitter {
  constructor({ recordingsDir }) {
    super();
    this.recordingsDir = recordingsDir;
    this.config = loadWhisperConfig();

    this.worker = null;
    this.idleUnloadTimer = null;
    this.msgCounter = 0;
    this.pendingRpc = new Map();

    this.downloadState = {
      active: false,
      modelId: null,
      file: null,
      progress: 0,
      overallPct: 0,
      status: 'idle', // 'idle' | 'downloading' | 'ready' | 'error'
      error: null,
    };

    this.diarizationDownloadState = {
      active: false,
      file: null,
      progress: 0,
      overallPct: 0,
      status: 'idle',
      error: null,
    };

    this.hardware = null;
    detectHardware()
      .then((hw) => {
        this.hardware = hw;
        this.emit('hardware', hw);
      })
      .catch(() => {});

    this.queue = []; // Array<{ filename, filePath, reason, queuedAt }>
    this.activeJob = null;
    this.recentCompleted = [];
    this.processingQueue = false;
  }

  _clearIdleUnloadTimer() {
    if (this.idleUnloadTimer) {
      clearTimeout(this.idleUnloadTimer);
      this.idleUnloadTimer = null;
    }
  }

  _killWorker() {
    this._clearIdleUnloadTimer();
    if (this.worker) {
      try {
        this.worker.kill();
      } catch (_e) {
        // ignore
      }
      this.worker = null;
    }
  }

  _scheduleIdleUnload() {
    this._clearIdleUnloadTimer();
    if (!this.worker || this.activeJob || this.queue.length > 0) return;

    // Terminate idle child process after inactivity so ONNX Runtime frees all native RAM
    this.idleUnloadTimer = setTimeout(() => {
      if (!this.activeJob && this.queue.length === 0 && this.worker) {
        this._killWorker();
      }
    }, WORKER_IDLE_UNLOAD_MS);
  }

  _ensureWorker() {
    this._clearIdleUnloadTimer();
    if (this.worker && this.worker.connected) return this.worker;

    fs.mkdirSync(MODELS_DIR, { recursive: true });
    // Run Whisper in a separate OS process (fork) so native ONNX/DirectML crashes
    // can NEVER bring down the main Express server or active recordings.
    const child = fork(path.join(__dirname, 'whisperWorker.js'), [], {
      env: { ...process.env, WHISPER_MODELS_DIR: MODELS_DIR },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });

    child.on('message', (msg) => {
      if (msg && msg.id && this.pendingRpc.has(msg.id)) {
        const { resolve, reject } = this.pendingRpc.get(msg.id);
        this.pendingRpc.delete(msg.id);
        if (msg.ok) {
          resolve(msg.result);
        } else {
          reject(new Error(msg.error || 'Whisper worker error'));
        }
      }
    });

    child.on('error', (err) => {
      for (const { reject } of this.pendingRpc.values()) {
        reject(err);
      }
      this.pendingRpc.clear();
      if (this.worker === child) this.worker = null;
    });

    child.on('exit', (code, signal) => {
      const exitErr = new Error(
        `Whisper worker crashed (code=${code ?? 'null'}, signal=${signal ?? 'null'})`
      );
      exitErr.nativeCrash = true;
      exitErr.exitCode = code;
      for (const { reject } of this.pendingRpc.values()) {
        reject(exitErr);
      }
      this.pendingRpc.clear();
      if (this.worker === child) this.worker = null;
    });

    this.worker = child;
    return this.worker;
  }

  _callWorker(type, payload) {
    const worker = this._ensureWorker();
    const id = ++this.msgCounter;
    return new Promise((resolve, reject) => {
      this.pendingRpc.set(id, { resolve, reject });
      worker.send({ id, type, payload });
    });
  }

  getState() {
    return {
      config: { ...this.config },
      models: listModelsWithStatus(),
      languages: LANGUAGES,
      hardware: this.hardware,
      download: { ...this.downloadState },
      diarization: {
        status: getDiarizationModelStatus(),
        download: { ...this.diarizationDownloadState },
      },
      queue: {
        activeJob: this.activeJob,
        pending: this.queue.map((j) => ({
          filename: j.filename,
          reason: j.reason,
          queuedAt: j.queuedAt,
        })),
        recentCompleted: this.recentCompleted.slice(0, 20),
      },
    };
  }

  updateConfig(partial) {
    this.config = saveWhisperConfig(partial);
    this.emit('config', { ...this.config });
    return { ...this.config };
  }

  /**
   * Stream-download Whisper model files directly to disk without buffering in RAM
   * or loading ONNX Runtime into memory.
   */
  async downloadModel(modelId, options = {}) {
    if (this.downloadState.active) {
      throw new Error(`Already downloading ${this.downloadState.modelId}. Please wait.`);
    }

    const models = listModelsWithStatus();
    if (!models.some((m) => m.id === modelId)) {
      throw new Error(`Unknown Whisper model: ${modelId}`);
    }

    const dtype = options.dtype || this.config.dtype || 'q8';

    this.downloadState = {
      active: true,
      modelId,
      file: 'Fetching file manifest…',
      progress: 0,
      overallPct: 0,
      status: 'downloading',
      error: null,
    };
    this.emit('download', { ...this.downloadState });

    try {
      const files = await resolveModelFiles(modelId, dtype);
      const modelDir = getModelDir(modelId);
      const grandTotal = files.reduce((acc, f) => acc + (f.size || 0), 0);

      let completedBytesBeforeCurrent = 0;
      let lastEmitAt = 0;

      for (const fileInfo of files) {
        const destPath = path.join(modelDir, ...fileInfo.rfilename.split('/'));
        const fileUrl = `https://huggingface.co/${modelId}/resolve/main/${fileInfo.rfilename}`;

        const emitProgress = (loaded, total, force) => {
          const now = Date.now();
          if (!force && now - lastEmitAt < 150) return;
          lastEmitAt = now;

          const filePct = total > 0 ? Math.min(100, Number(((loaded / total) * 100).toFixed(1))) : 0;
          const overallLoaded = completedBytesBeforeCurrent + loaded;
          const overallPct =
            grandTotal > 0
              ? Math.min(100, Math.round((overallLoaded / grandTotal) * 100))
              : Math.round(filePct);

          this.downloadState = {
            active: true,
            modelId,
            file: fileInfo.rfilename,
            progress: filePct,
            loaded,
            total,
            overallPct,
            status: 'downloading',
            error: null,
          };
          this.emit('download', { ...this.downloadState });
        };

        emitProgress(0, fileInfo.size, true);
        const written = await streamFileToDisk(fileUrl, destPath, {
          expectedSize: fileInfo.size,
          onChunk: emitProgress,
        });
        completedBytesBeforeCurrent += fileInfo.size || written;
      }

      this.downloadState = {
        active: false,
        modelId,
        file: null,
        progress: 100,
        overallPct: 100,
        status: 'ready',
        error: null,
      };
      this.emit('download', { ...this.downloadState });
      this.emit('models', listModelsWithStatus());

      return {
        ok: true,
        modelId,
        models: listModelsWithStatus(),
      };
    } catch (err) {
      this.downloadState = {
        active: false,
        modelId,
        file: null,
        progress: 0,
        overallPct: 0,
        status: 'error',
        error: err.message,
      };
      this.emit('download', { ...this.downloadState });
      throw err;
    }
  }

  async deleteModel(modelId) {
    if (this.downloadState.active && this.downloadState.modelId === modelId) {
      throw new Error('Cannot delete a model while it is downloading.');
    }
    if (this.activeJob && this.config.modelId === modelId) {
      throw new Error('Cannot delete the model currently transcribing audio.');
    }
    if (this.worker) {
      this._killWorker();
    }
    const models = deleteDownloadedModel(modelId);
    this.emit('models', models);
    return models;
  }

  async downloadDiarization() {
    if (this.diarizationDownloadState.active) {
      throw new Error('Diarization models are already downloading.');
    }

    this.diarizationDownloadState = {
      active: true,
      file: 'Preparing…',
      progress: 0,
      overallPct: 0,
      status: 'downloading',
      error: null,
    };
    this.emit('diarization', this.getState().diarization);

    try {
      await downloadDiarizationModels({
        onProgress: (p) => {
          this.diarizationDownloadState = {
            active: true,
            file: p.file,
            progress: p.progress,
            overallPct: p.overallPct,
            status: 'downloading',
            error: null,
          };
          this.emit('diarization', this.getState().diarization);
        },
      });

      this.diarizationDownloadState = {
        active: false,
        file: null,
        progress: 100,
        overallPct: 100,
        status: 'ready',
        error: null,
      };
      const diarState = this.getState().diarization;
      this.emit('diarization', diarState);
      return diarState;
    } catch (err) {
      this.diarizationDownloadState = {
        active: false,
        file: null,
        progress: 0,
        overallPct: 0,
        status: 'error',
        error: err.message,
      };
      this.emit('diarization', this.getState().diarization);
      throw err;
    }
  }

  deleteDiarization() {
    if (this.diarizationDownloadState.active) {
      throw new Error('Cannot delete diarization models while downloading.');
    }
    if (this.activeJob && this.config.diarizationEnabled) {
      throw new Error('Cannot delete diarization models while transcribing.');
    }
    if (this.worker) {
      this._killWorker();
    }
    deleteDiarizationModels();
    this.diarizationDownloadState = {
      active: false,
      file: null,
      progress: 0,
      overallPct: 0,
      status: 'idle',
      error: null,
    };
    const diarState = this.getState().diarization;
    this.emit('diarization', diarState);
    return diarState;
  }

  readTranscript(wavFilename) {
    const safeName = path.basename(wavFilename || '');
    const jsonPath = getTranscriptJsonPath(this.recordingsDir, safeName);
    if (!fs.existsSync(jsonPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    } catch (_err) {
      return null;
    }
  }

  hasTranscript(wavFilename) {
    const safeName = path.basename(wavFilename || '');
    return fs.existsSync(getTranscriptJsonPath(this.recordingsDir, safeName));
  }

  enqueueTranscription(wavFilename, { reason = 'manual', overrideConfig = null } = {}) {
    const safeName = path.basename(wavFilename || '');
    if (!safeName || !safeName.toLowerCase().endsWith('.wav')) {
      throw new Error('Only .wav recording files can be transcribed.');
    }

    const resolved = resolveRecordingPath(this.recordingsDir, safeName);
    if (!resolved) {
      throw new Error(`Recording file not found: ${safeName}`);
    }
    const filePath = resolved.fullPath;

    const alreadyQueued =
      (this.activeJob && this.activeJob.filename === safeName) ||
      this.queue.some((j) => j.filename === safeName);

    if (alreadyQueued) {
      return { queued: false, alreadyQueued: true, queue: this.getState().queue };
    }

    const job = {
      filename: safeName,
      filePath,
      reason,
      config: overrideConfig ? { ...this.config, ...overrideConfig } : { ...this.config },
      queuedAt: new Date().toISOString(),
    };

    this.queue.push(job);
    this.emit('queue', this.getState().queue);
    this._processNext();

    return {
      queued: true,
      job: { filename: safeName, reason, queuedAt: job.queuedAt },
      queue: this.getState().queue,
    };
  }

  async _processNext() {
    if (this.processingQueue || this.queue.length === 0) return;
    this.processingQueue = true;

    while (this.queue.length > 0) {
      const job = this.queue.shift();
      this.activeJob = {
        filename: job.filename,
        reason: job.reason,
        modelId: job.config.modelId,
        startedAt: new Date().toISOString(),
      };
      this.emit('queue', this.getState().queue);

      try {
        // Stream-download Whisper model to disk first only if not cached yet
        if (!isModelDtypeDownloaded(job.config.modelId, job.config.dtype) && !this.downloadState.active) {
          await this.downloadModel(job.config.modelId, { dtype: job.config.dtype });
        }

        // Stream-download speaker diarization models (~42 MB) if enabled & not cached yet
        if (job.config.diarizationEnabled && !getDiarizationModelStatus().downloaded && !this.diarizationDownloadState.active) {
          await this.downloadDiarization();
        }

        const resolvedDevice = await resolveWhisperDevice(job.config.device, {
          hardware: this.hardware,
        });
        const effectiveConfig = { ...job.config, device: resolvedDevice };

        let result;
        let usedDevice = resolvedDevice;
        try {
          result = await this._callWorker('transcribe', {
            filePath: job.filePath,
            filename: job.filename,
            config: effectiveConfig,
          });
        } catch (firstErr) {
          // If a GPU backend (dml/webgpu) fails or crashes natively,
          // automatically retry in a fresh isolated worker on CPU so transcription still succeeds.
          if (resolvedDevice !== 'cpu') {
            this.emit('deviceFallback', {
              filename: job.filename,
              modelId: job.config.modelId,
              fromDevice: resolvedDevice,
              toDevice: 'cpu',
              reason: firstErr.message,
            });
            usedDevice = 'cpu';
            result = await this._callWorker('transcribe', {
              filePath: job.filePath,
              filename: job.filename,
              config: { ...effectiveConfig, device: 'cpu' },
            });
          } else {
            throw firstErr;
          }
        }

        const transcriptData = {
          filename: job.filename,
          modelId: result.modelId,
          dtype: job.config.dtype,
          device: result.device || usedDevice,
          requestedDevice: job.config.device,
          language: job.config.language,
          task: job.config.task,
          diarizationEnabled: Boolean(job.config.diarizationEnabled),
          speakers: Array.isArray(result.speakers) ? result.speakers : [],
          diarizationSegments: Array.isArray(result.diarizationSegments)
            ? result.diarizationSegments
            : [],
          diarizationMs: result.diarizationMs || 0,
          diarizationError: result.diarizationError || null,
          text: result.text,
          chunks: result.chunks,
          audioDurationMs: result.audioDurationMs,
          processingMs: result.processingMs,
          reason: job.reason,
          createdAt: new Date().toISOString(),
        };

        const jsonPath = getTranscriptJsonPath(this.recordingsDir, job.filename, { forWrite: true });
        const txtPath = getTranscriptTxtPath(this.recordingsDir, job.filename, { forWrite: true });
        fs.writeFileSync(jsonPath, JSON.stringify(transcriptData, null, 2), 'utf8');

        const txtLines = [];
        if (transcriptData.chunks && transcriptData.chunks.length > 0) {
          for (const chunk of transcriptData.chunks) {
            const start = Array.isArray(chunk.timestamp) ? chunk.timestamp[0] : 0;
            const end = Array.isArray(chunk.timestamp) ? chunk.timestamp[1] : start;
            const spkTag = chunk.speaker ? `[${chunk.speaker}] ` : '';
            txtLines.push(
              `[${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}] ${spkTag}${chunk.text}`
            );
          }
        } else {
          txtLines.push(transcriptData.text);
        }
        fs.writeFileSync(txtPath, txtLines.join('\n') + '\n', 'utf8');

        this.recentCompleted.unshift({
          filename: job.filename,
          ok: true,
          modelId: result.modelId,
          processingMs: result.processingMs,
          preview: (result.text || '').slice(0, 140),
          completedAt: transcriptData.createdAt,
        });
        if (this.recentCompleted.length > 25) this.recentCompleted.pop();

        this.emit('transcript', transcriptData);
        this.emit('models', listModelsWithStatus());
      } catch (err) {
        this.recentCompleted.unshift({
          filename: job.filename,
          ok: false,
          error: err.message,
          completedAt: new Date().toISOString(),
        });
        if (this.recentCompleted.length > 25) this.recentCompleted.pop();

        this.emit('transcriptError', {
          filename: job.filename,
          error: err.message,
        });
      } finally {
        this.activeJob = null;
        this.emit('queue', this.getState().queue);
      }
    }

    this.processingQueue = false;
    this._scheduleIdleUnload();
  }

  async shutdown() {
    this._killWorker();
  }
}

module.exports = {
  WhisperService,
  getTranscriptJsonPath,
  getTranscriptTxtPath,
};
