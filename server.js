const express = require('express');
const fs = require('fs');
const path = require('path');
const { listAudioDevices } = require('./src/devices');
const { AudioRecorder, formatDurationMs, formatBytes } = require('./src/recorder');
const {
  PROVIDER_PRESETS,
  loadLlmConfig,
  saveLlmConfig,
  sanitizeLlmConfigForClient,
  testLlmConnection,
} = require('./src/llmConfig');

const PORT = Number(process.env.PORT) || 3000;
const RECORDINGS_DIR = path.join(__dirname, 'recordings');

fs.mkdirSync(RECORDINGS_DIR, { recursive: true });

const app = express();
const recorder = new AudioRecorder({ recordingsDir: RECORDINGS_DIR });

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/public', express.static(path.join(__dirname, 'public')));
app.use('/recordings', express.static(RECORDINGS_DIR));

/**
 * Read WAV header metadata (sampleRate, channels, durationMs) safely from disk.
 */
function readWavInfo(filePath, fileSize) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(44);
    const bytesRead = fs.readSync(fd, header, 0, 44, 0);
    fs.closeSync(fd);

    if (bytesRead < 44 || header.toString('ascii', 0, 4) !== 'RIFF') {
      return null;
    }

    const channels = header.readUInt16LE(22);
    const sampleRate = header.readUInt32LE(24);
    const byteRate = header.readUInt32LE(28);
    const dataSize = header.readUInt32LE(40);
    const actualDataSize = dataSize > 0 ? dataSize : Math.max(0, fileSize - 44);
    const durationMs = byteRate > 0 ? Math.round((actualDataSize / byteRate) * 1000) : 0;

    return { channels, sampleRate, durationMs, durationFormatted: formatDurationMs(durationMs) };
  } catch (_err) {
    return null;
  }
}

function listRecordings() {
  if (!fs.existsSync(RECORDINGS_DIR)) return [];
  const activeFilename = recorder.currentWriter ? recorder.currentWriter.filename : null;

  return fs
    .readdirSync(RECORDINGS_DIR)
    .filter((name) => name.endsWith('.wav') || name.endsWith('_timing_log.json'))
    .map((filename) => {
      const fullPath = path.join(RECORDINGS_DIR, filename);
      const stat = fs.statSync(fullPath);
      const isWav = filename.endsWith('.wav');
      const isActive = filename === activeFilename;
      const wavInfo = isWav && !isActive ? readWavInfo(fullPath, stat.size) : null;

      return {
        filename,
        type: isWav ? 'audio' : 'log',
        sizeBytes: stat.size,
        sizeFormatted: formatBytes(stat.size),
        createdAt: stat.birthtime.toISOString(),
        modifiedAt: stat.mtime.toISOString(),
        isActive,
        durationMs: wavInfo ? wavInfo.durationMs : null,
        durationFormatted: wavInfo ? wavInfo.durationFormatted : isActive ? 'Recording…' : '—',
        sampleRate: wavInfo ? wavInfo.sampleRate : null,
        channels: wavInfo ? wavInfo.channels : null,
        url: `/recordings/${encodeURIComponent(filename)}`,
      };
    })
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

// --- Server-Sent Events (SSE) broadcast ---
const sseClients = new Set();

function broadcast(eventName, payload) {
  if (sseClients.size === 0) return;
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    res.write(data);
  }
}

recorder.on('telemetry', (status) => broadcast('telemetry', status));
recorder.on('status', (status) => broadcast('status', status));
recorder.on('log', (entry) => broadcast('log', entry));
recorder.on('split', (entry) => broadcast('split', entry));
recorder.on('logsCleared', () => broadcast('logsCleared', {}));
recorder.on('recordingsChanged', () => broadcast('recordingsChanged', listRecordings()));

// --- Views ---
app.get('/', async (_req, res) => {
  let devices = [];
  let deviceError = null;
  try {
    devices = await listAudioDevices();
  } catch (err) {
    deviceError = err.message;
  }

  res.render('index', {
    devices,
    deviceError,
    status: recorder.getStatus(),
    logs: recorder.getLogs(),
    recordings: listRecordings(),
    llmConfig: sanitizeLlmConfigForClient(loadLlmConfig()),
    llmPresets: PROVIDER_PRESETS,
    platform: process.platform,
  });
});

// --- API Routes ---
app.get('/api/devices', async (_req, res) => {
  try {
    const devices = await listAudioDevices();
    res.json({ ok: true, devices });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message, devices: [] });
  }
});

app.get('/api/status', (_req, res) => {
  res.json({
    ok: true,
    status: recorder.getStatus(),
    logs: recorder.getLogs(),
  });
});

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  sseClients.add(res);

  // Send immediate snapshot
  res.write(
    `event: init\ndata: ${JSON.stringify({
      status: recorder.getStatus(),
      logs: recorder.getLogs(),
      recordings: listRecordings(),
    })}\n\n`
  );

  // Keep-alive ping every 20s
  const keepAlive = setInterval(() => {
    res.write(': ping\n\n');
  }, 20000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(res);
  });
});

app.post('/api/record/start', (req, res) => {
  try {
    const {
      deviceId,
      deviceName,
      maxFileSizeMb,
      quietThresholdDb,
      quietDurationMs,
      sampleRate,
      channels,
    } = req.body || {};

    const status = recorder.start({
      deviceId,
      deviceName,
      maxFileSizeMb,
      quietThresholdDb,
      quietDurationMs,
      sampleRate,
      channels,
    });
    res.json({ ok: true, status });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/record/stop', async (_req, res) => {
  try {
    const status = await recorder.stop();
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/record/split', (_req, res) => {
  try {
    const entry = recorder.forceSplit();
    res.json({ ok: true, entry, status: recorder.getStatus() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/record/marker', (req, res) => {
  try {
    const entry = recorder.addMarker(req.body?.note);
    res.json({ ok: true, entry });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/record/settings', (req, res) => {
  try {
    const config = recorder.updateQuietSettings(req.body || {});
    res.json({ ok: true, config });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/logs/clear', (_req, res) => {
  recorder.clearLogs();
  res.json({ ok: true });
});

// --- LLM API Config Routes ---
app.get('/api/llm/config', (_req, res) => {
  res.json({
    ok: true,
    config: sanitizeLlmConfigForClient(loadLlmConfig()),
    presets: PROVIDER_PRESETS,
  });
});

app.post('/api/llm/config', (req, res) => {
  try {
    const saved = saveLlmConfig(req.body || {});
    res.json({
      ok: true,
      config: sanitizeLlmConfigForClient(saved),
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/llm/test', async (req, res) => {
  try {
    const result = await testLlmConnection(req.body || null);
    res.status(result.ok ? 200 : 502).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/recordings', (_req, res) => {
  res.json({ ok: true, recordings: listRecordings() });
});

app.delete('/api/recordings/:filename', (req, res) => {
  const safeName = path.basename(req.params.filename || '');
  if (!safeName || safeName !== req.params.filename) {
    return res.status(400).json({ ok: false, error: 'Invalid filename.' });
  }

  if (recorder.currentWriter && recorder.currentWriter.filename === safeName) {
    return res.status(409).json({ ok: false, error: 'Cannot delete file currently being recorded.' });
  }

  const fullPath = path.join(RECORDINGS_DIR, safeName);
  if (!fs.existsSync(fullPath)) {
    return res.status(404).json({ ok: false, error: 'File not found.' });
  }

  try {
    fs.unlinkSync(fullPath);
    broadcast('recordingsChanged', listRecordings());
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Graceful shutdown so WAV headers are always finalized cleanly
async function handleShutdown() {
  if (recorder.state !== 'idle') {
    await recorder.stop();
  }
  process.exit(0);
}

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);

app.listen(PORT, () => {
  console.log(`Piece Recorder running at http://localhost:${PORT}`);
});
