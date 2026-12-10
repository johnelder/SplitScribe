const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');

const DIARIZATION_DIR = path.join(__dirname, '..', 'models', 'diarization');

const DIARIZATION_FILES = [
  {
    key: 'segmentation',
    filename: 'pyannote-segmentation-3-0-int8.onnx',
    label: 'Pyannote 3.0 Segmentation (int8 ONNX)',
    url: 'https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/main/model.int8.onnx',
    expectedBytes: 1540506,
  },
  {
    key: 'embedding',
    filename: 'nemo_en_titanet_small.onnx',
    label: 'NeMo TitaNet Small Speaker Embeddings (ONNX)',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/nemo_en_titanet_small.onnx',
    expectedBytes: 40257283,
  },
];

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getDiarizationPaths() {
  return {
    dir: DIARIZATION_DIR,
    segmentation: path.join(DIARIZATION_DIR, DIARIZATION_FILES[0].filename),
    embedding: path.join(DIARIZATION_DIR, DIARIZATION_FILES[1].filename),
  };
}

function getDiarizationModelStatus() {
  fs.mkdirSync(DIARIZATION_DIR, { recursive: true });
  let totalBytes = 0;
  let allPresent = true;

  const files = DIARIZATION_FILES.map((f) => {
    const fullPath = path.join(DIARIZATION_DIR, f.filename);
    const exists = fs.existsSync(fullPath);
    const size = exists ? fs.statSync(fullPath).size : 0;
    const ready = exists && size > 100000;
    if (!ready) allPresent = false;
    totalBytes += size;
    return {
      key: f.key,
      filename: f.filename,
      label: f.label,
      ready,
      bytes: size,
      expectedBytes: f.expectedBytes,
    };
  });

  return {
    downloaded: allPresent,
    diskBytes: totalBytes,
    diskSizeFormatted: allPresent ? formatBytes(totalBytes) : 'Not downloaded (~42 MB)',
    approxSize: '~42 MB',
    files,
  };
}

function deleteDiarizationModels() {
  if (fs.existsSync(DIARIZATION_DIR)) {
    fs.rmSync(DIARIZATION_DIR, { recursive: true, force: true });
  }
  return getDiarizationModelStatus();
}

async function streamFileToDisk(url, destPath, { expectedSize = 0, onChunk } = {}) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });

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
        // ignore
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

async function downloadDiarizationModels({ onProgress } = {}) {
  const grandTotal = DIARIZATION_FILES.reduce((sum, f) => sum + f.expectedBytes, 0);
  let completedBefore = 0;
  let lastEmitAt = 0;

  for (const fileInfo of DIARIZATION_FILES) {
    const destPath = path.join(DIARIZATION_DIR, fileInfo.filename);
    const emit = (loaded, total, force) => {
      const now = Date.now();
      if (!force && now - lastEmitAt < 150) return;
      lastEmitAt = now;

      const filePct = total > 0 ? Math.min(100, Number(((loaded / total) * 100).toFixed(1))) : 0;
      const overallPct =
        grandTotal > 0
          ? Math.min(100, Math.round(((completedBefore + loaded) / grandTotal) * 100))
          : Math.round(filePct);

      if (onProgress) {
        onProgress({
          file: fileInfo.filename,
          label: fileInfo.label,
          progress: filePct,
          loaded,
          total,
          overallPct,
        });
      }
    };

    emit(0, fileInfo.expectedBytes, true);
    const written = await streamFileToDisk(fileInfo.url, destPath, {
      expectedSize: fileInfo.expectedBytes,
      onChunk: emit,
    });
    completedBefore += fileInfo.expectedBytes || written;
  }

  return getDiarizationModelStatus();
}

function speakerIdLabel(speakerIndex) {
  return `SPEAKER_${String(Math.max(0, Number(speakerIndex) || 0)).padStart(2, '0')}`;
}

/**
 * Align Whisper transcript chunks with sherpa-onnx speaker diarization segments
 * using maximum time-overlap (or nearest segment fallback within 2.5 seconds).
 */
function alignChunksWithSpeakers(chunks, rawSegments) {
  const segments = Array.isArray(rawSegments)
    ? rawSegments
        .map((s) => ({
          start: Number(Number(s.start || 0).toFixed(2)),
          end: Number(Number(s.end || 0).toFixed(2)),
          speakerIndex: Number(s.speaker) || 0,
          speaker: speakerIdLabel(s.speaker),
        }))
        .sort((a, b) => a.start - b.start)
    : [];

  if (!Array.isArray(chunks) || chunks.length === 0 || segments.length === 0) {
    return {
      chunks: Array.isArray(chunks) ? chunks : [],
      speakers: Array.from(new Set(segments.map((s) => s.speaker))).sort(),
      diarizationSegments: segments,
    };
  }

  const speakerSet = new Set();
  let prevSpeaker = null;

  const aligned = chunks.map((chunk) => {
    const start = Array.isArray(chunk.timestamp) ? Number(chunk.timestamp[0]) || 0 : 0;
    const rawEnd =
      Array.isArray(chunk.timestamp) && chunk.timestamp[1] != null
        ? Number(chunk.timestamp[1])
        : start + 0.5;
    const end = Math.max(start + 0.05, rawEnd);

    // Accumulate overlap duration per speaker
    const overlapBySpeaker = new Map();
    for (const seg of segments) {
      const ovStart = Math.max(start, seg.start);
      const ovEnd = Math.min(end, seg.end);
      if (ovEnd > ovStart) {
        overlapBySpeaker.set(seg.speaker, (overlapBySpeaker.get(seg.speaker) || 0) + (ovEnd - ovStart));
      }
    }

    let bestSpeaker = null;
    let bestOverlap = 0;
    for (const [spk, ov] of overlapBySpeaker.entries()) {
      if (ov > bestOverlap) {
        bestOverlap = ov;
        bestSpeaker = spk;
      }
    }

    // Fallback: nearest segment by midpoint distance if chunk falls in a tiny gap
    if (!bestSpeaker) {
      const mid = (start + end) / 2;
      let minDist = Infinity;
      for (const seg of segments) {
        const dist = mid < seg.start ? seg.start - mid : mid > seg.end ? mid - seg.end : 0;
        if (dist < minDist) {
          minDist = dist;
          bestSpeaker = seg.speaker;
        }
      }
      if (minDist > 3.0 && prevSpeaker) {
        bestSpeaker = prevSpeaker;
      }
    }

    if (bestSpeaker) speakerSet.add(bestSpeaker);
    const speakerChanged = Boolean(bestSpeaker && prevSpeaker && bestSpeaker !== prevSpeaker);
    if (bestSpeaker) prevSpeaker = bestSpeaker;

    return {
      ...chunk,
      speaker: bestSpeaker || null,
      speakerChanged,
    };
  });

  return {
    chunks: aligned,
    speakers: Array.from(speakerSet).sort(),
    diarizationSegments: segments,
  };
}

module.exports = {
  DIARIZATION_DIR,
  DIARIZATION_FILES,
  getDiarizationPaths,
  getDiarizationModelStatus,
  deleteDiarizationModels,
  downloadDiarizationModels,
  alignChunksWithSpeakers,
  speakerIdLabel,
};
