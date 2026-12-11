const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { fork, spawn } = require('child_process');
const {
  MODELS_DIR,
  FASTER_WHISPER_DIR,
  LANGUAGES,
  loadWhisperConfig,
  saveWhisperConfig,
  getModelDir,
  getFasterWhisperModelDir,
  getModelInfo,
  listModelsWithStatus,
  deleteDownloadedModel,
} = require('./whisperConfig');
const { getCudaPythonPath, detectHardware, resolveWhisperDevice } = require('./hardware');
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

function isCudaModelDownloaded(modelId) {
  const info = getModelInfo(modelId);
  if (!info) return false;
  const dir = getFasterWhisperModelDir(info.ct2Alias);
  const binPath = path.join(dir, 'model.bin');
  const cfgPath = path.join(dir, 'config.json');
  return (
    fs.existsSync(binPath) &&
    fs.statSync(binPath).size > 1000000 &&
    fs.existsSync(cfgPath)
  );
}

const CT2_WANTED_FILES = [
  'config.json',
  'preprocessor_config.json',
  'tokenizer.json',
  'vocabulary.txt',
  'vocabulary.json',
  'model.bin',
];

async function resolveCudaModelFiles(modelId) {
  const info = getModelInfo(modelId);
  if (!info || !info.ct2Repo) {
    throw new Error(`No CTranslate2 CUDA repo configured for ${modelId}`);
  }
  const apiUrl = `https://huggingface.co/api/models/${info.ct2Repo}?blobs=true`;
  const res = await fetch(apiUrl);
  if (!res.ok) {
    throw new Error(`Could not fetch CUDA model manifest for ${info.ct2Repo} (HTTP ${res.status})`);
  }
  const data = await res.json();
  const byName = new Map((data.siblings || []).map((s) => [s.rfilename, s]));

  const files = [];
  for (const name of CT2_WANTED_FILES) {
    const s = byName.get(name);
    if (s) {
      files.push({
        rfilename: name,
        size: Number(s.size || s.lfs?.size || 0),
      });
    }
  }

  if (!files.some((f) => f.rfilename === 'model.bin')) {
    throw new Error(`CUDA model repo ${info.ct2Repo} is missing model.bin`);
  }

  return { info, files };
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
    this.cudaWorker = null;
    this.cudaStderrTail = [];
    this.cudaStdoutBuf = '';
    this.cudaPendingRpc = new Map();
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
    this.stopGeneration = 0;
  }

  getWorkerStatus() {
    const cudaAlive = Boolean(
      this.cudaWorker && !this.cudaWorker.killed && this.cudaWorker.exitCode === null
    );
    const onnxAlive = Boolean(
      this.worker && !this.worker.killed && this.worker.exitCode === null
    );
    return {
      loaded: cudaAlive || onnxAlive,
      cudaLoaded: cudaAlive,
      onnxLoaded: onnxAlive,
      cudaPid: cudaAlive ? this.cudaWorker.pid : null,
      onnxPid: onnxAlive ? this.worker.pid : null,
    };
  }

  _clearIdleUnloadTimer() {
    if (this.idleUnloadTimer) {
      clearTimeout(this.idleUnloadTimer);
      this.idleUnloadTimer = null;
    }
  }

  _killWorker({ force = false } = {}) {
    this._clearIdleUnloadTimer();
    const hadAny = Boolean(this.worker || this.cudaWorker);

    if (this.worker) {
      const proc = this.worker;
      this.worker = null;
      try {
        proc.kill(force ? 'SIGKILL' : undefined);
      } catch (_e) {
        try {
          proc.kill();
        } catch (_e2) {
          // ignore
        }
      }
    }

    if (this.cudaWorker) {
      const proc = this.cudaWorker;
      this.cudaWorker = null;
      try {
        proc.kill(force ? 'SIGKILL' : undefined);
      } catch (_e) {
        try {
          proc.kill();
        } catch (_e2) {
          // ignore
        }
      }
    }

    if (hadAny) {
      this.emit('worker', this.getWorkerStatus());
    }
  }

  /**
   * Immediately halt any active transcription, clear pending queue items,
   * and kill both CUDA and ONNX worker processes to release VRAM and system RAM.
   */
  stopAndUnload() {
    this.stopGeneration += 1;

    const cancelledActive = this.activeJob ? this.activeJob.filename : null;
    const cancelledPendingCount = this.queue.length;
    const beforeWorker = this.getWorkerStatus();

    this.queue = [];
    this.activeJob = null;

    const cancelErr = new Error('Transcription stopped by user.');
    cancelErr.userCancelled = true;

    for (const { reject } of this.cudaPendingRpc.values()) {
      reject(cancelErr);
    }
    this.cudaPendingRpc.clear();

    for (const { reject } of this.pendingRpc.values()) {
      reject(cancelErr);
    }
    this.pendingRpc.clear();

    this._killWorker({ force: true });

    if (typeof global.gc === 'function') {
      try {
        global.gc();
      } catch (_e) {
        // ignore
      }
    }

    const summary = {
      stopped: true,
      cancelledActive,
      cancelledPendingCount,
      unloadedCuda: beforeWorker.cudaLoaded,
      unloadedOnnx: beforeWorker.onnxLoaded,
      worker: this.getWorkerStatus(),
      queue: this.getState().queue,
    };

    this.emit('queue', summary.queue);
    this.emit('worker', summary.worker);
    this.emit('stopped', summary);

    return summary;
  }

  _scheduleIdleUnload() {
    this._clearIdleUnloadTimer();
    if ((!this.worker && !this.cudaWorker) || this.activeJob || this.queue.length > 0) return;

    // Terminate idle worker process(es) after inactivity so ONNX & CUDA VRAM/RAM are freed
    this.idleUnloadTimer = setTimeout(() => {
      if (!this.activeJob && this.queue.length === 0 && (this.worker || this.cudaWorker)) {
        this._killWorker();
      }
    }, WORKER_IDLE_UNLOAD_MS);
  }

  _ensureCudaWorker() {
    this._clearIdleUnloadTimer();
    if (this.cudaWorker && !this.cudaWorker.killed && this.cudaWorker.exitCode === null) {
      return this.cudaWorker;
    }

    const pyPath = getCudaPythonPath();
    if (!pyPath) {
      throw new Error('Native CUDA Python venv (.venv-cuda) is not installed.');
    }

    fs.mkdirSync(FASTER_WHISPER_DIR, { recursive: true });
    this.cudaStderrTail = [];
    this.cudaStdoutBuf = '';

    const child = spawn(pyPath, ['-B', '-u', path.join(__dirname, 'fasterWhisperWorker.py')], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
    });

    child.stdout.on('data', (chunk) => {
      this.cudaStdoutBuf += chunk.toString('utf8');
      let nlIdx;
      while ((nlIdx = this.cudaStdoutBuf.indexOf('\n')) !== -1) {
        const line = this.cudaStdoutBuf.slice(0, nlIdx).trim();
        this.cudaStdoutBuf = this.cudaStdoutBuf.slice(nlIdx + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch (_e) {
          continue;
        }
        if (msg.id && this.cudaPendingRpc.has(msg.id)) {
          const { resolve, reject } = this.cudaPendingRpc.get(msg.id);
          this.cudaPendingRpc.delete(msg.id);
          if (msg.ok) {
            resolve(msg.result);
          } else {
            reject(new Error(msg.error || 'CUDA faster-whisper worker error'));
          }
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (text) {
        this.cudaStderrTail.push(text);
        if (this.cudaStderrTail.length > 15) this.cudaStderrTail.shift();
      }
    });

    child.on('error', (err) => {
      for (const { reject } of this.cudaPendingRpc.values()) {
        reject(err);
      }
      this.cudaPendingRpc.clear();
      if (this.cudaWorker === child) {
        this.cudaWorker = null;
        this.emit('worker', this.getWorkerStatus());
      }
    });

    child.on('exit', (code, signal) => {
      const stderrMsg = this.cudaStderrTail.join(' | ');
      const exitErr = new Error(
        `CUDA faster-whisper worker exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})${stderrMsg ? `: ${stderrMsg}` : ''}`
      );
      for (const { reject } of this.cudaPendingRpc.values()) {
        reject(exitErr);
      }
      this.cudaPendingRpc.clear();
      if (this.cudaWorker === child) {
        this.cudaWorker = null;
        this.emit('worker', this.getWorkerStatus());
      }
    });

    this.cudaWorker = child;
    this.emit('worker', this.getWorkerStatus());
    return this.cudaWorker;
  }

  _callCudaWorker(type, payload) {
    const worker = this._ensureCudaWorker();
    const id = ++this.msgCounter;
    return new Promise((resolve, reject) => {
      this.cudaPendingRpc.set(id, { resolve, reject });
      try {
        worker.stdin.write(`${JSON.stringify({ id, type, payload })}\n`);
      } catch (err) {
        this.cudaPendingRpc.delete(id);
        reject(err);
      }
    });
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
      if (this.worker === child) {
        this.worker = null;
        this.emit('worker', this.getWorkerStatus());
      }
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
      if (this.worker === child) {
        this.worker = null;
        this.emit('worker', this.getWorkerStatus());
      }
    });

    this.worker = child;
    this.emit('worker', this.getWorkerStatus());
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
      worker: this.getWorkerStatus(),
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
    const requestedDevice = options.device || this.config.device || 'auto';
    const resolvedDevice = await resolveWhisperDevice(requestedDevice, {
      hardware: this.hardware,
    });
    const isCuda = resolvedDevice === 'cuda';

    this.downloadState = {
      active: true,
      modelId,
      backend: isCuda ? 'cuda' : 'onnx',
      file: isCuda ? 'Fetching CUDA CTranslate2 manifest…' : 'Fetching ONNX manifest…',
      progress: 0,
      overallPct: 0,
      status: 'downloading',
      error: null,
    };
    this.emit('download', { ...this.downloadState });

    try {
      let files;
      let targetDir;
      let repoForUrl;

      if (isCuda) {
        const resolved = await resolveCudaModelFiles(modelId);
        files = resolved.files;
        targetDir = getFasterWhisperModelDir(resolved.info.ct2Alias);
        repoForUrl = resolved.info.ct2Repo;
      } else {
        files = await resolveModelFiles(modelId, dtype);
        targetDir = getModelDir(modelId);
        repoForUrl = modelId;
      }

      const grandTotal = files.reduce((acc, f) => acc + (f.size || 0), 0);

      let completedBytesBeforeCurrent = 0;
      let lastEmitAt = 0;

      for (const fileInfo of files) {
        const destPath = path.join(targetDir, ...fileInfo.rfilename.split('/'));
        const fileUrl = `https://huggingface.co/${repoForUrl}/resolve/main/${fileInfo.rfilename}`;

        const emitProgress = (loaded, total, force) => {
          const now = Date.now();
          if (!force && now - lastEmitAt < 400) return;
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
            backend: isCuda ? 'cuda' : 'onnx',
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
    if (this.worker || this.cudaWorker) {
      this._killWorker({ force: true });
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
    if (this.worker || this.cudaWorker) {
      this._killWorker({ force: true });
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
    const loopGen = this.stopGeneration;

    const assertNotStopped = (gen) => {
      if (this.stopGeneration !== gen) {
        const err = new Error('Transcription stopped by user.');
        err.userCancelled = true;
        throw err;
      }
    };

    while (this.queue.length > 0) {
      const myGen = this.stopGeneration;
      const job = this.queue.shift();
      this.activeJob = {
        filename: job.filename,
        reason: job.reason,
        modelId: job.config.modelId,
        startedAt: new Date().toISOString(),
      };
      this.emit('queue', this.getState().queue);

      try {
        const resolvedDevice = await resolveWhisperDevice(job.config.device, {
          hardware: this.hardware,
        });
        assertNotStopped(myGen);

        const effectiveConfig = { ...job.config, device: resolvedDevice };
        const modelInfo = getModelInfo(job.config.modelId);

        // Stream-download speaker diarization models (~42 MB) if enabled & not cached yet
        if (job.config.diarizationEnabled && !getDiarizationModelStatus().downloaded && !this.diarizationDownloadState.active) {
          await this.downloadDiarization();
          assertNotStopped(myGen);
        }

        let result;
        let usedDevice = resolvedDevice;

        if (resolvedDevice === 'cuda') {
          try {
            // Stream-download CTranslate2 CUDA model to disk first if not cached
            if (!isCudaModelDownloaded(job.config.modelId) && !this.downloadState.active) {
              await this.downloadModel(job.config.modelId, { device: 'cuda' });
              assertNotStopped(myGen);
            }

            result = await this._callCudaWorker('transcribe', {
              filePath: job.filePath,
              filename: job.filename,
              config: {
                ...effectiveConfig,
                modelAlias: modelInfo ? modelInfo.ct2Alias : 'base.en',
                cudaComputeType: job.config.cudaComputeType || 'float16',
                batchSize: job.config.batchSize || 16,
                downloadRoot: FASTER_WHISPER_DIR,
              },
            });
            assertNotStopped(myGen);

            // Optional pure-Node sherpa-onnx speaker diarization aligned onto CUDA Whisper chunks
            if (job.config.diarizationEnabled) {
              try {
                const diarResult = await this._callWorker('diarize', {
                  filePath: job.filePath,
                  chunks: result.chunks,
                  config: effectiveConfig,
                });
                assertNotStopped(myGen);
                result.chunks = diarResult.chunks;
                result.speakers = diarResult.speakers;
                result.diarizationSegments = diarResult.diarizationSegments;
                result.diarizationMs = diarResult.diarizationMs;
              } catch (dErr) {
                if (dErr.userCancelled || this.stopGeneration !== myGen) throw dErr;
                result.diarizationError = dErr.message;
              }
            }
          } catch (cudaErr) {
            if (cudaErr.userCancelled || this.stopGeneration !== myGen) {
              throw cudaErr;
            }
            // Automatic fallback to ONNX CPU if CUDA fails
            this.emit('deviceFallback', {
              filename: job.filename,
              modelId: job.config.modelId,
              fromDevice: 'cuda',
              toDevice: 'cpu',
              reason: cudaErr.message,
            });
            usedDevice = 'cpu';
            if (!isModelDtypeDownloaded(job.config.modelId, job.config.dtype) && !this.downloadState.active) {
              await this.downloadModel(job.config.modelId, { dtype: job.config.dtype, device: 'cpu' });
              assertNotStopped(myGen);
            }
            result = await this._callWorker('transcribe', {
              filePath: job.filePath,
              filename: job.filename,
              config: { ...effectiveConfig, device: 'cpu' },
            });
            assertNotStopped(myGen);
          }
        } else {
          // ONNX backend (webgpu / cpu / dml)
          if (!isModelDtypeDownloaded(job.config.modelId, job.config.dtype) && !this.downloadState.active) {
            await this.downloadModel(job.config.modelId, { dtype: job.config.dtype, device: resolvedDevice });
            assertNotStopped(myGen);
          }

          try {
            result = await this._callWorker('transcribe', {
              filePath: job.filePath,
              filename: job.filename,
              config: effectiveConfig,
            });
            assertNotStopped(myGen);
          } catch (firstErr) {
            if (firstErr.userCancelled || this.stopGeneration !== myGen) {
              throw firstErr;
            }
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
              assertNotStopped(myGen);
            } else {
              throw firstErr;
            }
          }
        }

        assertNotStopped(myGen);

        const transcriptData = {
          filename: job.filename,
          modelId: result.modelId,
          dtype: usedDevice === 'cuda' ? (result.computeType || job.config.cudaComputeType || 'float16') : job.config.dtype,
          batchSize: usedDevice === 'cuda' ? (result.batchSize || job.config.batchSize || 16) : null,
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
        if (err && (err.userCancelled || this.stopGeneration !== myGen)) {
          break;
        }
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
        if (this.activeJob && this.activeJob.filename === job.filename) {
          this.activeJob = null;
        }
        this.emit('queue', this.getState().queue);
      }
    }

    this.processingQueue = false;
    if (this.queue.length > 0) {
      this._processNext();
    } else if (this.stopGeneration === loopGen) {
      this._scheduleIdleUnload();
    }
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
