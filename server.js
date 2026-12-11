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
const { WhisperService } = require('./src/whisperService');
const { detectHardware } = require('./src/hardware');
const { SessionStore } = require('./src/sessionStore');
const {
  buildRunningTranscript,
  formatRunningTranscriptText,
  formatRunningTranscriptDocumentText,
} = require('./src/runningTranscript');
const {
  resolveRecordingPath,
  buildRecordingUrl,
  listAllRecordingFiles,
  migrateLegacyFlatRecordings,
} = require('./src/recordingPaths');

const PORT = Number(process.env.PORT) || 3000;
const RECORDINGS_DIR = path.join(__dirname, 'recordings');

fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
const migrationResult = migrateLegacyFlatRecordings(RECORDINGS_DIR);
if (migrationResult.moved > 0) {
  console.log(
    `Organized ${migrationResult.moved} legacy recording file(s) into session folder(s): ${migrationResult.sessions.join(', ')}`
  );
}

const app = express();
const recorder = new AudioRecorder({ recordingsDir: RECORDINGS_DIR });
const whisper = new WhisperService({ recordingsDir: RECORDINGS_DIR });
const sessionStore = new SessionStore({ recordingsDir: RECORDINGS_DIR });

function getAllSessions() {
  return sessionStore.listAllSessions({ recorder, whisper });
}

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

  return listAllRecordingFiles(RECORDINGS_DIR)
    .filter((f) => f.filename.endsWith('.wav') || f.filename.endsWith('_timing_log.json'))
    .map((fileInfo) => {
      const { filename, sessionId, fullPath, url } = fileInfo;
      const stat = fs.statSync(fullPath);
      const isWav = filename.endsWith('.wav');
      const isActive = filename === activeFilename;
      const wavInfo = isWav && !isActive ? readWavInfo(fullPath, stat.size) : null;
      const hasTranscript = isWav && !isActive ? whisper.hasTranscript(filename) : false;
      const baseName = isWav ? filename.replace(/\.wav$/i, '') : null;

      return {
        filename,
        sessionId,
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
        hasTranscript,
        transcriptTxtUrl: hasTranscript
          ? buildRecordingUrl(RECORDINGS_DIR, `${baseName}.transcript.txt`)
          : null,
        transcriptJsonUrl: hasTranscript
          ? buildRecordingUrl(RECORDINGS_DIR, `${baseName}.transcript.json`)
          : null,
        url,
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
recorder.on('recordingsChanged', () => {
  broadcast('recordingsChanged', listRecordings());
  broadcast('sessionsChanged', getAllSessions());
});

// Auto-transcribe each saved .wav piece after it closes if Whisper autoTranscribe is enabled
recorder.on('partClosed', (partMeta) => {
  if (whisper.config.enabled && whisper.config.autoTranscribe && partMeta && partMeta.filename) {
    try {
      whisper.enqueueTranscription(partMeta.filename, { reason: `auto_${partMeta.reason || 'piece'}` });
      recorder.logEvent(
        'WHISPER_QUEUED',
        `Queued ${partMeta.filename} for Whisper AI transcription (${whisper.config.modelId})`,
        { filename: partMeta.filename, modelId: whisper.config.modelId }
      );
    } catch (err) {
      recorder.logEvent('ERROR', `Could not queue ${partMeta.filename} for Whisper: ${err.message}`);
    }
  }
});

whisper.on('config', (cfg) => broadcast('whisperConfig', cfg));
whisper.on('models', (models) => broadcast('whisperModels', models));
whisper.on('download', (dl) => broadcast('whisperDownload', dl));
whisper.on('diarization', (diar) => broadcast('whisperDiarization', diar));
whisper.on('hardware', (hw) => broadcast('whisperHardware', hw));
whisper.on('worker', (w) => broadcast('whisperWorker', w));
whisper.on('queue', (q) => broadcast('whisperQueue', q));
whisper.on('stopped', (info) => {
  const parts = [];
  if (info.cancelledActive) parts.push(`halted ${info.cancelledActive}`);
  if (info.cancelledPendingCount > 0) parts.push(`cleared ${info.cancelledPendingCount} queued job(s)`);
  const unloaded = [];
  if (info.unloadedCuda) unloaded.push('CUDA');
  if (info.unloadedOnnx) unloaded.push('ONNX');
  if (unloaded.length > 0) parts.push(`unloaded ${unloaded.join(' + ')} worker`);
  const detail = parts.length > 0 ? parts.join(', ') : 'no active jobs or loaded workers';
  recorder.logEvent('WHISPER_STOPPED', `Whisper stopped & RAM released (${detail})`, info);
  broadcast('whisperStopped', info);
});
whisper.on('transcript', (data) => {
  const preview = data.text ? `"${data.text.slice(0, 110)}${data.text.length > 110 ? '…' : ''}"` : '(no speech detected)';
  const spkNote =
    Array.isArray(data.speakers) && data.speakers.length > 0
      ? ` · ${data.speakers.length} speaker${data.speakers.length === 1 ? '' : 's'}`
      : '';
  const batchNote = data.batchSize ? ` batch=${data.batchSize}` : '';
  const deviceNote = `${data.device} ${data.dtype}${batchNote}`;
  recorder.logEvent(
    'WHISPER_TRANSCRIBED',
    `Transcribed ${data.filename} in ${(data.processingMs / 1000).toFixed(1)}s (${deviceNote}${spkNote}) — ${preview}`,
    {
      filename: data.filename,
      modelId: data.modelId,
      device: data.device,
      speakers: data.speakers || [],
      processingMs: data.processingMs,
      diarizationMs: data.diarizationMs || 0,
      audioDurationMs: data.audioDurationMs,
      chunkCount: data.chunks ? data.chunks.length : 0,
    }
  );
  broadcast('whisperTranscript', data);
  broadcast('recordingsChanged', listRecordings());
  broadcast('sessionsChanged', getAllSessions());
});
whisper.on('transcriptError', (errData) => {
  recorder.logEvent('ERROR', `Whisper transcription failed for ${errData.filename}: ${errData.error}`);
  broadcast('whisperError', errData);
});
whisper.on('deviceFallback', (info) => {
  recorder.logEvent(
    'SETTINGS_UPDATED',
    `GPU (${info.fromDevice}) failed for ${info.modelId} (${info.reason}) — automatically retrying ${info.filename} on CPU`,
    info
  );
});

// --- Views ---
app.get('/', async (_req, res) => {
  let devices = [];
  let deviceError = null;
  try {
    devices = await listAudioDevices();
  } catch (err) {
    deviceError = err.message;
  }

  const hardware = await detectHardware().catch(() => null);
  whisper.hardware = hardware;

  res.render('index', {
    devices,
    deviceError,
    status: recorder.getStatus(),
    logs: recorder.getLogs(),
    recordings: listRecordings(),
    sessions: getAllSessions(),
    llmConfig: sanitizeLlmConfigForClient(loadLlmConfig()),
    llmPresets: PROVIDER_PRESETS,
    whisperState: whisper.getState(),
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
      sessions: getAllSessions(),
      whisper: whisper.getState(),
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
      sessionId,
      sessionName,
      maxFileSizeMb,
      quietThresholdDb,
      quietDurationMs,
      autoStopSeconds,
      sampleRate,
      channels,
    } = req.body || {};

    let targetSession;
    let startPartNumber = 0;
    let priorParts = [];
    let priorEvents = [];
    let priorDurationMs = 0;

    if (sessionId) {
      targetSession = sessionStore.ensureSession(sessionId, { name: sessionName });
      const existing = sessionStore.loadSessionData(targetSession.sessionId, { recorder, whisper });
      startPartNumber = existing.maxPartNumber;
      priorParts = existing.parts;
      priorEvents = existing.logs;
      priorDurationMs = existing.totalDurationMs;
    } else {
      targetSession = sessionStore.createSession({ name: sessionName });
    }

    const status = recorder.start({
      deviceId,
      deviceName,
      sessionId: targetSession.sessionId,
      sessionName: targetSession.name,
      startPartNumber,
      priorParts,
      priorEvents,
      priorDurationMs,
      maxFileSizeMb,
      quietThresholdDb,
      quietDurationMs,
      autoStopSeconds,
      sampleRate,
      channels,
    });
    sessionStore.touchSession(targetSession.sessionId);
    broadcast('sessionsChanged', getAllSessions());
    res.json({ ok: true, status, session: targetSession, sessions: getAllSessions() });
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

// --- Whisper AI, Hardware Detection & Speaker Diarization Routes ---
app.get('/api/hardware', async (req, res) => {
  try {
    const hardware = await detectHardware({ force: req.query.refresh === '1' });
    whisper.hardware = hardware;
    res.json({ ok: true, hardware });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/whisper/state', async (_req, res) => {
  if (!whisper.hardware) {
    whisper.hardware = await detectHardware().catch(() => null);
  }
  res.json({ ok: true, state: whisper.getState() });
});

app.post('/api/whisper/diarization/download', (_req, res) => {
  if (whisper.diarizationDownloadState.active) {
    return res.status(409).json({ ok: false, error: 'Diarization models are already downloading.' });
  }
  whisper.downloadDiarization().catch(() => {
    // Error emitted via SSE
  });
  res.status(202).json({
    ok: true,
    started: true,
    diarization: whisper.getState().diarization,
  });
});

app.delete('/api/whisper/diarization/models', (_req, res) => {
  try {
    const diarization = whisper.deleteDiarization();
    res.json({ ok: true, diarization });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/whisper/config', (req, res) => {
  try {
    const config = whisper.updateConfig(req.body || {});
    res.json({ ok: true, config, state: whisper.getState() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/whisper/models/download', (req, res) => {
  const { modelId, dtype, device } = req.body || {};
  if (!modelId) {
    return res.status(400).json({ ok: false, error: 'modelId is required.' });
  }
  if (whisper.downloadState.active) {
    return res.status(409).json({
      ok: false,
      error: `Already downloading ${whisper.downloadState.modelId}.`,
    });
  }

  // Kick off download in background worker and stream progress over SSE
  whisper.downloadModel(modelId, { dtype, device }).catch(() => {
    // Error state is already emitted via whisperDownload SSE event
  });

  res.status(202).json({
    ok: true,
    started: true,
    modelId,
    download: whisper.downloadState,
  });
});

app.delete('/api/whisper/models/:owner/:repo', async (req, res) => {
  try {
    const modelId = `${req.params.owner}/${req.params.repo}`;
    const models = await whisper.deleteModel(modelId);
    res.json({ ok: true, models });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/whisper/transcribe', (req, res) => {
  try {
    const { filename } = req.body || {};
    const result = whisper.enqueueTranscription(filename, { reason: 'manual' });
    res.status(202).json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/whisper/stop', (_req, res) => {
  try {
    const result = whisper.stopAndUnload();
    res.json({ ok: true, ...result, state: whisper.getState() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/whisper/transcript/:filename', (req, res) => {
  const safeName = path.basename(req.params.filename || '');
  const transcript = whisper.readTranscript(safeName);
  if (!transcript) {
    return res.status(404).json({ ok: false, error: 'Transcript not found for this recording.' });
  }
  const baseName = safeName.replace(/\.wav$/i, '');
  res.json({
    ok: true,
    transcript,
    transcriptTxtUrl: buildRecordingUrl(RECORDINGS_DIR, `${baseName}.transcript.txt`),
    transcriptJsonUrl: buildRecordingUrl(RECORDINGS_DIR, `${baseName}.transcript.json`),
  });
});

// --- Session Management & Running Transcript Routes ---
app.get('/api/sessions', (_req, res) => {
  res.json({
    ok: true,
    sessions: getAllSessions(),
  });
});

app.post('/api/sessions', (req, res) => {
  try {
    const { name, notes } = req.body || {};
    const session = sessionStore.createSession({ name, notes });
    const sessions = getAllSessions();
    broadcast('sessionsChanged', sessions);
    res.status(201).json({ ok: true, session, sessions });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/sessions/:sessionId', (req, res) => {
  try {
    const sessionData = sessionStore.loadSessionData(req.params.sessionId, { recorder, whisper });
    const runningTranscript = buildRunningTranscript({
      sessionId: sessionData.sessionId,
      recordingsDir: RECORDINGS_DIR,
      recorder,
      whisper,
      sessionStore,
    });
    const sessionRecordings = listRecordings().filter(
      (r) => r.sessionId === sessionData.sessionId
    );
    res.json({
      ok: true,
      session: sessionData,
      recordings: sessionRecordings,
      runningTranscript,
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

function handleUpdateSession(req, res) {
  try {
    const { name, notes, speakerNames } = req.body || {};
    const updated = sessionStore.updateSession(req.params.sessionId, { name, notes, speakerNames });
    if (recorder.state !== 'idle' && recorder.sessionId === updated.sessionId) {
      recorder.sessionName = updated.name;
      broadcast('status', recorder.getStatus());
    }
    const sessions = getAllSessions();
    broadcast('sessionsChanged', sessions);
    res.json({ ok: true, session: updated, sessions });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
}

app.patch('/api/sessions/:sessionId', handleUpdateSession);
app.put('/api/sessions/:sessionId', handleUpdateSession);

app.delete('/api/sessions/:sessionId', (req, res) => {
  try {
    const result = sessionStore.deleteSession(req.params.sessionId, { recorder });
    const sessions = getAllSessions();
    broadcast('recordingsChanged', listRecordings());
    broadcast('sessionsChanged', sessions);
    res.json({ ok: true, ...result, sessions });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/sessions/:sessionId/transcript', (req, res) => {
  try {
    const rt = buildRunningTranscript({
      sessionId: req.params.sessionId,
      recordingsDir: RECORDINGS_DIR,
      recorder,
      whisper,
      sessionStore,
    });

    if (req.query.format === 'txt') {
      const includeSplits = req.query.splits !== '0';
      const includeLimitMarks = req.query.limits === '1';
      const includeMarkers = req.query.markers !== '0';
      const includeGaps = req.query.gaps === '1';
      const isDocumentStyle = req.query.style === 'document';
      const text = isDocumentStyle
        ? formatRunningTranscriptDocumentText(rt, {
            includeSplits,
            includeLimitMarks,
            includeMarkers,
            includeGaps,
          })
        : formatRunningTranscriptText(rt, {
            includeSplits,
            includeLimitMarks,
            includeMarkers,
          });
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      if (req.query.download === '1') {
        const suffix = isDocumentStyle ? 'document' : 'running_transcript';
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="rec_${rt.sessionId}_${suffix}.txt"`
        );
      }
      return res.send(text);
    }

    if (req.query.download === '1') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="rec_${rt.sessionId}_running_transcript.json"`
      );
    }
    res.json({ ok: true, runningTranscript: rt });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/sessions/:sessionId/transcribe-missing', (req, res) => {
  try {
    const rt = buildRunningTranscript({
      sessionId: req.params.sessionId,
      recordingsDir: RECORDINGS_DIR,
      recorder,
      whisper,
      sessionStore,
    });

    const queued = [];
    for (const filename of rt.untranscribedFiles) {
      const r = whisper.enqueueTranscription(filename, { reason: 'batch_session' });
      if (r.queued) queued.push(filename);
    }

    res.status(202).json({
      ok: true,
      sessionId: rt.sessionId,
      queuedCount: queued.length,
      queuedFiles: queued,
      queue: whisper.getState().queue,
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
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

  const resolved = resolveRecordingPath(RECORDINGS_DIR, safeName);
  if (!resolved) {
    return res.status(404).json({ ok: false, error: 'File not found.' });
  }

  try {
    fs.unlinkSync(resolved.fullPath);
    if (safeName.toLowerCase().endsWith('.wav')) {
      const base = safeName.replace(/\.wav$/i, '');
      for (const suffix of ['.transcript.json', '.transcript.txt']) {
        const paired = path.join(resolved.dir, `${base}${suffix}`);
        if (fs.existsSync(paired)) {
          fs.unlinkSync(paired);
        }
      }
    }
    broadcast('recordingsChanged', listRecordings());
    broadcast('sessionsChanged', getAllSessions());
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
  await whisper.shutdown();
  process.exit(0);
}

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);

app.listen(PORT, () => {
  console.log(`SplitScribe running at http://localhost:${PORT}`);
});
