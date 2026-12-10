const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

let cachedHardware = null;

function getCudaPythonPath() {
  const rootDir = path.join(__dirname, '..');
  const winPath = path.join(rootDir, '.venv-cuda', 'Scripts', 'python.exe');
  if (fs.existsSync(winPath)) return winPath;
  const posixPath = path.join(rootDir, '.venv-cuda', 'bin', 'python');
  if (fs.existsSync(posixPath)) return posixPath;
  return null;
}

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

function detectFasterWhisperCuda() {
  return new Promise((resolve) => {
    const pyPath = getCudaPythonPath();
    if (!pyPath) {
      return resolve({ available: false, pythonPath: null, cudaDeviceCount: 0 });
    }

    const probeCode = [
      'import json, os, sys',
      'from pathlib import Path',
      'if os.name == "nt":',
      '  nv = Path(sys.prefix) / "Lib" / "site-packages" / "nvidia"',
      '  for s in ("cublas", "cudnn", "cuda_runtime"):',
      '    b = nv / s / "bin"',
      '    if b.is_dir():',
      '      os.add_dll_directory(str(b))',
      '      os.environ["PATH"] = str(b) + os.pathsep + os.environ.get("PATH", "")',
      'import ctranslate2, faster_whisper',
      'print(json.dumps({"count": ctranslate2.get_cuda_device_count(), "ct2": ctranslate2.__version__, "fw": faster_whisper.__version__}))',
    ].join('\n');

    execFile(
      pyPath,
      ['-c', probeCode],
      { windowsHide: true, timeout: 8000 },
      (err, stdout) => {
        if (err || !stdout) {
          return resolve({ available: false, pythonPath: pyPath, cudaDeviceCount: 0 });
        }
        try {
          const parsed = JSON.parse(stdout.trim().split(/\r?\n/).pop());
          resolve({
            available: Number(parsed.count) > 0,
            pythonPath: pyPath,
            cudaDeviceCount: Number(parsed.count) || 0,
            ctranslate2Version: parsed.ct2 || null,
            fasterWhisperVersion: parsed.fw || null,
          });
        } catch (_e) {
          resolve({ available: false, pythonPath: pyPath, cudaDeviceCount: 0 });
        }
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

function computeRecommendation({ gpus, ortBackends, cudaRuntime, cpuCores }) {
  const hasWebGpu = ortBackends.includes('webgpu');
  const primaryNvidia = gpus.find((g) => g.vendor === 'nvidia' && g.vramMb >= 4096);

  if (primaryNvidia && cudaRuntime?.available) {
    return {
      recommendedDevice: 'cuda',
      recommendedDtype: 'q8',
      recommendedCudaComputeType: 'float16',
      recommendedBatchSize: 16,
      reason: `${primaryNvidia.name} (${primaryNvidia.vramGb} GB VRAM) + Native CUDA faster-whisper (${cudaRuntime.ctranslate2Version}) — Tensor Core float16 + batched inference (~1–2s per 2-min file).`,
    };
  }

  if (primaryNvidia && hasWebGpu) {
    return {
      recommendedDevice: 'webgpu',
      recommendedDtype: 'q8',
      recommendedCudaComputeType: 'float16',
      recommendedBatchSize: 16,
      reason: `${primaryNvidia.name} (${primaryNvidia.vramGb} GB VRAM) detected — WebGPU runs q8/q4/fp32 stably without DirectML q8 crashes.`,
    };
  }

  return {
    recommendedDevice: 'cpu',
    recommendedDtype: 'q8',
    recommendedCudaComputeType: 'int8',
    recommendedBatchSize: 8,
    reason: `${cpuCores} CPU logical cores available — CPU q8 is fast and stable.`,
  };
}

/**
 * Detect local CPU, RAM, NVIDIA GPU, Native CUDA faster-whisper, and ONNX backends.
 */
async function detectHardware({ force = false } = {}) {
  if (cachedHardware && !force) {
    return cachedHardware;
  }

  const cpus = os.cpus() || [];
  const cpuModel = cpus[0]?.model?.trim() || 'Unknown CPU';
  const cpuCores = cpus.length || 1;
  const totalRamGb = Number((os.totalmem() / 1024 ** 3).toFixed(1));
  const freeRamGb = Number((os.freemem() / 1024 ** 3).toFixed(1));

  const [gpus, cudaRuntime, ortBackends] = await Promise.all([
    detectNvidiaGpus(),
    detectFasterWhisperCuda(),
    Promise.resolve(detectOnnxBackends()),
  ]);

  const rec = computeRecommendation({ gpus, ortBackends, cudaRuntime, cpuCores });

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
    cudaRuntime,
    ortBackends,
    ...rec,
    detectedAt: new Date().toISOString(),
  };

  return cachedHardware;
}

/**
 * Resolve 'auto' device setting into a concrete execution backend ('cuda' | 'webgpu' | 'cpu' | 'dml').
 */
async function resolveWhisperDevice(requestedDevice, { hardware = null } = {}) {
  if (requestedDevice && requestedDevice !== 'auto') {
    return requestedDevice;
  }
  const hw = hardware || (await detectHardware());
  return hw.recommendedDevice || 'cpu';
}

module.exports = {
  getCudaPythonPath,
  detectHardware,
  resolveWhisperDevice,
};
