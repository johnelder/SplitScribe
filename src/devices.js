const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

/**
 * Parse ffmpeg DirectShow device output on Windows.
 * Handles both modern format:
 *   [dshow @ ...] "Microphone (H300)" (audio)
 *   [dshow @ ...]   Alternative name "@device_cm_..."
 * and legacy format:
 *   [dshow @ ...] DirectShow audio devices
 *   [dshow @ ...]  "Microphone (H300)"
 */
function parseWindowsDshowDevices(stderr) {
  const lines = stderr.split(/\r?\n/);
  const devices = [];
  let inAudioSection = false;
  let lastAudioDevice = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (/DirectShow video devices/i.test(line)) {
      inAudioSection = false;
      lastAudioDevice = null;
      continue;
    }
    if (/DirectShow audio devices/i.test(line)) {
      inAudioSection = true;
      lastAudioDevice = null;
      continue;
    }

    // Modern ffmpeg format: [dshow @ ...] "Name" (audio)
    const modernAudioMatch = line.match(/\]\s+"([^"]+)"\s+\(audio\)\s*$/i);
    if (modernAudioMatch) {
      const name = modernAudioMatch[1];
      lastAudioDevice = {
        id: name,
        name,
        altName: null,
        platform: 'win32',
      };
      devices.push(lastAudioDevice);
      continue;
    }

    // Modern ffmpeg video/none line resets lastAudioDevice
    if (/\]\s+"[^"]+"\s+\((video|none)\)\s*$/i.test(line)) {
      lastAudioDevice = null;
      continue;
    }

    // Alternative name line belonging to the immediately preceding audio device
    const altMatch = line.match(/Alternative name\s+"([^"]+)"/i);
    if (altMatch && lastAudioDevice) {
      lastAudioDevice.altName = altMatch[1];
      lastAudioDevice.id = altMatch[1];
      continue;
    }

    // Legacy format inside DirectShow audio devices section
    if (inAudioSection) {
      const legacyMatch = line.match(/\]\s+"([^"]+)"\s*$/);
      if (legacyMatch && !/Alternative name/i.test(line)) {
        const name = legacyMatch[1];
        lastAudioDevice = {
          id: name,
          name,
          altName: null,
          platform: 'win32',
        };
        devices.push(lastAudioDevice);
      }
    }
  }

  return devices;
}

/**
 * Parse ffmpeg AVFoundation device output on macOS.
 */
function parseMacAvFoundationDevices(stderr) {
  const lines = stderr.split(/\r?\n/);
  const devices = [];
  let inAudioSection = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/AVFoundation video devices:/i.test(line)) {
      inAudioSection = false;
      continue;
    }
    if (/AVFoundation audio devices:/i.test(line)) {
      inAudioSection = true;
      continue;
    }
    if (inAudioSection) {
      const match = line.match(/\[(\d+)\]\s+(.+)$/);
      if (match) {
        devices.push({
          id: `:${match[1]}`,
          name: match[2].trim(),
          altName: null,
          platform: 'darwin',
        });
      }
    }
  }

  return devices;
}

/**
 * Detect local audio recording devices using ffmpeg-static (or system tools on Linux).
 * @returns {Promise<Array<{id: string, name: string, altName: string|null, platform: string}>>}
 */
function listAudioDevices() {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      return reject(new Error('ffmpeg-static binary not found.'));
    }

    const platform = process.platform;

    if (platform === 'win32') {
      execFile(
        ffmpegPath,
        ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'],
        { windowsHide: true, maxBuffer: 1024 * 1024 },
        (_err, _stdout, stderr) => {
          // ffmpeg exits with code 1 on dummy input; stderr has the device list.
          const devices = parseWindowsDshowDevices(stderr || '');
          resolve(devices);
        }
      );
      return;
    }

    if (platform === 'darwin') {
      execFile(
        ffmpegPath,
        ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''],
        { maxBuffer: 1024 * 1024 },
        (_err, _stdout, stderr) => {
          const devices = parseMacAvFoundationDevices(stderr || '');
          resolve(devices);
        }
      );
      return;
    }

    // Linux: try PulseAudio sources via pactl, fallback to ALSA default
    execFile('pactl', ['list', 'short', 'sources'], { maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (!err && stdout) {
        const devices = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .map((line) => {
            const cols = line.split(/\t+/);
            const id = cols[1] || 'default';
            return {
              id,
              name: id,
              altName: null,
              platform: 'linux',
            };
          });
        if (devices.length > 0) {
          return resolve(devices);
        }
      }
      resolve([
        {
          id: 'default',
          name: 'Default Audio Input',
          altName: null,
          platform: 'linux',
        },
      ]);
    });
  });
}

/**
 * Build ffmpeg input arguments for a given device ID and platform.
 */
function buildFfmpegInputArgs(deviceId, { sampleRate = 44100, channels = 2 } = {}) {
  const platform = process.platform;

  if (platform === 'win32') {
    return [
      '-f', 'dshow',
      '-audio_buffer_size', '50',
      '-i', `audio=${deviceId}`,
      '-ac', String(channels),
      '-ar', String(sampleRate),
      '-f', 's16le',
      '-acodec', 'pcm_s16le',
      'pipe:1',
    ];
  }

  if (platform === 'darwin') {
    const inputSpec = deviceId.startsWith(':') ? deviceId : `:${deviceId}`;
    return [
      '-f', 'avfoundation',
      '-i', inputSpec,
      '-ac', String(channels),
      '-ar', String(sampleRate),
      '-f', 's16le',
      '-acodec', 'pcm_s16le',
      'pipe:1',
    ];
  }

  // Linux (PulseAudio)
  return [
    '-f', 'pulse',
    '-i', deviceId || 'default',
    '-ac', String(channels),
    '-ar', String(sampleRate),
    '-f', 's16le',
    '-acodec', 'pcm_s16le',
    'pipe:1',
  ];
}

module.exports = {
  listAudioDevices,
  buildFfmpegInputArgs,
  parseWindowsDshowDevices,
  parseMacAvFoundationDevices,
};
