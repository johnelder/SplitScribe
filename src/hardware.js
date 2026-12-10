const { execFile } = require('child_process');
const os = require('os');

let cachedHardware = null;

function detectNvidiaGpus() {
  return new Promise((resolve) => {
    execFile(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader'],
      { windowsHide: true, timeout: 3500 },
      (err, stdout) => {
        if (err || !stdout) return resolve([]);
        const gpus = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .map((line) => {
            const [name = 'NVIDIA GPU', memStr = '0 MiB', driver = ''] = line
              .split(',')
              .map((s) => s.trim());
            const memMatch = /(\d+)/.exec(memStr);
            const vramMb = memMatch ? Number(memMatch[1]) : 0;
            return {
              vendor: 'nvidia',
              name,
              vramMb,
              vramGb: Number((vramMb / 1024).toFixed(1)),
              driverVersion: driver,
            };
          });
        resolve(gpus);
      }
    );
  });
}

function detectOnnxBackends() {
  try {
    const ort = require('onnxruntime-node');
    if (typeof ort.listSupportedBackends === 'function') {
      return ort.listSupportedBackends().map((b) => b.name);
    }
  } catch (_err) {
    // ignore
  }
  return ['cpu'];
}

function computeRecommendation({ gpus, ortBackends, cpuCores }) {
  const hasWebGpu = ortBackends.includes('webgpu');
  const hasDml = ortBackends.includes('dml');
  const primaryNvidia = gpus.find((g) => g.vendor === 'nvidia' && g.vramMb >= 4096);

  if (primaryNvidia && hasWebGpu) {
    return {
      recommendedDevice: 'webgpu',
      recommendedDtype: 'q8',
      reason: `${primaryNvidia.name} (${primaryNvidia.vramGb} GB VRAM) detected — WebGPU runs q8/q4/fp32 stably without DirectML q8 crashes.`,
    };
  }

  if (primaryNvidia && hasDml) {
    return {
      recommendedDevice: 'cpu',
      recommendedDtype: 'q8',
      reason: `${primaryNvidia.name} detected, but WebGPU unavailable — CPU q8 recommended for stability.`,
    };
  }

  return {
    recommendedDevice: 'cpu',
    recommendedDtype: 'q8',
    reason: `${cpuCores} CPU logical cores available — CPU q8 is fast and stable.`,
  };
}

/**
 * Detect local CPU, RAM, NVIDIA GPU, and ONNX Runtime execution providers.
 */
async function detectHardware({ force = false } = {}) {
  if (cachedHardware && !force) {
    return cachedHardware;
  }

  const cpus = os.cpus() || [];
  const cpuModel = cpus[0]?.model?.trim() || 'Unknown CPU';
  const cpuCores = cpus.length || 1;
  const totalRamGb = Number((os.totalmem() / (1024 ** 3)).toFixed(1));
  const freeRamGb = Number((os.freemem() / (1024 ** 3)).toFixed(1));

  const [gpus, ortBackends] = await Promise.all([
    detectNvidiaGpus(),
    Promise.resolve(detectOnnxBackends()),
  ]);

  const rec = computeRecommendation({ gpus, ortBackends, cpuCores });

  cachedHardware = {
    platform: process.platform,
    arch: process.arch,
    cpu: {
      model: cpuModel,
      cores: cpuCores,
      recommendedThreads: Math.max(1, Math.min(4, Math.floor(cpuCores / 2))),
    },
    memory: {
      totalRamGb,
      freeRamGb,
    },
    gpus,
    ortBackends,
    ...rec,
    detectedAt: new Date().toISOString(),
  };

  return cachedHardware;
}

/**
 * Resolve 'auto' device setting into a concrete execution provider ('webgpu' | 'cpu' | 'dml').
 */
async function resolveWhisperDevice(requestedDevice, { hardware = null } = {}) {
  if (requestedDevice && requestedDevice !== 'auto') {
    return requestedDevice;
  }
  const hw = hardware || (await detectHardware());
  return hw.recommendedDevice || 'cpu';
}

module.exports = {
  detectHardware,
  resolveWhisperDevice,
};
