const fs = require('fs');
const path = require('path');
const { formatDurationMs, formatWallTime } = require('./recorder');
const {
  getSessionDir,
  resolveRecordingPath,
  listAllRecordingFiles,
} = require('./recordingPaths');

const PART_REGEX = /^rec_(\d{8}_\d{6}(?:_\d+)?)_part(\d+)\.wav$/i;

function parseSessionStartMs(sessionId) {
  const m = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/.exec(String(sessionId || ''));
  if (!m) return null;
  const d = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
    0
  );
  return d.getTime();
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

/**
 * List all recording sessions present in recordingsDir (plus any currently active session).
 */
function listSessions({ recordingsDir, recorder, whisper }) {
  const sessionMap = new Map();

  if (fs.existsSync(recordingsDir)) {
    const files = listAllRecordingFiles(recordingsDir);
    for (const fileInfo of files) {
      const filename = fileInfo.filename;
      const m = PART_REGEX.exec(filename);
      if (!m) continue;
      const sessionId = m[1];
      const partNumber = Number(m[2]);

      if (!sessionMap.has(sessionId)) {
        sessionMap.set(sessionId, {
          sessionId,
          partCount: 0,
          transcribedCount: 0,
          isActive: false,
          hasTimingLog: Boolean(resolveRecordingPath(recordingsDir, `rec_${sessionId}_timing_log.json`)),
          parts: [],
        });
      }

      const entry = sessionMap.get(sessionId);
      const isTranscribed = whisper.hasTranscript(filename);
      entry.partCount += 1;
      if (isTranscribed) entry.transcribedCount += 1;
      entry.parts.push({ partNumber, filename, hasTranscript: isTranscribed });
    }
  }

  // Ensure active session is included and marked active
  if (recorder && recorder.sessionId && recorder.state !== 'idle') {
    const sid = recorder.sessionId;
    if (!sessionMap.has(sid)) {
      sessionMap.set(sid, {
        sessionId: sid,
        partCount: recorder.partNumber || 1,
        transcribedCount: 0,
        isActive: true,
        hasTimingLog: false,
        parts: [],
      });
    } else {
      sessionMap.get(sid).isActive = true;
    }
  }

  return Array.from(sessionMap.values())
    .map((s) => {
      s.parts.sort((a, b) => a.partNumber - b.partNumber);
      return {
        sessionId: s.sessionId,
        partCount: s.partCount,
        transcribedCount: s.transcribedCount,
        isActive: s.isActive,
        hasTimingLog: s.hasTimingLog,
      };
    })
    .sort((a, b) => {
      if (a.isActive && !b.isActive) return -1;
      if (!a.isActive && b.isActive) return 1;
      return b.sessionId.localeCompare(a.sessionId);
    });
}

/**
 * Build a complete chronological Running Transcript for a session,
 * interleaving Whisper transcript chunks with marked times (manual markers,
 * 20 MB limit events, quiet/manual splits, and session start/stop).
 */
function buildRunningTranscript({ sessionId, recordingsDir, recorder, whisper, sessionStore = null }) {
  const safeSessionId = String(sessionId || '').replace(/[^0-9A-Za-z_-]/g, '');
  if (!safeSessionId) {
    throw new Error('Invalid sessionId');
  }
  const sessionMeta = sessionStore ? sessionStore.getSessionMeta(safeSessionId) : null;

  const isActiveSession =
    Boolean(recorder && recorder.state !== 'idle' && recorder.sessionId === safeSessionId);
  const activeFilename =
    isActiveSession && recorder.currentWriter ? recorder.currentWriter.filename : null;

  // 1) Load persisted timing log if present, plus live events if active
  const resolvedTimingLog = resolveRecordingPath(recordingsDir, `rec_${safeSessionId}_timing_log.json`);
  let timingLog = null;
  if (resolvedTimingLog && fs.existsSync(resolvedTimingLog.fullPath)) {
    try {
      timingLog = JSON.parse(fs.readFileSync(resolvedTimingLog.fullPath, 'utf8'));
    } catch (_err) {
      timingLog = null;
    }
  }

  let events = Array.isArray(timingLog?.events) ? timingLog.events.slice() : [];
  if (isActiveSession) {
    const liveLogs = recorder.getLogs().filter((l) => l.sessionId === safeSessionId);
    const prior = Array.isArray(recorder.priorEvents) ? recorder.priorEvents : [];
    if (prior.length > 0 || liveLogs.length > 0) {
      events = [...prior, ...liveLogs];
    }
  }

  // Determine exact session start wall-clock timestamp
  const startEvent = events.find((e) => e.type === 'SESSION_START');
  const sessionStartMs =
    (startEvent && Date.parse(startEvent.timestamp)) ||
    (isActiveSession && recorder.sessionStartTime) ||
    parseSessionStartMs(safeSessionId) ||
    Date.now();

  // 2) Collect all parts for this session sorted by partNumber
  const partMetaByFilename = new Map();
  if (Array.isArray(timingLog?.parts)) {
    for (const p of timingLog.parts) {
      partMetaByFilename.set(p.filename, p);
    }
  }
  if (isActiveSession && Array.isArray(recorder.completedParts)) {
    for (const p of recorder.completedParts) {
      partMetaByFilename.set(p.filename, p);
    }
  }

  const parts = [];
  const seenParts = new Set();
  const dirsToScan = [getSessionDir(recordingsDir, safeSessionId), recordingsDir];
  for (const scanDir of dirsToScan) {
    if (!fs.existsSync(scanDir)) continue;
    for (const entry of fs.readdirSync(scanDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const filename = entry.name;
      if (seenParts.has(filename)) continue;
      const m = PART_REGEX.exec(filename);
      if (!m || m[1] !== safeSessionId) continue;
      seenParts.add(filename);

      const partNumber = Number(m[2]);
      const fullPath = path.join(scanDir, filename);
      const stat = fs.statSync(fullPath);
      const isPartActive = filename === activeFilename;
      const meta = partMetaByFilename.get(filename);
      const durationMs = isPartActive
        ? recorder.currentWriter.durationMs
        : meta?.durationMs || readWavDurationMs(fullPath, stat.size);
      const transcript = !isPartActive ? whisper.readTranscript(filename) : null;

      parts.push({
        partNumber,
        filename,
        bytes: stat.size,
        durationMs,
        durationFormatted: formatDurationMs(durationMs),
        isActive: isPartActive,
        hasTranscript: Boolean(transcript),
        transcript,
      });
    }
  }

  parts.sort((a, b) => a.partNumber - b.partNumber);

  // 3) Compute cumulative session start offset for each part
  let cumulativeMs = 0;
  for (const part of parts) {
    part.offsetMs = cumulativeMs;
    part.offsetFormatted = formatDurationMs(cumulativeMs);
    part.wallStart = formatWallTime(sessionStartMs + cumulativeMs);
    cumulativeMs += part.durationMs || 0;
  }

  // 4) Build merged chronological timeline of transcript entries + marked times
  const items = [];
  let seq = 0;

  // Add Whisper transcript chunks (or untranscribed gap placeholders)
  for (const part of parts) {
    if (part.transcript) {
      const chunks = Array.isArray(part.transcript.chunks) && part.transcript.chunks.length > 0
        ? part.transcript.chunks
        : part.transcript.text
          ? [{ timestamp: [0, part.durationMs / 1000], text: part.transcript.text }]
          : [];

      if (chunks.length === 0) {
        items.push({
          seq: ++seq,
          kind: 'silence_part',
          sortMs: part.offsetMs,
          sortPriority: 20,
          partNumber: part.partNumber,
          filename: part.filename,
          sessionMs: part.offsetMs,
          sessionFormatted: part.offsetFormatted,
          wallTime: part.wallStart,
          text: '(No speech detected in this segment)',
        });
      } else {
        for (const chunk of chunks) {
          const startSec = Array.isArray(chunk.timestamp) ? Number(chunk.timestamp[0]) || 0 : 0;
          const endSec =
            Array.isArray(chunk.timestamp) && chunk.timestamp[1] != null
              ? Number(chunk.timestamp[1])
              : startSec;
          const absStartMs = part.offsetMs + Math.round(startSec * 1000);
          const absEndMs = part.offsetMs + Math.round(endSec * 1000);
          const cleanText = String(chunk.text || '').trim();
          if (!cleanText) continue;

          items.push({
            seq: ++seq,
            kind: 'speech',
            sortMs: absStartMs,
            sortPriority: 30,
            partNumber: part.partNumber,
            filename: part.filename,
            partStartSec: startSec,
            partEndSec: endSec,
            sessionMs: absStartMs,
            sessionEndMs: absEndMs,
            sessionFormatted: formatDurationMs(absStartMs),
            sessionEndFormatted: formatDurationMs(absEndMs),
            wallTime: formatWallTime(sessionStartMs + absStartMs),
            speaker: chunk.speaker || null,
            speakerChanged: Boolean(chunk.speakerChanged),
            text: cleanText,
          });
        }
      }
    } else {
      items.push({
        seq: ++seq,
        kind: 'untranscribed_part',
        sortMs: part.offsetMs,
        sortPriority: 25,
        partNumber: part.partNumber,
        filename: part.filename,
        isActive: part.isActive,
        durationMs: part.durationMs,
        durationFormatted: part.durationFormatted,
        sessionMs: part.offsetMs,
        sessionFormatted: part.offsetFormatted,
        wallTime: part.wallStart,
      });
    }
  }

  // Add marked timing events (manual MARKERs, QUIET_SPLIT, MANUAL_SPLIT, SIZE_LIMIT_REACHED, START/STOP)
  const MARKED_TYPES = new Set([
    'SESSION_START',
    'MARKER',
    'SIZE_LIMIT_REACHED',
    'QUIET_SPLIT',
    'MANUAL_SPLIT',
    'SESSION_STOP',
  ]);

  const PRIORITY_BY_TYPE = {
    SESSION_START: 5,
    SIZE_LIMIT_REACHED: 12,
    QUIET_SPLIT: 15,
    MANUAL_SPLIT: 15,
    MARKER: 18,
    SESSION_STOP: 90,
  };

  for (const ev of events) {
    if (!MARKED_TYPES.has(ev.type)) continue;
    const elapsedMs = Number.isFinite(Number(ev.sessionElapsedMs)) ? Number(ev.sessionElapsedMs) : 0;

    items.push({
      seq: ++seq,
      kind: 'mark',
      eventType: ev.type,
      sortMs: elapsedMs,
      sortPriority: PRIORITY_BY_TYPE[ev.type] || 15,
      sessionMs: elapsedMs,
      sessionFormatted: ev.sessionElapsedFormatted || formatDurationMs(elapsedMs),
      wallTime: ev.wallTime || formatWallTime(sessionStartMs + elapsedMs),
      timestamp: ev.timestamp || new Date(sessionStartMs + elapsedMs).toISOString(),
      message: ev.message || ev.type,
      details: ev.details || {},
    });
  }

  items.sort((a, b) => {
    if (a.sortMs !== b.sortMs) return a.sortMs - b.sortMs;
    if (a.sortPriority !== b.sortPriority) return a.sortPriority - b.sortPriority;
    return a.seq - b.seq;
  });

  const transcribedParts = parts.filter((p) => p.hasTranscript).length;
  const untranscribedFiles = parts
    .filter((p) => !p.hasTranscript && !p.isActive)
    .map((p) => p.filename);
  const manualMarkerCount = items.filter((i) => i.kind === 'mark' && i.eventType === 'MARKER').length;
  const splitCount = items.filter(
    (i) => i.kind === 'mark' && (i.eventType === 'QUIET_SPLIT' || i.eventType === 'MANUAL_SPLIT')
  ).length;

  const speakerNames = sessionMeta?.speakerNames || {};
  const speakerSet = new Set();
  let lastSpeaker = null;
  for (const item of items) {
    if (item.kind === 'speech' && item.speaker) {
      speakerSet.add(item.speaker);
      item.speakerLabel = speakerNames[item.speaker] || item.speaker;
      item.speakerChanged = Boolean(lastSpeaker && lastSpeaker !== item.speaker);
      lastSpeaker = item.speaker;
    }
  }

  return {
    sessionId: safeSessionId,
    sessionName: sessionMeta?.name || timingLog?.sessionName || safeSessionId,
    sessionNotes: sessionMeta?.notes || '',
    speakerNames,
    speakers: Array.from(speakerSet).sort(),
    isActive: isActiveSession,
    deviceName: timingLog?.device?.name || (isActiveSession ? recorder.device?.name : null),
    sessionStartIso: new Date(sessionStartMs).toISOString(),
    sessionStartWall: formatWallTime(sessionStartMs),
    totalParts: parts.length,
    transcribedParts,
    untranscribedFiles,
    totalDurationMs: cumulativeMs,
    totalDurationFormatted: formatDurationMs(cumulativeMs),
    manualMarkerCount,
    splitCount,
    items,
  };
}

/**
 * Format a Running Transcript object into clean plain text including all marked times.
 */
function formatRunningTranscriptText(rt, { includeSplits = true, includeLimitMarks = false, includeMarkers = true } = {}) {
  const lines = [];
  const titleLabel =
    rt.sessionName && rt.sessionName !== rt.sessionId
      ? `${rt.sessionName} (${rt.sessionId})`
      : `Session ${rt.sessionId}`;
  lines.push(`=== Piece Recorder Running Transcript — ${titleLabel} ===`);
  if (rt.sessionNotes) lines.push(`Notes: ${rt.sessionNotes}`);
  if (rt.deviceName) lines.push(`Device: ${rt.deviceName}`);
  lines.push(
    `Started: ${rt.sessionStartWall} | Parts transcribed: ${rt.transcribedParts}/${rt.totalParts} | Total audio: ${rt.totalDurationFormatted}`
  );
  lines.push('');

  for (const item of rt.items) {
    if (item.kind === 'mark') {
      if (item.eventType === 'MARKER' && !includeMarkers) continue;
      if ((item.eventType === 'QUIET_SPLIT' || item.eventType === 'MANUAL_SPLIT') && !includeSplits) continue;
      if (item.eventType === 'SIZE_LIMIT_REACHED' && !includeLimitMarks) continue;

      const labelMap = {
        SESSION_START: 'SESSION START',
        MARKER: 'MARKED TIME',
        SIZE_LIMIT_REACHED: 'SIZE LIMIT REACHED',
        QUIET_SPLIT: 'QUIET SPLIT',
        MANUAL_SPLIT: 'MANUAL SPLIT',
        SESSION_STOP: 'SESSION STOP',
      };
      const label = labelMap[item.eventType] || item.eventType;
      lines.push('');
      lines.push(`--- [${label} @ ${item.sessionFormatted} | Wall ${item.wallTime}] ${item.message} ---`);
      lines.push('');
      continue;
    }

    if (item.kind === 'speech') {
      const spk = item.speakerLabel || item.speaker;
      const spkTag = spk ? ` [${spk}]` : '';
      lines.push(`[${item.sessionFormatted} | ${item.wallTime} | Part #${item.partNumber}]${spkTag} ${item.text}`);
      continue;
    }

    if (item.kind === 'untranscribed_part') {
      lines.push(
        `[${item.sessionFormatted} | ${item.wallTime} | Part #${item.partNumber}] (${item.isActive ? 'Currently recording…' : `Not yet transcribed — ${item.filename}`})`
      );
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/**
 * Group chronological Running Transcript items into natural document paragraphs
 * (splitting on speaker changes, marked times, long pauses, or long monologues).
 */
function buildDocumentBlocks(
  rt,
  { includeSplits = true, includeLimitMarks = false, includeMarkers = true, includeGaps = false } = {}
) {
  const blocks = [];
  let currentPara = null;

  const flushPara = () => {
    if (currentPara && currentPara.text.trim()) {
      blocks.push(currentPara);
    }
    currentPara = null;
  };

  for (const item of rt.items || []) {
    if (item.kind === 'mark') {
      if (item.eventType === 'MARKER' && !includeMarkers) continue;
      if (
        (item.eventType === 'QUIET_SPLIT' || item.eventType === 'MANUAL_SPLIT') &&
        !includeSplits
      ) {
        continue;
      }
      if (item.eventType === 'SIZE_LIMIT_REACHED' && !includeLimitMarks) continue;
      if (item.eventType === 'SESSION_START' || item.eventType === 'SESSION_STOP') continue;

      flushPara();
      blocks.push({ kind: 'mark', item });
      continue;
    }

    if (item.kind === 'untranscribed_part') {
      if (includeGaps) {
        flushPara();
        blocks.push({ kind: 'gap', item });
      }
      continue;
    }

    if (item.kind === 'silence_part') {
      flushPara();
      continue;
    }

    if (item.kind === 'speech') {
      const spkId = item.speaker || null;
      const spkLabel = item.speakerLabel || item.speaker || null;
      const pieceText = String(item.text || '').trim();
      if (!pieceText) continue;

      const shouldStartNew =
        !currentPara ||
        currentPara.speaker !== spkId ||
        (item.sessionMs - currentPara.lastEndMs > 4500) ||
        (currentPara.text.length >= 480 && /[.!?]["']?$/.test(currentPara.text));

      if (shouldStartNew) {
        flushPara();
        currentPara = {
          kind: 'paragraph',
          speaker: spkId,
          speakerLabel: spkLabel,
          startFormatted: item.sessionFormatted,
          wallTime: item.wallTime,
          partNumber: item.partNumber,
          lastEndMs: item.sessionEndMs || item.sessionMs,
          text: pieceText,
        };
      } else {
        currentPara.text = `${currentPara.text} ${pieceText}`;
        currentPara.lastEndMs = Math.max(currentPara.lastEndMs, item.sessionEndMs || item.sessionMs);
      }
    }
  }

  flushPara();
  return blocks;
}

/**
 * Format a Running Transcript as a clean paragraph-based document.
 */
function formatRunningTranscriptDocumentText(
  rt,
  { includeSplits = true, includeLimitMarks = false, includeMarkers = true, includeGaps = false } = {}
) {
  const lines = [];
  const titleLabel =
    rt.sessionName && rt.sessionName !== rt.sessionId
      ? `${rt.sessionName} (${rt.sessionId})`
      : `Session ${rt.sessionId}`;

  lines.push(titleLabel);
  lines.push(
    `Started ${rt.sessionStartWall} · ${rt.transcribedParts}/${rt.totalParts} parts · ${rt.totalDurationFormatted}`
  );
  if (rt.sessionNotes) lines.push(rt.sessionNotes);
  lines.push('');

  const blocks = buildDocumentBlocks(rt, {
    includeSplits,
    includeLimitMarks,
    includeMarkers,
    includeGaps,
  });

  const labelMap = {
    MARKER: 'Marked Time',
    SIZE_LIMIT_REACHED: '20 MB Limit',
    QUIET_SPLIT: 'Quiet Split',
    MANUAL_SPLIT: 'Manual Split',
  };

  for (const b of blocks) {
    if (b.kind === 'mark') {
      const lbl = labelMap[b.item.eventType] || b.item.eventType;
      lines.push(`— ${lbl} @ ${b.item.sessionFormatted} (${b.item.wallTime}) — ${b.item.message}`);
      lines.push('');
    } else if (b.kind === 'gap') {
      lines.push(`[Part #${b.item.partNumber} @ ${b.item.sessionFormatted} — Not yet transcribed]`);
      lines.push('');
    } else if (b.kind === 'paragraph') {
      if (b.speakerLabel) {
        lines.push(`${b.speakerLabel} (${b.startFormatted}):`);
      }
      lines.push(b.text);
      lines.push('');
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

module.exports = {
  listSessions,
  buildRunningTranscript,
  buildDocumentBlocks,
  formatRunningTranscriptText,
  formatRunningTranscriptDocumentText,
};
