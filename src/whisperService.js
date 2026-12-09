const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const {
  MODELS_DIR,
  LANGUAGES,
  loadWhisperConfig,
  saveWhisperConfig,
  listModelsWithStatus,
  deleteDownloadedModel,
} = require('./whisperConfig');

function formatSrtTimestamp(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const hrs = String(Math.floor(safe / 3600)).padStart(2, '0');
  const mins = String(Math.floor((safe % 3600) / 60)).padStart(2, '0');
  const secs = String(Math.floor(safe % 60)).padStart(2, '0');
  const ms = String(Math.round((safe % 1) * 1000)).padStart(3, '0');
  return `${hrs}:${mins}:${secs},${ms}`;
}

function getTranscriptJsonPath(recordingsDir, wavFilename) {
  const base = wavFilename.replace(/\.wav$/i, '');
  return path.join(recordingsDir, `${base}.transcript.json`);
}

function getTranscriptTxtPath(recordingsDir, wavFilename) {
  const base = wavFilename.replace(/\.wav$/i, '');
  return path.join(recordingsDir, `${base}.transcript.txt`);
}

class WhisperService extends EventEmitter {
  constructor({ recordingsDir }) {
    super();
    this.recordingsDir = recordingsDir;
    this.config = loadWhisperConfig();

    this.worker = null;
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

    this.queue = []; // Array<{ filename, filePath, reason, queuedAt }>
    this.activeJob = null;
    this.recentCompleted = [];
    this.processingQueue = false;
  }

  _ensureWorker() {
    if (this.worker) return this.worker;

    fs.mkdirSync(MODELS_DIR, { recursive: true });
    this.worker = new Worker(path.join(__dirname, 'whisperWorker.js'), {
      workerData: { modelsDir: MODELS_DIR },
    });

    this.worker.on('message', (msg) => {
      if (msg && msg.type === 'downloadProgress') {
        const p = msg.progress;
        this.downloadState = {
          active: true,
          modelId: p.modelId,
          file: p.file,
          progress: p.progress,
          overallPct: p.overallPct,
          status: 'downloading',
          error: null,
        };
        this.emit('download', { ...this.downloadState });
        return;
      }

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

    this.worker.on('error', (err) => {
      for (const { reject } of this.pendingRpc.values()) {
        reject(err);
      }
      this.pendingRpc.clear();
      this.worker = null;
    });

    this.worker.on('exit', () => {
      for (const { reject } of this.pendingRpc.values()) {
        reject(new Error('Whisper worker exited unexpectedly.'));
      }
      this.pendingRpc.clear();
      this.worker = null;
    });

    return this.worker;
  }

  _callWorker(type, payload) {
    const worker = this._ensureWorker();
    const id = ++this.msgCounter;
    return new Promise((resolve, reject) => {
      this.pendingRpc.set(id, { resolve, reject });
      worker.postMessage({ id, type, payload });
    });
  }

  getState() {
    return {
      config: { ...this.config },
      models: listModelsWithStatus(),
      languages: LANGUAGES,
      download: { ...this.downloadState },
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

  async downloadModel(modelId, options = {}) {
    if (this.downloadState.active) {
      throw new Error(`Already downloading ${this.downloadState.modelId}. Please wait.`);
    }

    const models = listModelsWithStatus();
    if (!models.some((m) => m.id === modelId)) {
      throw new Error(`Unknown Whisper model: ${modelId}`);
    }

    const dtype = options.dtype || this.config.dtype || 'q8';
    const device = options.device || this.config.device || 'cpu';

    this.downloadState = {
      active: true,
      modelId,
      file: 'Initializing…',
      progress: 0,
      overallPct: 0,
      status: 'downloading',
      error: null,
    };
    this.emit('download', { ...this.downloadState });

    try {
      await this._callWorker('download', { modelId, dtype, device });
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
      await this._callWorker('unload', {}).catch(() => {});
    }
    const models = deleteDownloadedModel(modelId);
    this.emit('models', models);
    return models;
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

    const filePath = path.join(this.recordingsDir, safeName);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Recording file not found: ${safeName}`);
    }

    // Avoid duplicate queueing of the same file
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

    return { queued: true, job: { filename: safeName, reason, queuedAt: job.queuedAt }, queue: this.getState().queue };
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
        const result = await this._callWorker('transcribe', {
          filePath: job.filePath,
          filename: job.filename,
          config: job.config,
        });

        const transcriptData = {
          filename: job.filename,
          modelId: result.modelId,
          dtype: job.config.dtype,
          device: job.config.device,
          language: job.config.language,
          task: job.config.task,
          text: result.text,
          chunks: result.chunks,
          audioDurationMs: result.audioDurationMs,
          processingMs: result.processingMs,
          reason: job.reason,
          createdAt: new Date().toISOString(),
        };

        // Save structured JSON transcript and plain-text timestamped transcript
        const jsonPath = getTranscriptJsonPath(this.recordingsDir, job.filename);
        const txtPath = getTranscriptTxtPath(this.recordingsDir, job.filename);
        fs.writeFileSync(jsonPath, JSON.stringify(transcriptData, null, 2), 'utf8');

        const txtLines = [];
        if (transcriptData.chunks && transcriptData.chunks.length > 0) {
          for (const chunk of transcriptData.chunks) {
            const start = Array.isArray(chunk.timestamp) ? chunk.timestamp[0] : 0;
            const end = Array.isArray(chunk.timestamp) ? chunk.timestamp[1] : start;
            txtLines.push(`[${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}] ${chunk.text}`);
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
  }

  async shutdown() {
    if (this.worker) {
      await this.worker.terminate().catch(() => {});
      this.worker = null;
    }
  }
}

module.exports = {
  WhisperService,
  getTranscriptJsonPath,
  getTranscriptTxtPath,
};
