const fs = require('fs');
const path = require('path');

const CONFIG_DIR = path.join(__dirname, '..', 'config');
const CONFIG_FILE = path.join(CONFIG_DIR, 'whisper.config.json');
const MODELS_DIR = path.join(__dirname, '..', 'models', 'whisper');
const FASTER_WHISPER_DIR = path.join(__dirname, '..', 'models', 'faster-whisper');

const WHISPER_MODELS = [
  {
    id: 'onnx-community/whisper-tiny.en',
    ct2Alias: 'tiny.en',
    ct2Repo: 'Systran/faster-whisper-tiny.en',
    name: 'Tiny (English)',
    englishOnly: true,
    approxSize: '~75 MB',
    speed: 'Fastest',
    accuracy: 'Basic',
    description: 'Ultra-fast English transcription; ideal for quick tests or low-CPU machines.',
  },
  {
    id: 'onnx-community/whisper-tiny',
    ct2Alias: 'tiny',
    ct2Repo: 'Systran/faster-whisper-tiny',
    name: 'Tiny (Multilingual)',
    englishOnly: false,
    approxSize: '~75 MB',
    speed: 'Fastest',
    accuracy: 'Basic',
    description: 'Ultra-fast multilingual model supporting 99 languages.',
  },
  {
    id: 'onnx-community/whisper-base.en',
    ct2Alias: 'base.en',
    ct2Repo: 'Systran/faster-whisper-base.en',
    name: 'Base (English)',
    englishOnly: true,
    approxSize: '~145 MB',
    speed: 'Very Fast',
    accuracy: 'Good',
    recommended: true,
    description: 'Recommended default for English audio — strong accuracy with fast turnaround.',
  },
  {
    id: 'onnx-community/whisper-base',
    ct2Alias: 'base',
    ct2Repo: 'Systran/faster-whisper-base',
    name: 'Base (Multilingual)',
    englishOnly: false,
    approxSize: '~145 MB',
    speed: 'Very Fast',
    accuracy: 'Good',
    description: 'Balanced speed and accuracy across 99 languages.',
  },
  {
    id: 'onnx-community/whisper-small.en',
    ct2Alias: 'small.en',
    ct2Repo: 'Systran/faster-whisper-small.en',
    name: 'Small (English)',
    englishOnly: true,
    approxSize: '~480 MB',
    speed: 'Fast (CUDA)',
    accuracy: 'High',
    description: 'Noticeably higher English accuracy for meetings, lectures, and noisy rooms.',
  },
  {
    id: 'onnx-community/whisper-small',
    ct2Alias: 'small',
    ct2Repo: 'Systran/faster-whisper-small',
    name: 'Small (Multilingual)',
    englishOnly: false,
    approxSize: '~480 MB',
    speed: 'Fast (CUDA)',
    accuracy: 'High',
    description: 'High-accuracy multilingual transcription and translation.',
  },
  {
    id: 'Xenova/whisper-medium.en',
    ct2Alias: 'medium.en',
    ct2Repo: 'Systran/faster-whisper-medium.en',
    name: 'Medium (English)',
    englishOnly: true,
    approxSize: '~1.5 GB (fp16)',
    speed: 'Fast on RTX CUDA',
    accuracy: 'Very High',
    description: 'Studio-grade English accuracy — ~1–2s per 2-min file on RTX 3080 CUDA batched.',
  },
  {
    id: 'Xenova/whisper-medium',
    ct2Alias: 'medium',
    ct2Repo: 'Systran/faster-whisper-medium',
    name: 'Medium (Multilingual)',
    englishOnly: false,
    approxSize: '~1.5 GB (fp16)',
    speed: 'Fast on RTX CUDA',
    accuracy: 'Very High',
    description: 'Studio-grade multilingual transcription and translation.',
  },
  {
    id: 'onnx-community/whisper-large-v3-turbo',
    ct2Alias: 'large-v3-turbo',
    ct2Repo: 'mobiuslabsgmbh/faster-whisper-large-v3-turbo',
    name: 'Large v3 Turbo (Multilingual)',
    englishOnly: false,
    approxSize: '~1.6 GB (fp16)',
    speed: 'Fast on RTX CUDA',
    accuracy: 'Best',
    description: 'Latest Whisper v3 Turbo multilingual model with top-tier accuracy.',
  },
];

const LANGUAGES = [
  { code: 'auto', label: 'Auto-detect' },
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'it', label: 'Italian' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'nl', label: 'Dutch' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese' },
];

const VALID_DTYPES = ['q8', 'q4', 'fp32', 'fp16'];
const VALID_CUDA_COMPUTE_TYPES = ['float16', 'int8_float16', 'int8'];
const VALID_DEVICES = ['auto', 'cuda', 'webgpu', 'cpu', 'dml'];
const VALID_TASKS = ['transcribe', 'translate'];

function getDefaultWhisperConfig() {
  return {
    enabled: false,
    autoTranscribe: true,
    modelId: 'onnx-community/whisper-base.en',
    dtype: 'q8',
    cudaComputeType: 'float16',
    batchSize: 16,
    device: 'auto',
    language: 'auto',
    task: 'transcribe',
    returnTimestamps: true,
    chunkLengthS: 30,
    strideLengthS: 5,
    diarizationEnabled: false,
    diarizationNumSpeakers: 0, // 0 = auto-detect
    diarizationThreshold: 0.5,
    updatedAt: null,
  };
}

function normalizeWhisperConfig(input = {}, existing = null) {
  const base = existing || getDefaultWhisperConfig();
  const validModelIds = new Set(WHISPER_MODELS.map((m) => m.id));
  const legacyAliases = {
    'onnx-community/whisper-medium.en': 'Xenova/whisper-medium.en',
    'onnx-community/whisper-medium': 'Xenova/whisper-medium',
  };

  const rawModelId = typeof input.modelId === 'string' ? legacyAliases[input.modelId] || input.modelId : null;
  const modelId = rawModelId && validModelIds.has(rawModelId) ? rawModelId : base.modelId;

  const dtype = VALID_DTYPES.includes(input.dtype) ? input.dtype : base.dtype;
  const cudaComputeType = VALID_CUDA_COMPUTE_TYPES.includes(input.cudaComputeType)
    ? input.cudaComputeType
    : base.cudaComputeType;
  const parsedBatch = Number(input.batchSize);
  const batchSize =
    Number.isFinite(parsedBatch) && parsedBatch >= 1 && parsedBatch <= 32
      ? Math.round(parsedBatch)
      : base.batchSize;
  const device = VALID_DEVICES.includes(input.device) ? input.device : base.device;
  const task = VALID_TASKS.includes(input.task) ? input.task : base.task;
  const language =
    typeof input.language === 'string' && input.language.trim()
      ? input.language.trim()
      : base.language;

  const parsedChunk = Number(input.chunkLengthS);
  const chunkLengthS =
    Number.isFinite(parsedChunk) && parsedChunk >= 10 && parsedChunk <= 30
      ? Math.round(parsedChunk)
      : base.chunkLengthS;

  const parsedStride = Number(input.strideLengthS);
  const strideLengthS =
    Number.isFinite(parsedStride) && parsedStride >= 0 && parsedStride < chunkLengthS
      ? Math.round(parsedStride)
      : Math.min(base.strideLengthS, chunkLengthS - 1);

  const parsedNumSpk = Number(input.diarizationNumSpeakers);
  const diarizationNumSpeakers =
    Number.isFinite(parsedNumSpk) && parsedNumSpk >= 0 && parsedNumSpk <= 12
      ? Math.round(parsedNumSpk)
      : base.diarizationNumSpeakers;

  const parsedDiarThresh = Number(input.diarizationThreshold);
  const diarizationThreshold =
    Number.isFinite(parsedDiarThresh) && parsedDiarThresh >= 0.15 && parsedDiarThresh <= 0.95
      ? Number(parsedDiarThresh.toFixed(2))
      : base.diarizationThreshold;

  return {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : Boolean(base.enabled),
    autoTranscribe:
      input.autoTranscribe !== undefined
        ? Boolean(input.autoTranscribe)
        : Boolean(base.autoTranscribe),
    modelId,
    dtype,
    cudaComputeType,
    batchSize,
    device,
    language,
    task,
    returnTimestamps:
      input.returnTimestamps !== undefined
        ? Boolean(input.returnTimestamps)
        : Boolean(base.returnTimestamps),
    chunkLengthS,
    strideLengthS,
    diarizationEnabled:
      input.diarizationEnabled !== undefined
        ? Boolean(input.diarizationEnabled)
        : Boolean(base.diarizationEnabled),
    diarizationNumSpeakers,
    diarizationThreshold,
    updatedAt: new Date().toISOString(),
  };
}

function loadWhisperConfig() {
  const defaults = getDefaultWhisperConfig();
  if (!fs.existsSync(CONFIG_FILE)) {
    return defaults;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return normalizeWhisperConfig(parsed, defaults);
  } catch (_err) {
    return defaults;
  }
}

function saveWhisperConfig(partial) {
  const current = loadWhisperConfig();
  const next = normalizeWhisperConfig(partial, current);
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function getModelDir(modelId) {
  const parts = String(modelId || '').split('/').filter(Boolean);
  return path.join(MODELS_DIR, ...parts);
}

function getFasterWhisperModelDir(ct2Alias) {
  return path.join(FASTER_WHISPER_DIR, String(ct2Alias || ''));
}

function getModelInfo(modelId) {
  return WHISPER_MODELS.find((m) => m.id === modelId) || null;
}

function getDirStats(dirPath) {
  let bytes = 0;
  let onnxCount = 0;
  let fileCount = 0;

  if (!fs.existsSync(dirPath)) {
    return { bytes, onnxCount, fileCount };
  }

  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (_e) {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        fileCount += 1;
        if (entry.name.endsWith('.onnx')) {
          onnxCount += 1;
        }
        try {
          bytes += fs.statSync(full).size;
        } catch (_e) {
          // ignore transient file
        }
      }
    }
  }

  return { bytes, onnxCount, fileCount };
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const DTYPE_FILES_CHECK = {
  q8: ['encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx'],
  q4: ['encoder_model_q4.onnx', 'decoder_model_merged_q4.onnx'],
  fp32: ['encoder_model.onnx', 'decoder_model_merged.onnx'],
  fp16: ['encoder_model_fp16.onnx', 'decoder_model_merged_fp16.onnx'],
};

function getDownloadedDtypes(modelDir) {
  const onnxDir = path.join(modelDir, 'onnx');
  if (!fs.existsSync(onnxDir)) return [];
  const found = [];
  for (const [dtype, [enc, dec]] of Object.entries(DTYPE_FILES_CHECK)) {
    const encPath = path.join(onnxDir, enc);
    const decPath = path.join(onnxDir, dec);
    if (
      fs.existsSync(encPath) &&
      fs.existsSync(decPath) &&
      fs.statSync(encPath).size > 0 &&
      fs.statSync(decPath).size > 0
    ) {
      found.push(dtype);
    }
  }
  return found;
}

function listModelsWithStatus() {
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  fs.mkdirSync(FASTER_WHISPER_DIR, { recursive: true });
  return WHISPER_MODELS.map((m) => {
    const dir = getModelDir(m.id);
    const stats = getDirStats(dir);
    const downloadedDtypes = getDownloadedDtypes(dir);
    const downloaded = downloadedDtypes.length > 0 || stats.onnxCount >= 2;

    const ct2Dir = getFasterWhisperModelDir(m.ct2Alias);
    const ct2Bin = path.join(ct2Dir, 'model.bin');
    const cudaDownloaded = fs.existsSync(ct2Bin) && fs.statSync(ct2Bin).size > 1000000;
    const ct2Stats = cudaDownloaded ? getDirStats(ct2Dir) : { bytes: 0 };

    return {
      ...m,
      downloaded,
      downloadedDtypes,
      onnxCount: stats.onnxCount,
      fileCount: stats.fileCount,
      diskBytes: stats.bytes,
      diskSizeFormatted: downloaded ? formatBytes(stats.bytes) : 'Not downloaded',
      cudaDownloaded,
      cudaDiskBytes: ct2Stats.bytes,
      cudaDiskSizeFormatted: cudaDownloaded ? formatBytes(ct2Stats.bytes) : 'Not downloaded',
    };
  });
}

function deleteDownloadedModel(modelId) {
  const model = WHISPER_MODELS.find((m) => m.id === modelId);
  if (!model) {
    throw new Error(`Unknown Whisper model: ${modelId}`);
  }
  const dir = getModelDir(modelId);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const ct2Dir = getFasterWhisperModelDir(model.ct2Alias);
  if (fs.existsSync(ct2Dir)) {
    fs.rmSync(ct2Dir, { recursive: true, force: true });
  }
  return listModelsWithStatus();
}

module.exports = {
  MODELS_DIR,
  FASTER_WHISPER_DIR,
  WHISPER_MODELS,
  LANGUAGES,
  getDefaultWhisperConfig,
  normalizeWhisperConfig,
  loadWhisperConfig,
  saveWhisperConfig,
  getModelDir,
  getFasterWhisperModelDir,
  getModelInfo,
  listModelsWithStatus,
  deleteDownloadedModel,
};
