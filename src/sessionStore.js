const fs = require('fs');
const path = require('path');
const { makeSessionId, formatDurationMs } = require('./recorder');

const PART_REGEX = /^rec_(\d{8}_\d{6}(?:_\d+)?)_part(\d+)\.wav$/i;
const LOG_REGEX = /^rec_(\d{8}_\d{6}(?:_\d+)?)_timing_log\.json$/i;

function defaultNameForSessionId(sessionId) {
  const m = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})$/.exec(String(sessionId || ''));
  if (!m) return `Session ${sessionId}`;
  return `Session ${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
}

function readWavDurationMs(filePath, fileSize) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(44);
    const bytesRead = fs.readSync(fd, header, 0, 44, 0);
    fs.closeSync(fd);
    if (bytesRead < 44 || header.toString('ascii', 0, 4) !== 'RIFF') return 0;
    const byteRate = header.readUInt32LE(28);
    const dataSize = header.readUInt32LE(40);
    const actualData = dataSize > 0 ? dataSize : Math.max(0, fileSize - 44);
    return byteRate > 0 ? Math.round((actualData / byteRate) * 1000) : 0;
  } catch (_err) {
    return 0;
  }
}

class SessionStore {
  constructor({ recordingsDir }) {
    this.recordingsDir = recordingsDir;
    this.metaFile = path.join(recordingsDir, 'sessions.json');
    fs.mkdirSync(recordingsDir, { recursive: true });
    this.sessions = this._loadMeta();
  }

  _loadMeta() {
    if (!fs.existsSync(this.metaFile)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.metaFile, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_err) {
      return {};
    }
  }

  _saveMeta() {
    fs.mkdirSync(this.recordingsDir, { recursive: true });
    fs.writeFileSync(this.metaFile, JSON.stringify(this.sessions, null, 2), 'utf8');
  }

  /**
   * Ensure a session entry exists in sessions.json (used when discovering legacy sessions or starting recording).
   */
  ensureSession(sessionId, { name, notes } = {}) {
    const safeId = String(sessionId || '').replace(/[^0-9A-Za-z_-]/g, '');
    if (!safeId) throw new Error('Invalid session ID.');

    const now = new Date().toISOString();
    if (!this.sessions[safeId]) {
      this.sessions[safeId] = {
        sessionId: safeId,
        name: (name && String(name).trim()) || defaultNameForSessionId(safeId),
        notes: typeof notes === 'string' ? notes.trim() : '',
        speakerNames: {},
        createdAt: now,
        updatedAt: now,
      };
      this._saveMeta();
    } else if (name !== undefined || notes !== undefined) {
      if (typeof name === 'string' && name.trim()) {
        this.sessions[safeId].name = name.trim().slice(0, 120);
      }
      if (typeof notes === 'string') {
        this.sessions[safeId].notes = notes.trim().slice(0, 500);
      }
      this.sessions[safeId].updatedAt = now;
      this._saveMeta();
    }

    return { ...this.sessions[safeId] };
  }

  createSession({ name, notes } = {}) {
    let sessionId = makeSessionId(new Date());
    // Avoid collision if two sessions are created within the same second
    while (this.sessions[sessionId]) {
      const nextDate = new Date(Date.now() + 1000);
      sessionId = makeSessionId(nextDate);
      if (this.sessions[sessionId]) {
        sessionId = `${sessionId}_${Math.floor(Math.random() * 90 + 10)}`;
        break;
      }
    }

    const cleanName =
      typeof name === 'string' && name.trim()
        ? name.trim().slice(0, 120)
        : defaultNameForSessionId(sessionId);
    const cleanNotes = typeof notes === 'string' ? notes.trim().slice(0, 500) : '';
    const now = new Date().toISOString();

    this.sessions[sessionId] = {
      sessionId,
      name: cleanName,
      notes: cleanNotes,
      speakerNames: {},
      createdAt: now,
      updatedAt: now,
    };
    this._saveMeta();
    return { ...this.sessions[sessionId] };
  }

  updateSession(sessionId, { name, notes, speakerNames } = {}) {
    const safeId = String(sessionId || '').replace(/[^0-9A-Za-z_-]/g, '');
    if (!safeId) throw new Error('Invalid session ID.');
    // Auto-register discovered session if not yet in sessions.json
    if (!this.sessions[safeId]) {
      this.ensureSession(safeId);
    }
    if (typeof name === 'string' && name.trim()) {
      this.sessions[safeId].name = name.trim().slice(0, 120);
    }
    if (typeof notes === 'string') {
      this.sessions[safeId].notes = notes.trim().slice(0, 500);
    }
    if (speakerNames && typeof speakerNames === 'object') {
      const nextMap = { ...(this.sessions[safeId].speakerNames || {}) };
      for (const [k, v] of Object.entries(speakerNames)) {
        const cleanKey = String(k || '').trim().slice(0, 40);
        if (!cleanKey) continue;
        const cleanVal = String(v || '').trim().slice(0, 60);
        if (cleanVal) {
          nextMap[cleanKey] = cleanVal;
        } else {
          delete nextMap[cleanKey];
        }
      }
      this.sessions[safeId].speakerNames = nextMap;
    }
    this.sessions[safeId].updatedAt = new Date().toISOString();
    this._saveMeta();
    return { ...this.sessions[safeId] };
  }

  touchSession(sessionId) {
    if (!sessionId) return;
    if (!this.sessions[sessionId]) {
      this.ensureSession(sessionId);
    } else {
      this.sessions[sessionId].updatedAt = new Date().toISOString();
      this._saveMeta();
    }
  }

  getSessionMeta(sessionId) {
    if (!sessionId) return null;
    if (this.sessions[sessionId]) {
      return { ...this.sessions[sessionId] };
    }
    return {
      sessionId,
      name: defaultNameForSessionId(sessionId),
      notes: '',
      createdAt: null,
      updatedAt: null,
    };
  }

  /**
   * Read existing parts & timing log events for a session (used when loading or resuming a session).
   */
  loadSessionData(sessionId, { recorder, whisper } = {}) {
    const safeId = String(sessionId || '').replace(/[^0-9A-Za-z_-]/g, '');
    if (!safeId) throw new Error('Invalid session ID.');

    const meta = this.getSessionMeta(safeId);
    const isActive = Boolean(recorder && recorder.state !== 'idle' && recorder.sessionId === safeId);
    const activeFilename = isActive && recorder.currentWriter ? recorder.currentWriter.filename : null;

    const timingLogPath = path.join(this.recordingsDir, `rec_${safeId}_timing_log.json`);
    let timingLog = null;
    if (fs.existsSync(timingLogPath)) {
      try {
        timingLog = JSON.parse(fs.readFileSync(timingLogPath, 'utf8'));
      } catch (_err) {
        timingLog = null;
      }
    }

    const partDurationMap = new Map();
    if (Array.isArray(timingLog?.parts)) {
      for (const p of timingLog.parts) {
        partDurationMap.set(p.filename, p.durationMs);
      }
    }

    const parts = [];
    let maxPartNumber = 0;
    let totalBytes = 0;
    let totalDurationMs = 0;

    if (fs.existsSync(this.recordingsDir)) {
      const files = fs.readdirSync(this.recordingsDir);
      for (const filename of files) {
        const m = PART_REGEX.exec(filename);
        if (!m || m[1] !== safeId) continue;
        const partNumber = Number(m[2]);
        if (partNumber > maxPartNumber) maxPartNumber = partNumber;
        const fullPath = path.join(this.recordingsDir, filename);
        const stat = fs.statSync(fullPath);
        const isPartActive = filename === activeFilename;
        const durationMs = isPartActive
          ? recorder.currentWriter.durationMs
          : partDurationMap.get(filename) || readWavDurationMs(fullPath, stat.size);

        totalBytes += stat.size;
        totalDurationMs += durationMs;

        parts.push({
          partNumber,
          filename,
          bytes: stat.size,
          durationMs,
          durationFormatted: formatDurationMs(durationMs),
          isActive: isPartActive,
          hasTranscript: whisper ? (!isPartActive && whisper.hasTranscript(filename)) : false,
        });
      }
    }

    parts.sort((a, b) => a.partNumber - b.partNumber);

    let logs = Array.isArray(timingLog?.events) ? timingLog.events.slice() : [];
    if (isActive) {
      const liveLogs = recorder.getLogs().filter((l) => l.sessionId === safeId);
      if (liveLogs.length > 0) {
        logs = liveLogs;
      }
    }

    return {
      ...meta,
      isActive,
      deviceName: timingLog?.device?.name || (isActive ? recorder.device?.name : null),
      partCount: parts.length,
      maxPartNumber,
      transcribedCount: parts.filter((p) => p.hasTranscript).length,
      totalBytes,
      totalDurationMs,
      totalDurationFormatted: formatDurationMs(totalDurationMs),
      hasTimingLog: Boolean(timingLog),
      parts,
      logs,
    };
  }

  /**
   * List all sessions (both newly created named sessions and discovered sessions on disk).
   */
  listAllSessions({ recorder, whisper } = {}) {
    const ids = new Set(Object.keys(this.sessions));

    if (fs.existsSync(this.recordingsDir)) {
      for (const filename of fs.readdirSync(this.recordingsDir)) {
        const pm = PART_REGEX.exec(filename);
        if (pm) ids.add(pm[1]);
        const lm = LOG_REGEX.exec(filename);
        if (lm) ids.add(lm[1]);
      }
    }

    if (recorder && recorder.sessionId && recorder.state !== 'idle') {
      ids.add(recorder.sessionId);
    }

    // Auto-persist any newly discovered sessions on disk
    let added = false;
    for (const id of ids) {
      if (!this.sessions[id]) {
        const now = new Date().toISOString();
        this.sessions[id] = {
          sessionId: id,
          name: defaultNameForSessionId(id),
          notes: '',
          createdAt: now,
          updatedAt: now,
        };
        added = true;
      }
    }
    if (added) this._saveMeta();

    const list = [];
    for (const id of ids) {
      const data = this.loadSessionData(id, { recorder, whisper });
      list.push({
        sessionId: data.sessionId,
        name: data.name,
        notes: data.notes,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
        isActive: data.isActive,
        deviceName: data.deviceName,
        partCount: data.partCount,
        transcribedCount: data.transcribedCount,
        totalBytes: data.totalBytes,
        totalDurationMs: data.totalDurationMs,
        totalDurationFormatted: data.totalDurationFormatted,
        hasTimingLog: data.hasTimingLog,
      });
    }

    return list.sort((a, b) => {
      if (a.isActive && !b.isActive) return -1;
      if (!a.isActive && b.isActive) return 1;
      return b.sessionId.localeCompare(a.sessionId);
    });
  }

  /**
   * Delete a session and all its associated files (.wav, .transcript.*, _timing_log.json).
   */
  deleteSession(sessionId, { recorder } = {}) {
    const safeId = String(sessionId || '').replace(/[^0-9A-Za-z_-]/g, '');
    if (!safeId) throw new Error('Invalid session ID.');
    if (recorder && recorder.state !== 'idle' && recorder.sessionId === safeId) {
      throw new Error('Cannot delete the session currently being recorded.');
    }

    const prefix = `rec_${safeId}_`;
    let deletedFiles = 0;

    if (fs.existsSync(this.recordingsDir)) {
      for (const filename of fs.readdirSync(this.recordingsDir)) {
        if (filename.startsWith(prefix)) {
          fs.unlinkSync(path.join(this.recordingsDir, filename));
          deletedFiles += 1;
        }
      }
    }

    delete this.sessions[safeId];
    this._saveMeta();

    return { sessionId: safeId, deletedFiles };
  }
}

module.exports = {
  SessionStore,
  defaultNameForSessionId,
};
