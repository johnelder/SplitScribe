const { spawn } = require('child_process');
const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const ffmpegPath = require('ffmpeg-static');
const { buildFfmpegInputArgs } = require('./devices');
const { WavFileWriter } = require('./wavWriter');
const { ensureSessionDir } = require('./recordingPaths');

function pad2(n) {
  return String(n).padStart(2, '0');
}

function pad3(n) {
  return String(n).padStart(3, '0');
}

function formatWallTime(date) {
  const d = date instanceof Date ? date : new Date(date);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}`;
}

function formatDurationMs(ms) {
  const safe = Math.max(0, Math.floor(ms));
  const hours = Math.floor(safe / 3600000);
  const minutes = Math.floor((safe % 3600000) / 60000);
  const seconds = Math.floor((safe % 60000) / 1000);
  const millis = safe % 1000;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}.${pad3(millis)}`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function makeSessionId(date = new Date()) {
  return (
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}_` +
    `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
  );
}

/**
 * Analyze a 16-bit signed LE PCM buffer and compute RMS & Peak levels in dBFS.
 */
function analyzePcm16(buffer) {
  const sampleCount = Math.floor(buffer.length / 2);
  if (sampleCount === 0) {
    return { rmsDb: -96, peakDb: -96 };
  }

  let sumSquares = 0;
  let peak = 0;

  for (let i = 0; i < sampleCount * 2; i += 2) {
    const sample = buffer.readInt16LE(i) / 32768;
    const abs = Math.abs(sample);
    sumSquares += sample * sample;
    if (abs > peak) peak = abs;
  }

  const rms = Math.sqrt(sumSquares / sampleCount);
  const rmsDb = rms > 1e-5 ? Math.max(-96, 20 * Math.log10(rms)) : -96;
  const peakDb = peak > 1e-5 ? Math.max(-96, 20 * Math.log10(peak)) : -96;

  return {
    rmsDb: Number(rmsDb.toFixed(1)),
    peakDb: Number(peakDb.toFixed(1)),
  };
}

class AudioRecorder extends EventEmitter {
  constructor({ recordingsDir }) {
    super();
    this.recordingsDir = recordingsDir;
    fs.mkdirSync(this.recordingsDir, { recursive: true });

    this.state = 'idle'; // 'idle' | 'recording' | 'waiting_for_quiet'
    this._clearAutoStopTimer();
    this.ffmpegProcess = null;
    this.stopping = false;

    this.sessionId = null;
    this.sessionName = null;
    this.sessionStartTime = null;
    this.sessionElapsedOffsetMs = 0;
    this.priorEvents = [];
    this.device = null;

    this.config = {
      maxFileSizeMb: 20,
      maxFileSizeBytes: 20 * 1024 * 1024,
      quietThresholdDb: -40,
      quietDurationMs: 400,
      autoStopSeconds: 0, // 0 = disabled (manual stop)
      sampleRate: 44100,
      channels: 2,
      analysisWindowMs: 50,
    };

    this.autoStopTimer = null;

    this.partNumber = 0;
    this.splitCount = 0;
    this.currentWriter = null;
    this.completedParts = [];
    this.pendingBuffer = Buffer.alloc(0);

    this.quietAccumulatedMs = 0;
    this.thresholdReachedAt = null;
    this.lastRmsDb = -96;
    this.lastPeakDb = -96;
    this.stderrTail = [];

    this.logCounter = 0;
    this.logs = [];
  }

  getStatus() {
    const now = Date.now();
    const sessionElapsedMs = this.sessionStartTime
      ? this.sessionElapsedOffsetMs + (now - this.sessionStartTime)
      : 0;
    const runElapsedMs = this.sessionStartTime ? now - this.sessionStartTime : 0;
    const autoStopMs = this.config.autoStopSeconds > 0 ? this.config.autoStopSeconds * 1000 : 0;
    const autoStopRemainingMs =
      this.state !== 'idle' && autoStopMs > 0 ? Math.max(0, autoStopMs - runElapsedMs) : null;
    const currentFileBytes = this.currentWriter ? this.currentWriter.bytesWritten : 0;
    const currentFileDurationMs = this.currentWriter ? this.currentWriter.durationMs : 0;
    const waitAfterLimitMs =
      this.state === 'waiting_for_quiet' && this.thresholdReachedAt
        ? now - this.thresholdReachedAt
        : 0;

    return {
      state: this.state,
      sessionId: this.sessionId,
      sessionName: this.sessionName,
      device: this.device,
      config: { ...this.config },
      partNumber: this.partNumber,
      splitCount: this.splitCount,
      currentFilename: this.currentWriter ? this.currentWriter.filename : null,
      currentFileBytes,
      maxFileSizeBytes: this.config.maxFileSizeBytes,
      fileSizeProgressPct:
        this.config.maxFileSizeBytes > 0
          ? Number(((currentFileBytes / this.config.maxFileSizeBytes) * 100).toFixed(2))
          : 0,
      currentFileDurationMs,
      sessionElapsedMs,
      sessionElapsedFormatted: formatDurationMs(sessionElapsedMs),
      autoStopSeconds: this.config.autoStopSeconds,
      autoStopRemainingMs,
      autoStopRemainingFormatted:
        autoStopRemainingMs !== null ? formatDurationMs(autoStopRemainingMs) : null,
      waitAfterLimitMs,
      quietAccumulatedMs: this.quietAccumulatedMs,
      quietDurationMs: this.config.quietDurationMs,
      quietThresholdDb: this.config.quietThresholdDb,
      rmsDb: this.lastRmsDb,
      peakDb: this.lastPeakDb,
      isQuiet: this.lastRmsDb <= this.config.quietThresholdDb,
      completedPartsCount: this.completedParts.length,
    };
  }

  getLogs() {
    return this.logs;
  }

  clearLogs() {
    this.logs = [];
    this.emit('logsCleared');
  }

  logEvent(type, message, details = {}) {
    return this._addLog(type, message, details);
  }

  _addLog(type, message, details = {}) {
    const now = new Date();
    const sessionElapsedMs = this.sessionStartTime
      ? this.sessionElapsedOffsetMs + (now.getTime() - this.sessionStartTime)
      : 0;
    const entry = {
      id: ++this.logCounter,
      sessionId: this.sessionId,
      type,
      timestamp: now.toISOString(),
      wallTime: formatWallTime(now),
      sessionElapsedMs,
      sessionElapsedFormatted: formatDurationMs(sessionElapsedMs),
      message,
      details,
    };

    this.logs.push(entry);
    // Keep up to 1000 log entries in memory
    if (this.logs.length > 1000) {
      this.logs.shift();
    }

    this.emit('log', entry);
    return entry;
  }

  _openNextPart() {
    this.partNumber += 1;
    const partSuffix = String(this.partNumber).padStart(3, '0');
    const filename = `rec_${this.sessionId}_part${partSuffix}.wav`;
    const sessionDir = ensureSessionDir(this.recordingsDir, this.sessionId);
    const filePath = path.join(sessionDir, filename);

    this.currentWriter = new WavFileWriter(filePath, {
      sampleRate: this.config.sampleRate,
      channels: this.config.channels,
      bitsPerSample: 16,
    });

    return this.currentWriter;
  }

  start({
    deviceId,
    deviceName,
    sessionId = null,
    sessionName = null,
    startPartNumber = 0,
    priorParts = [],
    priorEvents = [],
    priorDurationMs = 0,
    maxFileSizeMb = 20,
    quietThresholdDb = -40,
    quietDurationMs = 400,
    autoStopSeconds = 0,
    sampleRate = 44100,
    channels = 2,
  }) {
    if (this.state !== 'idle') {
      throw new Error('Recording is already active.');
    }
    if (!deviceId) {
      throw new Error('A recording device must be selected.');
    }

    const parsedMaxMb = Number(maxFileSizeMb);
    const clampedMaxMb = Number.isFinite(parsedMaxMb) && parsedMaxMb > 0 ? parsedMaxMb : 20;

    const parsedQuietDb = Number(quietThresholdDb);
    const clampedQuietDb =
      Number.isFinite(parsedQuietDb) && parsedQuietDb >= -90 && parsedQuietDb <= -5
        ? parsedQuietDb
        : -40;

    const parsedQuietMs = Number(quietDurationMs);
    const clampedQuietMs =
      Number.isFinite(parsedQuietMs) && parsedQuietMs >= 50 && parsedQuietMs <= 10000
        ? Math.round(parsedQuietMs)
        : 400;

    const parsedRate = [16000, 22050, 44100, 48000].includes(Number(sampleRate))
      ? Number(sampleRate)
      : 44100;
    const parsedChannels = Number(channels) === 1 ? 1 : 2;
    const parsedAutoStop = Number(autoStopSeconds);
    const clampedAutoStop =
      Number.isFinite(parsedAutoStop) && parsedAutoStop > 0
        ? Math.min(86400, Math.round(parsedAutoStop))
        : 0;

    this.config = {
      maxFileSizeMb: clampedMaxMb,
      maxFileSizeBytes: Math.round(clampedMaxMb * 1024 * 1024),
      quietThresholdDb: clampedQuietDb,
      quietDurationMs: clampedQuietMs,
      autoStopSeconds: clampedAutoStop,
      sampleRate: parsedRate,
      channels: parsedChannels,
      analysisWindowMs: 50,
    };

    this.device = {
      id: deviceId,
      name: deviceName || deviceId,
    };

    const startDate = new Date();
    const safeSessionId = sessionId ? String(sessionId).replace(/[^0-9A-Za-z_-]/g, '') : '';
    this.sessionId = safeSessionId || makeSessionId(startDate);
    this.sessionName = sessionName || this.sessionId;
    this.sessionStartTime = startDate.getTime();
    this.sessionElapsedOffsetMs = Math.max(0, Number(priorDurationMs) || 0);
    this.partNumber = Math.max(0, Number(startPartNumber) || 0);
    this.splitCount = 0;
    this.completedParts = Array.isArray(priorParts) ? priorParts.slice() : [];
    this.priorEvents = Array.isArray(priorEvents) ? priorEvents.slice() : [];
    this.pendingBuffer = Buffer.alloc(0);
    this.quietAccumulatedMs = 0;
    this.thresholdReachedAt = null;
    this.lastRmsDb = -96;
    this.lastPeakDb = -96;
    this.stderrTail = [];
    this.stopping = false;

    const writer = this._openNextPart();
    this.state = 'recording';

    const resumed = this.partNumber > 1;
    this._addLog(
      'SESSION_START',
      `${resumed ? 'Resumed' : 'Started'} recording "${this.sessionName}" from "${this.device.name}" into ${writer.filename}`,
      {
        sessionId: this.sessionId,
        sessionName: this.sessionName,
        resumed,
        deviceName: this.device.name,
        filename: writer.filename,
        partNumber: this.partNumber,
        maxFileSizeMb: this.config.maxFileSizeMb,
        quietThresholdDb: this.config.quietThresholdDb,
        quietDurationMs: this.config.quietDurationMs,
        autoStopSeconds: this.config.autoStopSeconds,
        sampleRate: this.config.sampleRate,
        channels: this.config.channels,
      }
    );

    this._armAutoStopTimer();

    const ffmpegArgs = [
      '-hide_banner',
      '-loglevel', 'warning',
      ...buildFfmpegInputArgs(deviceId, {
        sampleRate: this.config.sampleRate,
        channels: this.config.channels,
      }),
    ];

    this.ffmpegProcess = spawn(ffmpegPath, ffmpegArgs, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.ffmpegProcess.stdout.on('data', (chunk) => {
      this._processPcmChunk(chunk);
    });

    this.ffmpegProcess.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (text) {
        this.stderrTail.push(text);
        if (this.stderrTail.length > 10) {
          this.stderrTail.shift();
        }
      }
    });

    this.ffmpegProcess.on('error', (err) => {
      this._addLog('ERROR', `FFmpeg process error: ${err.message}`);
      this._finalizeSession({ errored: true });
    });

    this.ffmpegProcess.on('close', (code) => {
      const unexpectedExit = !this.stopping && code !== 0;
      if (unexpectedExit) {
        const detailMsg = this.stderrTail.join(' | ') || `exit code ${code}`;
        this._addLog('ERROR', `Recording stopped unexpectedly: ${detailMsg}`, { exitCode: code });
      }
      this._finalizeSession({ errored: unexpectedExit });
    });

    this.emit('status', this.getStatus());
    return this.getStatus();
  }

  _clearAutoStopTimer() {
    if (this.autoStopTimer) {
      clearTimeout(this.autoStopTimer);
      this.autoStopTimer = null;
    }
  }

  _armAutoStopTimer() {
    this._clearAutoStopTimer();
    if (
      this.state === 'idle' ||
      this.stopping ||
      !this.sessionStartTime ||
      !this.config.autoStopSeconds ||
      this.config.autoStopSeconds <= 0
    ) {
      return;
    }

    const elapsedRunMs = Date.now() - this.sessionStartTime;
    const remainingMs = Math.max(0, this.config.autoStopSeconds * 1000 - elapsedRunMs);

    this.autoStopTimer = setTimeout(() => {
      this.autoStopTimer = null;
      if (this.state === 'idle' || this.stopping) return;
      this._addLog(
        'AUTO_STOP',
        `Auto-stop limit reached (${this.config.autoStopSeconds}s) — stopping recording automatically`,
        {
          autoStopSeconds: this.config.autoStopSeconds,
          filename: this.currentWriter ? this.currentWriter.filename : null,
          partNumber: this.partNumber,
        }
      );
      this.stop();
    }, remainingMs);
  }

  /**
   * Live-update quiet detection and auto-stop settings while recording.
   */
  updateQuietSettings({ quietThresholdDb, quietDurationMs, autoStopSeconds }) {
    let quietChanged = false;
    let autoStopChanged = false;

    if (quietThresholdDb !== undefined) {
      const val = Number(quietThresholdDb);
      if (Number.isFinite(val) && val >= -90 && val <= -5 && val !== this.config.quietThresholdDb) {
        this.config.quietThresholdDb = val;
        quietChanged = true;
      }
    }
    if (quietDurationMs !== undefined) {
      const val = Number(quietDurationMs);
      if (Number.isFinite(val) && val >= 50 && val <= 10000 && Math.round(val) !== this.config.quietDurationMs) {
        this.config.quietDurationMs = Math.round(val);
        quietChanged = true;
      }
    }
    if (autoStopSeconds !== undefined) {
      const val = Number(autoStopSeconds);
      const nextVal = Number.isFinite(val) && val > 0 ? Math.min(86400, Math.round(val)) : 0;
      if (nextVal !== this.config.autoStopSeconds) {
        this.config.autoStopSeconds = nextVal;
        autoStopChanged = true;
      }
    }

    if ((quietChanged || autoStopChanged) && this.state !== 'idle') {
      if (autoStopChanged) {
        this._armAutoStopTimer();
      }
      const notes = [];
      if (quietChanged) {
        notes.push(`quiet <= ${this.config.quietThresholdDb} dBFS (${this.config.quietDurationMs} ms)`);
      }
      if (autoStopChanged) {
        notes.push(
          this.config.autoStopSeconds > 0
            ? `auto-stop after ${this.config.autoStopSeconds}s`
            : 'auto-stop disabled'
        );
      }
      this._addLog('SETTINGS_UPDATED', `Updated live settings: ${notes.join(', ')}`, {
        quietThresholdDb: this.config.quietThresholdDb,
        quietDurationMs: this.config.quietDurationMs,
        autoStopSeconds: this.config.autoStopSeconds,
      });
      this.emit('status', this.getStatus());
    }
    return this.config;
  }

  /**
   * Drop a manual timing marker in the log while recording.
   */
  addMarker(note = 'Manual marker') {
    if (this.state === 'idle') {
      throw new Error('Cannot add marker while not recording.');
    }
    const cleanNote = String(note || 'Manual marker').trim().slice(0, 140);
    return this._addLog('MARKER', cleanNote, {
      filename: this.currentWriter ? this.currentWriter.filename : null,
      partNumber: this.partNumber,
      currentFileBytes: this.currentWriter ? this.currentWriter.bytesWritten : 0,
      rmsDb: this.lastRmsDb,
    });
  }

  /**
   * Manually trigger a file split immediately.
   */
  forceSplit() {
    if (this.state === 'idle' || !this.currentWriter) {
      throw new Error('Not currently recording.');
    }
    return this._rotateFile('manual', {
      rmsDb: this.lastRmsDb,
      quietHoldMs: this.quietAccumulatedMs,
    });
  }

  /**
   * Process incoming raw 16-bit LE PCM audio bytes in fixed 50ms analysis frames.
   */
  _processPcmChunk(chunk) {
    if (this.state === 'idle' || !this.currentWriter || !chunk || chunk.length === 0) {
      return;
    }

    const blockAlign = this.config.channels * 2;
    const samplesPerWindow = Math.round(
      this.config.sampleRate * (this.config.analysisWindowMs / 1000)
    );
    const bytesPerWindow = samplesPerWindow * blockAlign;

    this.pendingBuffer =
      this.pendingBuffer.length > 0 ? Buffer.concat([this.pendingBuffer, chunk]) : chunk;

    let offset = 0;
    while (offset + bytesPerWindow <= this.pendingBuffer.length) {
      const frame = this.pendingBuffer.subarray(offset, offset + bytesPerWindow);
      offset += bytesPerWindow;
      this._processAnalysisFrame(frame);
    }

    if (offset > 0) {
      this.pendingBuffer =
        offset < this.pendingBuffer.length
          ? Buffer.from(this.pendingBuffer.subarray(offset))
          : Buffer.alloc(0);
    }
  }

  _processAnalysisFrame(frame) {
    if (!this.currentWriter || this.state === 'idle') return;

    const { rmsDb, peakDb } = analyzePcm16(frame);
    this.lastRmsDb = rmsDb;
    this.lastPeakDb = peakDb;

    // Write PCM frame to the active WAV segment
    this.currentWriter.write(frame);

    // 1) Check if file reached max size (default 20 MB)
    if (
      this.state === 'recording' &&
      this.currentWriter.bytesWritten >= this.config.maxFileSizeBytes
    ) {
      this.state = 'waiting_for_quiet';
      this.thresholdReachedAt = Date.now();
      this.quietAccumulatedMs = 0;

      this._addLog(
        'SIZE_LIMIT_REACHED',
        `${this.config.maxFileSizeMb} MB limit reached (${formatBytes(this.currentWriter.bytesWritten)}) on ${this.currentWriter.filename} — listening for quiet moment (<= ${this.config.quietThresholdDb} dBFS for ${this.config.quietDurationMs} ms)`,
        {
          filename: this.currentWriter.filename,
          partNumber: this.partNumber,
          bytes: this.currentWriter.bytesWritten,
          fileDurationMs: this.currentWriter.durationMs,
          fileDurationFormatted: formatDurationMs(this.currentWriter.durationMs),
          quietThresholdDb: this.config.quietThresholdDb,
          quietDurationMs: this.config.quietDurationMs,
        }
      );

      this.emit('status', this.getStatus());
    }

    // 2) If waiting for a quiet moment after hitting 20 MB, monitor audio level
    if (this.state === 'waiting_for_quiet') {
      if (rmsDb <= this.config.quietThresholdDb) {
        this.quietAccumulatedMs += this.config.analysisWindowMs;
      } else {
        this.quietAccumulatedMs = 0;
      }

      if (this.quietAccumulatedMs >= this.config.quietDurationMs) {
        this._rotateFile('quiet_moment', {
          rmsDb,
          quietHoldMs: this.quietAccumulatedMs,
        });
      }
    }

    // 3) Emit live telemetry for meters, timeline, and file size progress
    this.emit('telemetry', this.getStatus());
  }

  _rotateFile(reason, { rmsDb, quietHoldMs }) {
    const now = Date.now();
    const waitAfterLimitMs = this.thresholdReachedAt ? now - this.thresholdReachedAt : 0;
    const closedPartNumber = this.partNumber;
    const closedMeta = this.currentWriter.close();
    this.completedParts.push({
      partNumber: closedPartNumber,
      ...closedMeta,
    });

    const newWriter = this._openNextPart();
    this.splitCount += 1;
    this.state = 'recording';
    this.quietAccumulatedMs = 0;
    this.thresholdReachedAt = null;

    const eventType = reason === 'quiet_moment' ? 'QUIET_SPLIT' : 'MANUAL_SPLIT';
    const message =
      reason === 'quiet_moment'
        ? `Quiet moment detected (${rmsDb} dBFS for ${quietHoldMs} ms) — closed ${closedMeta.filename} (${formatBytes(closedMeta.bytes)}, ${formatDurationMs(closedMeta.durationMs)}) and started ${newWriter.filename}`
        : `Manual split — closed ${closedMeta.filename} (${formatBytes(closedMeta.bytes)}, ${formatDurationMs(closedMeta.durationMs)}) and started ${newWriter.filename}`;

    const logEntry = this._addLog(eventType, message, {
      reason,
      closedFile: {
        filename: closedMeta.filename,
        partNumber: closedPartNumber,
        bytes: closedMeta.bytes,
        durationMs: closedMeta.durationMs,
        durationFormatted: formatDurationMs(closedMeta.durationMs),
      },
      newFile: {
        filename: newWriter.filename,
        partNumber: this.partNumber,
      },
      quietDb: rmsDb,
      quietHoldMs,
      waitAfterLimitMs,
      waitAfterLimitFormatted: formatDurationMs(waitAfterLimitMs),
    });

    this.emit('split', logEntry);
    this.emit('partClosed', {
      partNumber: closedPartNumber,
      reason,
      ...closedMeta,
    });
    this.emit('status', this.getStatus());
    this.emit('recordingsChanged');
    return logEntry;
  }

  stop() {
    if (this.state === 'idle') {
      return Promise.resolve(this.getStatus());
    }

    if (this.stopping) {
      return Promise.resolve(this.getStatus());
    }

    this.stopping = true;

    return new Promise((resolve) => {
      if (!this.ffmpegProcess) {
        this._finalizeSession({ errored: false });
        return resolve(this.getStatus());
      }

      const proc = this.ffmpegProcess;
      const onDone = () => {
        clearTimeout(killTimer);
        resolve(this.getStatus());
      };

      this.once('sessionFinalized', onDone);

      // Ask ffmpeg to quit cleanly; force kill if it does not exit quickly
      try {
        proc.stdin.write('q\n');
        proc.stdin.end();
      } catch (_e) {
        // ignore if stdin already closed
      }

      const killTimer = setTimeout(() => {
        try {
          proc.kill('SIGTERM');
        } catch (_e) {
          // ignore
        }
      }, 1500);
    });
  }

  _finalizeSession({ errored = false } = {}) {
    if (this.state === 'idle' && !this.currentWriter) {
      this.emit('sessionFinalized');
      return;
    }

    // Flush any remaining complete PCM frames
    if (this.currentWriter && this.pendingBuffer.length > 0) {
      const blockAlign = this.config.channels * 2;
      const alignedLength = Math.floor(this.pendingBuffer.length / blockAlign) * blockAlign;
      if (alignedLength > 0) {
        this.currentWriter.write(this.pendingBuffer.subarray(0, alignedLength));
      }
      this.pendingBuffer = Buffer.alloc(0);
    }

    let finalPartMeta = null;
    let closedFinalPart = null;
    if (this.currentWriter) {
      finalPartMeta = this.currentWriter.close();
      // Remove empty 44-byte file if ffmpeg failed immediately before capturing any audio
      if (errored && finalPartMeta.pcmBytes === 0) {
        try {
          fs.unlinkSync(finalPartMeta.filePath);
        } catch (_e) {
          // ignore
        }
      } else {
        closedFinalPart = {
          partNumber: this.partNumber,
          reason: 'session_stop',
          ...finalPartMeta,
        };
        this.completedParts.push(closedFinalPart);
      }
      this.currentWriter = null;
    }

    const totalBytes = this.completedParts.reduce((acc, p) => acc + p.bytes, 0);
    const totalDurationMs = this.completedParts.reduce((acc, p) => acc + p.durationMs, 0);
    const endedSessionId = this.sessionId;

    this._addLog(
      'SESSION_STOP',
      `Recording stopped — ${this.completedParts.length} file(s), ${formatBytes(totalBytes)}, total audio ${formatDurationMs(totalDurationMs)}`,
      {
        sessionId: endedSessionId,
        totalParts: this.completedParts.length,
        splitCount: this.splitCount,
        totalBytes,
        totalDurationMs,
        totalDurationFormatted: formatDurationMs(totalDurationMs),
        finalFile: finalPartMeta ? finalPartMeta.filename : null,
      }
    );

    // Save timing log JSON alongside the recordings if any audio was recorded
    if (endedSessionId && this.completedParts.length > 0) {
      const newSessionLogs = this.logs.filter((l) => l.sessionId === endedSessionId);
      const mergedEvents =
        this.priorEvents.length > 0
          ? [...this.priorEvents, ...newSessionLogs]
          : newSessionLogs;
      const sessionDir = ensureSessionDir(this.recordingsDir, endedSessionId);
      const logFilePath = path.join(sessionDir, `rec_${endedSessionId}_timing_log.json`);
      try {
        fs.writeFileSync(
          logFilePath,
          JSON.stringify(
            {
              sessionId: endedSessionId,
              sessionName: this.sessionName || endedSessionId,
              device: this.device,
              config: this.config,
              parts: this.completedParts.map((p) => ({
                partNumber: p.partNumber,
                filename: p.filename,
                bytes: p.bytes,
                durationMs: p.durationMs,
                durationFormatted: formatDurationMs(p.durationMs),
              })),
              events: mergedEvents,
            },
            null,
            2
          ),
          'utf8'
        );
      } catch (_e) {
        // non-fatal
      }
    }

    this._clearAutoStopTimer();
    this.ffmpegProcess = null;
    this.stopping = false;
    this.state = 'idle';
    this.sessionStartTime = null;
    this.sessionElapsedOffsetMs = 0;
    this.priorEvents = [];
    this.quietAccumulatedMs = 0;
    this.thresholdReachedAt = null;
    this.lastRmsDb = -96;
    this.lastPeakDb = -96;

    this.emit('status', this.getStatus());
    this.emit('recordingsChanged');
    if (closedFinalPart && closedFinalPart.pcmBytes > 0) {
      this.emit('partClosed', closedFinalPart);
    }
    this.emit('sessionFinalized');
  }
}

module.exports = {
  AudioRecorder,
  analyzePcm16,
  formatDurationMs,
  formatBytes,
  formatWallTime,
  makeSessionId,
};
