const fs = require('fs');
const path = require('path');

const SESSION_FILE_PREFIX_REGEX = /^rec_(\d{8}_\d{6}(?:_\d+)?)_/i;
const SESSION_DIR_NAME_REGEX = /^\d{8}_\d{6}(?:_\d+)?$/;

function sanitizeSessionId(sessionId) {
  return String(sessionId || '').replace(/[^0-9A-Za-z_-]/g, '');
}

function extractSessionIdFromFilename(filename) {
  const safe = path.basename(String(filename || ''));
  const m = SESSION_FILE_PREFIX_REGEX.exec(safe);
  return m ? m[1] : null;
}

function getSessionDir(recordingsDir, sessionId) {
  const safeId = sanitizeSessionId(sessionId);
  if (!safeId) return recordingsDir;
  return path.join(recordingsDir, safeId);
}

function ensureSessionDir(recordingsDir, sessionId) {
  const dir = getSessionDir(recordingsDir, sessionId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Canonical destination path for writing a recording or paired file.
 * Session-scoped files (rec_<sessionId>_*) go inside recordings/<sessionId>/.
 */
function getTargetRecordingPath(recordingsDir, filename) {
  const safeName = path.basename(String(filename || ''));
  const sessionId = extractSessionIdFromFilename(safeName);
  if (sessionId) {
    const dir = ensureSessionDir(recordingsDir, sessionId);
    return path.join(dir, safeName);
  }
  fs.mkdirSync(recordingsDir, { recursive: true });
  return path.join(recordingsDir, safeName);
}

/**
 * Resolve an existing recording/transcript/log file by filename.
 * Checks recordings/<sessionId>/<filename> first, then falls back to recordings/<filename>.
 */
function resolveRecordingPath(recordingsDir, filename) {
  const safeName = path.basename(String(filename || ''));
  if (!safeName) return null;

  const sessionId = extractSessionIdFromFilename(safeName);
  if (sessionId) {
    const nestedPath = path.join(recordingsDir, sessionId, safeName);
    if (fs.existsSync(nestedPath)) {
      return {
        filename: safeName,
        sessionId,
        dir: path.join(recordingsDir, sessionId),
        fullPath: nestedPath,
        url: `/recordings/${encodeURIComponent(sessionId)}/${encodeURIComponent(safeName)}`,
      };
    }
  }

  const flatPath = path.join(recordingsDir, safeName);
  if (fs.existsSync(flatPath)) {
    return {
      filename: safeName,
      sessionId,
      dir: recordingsDir,
      fullPath: flatPath,
      url: `/recordings/${encodeURIComponent(safeName)}`,
    };
  }

  return null;
}

/**
 * Build the public Express /recordings/... URL for a filename.
 */
function buildRecordingUrl(recordingsDir, filename) {
  const resolved = resolveRecordingPath(recordingsDir, filename);
  if (resolved) return resolved.url;
  const safeName = path.basename(String(filename || ''));
  const sessionId = extractSessionIdFromFilename(safeName);
  if (sessionId) {
    return `/recordings/${encodeURIComponent(sessionId)}/${encodeURIComponent(safeName)}`;
  }
  return `/recordings/${encodeURIComponent(safeName)}`;
}

/**
 * List all files in recordings/ (both inside per-session subfolders and any root-level files).
 */
function listAllRecordingFiles(recordingsDir) {
  if (!fs.existsSync(recordingsDir)) return [];
  const results = [];
  const seen = new Set();

  const rootEntries = fs.readdirSync(recordingsDir, { withFileTypes: true });

  // 1) Per-session subfolders first
  for (const entry of rootEntries) {
    if (!entry.isDirectory()) continue;
    const subDirName = entry.name;
    const subDirPath = path.join(recordingsDir, subDirName);
    let subEntries;
    try {
      subEntries = fs.readdirSync(subDirPath, { withFileTypes: true });
    } catch (_e) {
      continue;
    }
    for (const sub of subEntries) {
      if (!sub.isFile()) continue;
      const filename = sub.name;
      if (seen.has(filename)) continue;
      seen.add(filename);
      const sessionId = extractSessionIdFromFilename(filename) || (SESSION_DIR_NAME_REGEX.test(subDirName) ? subDirName : null);
      results.push({
        filename,
        sessionId,
        dir: subDirPath,
        fullPath: path.join(subDirPath, filename),
        url: `/recordings/${encodeURIComponent(subDirName)}/${encodeURIComponent(filename)}`,
      });
    }
  }

  // 2) Any root-level recording files (legacy / non-session)
  for (const entry of rootEntries) {
    if (!entry.isFile()) continue;
    const filename = entry.name;
    if (filename === 'sessions.json' || seen.has(filename)) continue;
    seen.add(filename);
    results.push({
      filename,
      sessionId: extractSessionIdFromFilename(filename),
      dir: recordingsDir,
      fullPath: path.join(recordingsDir, filename),
      url: `/recordings/${encodeURIComponent(filename)}`,
    });
  }

  return results;
}

/**
 * Move any legacy flat rec_<sessionId>_* files in recordings/ into recordings/<sessionId>/.
 */
function migrateLegacyFlatRecordings(recordingsDir) {
  if (!fs.existsSync(recordingsDir)) return { moved: 0, sessions: [] };
  const movedSessions = new Set();
  let moved = 0;

  for (const entry of fs.readdirSync(recordingsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const sessionId = extractSessionIdFromFilename(entry.name);
    if (!sessionId) continue;

    const src = path.join(recordingsDir, entry.name);
    const destDir = ensureSessionDir(recordingsDir, sessionId);
    const dest = path.join(destDir, entry.name);

    if (!fs.existsSync(dest)) {
      fs.renameSync(src, dest);
      moved += 1;
      movedSessions.add(sessionId);
    }
  }

  return { moved, sessions: Array.from(movedSessions) };
}

module.exports = {
  SESSION_FILE_PREFIX_REGEX,
  SESSION_DIR_NAME_REGEX,
  sanitizeSessionId,
  extractSessionIdFromFilename,
  getSessionDir,
  ensureSessionDir,
  getTargetRecordingPath,
  resolveRecordingPath,
  buildRecordingUrl,
  listAllRecordingFiles,
  migrateLegacyFlatRecordings,
};
