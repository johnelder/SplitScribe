(function () {
  const initial = window.__INITIAL_STATE__ || {
    status: {},
    logs: [],
    recordings: [],
    llmConfig: {},
    llmPresets: {},
    whisperState: {},
  };

  const STORAGE_KEYS = {
    recorder: 'pieceRecorder.settings.v1',
    llm: 'pieceRecorder.llmConfig.v1',
    whisper: 'pieceRecorder.whisperConfig.v1',
  };

  const DEFAULT_RECORDER_SETTINGS = {
    deviceId: '',
    deviceName: '',
    maxFileSizeMb: 20,
    quietThresholdDb: -40,
    quietDurationMs: 400,
    sampleRate: 44100,
    channels: 2,
    splitsOnlyFilter: false,
  };

  // DOM Elements
  const headerRecDot = document.getElementById('headerRecDot');
  const sseStatus = document.getElementById('sseStatus');
  const stateBadge = document.getElementById('stateBadge');
  const alertBanner = document.getElementById('alertBanner');

  const deviceSelect = document.getElementById('deviceSelect');
  const deviceCount = document.getElementById('deviceCount');
  const refreshDevicesBtn = document.getElementById('refreshDevicesBtn');
  const resetSettingsBtn = document.getElementById('resetSettingsBtn');
  const settingsSavedPill = document.getElementById('settingsSavedPill');

  const maxFileSizeMbInput = document.getElementById('maxFileSizeMb');
  const quietThresholdInput = document.getElementById('quietThresholdDb');
  const quietThresholdVal = document.getElementById('quietThresholdVal');
  const quietDurationInput = document.getElementById('quietDurationMs');
  const sampleRateSelect = document.getElementById('sampleRate');
  const channelsSelect = document.getElementById('channels');

  const startBtn = document.getElementById('startBtn');
  const stopBtn = document.getElementById('stopBtn');
  const markerBtn = document.getElementById('markerBtn');
  const splitBtn = document.getElementById('splitBtn');

  const currentFilenameEl = document.getElementById('currentFilename');
  const sessionElapsedEl = document.getElementById('sessionElapsed');
  const partDisplayEl = document.getElementById('partDisplay');
  const splitCountDisplayEl = document.getElementById('splitCountDisplay');

  const fileSizeTextEl = document.getElementById('fileSizeText');
  const fileSizeBarEl = document.getElementById('fileSizeBar');
  const quietWaitBanner = document.getElementById('quietWaitBanner');
  const waitDurationText = document.getElementById('waitDurationText');
  const quietHoldBar = document.getElementById('quietHoldBar');
  const quietHoldText = document.getElementById('quietHoldText');

  const levelTextEl = document.getElementById('levelText');
  const vuBarEl = document.getElementById('vuBar');
  const vuPeakEl = document.getElementById('vuPeak');
  const vuThresholdLineEl = document.getElementById('vuThresholdLine');

  const levelCanvas = document.getElementById('levelCanvas');
  const canvasCtx = levelCanvas.getContext('2d');

  const splitsOnlyFilter = document.getElementById('splitsOnlyFilter');
  const splitMarkersRibbon = document.getElementById('splitMarkersRibbon');
  const logTableBody = document.getElementById('logTableBody');
  const clearLogsBtn = document.getElementById('clearLogsBtn');
  const exportJsonBtn = document.getElementById('exportJsonBtn');
  const exportCsvBtn = document.getElementById('exportCsvBtn');

  const recordingsListEl = document.getElementById('recordingsList');
  const refreshRecordingsBtn = document.getElementById('refreshRecordingsBtn');

  // LLM Config DOM Elements
  const llmDetails = document.getElementById('llmDetails');
  const llmSummaryBadge = document.getElementById('llmSummaryBadge');
  const llmSavedPill = document.getElementById('llmSavedPill');
  const llmEnabledInput = document.getElementById('llmEnabled');
  const llmProviderSelect = document.getElementById('llmProvider');
  const llmModeHint = document.getElementById('llmModeHint');
  const llmBaseUrlInput = document.getElementById('llmBaseUrl');
  const llmModelInput = document.getElementById('llmModel');
  const llmModelsList = document.getElementById('llmModelsList');
  const llmApiKeyInput = document.getElementById('llmApiKey');
  const llmKeyStatus = document.getElementById('llmKeyStatus');
  const toggleLlmKeyBtn = document.getElementById('toggleLlmKeyBtn');
  const llmTemperatureInput = document.getElementById('llmTemperature');
  const llmSystemPromptInput = document.getElementById('llmSystemPrompt');
  const saveLlmBtn = document.getElementById('saveLlmBtn');
  const testLlmBtn = document.getElementById('testLlmBtn');
  const clearLlmKeyBtn = document.getElementById('clearLlmKeyBtn');
  const llmTestResult = document.getElementById('llmTestResult');

  // Whisper AI DOM Elements
  const openWhisperModalBtn = document.getElementById('openWhisperModalBtn');
  const openWhisperFromRecsBtn = document.getElementById('openWhisperFromRecsBtn');
  const whisperNavDot = document.getElementById('whisperNavDot');
  const whisperNavLabel = document.getElementById('whisperNavLabel');
  const whisperQueueBanner = document.getElementById('whisperQueueBanner');

  const whisperModal = document.getElementById('whisperModal');
  const closeWhisperModalBtn = document.getElementById('closeWhisperModalBtn');
  const doneWhisperModalBtn = document.getElementById('doneWhisperModalBtn');
  const whisperSavedPill = document.getElementById('whisperSavedPill');
  const whisperEnabledInput = document.getElementById('whisperEnabled');
  const whisperAutoTranscribeInput = document.getElementById('whisperAutoTranscribe');
  const whisperDownloadBox = document.getElementById('whisperDownloadBox');
  const whisperDownloadTitle = document.getElementById('whisperDownloadTitle');
  const whisperDownloadPct = document.getElementById('whisperDownloadPct');
  const whisperDownloadBar = document.getElementById('whisperDownloadBar');
  const whisperDownloadFile = document.getElementById('whisperDownloadFile');
  const whisperModelsListEl = document.getElementById('whisperModelsList');
  const whisperDtypeSelect = document.getElementById('whisperDtype');
  const whisperDeviceSelect = document.getElementById('whisperDevice');
  const whisperLanguageSelect = document.getElementById('whisperLanguage');
  const whisperLangHint = document.getElementById('whisperLangHint');
  const whisperTaskSelect = document.getElementById('whisperTask');
  const whisperChunkLengthInput = document.getElementById('whisperChunkLength');
  const whisperStrideLengthInput = document.getElementById('whisperStrideLength');
  const whisperReturnTimestampsInput = document.getElementById('whisperReturnTimestamps');

  // Transcript Modal Elements
  const transcriptModal = document.getElementById('transcriptModal');
  const closeTranscriptModalBtn = document.getElementById('closeTranscriptModalBtn');
  const doneTranscriptModalBtn = document.getElementById('doneTranscriptModalBtn');
  const transcriptModalTitle = document.getElementById('transcriptModalTitle');
  const transcriptModalMeta = document.getElementById('transcriptModalMeta');
  const copyTranscriptBtn = document.getElementById('copyTranscriptBtn');
  const downloadTranscriptTxt = document.getElementById('downloadTranscriptTxt');
  const downloadTranscriptJson = document.getElementById('downloadTranscriptJson');
  const transcriptFullText = document.getElementById('transcriptFullText');
  const transcriptChunksWrap = document.getElementById('transcriptChunksWrap');

  // Client state
  let currentStatus = initial.status || { state: 'idle' };
  let allLogs = Array.isArray(initial.logs) ? initial.logs.slice() : [];
  let recordings = Array.isArray(initial.recordings) ? initial.recordings.slice() : [];
  let serverLlmConfig = initial.llmConfig || {};
  const llmPresets = initial.llmPresets || {};
  let whisperState = initial.whisperState || {
    config: {},
    models: [],
    download: { active: false, status: 'idle' },
    queue: { activeJob: null, pending: [], recentCompleted: [] },
  };
  let currentTranscriptText = '';

  // --- localStorage Helpers ---
  function readStorage(key) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_err) {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (_err) {
      return false;
    }
  }

  const pillTimers = new WeakMap();
  function flashSavedPill(el, text) {
    if (!el) return;
    if (text) el.textContent = text;
    el.classList.add('visible');
    clearTimeout(pillTimers.get(el));
    pillTimers.set(
      el,
      setTimeout(() => {
        el.classList.remove('visible');
      }, 1800)
    );
  }

  function selectDeviceBySaved(saved) {
    if (!saved) return;
    const options = Array.from(deviceSelect.options);
    if (saved.deviceId && options.some((o) => o.value === saved.deviceId)) {
      deviceSelect.value = saved.deviceId;
      return;
    }
    if (saved.deviceName) {
      const byName = options.find((o) => o.getAttribute('data-name') === saved.deviceName);
      if (byName) {
        deviceSelect.value = byName.value;
      }
    }
  }

  function saveRecorderSettings({ silent = false } = {}) {
    const selectedOpt = deviceSelect.options[deviceSelect.selectedIndex];
    const payload = {
      deviceId: deviceSelect.value || '',
      deviceName: selectedOpt ? selectedOpt.getAttribute('data-name') || selectedOpt.textContent : '',
      maxFileSizeMb: Number(maxFileSizeMbInput.value) || DEFAULT_RECORDER_SETTINGS.maxFileSizeMb,
      quietThresholdDb: Number(quietThresholdInput.value),
      quietDurationMs: Number(quietDurationInput.value) || DEFAULT_RECORDER_SETTINGS.quietDurationMs,
      sampleRate: Number(sampleRateSelect.value) || DEFAULT_RECORDER_SETTINGS.sampleRate,
      channels: Number(channelsSelect.value) === 1 ? 1 : 2,
      splitsOnlyFilter: Boolean(splitsOnlyFilter.checked),
    };
    writeStorage(STORAGE_KEYS.recorder, payload);
    if (!silent) {
      flashSavedPill(settingsSavedPill, 'Saved locally');
    }
  }

  function loadRecorderSettings() {
    const saved = readStorage(STORAGE_KEYS.recorder);
    if (!saved) return;

    selectDeviceBySaved(saved);
    if (Number.isFinite(Number(saved.maxFileSizeMb)) && Number(saved.maxFileSizeMb) > 0) {
      maxFileSizeMbInput.value = String(saved.maxFileSizeMb);
    }
    if (Number.isFinite(Number(saved.quietThresholdDb))) {
      quietThresholdInput.value = String(saved.quietThresholdDb);
    }
    if (Number.isFinite(Number(saved.quietDurationMs)) && Number(saved.quietDurationMs) >= 50) {
      quietDurationInput.value = String(saved.quietDurationMs);
    }
    if ([16000, 22050, 44100, 48000].includes(Number(saved.sampleRate))) {
      sampleRateSelect.value = String(saved.sampleRate);
    }
    if (Number(saved.channels) === 1 || Number(saved.channels) === 2) {
      channelsSelect.value = String(saved.channels);
    }
    if (typeof saved.splitsOnlyFilter === 'boolean') {
      splitsOnlyFilter.checked = saved.splitsOnlyFilter;
    }
  }

  function resetRecorderSettings() {
    maxFileSizeMbInput.value = String(DEFAULT_RECORDER_SETTINGS.maxFileSizeMb);
    quietThresholdInput.value = String(DEFAULT_RECORDER_SETTINGS.quietThresholdDb);
    quietDurationInput.value = String(DEFAULT_RECORDER_SETTINGS.quietDurationMs);
    sampleRateSelect.value = String(DEFAULT_RECORDER_SETTINGS.sampleRate);
    channelsSelect.value = String(DEFAULT_RECORDER_SETTINGS.channels);
    splitsOnlyFilter.checked = DEFAULT_RECORDER_SETTINGS.splitsOnlyFilter;
    saveRecorderSettings();
    scheduleLiveQuietUpdate();
    updateStatusUI(currentStatus);
    renderLogs();
  }

  // --- LLM Config UI & Persistence ---
  function getLlmFormValues() {
    return {
      enabled: Boolean(llmEnabledInput.checked),
      provider: llmProviderSelect.value,
      baseUrl: llmBaseUrlInput.value.trim(),
      model: llmModelInput.value.trim(),
      apiKey: llmApiKeyInput.value.trim(),
      temperature: Number(llmTemperatureInput.value),
      systemPrompt: llmSystemPromptInput.value,
    };
  }

  function updateLlmSummaryUI() {
    const providerKey = llmProviderSelect.value;
    const preset = llmPresets[providerKey];
    if (preset) {
      llmModeHint.textContent =
        preset.mode === 'local'
          ? 'Mode: Local endpoint (no external cloud required)'
          : 'Mode: External cloud API (API key required)';
    }
    if (llmEnabledInput.checked) {
      const label = preset ? preset.label : providerKey;
      llmSummaryBadge.textContent = llmModelInput.value.trim()
        ? `${label} · ${llmModelInput.value.trim()}`
        : label;
      llmSummaryBadge.classList.add('connected');
    } else {
      llmSummaryBadge.textContent = 'Not enabled';
      llmSummaryBadge.classList.remove('connected');
    }

    if (llmApiKeyInput.value.trim()) {
      llmKeyStatus.textContent = '(entered locally)';
    } else if (serverLlmConfig.hasApiKey) {
      llmKeyStatus.textContent = `(stored on server: ${serverLlmConfig.apiKeyPreview})`;
    } else {
      llmKeyStatus.textContent = preset?.requiresApiKey ? '(required)' : '(optional for local)';
    }
  }

  function saveLlmSettingsLocal({ silent = false } = {}) {
    const vals = getLlmFormValues();
    writeStorage(STORAGE_KEYS.llm, {
      ...vals,
      panelOpen: Boolean(llmDetails.open),
    });
    updateLlmSummaryUI();
    if (!silent) {
      flashSavedPill(llmSavedPill, 'Saved locally');
    }
  }

  function loadLlmSettingsLocal() {
    const saved = readStorage(STORAGE_KEYS.llm);
    if (!saved) {
      updateLlmSummaryUI();
      return;
    }

    if (typeof saved.enabled === 'boolean') llmEnabledInput.checked = saved.enabled;
    if (saved.provider && llmPresets[saved.provider]) llmProviderSelect.value = saved.provider;
    if (typeof saved.baseUrl === 'string' && saved.baseUrl) llmBaseUrlInput.value = saved.baseUrl;
    if (typeof saved.model === 'string') llmModelInput.value = saved.model;
    if (typeof saved.apiKey === 'string' && saved.apiKey) llmApiKeyInput.value = saved.apiKey;
    if (Number.isFinite(Number(saved.temperature))) llmTemperatureInput.value = String(saved.temperature);
    if (typeof saved.systemPrompt === 'string') llmSystemPromptInput.value = saved.systemPrompt;
    if (saved.panelOpen) llmDetails.open = true;

    updateLlmSummaryUI();
  }

  function showLlmTestResult(ok, message) {
    llmTestResult.classList.remove('hidden', 'ok', 'err');
    llmTestResult.classList.add(ok ? 'ok' : 'err');
    llmTestResult.textContent = message;
  }

  async function saveLlmToServer() {
    saveLlmBtn.disabled = true;
    try {
      const vals = getLlmFormValues();
      const payload = {
        enabled: vals.enabled,
        provider: vals.provider,
        baseUrl: vals.baseUrl,
        model: vals.model,
        temperature: vals.temperature,
        systemPrompt: vals.systemPrompt,
      };
      // Only send apiKey if user entered a value (so blank keeps existing server key)
      if (vals.apiKey) {
        payload.apiKey = vals.apiKey;
      }
      const data = await apiRequest('/api/llm/config', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      serverLlmConfig = data.config;
      saveLlmSettingsLocal({ silent: true });
      flashSavedPill(llmSavedPill, 'Saved to server & local');
      showLlmTestResult(true, 'LLM configuration saved to server (config/llm.config.json) and browser localStorage.');
    } catch (err) {
      showLlmTestResult(false, `Failed to save LLM config: ${err.message}`);
    } finally {
      saveLlmBtn.disabled = false;
    }
  }

  async function clearLlmApiKey() {
    llmApiKeyInput.value = '';
    saveLlmSettingsLocal({ silent: true });
    try {
      const data = await apiRequest('/api/llm/config', {
        method: 'POST',
        body: JSON.stringify({ clearApiKey: true }),
      });
      serverLlmConfig = data.config;
      updateLlmSummaryUI();
      showLlmTestResult(true, 'API key cleared from browser localStorage and server config.');
    } catch (err) {
      showLlmTestResult(false, `Failed to clear API key: ${err.message}`);
    }
  }

  async function testLlmEndpoint() {
    testLlmBtn.disabled = true;
    showLlmTestResult(true, 'Testing LLM API connection…');
    try {
      const vals = getLlmFormValues();
      const payload = {
        provider: vals.provider,
        baseUrl: vals.baseUrl,
        model: vals.model,
      };
      if (vals.apiKey) {
        payload.apiKey = vals.apiKey;
      }
      const res = await fetch('/api/llm/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!data.ok) {
        showLlmTestResult(false, data.error || 'Connection test failed.');
        return;
      }
      if (Array.isArray(data.models) && data.models.length > 0) {
        llmModelsList.innerHTML = data.models
          .map((m) => `<option value="${escapeHtml(m)}"></option>`)
          .join('');
        if (!llmModelInput.value.trim()) {
          llmModelInput.value = data.models[0];
          saveLlmSettingsLocal({ silent: true });
        }
      }
      const preview =
        Array.isArray(data.models) && data.models.length > 0
          ? ` Sample models: ${data.models.slice(0, 5).join(', ')}`
          : '';
      showLlmTestResult(true, `${data.message}${preview}`);
    } catch (err) {
      showLlmTestResult(false, `Test request failed: ${err.message}`);
    } finally {
      testLlmBtn.disabled = false;
    }
  }

  // Rolling canvas history (last 300 frames ~ 15 seconds at 20Hz)
  const MAX_HISTORY = 300;
  const levelHistory = []; // { rmsDb, peakDb, isQuiet, marker?: { type, label } }
  let pendingCanvasMarker = null;

  // Helpers
  function dbToPct(db) {
    const clamped = Math.max(-96, Math.min(0, Number(db) || -96));
    return ((clamped + 96) / 96) * 100;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatDurationMs(ms) {
    const safe = Math.max(0, Math.floor(ms || 0));
    const hours = String(Math.floor(safe / 3600000)).padStart(2, '0');
    const minutes = String(Math.floor((safe % 3600000) / 60000)).padStart(2, '0');
    const seconds = String(Math.floor((safe % 60000) / 1000)).padStart(2, '0');
    const millis = String(safe % 1000).padStart(3, '0');
    return `${hours}:${minutes}:${seconds}.${millis}`;
  }

  function showAlert(msg) {
    if (!msg) {
      alertBanner.classList.add('hidden');
      alertBanner.textContent = '';
      return;
    }
    alertBanner.textContent = msg;
    alertBanner.classList.remove('hidden');
  }

  function updateThresholdIndicator(db) {
    quietThresholdVal.textContent = `${db} dB`;
    vuThresholdLineEl.style.left = `${dbToPct(db)}%`;
  }

  function updateStatusUI(status) {
    currentStatus = status;
    const isIdle = status.state === 'idle';
    const isWaiting = status.state === 'waiting_for_quiet';

    // Header badge & dot
    headerRecDot.className = `rec-dot ${status.state}`;
    stateBadge.className = `state-badge state-${status.state}`;
    stateBadge.textContent =
      status.state === 'idle'
        ? 'IDLE'
        : isWaiting
          ? 'WAITING FOR QUIET'
          : 'RECORDING';

    // Button states
    startBtn.disabled = !isIdle || !deviceSelect.value;
    stopBtn.disabled = isIdle;
    markerBtn.disabled = isIdle;
    splitBtn.disabled = isIdle;
    deviceSelect.disabled = !isIdle;
    refreshDevicesBtn.disabled = !isIdle;
    resetSettingsBtn.disabled = !isIdle;
    maxFileSizeMbInput.disabled = !isIdle;
    sampleRateSelect.disabled = !isIdle;
    channelsSelect.disabled = !isIdle;

    // Metrics
    currentFilenameEl.textContent = status.currentFilename || '—';
    sessionElapsedEl.textContent = status.sessionElapsedFormatted || '00:00:00.000';
    partDisplayEl.textContent =
      status.partNumber > 0
        ? `Part #${status.partNumber} (${formatDurationMs(status.currentFileDurationMs)})`
        : '—';
    splitCountDisplayEl.textContent = String(status.splitCount || 0);

    // File size bar
    const inputMaxBytes = (Number(maxFileSizeMbInput.value) || 20) * 1024 * 1024;
    const maxBytes = isIdle ? inputMaxBytes : status.maxFileSizeBytes || inputMaxBytes;
    const curBytes = status.currentFileBytes || 0;
    const pct = maxBytes > 0 ? (curBytes / maxBytes) * 100 : 0;
    fileSizeTextEl.textContent = `${formatBytes(curBytes)} / ${formatBytes(maxBytes)} (${pct.toFixed(1)}%)`;
    fileSizeBarEl.style.width = `${Math.min(100, pct)}%`;
    fileSizeBarEl.classList.toggle('over-limit', curBytes >= maxBytes);

    // Quiet wait panel
    if (isWaiting) {
      quietWaitBanner.classList.remove('hidden');
      waitDurationText.textContent = `waiting ${formatDurationMs(status.waitAfterLimitMs)}`;
      const holdPct = Math.min(
        100,
        ((status.quietAccumulatedMs || 0) / (status.quietDurationMs || 400)) * 100
      );
      quietHoldBar.style.width = `${holdPct}%`;
      quietHoldText.textContent = `${status.quietAccumulatedMs || 0} / ${status.quietDurationMs || 400} ms`;
    } else {
      quietWaitBanner.classList.add('hidden');
    }

    // VU Meter
    const rmsDb = isIdle ? -96 : status.rmsDb;
    const peakDb = isIdle ? -96 : status.peakDb;
    levelTextEl.textContent = isIdle
      ? '-96.0 dBFS'
      : `${rmsDb.toFixed(1)} dBFS (peak ${peakDb.toFixed(1)})${status.isQuiet ? ' · QUIET' : ''}`;
    vuBarEl.style.width = `${dbToPct(rmsDb)}%`;
    vuPeakEl.style.left = `${dbToPct(peakDb)}%`;
    updateThresholdIndicator(isIdle ? Number(quietThresholdInput.value) : (status.quietThresholdDb ?? Number(quietThresholdInput.value)));
  }

  function pushTelemetryFrame(status) {
    levelHistory.push({
      rmsDb: status.rmsDb,
      peakDb: status.peakDb,
      isQuiet: status.isQuiet,
      state: status.state,
      marker: pendingCanvasMarker,
    });
    pendingCanvasMarker = null;

    if (levelHistory.length > MAX_HISTORY) {
      levelHistory.shift();
    }
    drawTimeline();
  }

  function drawTimeline() {
    const w = levelCanvas.width;
    const h = levelCanvas.height;
    canvasCtx.clearRect(0, 0, w, h);

    // Background grid
    canvasCtx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
    canvasCtx.lineWidth = 1;
    for (const db of [-20, -40, -60, -80]) {
      const y = h - (dbToPct(db) / 100) * h;
      canvasCtx.beginPath();
      canvasCtx.moveTo(0, y);
      canvasCtx.lineTo(w, y);
      canvasCtx.stroke();
    }

    // Bars for rolling RMS history
    const barStep = w / MAX_HISTORY;
    const startIdx = Math.max(0, MAX_HISTORY - levelHistory.length);

    for (let i = 0; i < levelHistory.length; i++) {
      const item = levelHistory[i];
      const x = (startIdx + i) * barStep;
      const barH = (dbToPct(item.rmsDb) / 100) * h;

      if (item.state === 'waiting_for_quiet') {
        canvasCtx.fillStyle = item.isQuiet
          ? 'rgba(16, 185, 129, 0.85)'
          : 'rgba(245, 158, 11, 0.78)';
      } else {
        canvasCtx.fillStyle = item.isQuiet
          ? 'rgba(59, 130, 246, 0.45)'
          : 'rgba(59, 130, 246, 0.85)';
      }

      canvasCtx.fillRect(x, h - barH, Math.max(1.5, barStep - 0.5), barH);

      // Draw vertical split / limit / marker lines
      if (item.marker) {
        const color =
          item.marker.type === 'QUIET_SPLIT'
            ? '#10b981'
            : item.marker.type === 'SIZE_LIMIT_REACHED'
              ? '#f59e0b'
              : '#06b6d4';

        canvasCtx.save();
        canvasCtx.strokeStyle = color;
        canvasCtx.lineWidth = 2;
        if (item.marker.type === 'SIZE_LIMIT_REACHED') {
          canvasCtx.setLineDash([4, 3]);
        }
        canvasCtx.beginPath();
        canvasCtx.moveTo(x, 0);
        canvasCtx.lineTo(x, h);
        canvasCtx.stroke();

        canvasCtx.fillStyle = color;
        canvasCtx.font = 'bold 10px monospace';
        canvasCtx.fillText(item.marker.label, Math.min(w - 70, x + 4), 12);
        canvasCtx.restore();
      }
    }

    // Quiet threshold horizontal dashed line
    const threshDb = Number(quietThresholdInput.value);
    const threshY = h - (dbToPct(threshDb) / 100) * h;
    canvasCtx.save();
    canvasCtx.strokeStyle = 'rgba(245, 158, 11, 0.9)';
    canvasCtx.lineWidth = 1.5;
    canvasCtx.setLineDash([5, 4]);
    canvasCtx.beginPath();
    canvasCtx.moveTo(0, threshY);
    canvasCtx.lineTo(w, threshY);
    canvasCtx.stroke();
    canvasCtx.fillStyle = 'rgba(245, 158, 11, 0.95)';
    canvasCtx.font = '10px monospace';
    canvasCtx.fillText(`Quiet <= ${threshDb} dBFS`, 6, Math.max(12, threshY - 4));
    canvasCtx.restore();
  }

  function eventLabel(type) {
    const map = {
      SESSION_START: 'START',
      SIZE_LIMIT_REACHED: 'SIZE LIMIT',
      QUIET_SPLIT: 'QUIET SPLIT',
      MANUAL_SPLIT: 'MANUAL SPLIT',
      MARKER: 'MARKER',
      SETTINGS_UPDATED: 'SETTINGS',
      WHISPER_QUEUED: 'WHISPER QUEUE',
      WHISPER_TRANSCRIBED: 'TRANSCRIBED',
      SESSION_STOP: 'STOP',
      ERROR: 'ERROR',
    };
    return map[type] || type;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function buildLogMeta(entry) {
    const d = entry.details || {};
    if (entry.type === 'QUIET_SPLIT' || entry.type === 'MANUAL_SPLIT') {
      const parts = [];
      if (d.closedFile) {
        parts.push(`Closed: ${d.closedFile.filename} (${formatBytes(d.closedFile.bytes)}, ${d.closedFile.durationFormatted})`);
      }
      if (d.newFile) {
        parts.push(`Opened: ${d.newFile.filename}`);
      }
      if (entry.type === 'QUIET_SPLIT') {
        parts.push(`Quiet: ${d.quietDb} dBFS (${d.quietHoldMs} ms)`);
        parts.push(`Waited after limit: ${d.waitAfterLimitFormatted}`);
      }
      return parts.join(' | ');
    }
    if (entry.type === 'SIZE_LIMIT_REACHED') {
      return `File duration: ${d.fileDurationFormatted || '—'} | Waiting for <= ${d.quietThresholdDb} dBFS for ${d.quietDurationMs} ms`;
    }
    if (entry.type === 'SESSION_START') {
      return `Limit: ${d.maxFileSizeMb} MB | Quiet: <= ${d.quietThresholdDb} dBFS (${d.quietDurationMs} ms) | ${d.sampleRate} Hz ${d.channels === 1 ? 'Mono' : 'Stereo'}`;
    }
    if (entry.type === 'MARKER') {
      return `Part #${d.partNumber || '—'} (${d.filename || '—'}) | ${formatBytes(d.currentFileBytes || 0)} | ${d.rmsDb} dBFS`;
    }
    return '';
  }

  function renderSplitRibbon() {
    const splits = allLogs.filter(
      (e) => e.type === 'QUIET_SPLIT' || e.type === 'MANUAL_SPLIT'
    );
    if (splits.length === 0) {
      splitMarkersRibbon.classList.add('hidden');
      splitMarkersRibbon.innerHTML = '';
      return;
    }

    splitMarkersRibbon.classList.remove('hidden');
    splitMarkersRibbon.innerHTML = splits
      .map((s, idx) => {
        const partLabel = s.details?.closedFile?.partNumber
          ? `Part #${s.details.closedFile.partNumber}→#${s.details?.newFile?.partNumber}`
          : `Split #${idx + 1}`;
        return `<span class="split-chip">✂ ${escapeHtml(partLabel)} @ ${escapeHtml(s.sessionElapsedFormatted)} (${escapeHtml(s.wallTime)})</span>`;
      })
      .join('');
  }

  function renderLogs() {
    renderSplitRibbon();

    const onlySplits = splitsOnlyFilter.checked;
    const visible = onlySplits
      ? allLogs.filter((e) =>
          ['SIZE_LIMIT_REACHED', 'QUIET_SPLIT', 'MANUAL_SPLIT', 'MARKER'].includes(e.type)
        )
      : allLogs;

    if (visible.length === 0) {
      logTableBody.innerHTML = `
        <tr class="empty-row">
          <td colspan="5">${onlySplits ? 'No splits or markers logged yet.' : 'No events logged yet. Select a recording device and click Start Recording.'}</td>
        </tr>`;
      return;
    }

    // Newest first so live splits are immediately visible at the top
    const rows = visible
      .slice()
      .reverse()
      .map((entry) => {
        const meta = buildLogMeta(entry);
        return `
          <tr class="row-${escapeHtml(entry.type)}">
            <td class="mono">${entry.id}</td>
            <td><span class="ev-badge ev-${escapeHtml(entry.type)}">${escapeHtml(eventLabel(entry.type))}</span></td>
            <td class="mono">${escapeHtml(entry.wallTime)}</td>
            <td class="mono">${escapeHtml(entry.sessionElapsedFormatted)}</td>
            <td>
              <div>${escapeHtml(entry.message)}</div>
              ${meta ? `<span class="log-meta">${escapeHtml(meta)}</span>` : ''}
            </td>
          </tr>`;
      })
      .join('');

    logTableBody.innerHTML = rows;
  }

  function renderRecordings(list) {
    recordings = list || [];
    if (recordings.length === 0) {
      recordingsListEl.innerHTML = '<div class="empty-state">No recordings saved yet.</div>';
      return;
    }

    recordingsListEl.innerHTML = recordings
      .map((rec) => {
        const isAudio = rec.type === 'audio';
        const formatTag =
          isAudio && rec.sampleRate
            ? `${rec.sampleRate} Hz ${rec.channels === 1 ? 'Mono' : 'Stereo'}`
            : isAudio
              ? 'Active capture'
              : 'Session timing log (JSON)';

        const isTranscribing =
          whisperState.queue?.activeJob?.filename === rec.filename;
        const isQueued =
          Array.isArray(whisperState.queue?.pending) &&
          whisperState.queue.pending.some((j) => j.filename === rec.filename);

        let whisperButtonsHtml = '';
        if (isAudio && !rec.isActive) {
          if (isTranscribing) {
            whisperButtonsHtml = '<span class="ev-badge ev-WHISPER_QUEUED">TRANSCRIBING…</span>';
          } else if (isQueued) {
            whisperButtonsHtml = '<span class="ev-badge ev-WHISPER_QUEUED">QUEUED</span>';
          } else if (rec.hasTranscript) {
            whisperButtonsHtml = `
              <button type="button" class="btn btn-secondary btn-sm" data-view-transcript="${escapeHtml(rec.filename)}">View Transcript</button>
              <button type="button" class="btn btn-ghost btn-sm" data-transcribe="${escapeHtml(rec.filename)}" title="Re-run Whisper with current settings">Re-transcribe</button>`;
          } else {
            whisperButtonsHtml = `<button type="button" class="btn btn-secondary btn-sm" data-transcribe="${escapeHtml(rec.filename)}">Transcribe</button>`;
          }
        }

        return `
          <div class="rec-item ${rec.isActive ? 'active' : ''}">
            <div class="rec-info">
              <span class="rec-name">${escapeHtml(rec.filename)}</span>
              <span class="rec-sub">${escapeHtml(rec.sizeFormatted)} · ${escapeHtml(rec.durationFormatted)} · ${escapeHtml(formatTag)}${rec.hasTranscript ? ' · ✓ Transcribed' : ''}</span>
            </div>
            <div class="rec-actions">
              ${
                isAudio && !rec.isActive
                  ? `<audio controls preload="none" src="${escapeHtml(rec.url)}"></audio>`
                  : ''
              }
              ${whisperButtonsHtml}
              ${
                !rec.isActive
                  ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(rec.url)}" download="${escapeHtml(rec.filename)}">Download</a>
                     <button type="button" class="btn btn-danger-ghost btn-sm" data-delete="${escapeHtml(rec.filename)}">Delete</button>`
                  : '<span class="ev-badge ev-SESSION_START">RECORDING</span>'
              }
            </div>
          </div>`;
      })
      .join('');
  }

  // --- API Helpers ---
  async function apiRequest(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  async function refreshDevices() {
    refreshDevicesBtn.disabled = true;
    showAlert(null);
    try {
      const prevSelected = deviceSelect.value;
      const data = await apiRequest('/api/devices');
      deviceCount.textContent = String(data.devices.length);
      if (data.devices.length === 0) {
        deviceSelect.innerHTML = '<option value="">No recording devices detected</option>';
      } else {
        deviceSelect.innerHTML = data.devices
          .map(
            (d) =>
              `<option value="${escapeHtml(d.id)}" data-name="${escapeHtml(d.name)}">${escapeHtml(d.name)}</option>`
          )
          .join('');
        if (prevSelected && data.devices.some((d) => d.id === prevSelected)) {
          deviceSelect.value = prevSelected;
        } else {
          selectDeviceBySaved(readStorage(STORAGE_KEYS.recorder));
        }
      }
      saveRecorderSettings({ silent: true });
      updateStatusUI(currentStatus);
    } catch (err) {
      showAlert(`Could not refresh devices: ${err.message}`);
    } finally {
      refreshDevicesBtn.disabled = currentStatus.state !== 'idle';
    }
  }

  async function startRecording() {
    showAlert(null);
    const selectedOpt = deviceSelect.options[deviceSelect.selectedIndex];
    const deviceId = deviceSelect.value;
    const deviceName = selectedOpt ? selectedOpt.getAttribute('data-name') || selectedOpt.textContent : '';
    if (!deviceId) {
      showAlert('Please select a recording device first.');
      return;
    }

    try {
      startBtn.disabled = true;
      await apiRequest('/api/record/start', {
        method: 'POST',
        body: JSON.stringify({
          deviceId,
          deviceName,
          maxFileSizeMb: Number(maxFileSizeMbInput.value),
          quietThresholdDb: Number(quietThresholdInput.value),
          quietDurationMs: Number(quietDurationInput.value),
          sampleRate: Number(sampleRateSelect.value),
          channels: Number(channelsSelect.value),
        }),
      });
    } catch (err) {
      showAlert(err.message);
      updateStatusUI(currentStatus);
    }
  }

  async function stopRecording() {
    showAlert(null);
    try {
      stopBtn.disabled = true;
      await apiRequest('/api/record/stop', { method: 'POST' });
    } catch (err) {
      showAlert(err.message);
    }
  }

  async function dropMarker() {
    try {
      await apiRequest('/api/record/marker', {
        method: 'POST',
        body: JSON.stringify({ note: 'Manual timing marker' }),
      });
    } catch (err) {
      showAlert(err.message);
    }
  }

  async function forceSplit() {
    try {
      await apiRequest('/api/record/split', { method: 'POST' });
    } catch (err) {
      showAlert(err.message);
    }
  }

  let liveSettingsTimer = null;
  function scheduleLiveQuietUpdate() {
    updateThresholdIndicator(Number(quietThresholdInput.value));
    drawTimeline();

    if (currentStatus.state === 'idle') return;
    clearTimeout(liveSettingsTimer);
    liveSettingsTimer = setTimeout(async () => {
      try {
        await apiRequest('/api/record/settings', {
          method: 'POST',
          body: JSON.stringify({
            quietThresholdDb: Number(quietThresholdInput.value),
            quietDurationMs: Number(quietDurationInput.value),
          }),
        });
      } catch (_err) {
        // ignore transient errors
      }
    }, 200);
  }

  function downloadBlob(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  // --- Whisper AI Settings Modal, Downloader & Transcript Viewer ---
  function formatSecondsClock(seconds) {
    const safe = Math.max(0, Number(seconds) || 0);
    const m = String(Math.floor(safe / 60)).padStart(2, '0');
    const s = (safe % 60).toFixed(2).padStart(5, '0');
    return `${m}:${s}`;
  }

  function openModal(el) {
    el.classList.remove('hidden');
  }

  function closeModal(el) {
    el.classList.add('hidden');
  }

  function getWhisperFormValues() {
    return {
      enabled: Boolean(whisperEnabledInput.checked),
      autoTranscribe: Boolean(whisperAutoTranscribeInput.checked),
      modelId: whisperState.config?.modelId || 'onnx-community/whisper-base.en',
      dtype: whisperDtypeSelect.value,
      device: whisperDeviceSelect.value,
      language: whisperLanguageSelect.value,
      task: whisperTaskSelect.value,
      returnTimestamps: Boolean(whisperReturnTimestampsInput.checked),
      chunkLengthS: Number(whisperChunkLengthInput.value) || 30,
      strideLengthS: Number(whisperStrideLengthInput.value) || 5,
    };
  }

  function applyWhisperFormFromConfig(cfg) {
    if (!cfg) return;
    whisperEnabledInput.checked = Boolean(cfg.enabled);
    whisperAutoTranscribeInput.checked = Boolean(cfg.autoTranscribe);
    if (cfg.dtype) whisperDtypeSelect.value = cfg.dtype;
    if (cfg.device) whisperDeviceSelect.value = cfg.device;
    if (cfg.language) whisperLanguageSelect.value = cfg.language;
    if (cfg.task) whisperTaskSelect.value = cfg.task;
    whisperReturnTimestampsInput.checked = cfg.returnTimestamps !== false;
    if (cfg.chunkLengthS) whisperChunkLengthInput.value = String(cfg.chunkLengthS);
    if (cfg.strideLengthS !== undefined) whisperStrideLengthInput.value = String(cfg.strideLengthS);
    updateWhisperLanguageLock();
  }

  function updateWhisperLanguageLock() {
    const selectedId = whisperState.config?.modelId || '';
    const isEnOnly = selectedId.endsWith('.en');
    whisperLanguageSelect.disabled = isEnOnly;
    whisperTaskSelect.disabled = isEnOnly;
    whisperLangHint.textContent = isEnOnly
      ? 'English-only (.en) model selected — language & task locked to English transcribe'
      : 'Auto-detect works on all multilingual Whisper models';
  }

  function updateWhisperNavUI() {
    const cfg = whisperState.config || {};
    const dl = whisperState.download || {};
    const q = whisperState.queue || {};
    const selectedModel = (whisperState.models || []).find((m) => m.id === cfg.modelId);
    const shortName = selectedModel ? selectedModel.name : (cfg.modelId || 'Whisper');

    whisperNavDot.className = 'whisper-dot';
    if (dl.active) {
      whisperNavDot.classList.add('busy');
      whisperNavLabel.textContent = `Whisper · Downloading ${dl.overallPct || 0}%`;
    } else if (q.activeJob) {
      whisperNavDot.classList.add('busy');
      whisperNavLabel.textContent = `Whisper · Transcribing…`;
    } else if (cfg.enabled) {
      whisperNavDot.classList.add('active');
      whisperNavLabel.textContent = `Whisper · ${shortName}`;
    } else {
      whisperNavLabel.textContent = `Whisper AI`;
    }
  }

  function renderWhisperDownloadBox() {
    const dl = whisperState.download || {};
    if (dl.active) {
      whisperDownloadBox.classList.remove('hidden', 'error', 'ready');
      whisperDownloadTitle.textContent = `Downloading ${dl.modelId}…`;
      whisperDownloadPct.textContent = `${dl.overallPct || 0}%`;
      whisperDownloadBar.style.width = `${dl.overallPct || 0}%`;
      whisperDownloadFile.textContent = dl.file ? `File: ${dl.file} (${dl.progress || 0}%)` : '';
    } else if (dl.status === 'error' && dl.error) {
      whisperDownloadBox.classList.remove('hidden', 'ready');
      whisperDownloadBox.classList.add('error');
      whisperDownloadTitle.textContent = `Download failed (${dl.modelId || ''})`;
      whisperDownloadPct.textContent = 'Error';
      whisperDownloadBar.style.width = '0%';
      whisperDownloadFile.textContent = dl.error;
    } else if (dl.status === 'ready' && dl.modelId) {
      whisperDownloadBox.classList.remove('hidden', 'error');
      whisperDownloadBox.classList.add('ready');
      whisperDownloadTitle.textContent = `Model ready: ${dl.modelId}`;
      whisperDownloadPct.textContent = '100%';
      whisperDownloadBar.style.width = '100%';
      whisperDownloadFile.textContent = 'Cached locally in models/whisper/';
    } else {
      whisperDownloadBox.classList.add('hidden');
    }
  }

  function renderWhisperQueueBanner() {
    const q = whisperState.queue || {};
    const pendingCount = Array.isArray(q.pending) ? q.pending.length : 0;
    if (!q.activeJob && pendingCount === 0) {
      whisperQueueBanner.classList.add('hidden');
      whisperQueueBanner.innerHTML = '';
      return;
    }
    whisperQueueBanner.classList.remove('hidden');
    const activeText = q.activeJob
      ? `<strong>Transcribing:</strong> <span class="mono">${escapeHtml(q.activeJob.filename)}</span> (${escapeHtml(q.activeJob.modelId)})`
      : 'Preparing next Whisper job…';
    const queueText = pendingCount > 0 ? `<span>· ${pendingCount} piece(s) queued</span>` : '';
    whisperQueueBanner.innerHTML = `<span class="pulse-dot"></span> ${activeText} ${queueText}`;
  }

  function renderWhisperModels() {
    const models = whisperState.models || [];
    const selectedId = whisperState.config?.modelId;
    const dl = whisperState.download || {};

    whisperModelsListEl.innerHTML = models
      .map((m) => {
        const isSelected = m.id === selectedId;
        const isDownloadingThis = dl.active && dl.modelId === m.id;
        return `
          <div class="model-row ${isSelected ? 'selected' : ''}">
            <label class="model-row-left">
              <input type="radio" name="whisperModelRadio" value="${escapeHtml(m.id)}" ${isSelected ? 'checked' : ''} />
              <div>
                <div class="model-title-line">
                  <span>${escapeHtml(m.name)}</span>
                  ${m.recommended ? '<span class="model-tag recommended">Recommended</span>' : ''}
                  ${m.downloaded ? `<span class="model-tag downloaded">✓ Downloaded (${escapeHtml(m.diskSizeFormatted)})</span>` : `<span class="model-tag">${escapeHtml(m.approxSize)}</span>`}
                </div>
                <div class="model-desc">${escapeHtml(m.description)}</div>
                <div class="model-meta">
                  <span>Speed: ${escapeHtml(m.speed)}</span>
                  <span>·</span>
                  <span>Accuracy: ${escapeHtml(m.accuracy)}</span>
                  <span>·</span>
                  <span>${escapeHtml(m.id)}</span>
                </div>
              </div>
            </label>
            <div class="model-row-actions">
              <button
                type="button"
                class="btn ${m.downloaded ? 'btn-ghost' : 'btn-primary'} btn-sm"
                data-download-model="${escapeHtml(m.id)}"
                ${dl.active ? 'disabled' : ''}
              >
                ${isDownloadingThis ? `Downloading ${dl.overallPct || 0}%` : m.downloaded ? 'Verify / Update' : 'Download'}
              </button>
              ${
                m.downloaded
                  ? `<button type="button" class="btn btn-danger-ghost btn-sm" data-delete-model="${escapeHtml(m.id)}" ${dl.active ? 'disabled' : ''}>Delete</button>`
                  : ''
              }
            </div>
          </div>`;
      })
      .join('');
  }

  function renderWhisperUI() {
    updateWhisperNavUI();
    updateWhisperLanguageLock();
    renderWhisperDownloadBox();
    renderWhisperModels();
    renderWhisperQueueBanner();
    renderRecordings(recordings);
  }

  let whisperSyncTimer = null;
  function saveWhisperSettings({ immediate = false } = {}) {
    const vals = getWhisperFormValues();
    whisperState.config = { ...whisperState.config, ...vals };
    writeStorage(STORAGE_KEYS.whisper, vals);
    renderWhisperUI();

    const syncToServer = async () => {
      try {
        const data = await apiRequest('/api/whisper/config', {
          method: 'POST',
          body: JSON.stringify(vals),
        });
        whisperState = data.state;
        flashSavedPill(whisperSavedPill, 'Saved');
        renderWhisperUI();
      } catch (err) {
        showAlert(`Failed to save Whisper config: ${err.message}`);
      }
    };

    clearTimeout(whisperSyncTimer);
    if (immediate) {
      syncToServer();
    } else {
      whisperSyncTimer = setTimeout(syncToServer, 200);
    }
  }

  function loadWhisperSettingsLocal() {
    const saved = readStorage(STORAGE_KEYS.whisper);
    if (saved) {
      if (saved.modelId === 'onnx-community/whisper-medium.en') {
        saved.modelId = 'Xenova/whisper-medium.en';
      } else if (saved.modelId === 'onnx-community/whisper-medium') {
        saved.modelId = 'Xenova/whisper-medium';
      }
      whisperState.config = { ...whisperState.config, ...saved };
      applyWhisperFormFromConfig(whisperState.config);
      // Sync localStorage preferences to server so backend auto-transcribe uses the same settings
      apiRequest('/api/whisper/config', {
        method: 'POST',
        body: JSON.stringify(whisperState.config),
      })
        .then((data) => {
          whisperState = data.state;
          renderWhisperUI();
        })
        .catch(() => {});
    } else {
      applyWhisperFormFromConfig(whisperState.config);
    }
    renderWhisperUI();
  }

  async function startModelDownload(modelId) {
    try {
      const vals = getWhisperFormValues();
      await apiRequest('/api/whisper/models/download', {
        method: 'POST',
        body: JSON.stringify({
          modelId,
          dtype: vals.dtype,
          device: vals.device,
        }),
      });
    } catch (err) {
      showAlert(`Could not start download: ${err.message}`);
    }
  }

  async function removeDownloadedModel(modelId) {
    if (!confirm(`Delete downloaded Whisper model "${modelId}" from disk?`)) return;
    try {
      const [owner, repo] = modelId.split('/');
      const data = await apiRequest(
        `/api/whisper/models/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        { method: 'DELETE' }
      );
      whisperState.models = data.models;
      renderWhisperUI();
    } catch (err) {
      showAlert(`Could not delete model: ${err.message}`);
    }
  }

  async function requestTranscription(filename) {
    try {
      await apiRequest('/api/whisper/transcribe', {
        method: 'POST',
        body: JSON.stringify({ filename }),
      });
    } catch (err) {
      showAlert(`Could not queue transcription: ${err.message}`);
    }
  }

  async function openTranscriptViewer(filename) {
    try {
      const data = await apiRequest(`/api/whisper/transcript/${encodeURIComponent(filename)}`);
      const t = data.transcript;
      const base = filename.replace(/\.wav$/i, '');
      currentTranscriptText = t.text || '';

      transcriptModalTitle.textContent = `Transcript — ${filename}`;
      transcriptModalMeta.textContent =
        `Model: ${t.modelId} (${t.dtype}, ${t.device}) · Audio: ${formatDurationMs(t.audioDurationMs)} · Processed in ${(t.processingMs / 1000).toFixed(1)}s`;
      downloadTranscriptTxt.href = `/recordings/${encodeURIComponent(`${base}.transcript.txt`)}`;
      downloadTranscriptTxt.download = `${base}.transcript.txt`;
      downloadTranscriptJson.href = `/recordings/${encodeURIComponent(`${base}.transcript.json`)}`;
      downloadTranscriptJson.download = `${base}.transcript.json`;

      transcriptFullText.textContent = t.text || '(No speech detected in this segment.)';

      if (Array.isArray(t.chunks) && t.chunks.length > 0) {
        transcriptChunksWrap.innerHTML = t.chunks
          .map((c) => {
            const start = Array.isArray(c.timestamp) ? formatSecondsClock(c.timestamp[0]) : '00:00.00';
            const end = Array.isArray(c.timestamp) && c.timestamp[1] != null ? formatSecondsClock(c.timestamp[1]) : '…';
            return `
              <div class="transcript-chunk-row">
                <span class="transcript-chunk-time">[${start} → ${end}]</span>
                <span>${escapeHtml(c.text || '')}</span>
              </div>`;
          })
          .join('');
      } else {
        transcriptChunksWrap.innerHTML = '';
      }

      openModal(transcriptModal);
    } catch (err) {
      showAlert(err.message);
    }
  }

  // --- Event Listeners ---
  refreshDevicesBtn.addEventListener('click', refreshDevices);
  resetSettingsBtn.addEventListener('click', resetRecorderSettings);
  startBtn.addEventListener('click', startRecording);
  stopBtn.addEventListener('click', stopRecording);
  markerBtn.addEventListener('click', dropMarker);
  splitBtn.addEventListener('click', forceSplit);

  // Persist recorder settings immediately on change
  deviceSelect.addEventListener('change', () => {
    saveRecorderSettings();
    updateStatusUI(currentStatus);
  });
  maxFileSizeMbInput.addEventListener('change', () => {
    saveRecorderSettings();
    updateStatusUI(currentStatus);
  });
  maxFileSizeMbInput.addEventListener('input', () => {
    saveRecorderSettings();
    updateStatusUI(currentStatus);
  });
  sampleRateSelect.addEventListener('change', () => saveRecorderSettings());
  channelsSelect.addEventListener('change', () => saveRecorderSettings());
  quietThresholdInput.addEventListener('input', () => {
    saveRecorderSettings();
    scheduleLiveQuietUpdate();
  });
  quietDurationInput.addEventListener('change', () => {
    saveRecorderSettings();
    scheduleLiveQuietUpdate();
  });
  splitsOnlyFilter.addEventListener('change', () => {
    saveRecorderSettings();
    renderLogs();
  });

  // LLM Config Event Listeners
  llmProviderSelect.addEventListener('change', () => {
    const preset = llmPresets[llmProviderSelect.value];
    if (preset) {
      llmBaseUrlInput.value = preset.baseUrl;
      llmModelInput.value = preset.defaultModel;
    }
    saveLlmSettingsLocal();
  });
  llmEnabledInput.addEventListener('change', () => saveLlmSettingsLocal());
  llmBaseUrlInput.addEventListener('change', () => saveLlmSettingsLocal());
  llmBaseUrlInput.addEventListener('input', () => saveLlmSettingsLocal());
  llmModelInput.addEventListener('change', () => saveLlmSettingsLocal());
  llmModelInput.addEventListener('input', () => saveLlmSettingsLocal());
  llmApiKeyInput.addEventListener('input', () => saveLlmSettingsLocal());
  llmTemperatureInput.addEventListener('change', () => saveLlmSettingsLocal());
  llmSystemPromptInput.addEventListener('input', () => saveLlmSettingsLocal());
  llmDetails.addEventListener('toggle', () => saveLlmSettingsLocal({ silent: true }));

  toggleLlmKeyBtn.addEventListener('click', () => {
    const isPassword = llmApiKeyInput.type === 'password';
    llmApiKeyInput.type = isPassword ? 'text' : 'password';
    toggleLlmKeyBtn.textContent = isPassword ? 'Hide' : 'Show';
  });
  saveLlmBtn.addEventListener('click', saveLlmToServer);
  testLlmBtn.addEventListener('click', testLlmEndpoint);
  clearLlmKeyBtn.addEventListener('click', clearLlmApiKey);

  clearLogsBtn.addEventListener('click', async () => {
    try {
      await apiRequest('/api/logs/clear', { method: 'POST' });
    } catch (err) {
      showAlert(err.message);
    }
  });

  exportJsonBtn.addEventListener('click', () => {
    downloadBlob(
      JSON.stringify(allLogs, null, 2),
      `piece-recorder-timing-log-${Date.now()}.json`,
      'application/json'
    );
  });

  exportCsvBtn.addEventListener('click', () => {
    const headers = ['id', 'type', 'timestamp', 'wallTime', 'sessionElapsedMs', 'sessionElapsedFormatted', 'message'];
    const lines = [headers.join(',')];
    for (const row of allLogs) {
      lines.push(
        headers
          .map((key) => `"${String(row[key] ?? '').replace(/"/g, '""')}"`)
          .join(',')
      );
    }
    downloadBlob(
      lines.join('\n'),
      `piece-recorder-timing-log-${Date.now()}.csv`,
      'text/csv'
    );
  });

  refreshRecordingsBtn.addEventListener('click', async () => {
    try {
      const data = await apiRequest('/api/recordings');
      renderRecordings(data.recordings);
    } catch (err) {
      showAlert(err.message);
    }
  });

  recordingsListEl.addEventListener('click', async (ev) => {
    const viewBtn = ev.target.closest('[data-view-transcript]');
    if (viewBtn) {
      openTranscriptViewer(viewBtn.getAttribute('data-view-transcript'));
      return;
    }

    const transcribeBtn = ev.target.closest('[data-transcribe]');
    if (transcribeBtn) {
      requestTranscription(transcribeBtn.getAttribute('data-transcribe'));
      return;
    }

    const btn = ev.target.closest('[data-delete]');
    if (!btn) return;
    const filename = btn.getAttribute('data-delete');
    if (!confirm(`Delete "${filename}"?`)) return;

    try {
      await apiRequest(`/api/recordings/${encodeURIComponent(filename)}`, {
        method: 'DELETE',
      });
    } catch (err) {
      showAlert(err.message);
    }
  });

  // Whisper Modal & Transcript Modal Listeners
  openWhisperModalBtn.addEventListener('click', () => openModal(whisperModal));
  openWhisperFromRecsBtn.addEventListener('click', () => openModal(whisperModal));
  closeWhisperModalBtn.addEventListener('click', () => closeModal(whisperModal));
  doneWhisperModalBtn.addEventListener('click', () => closeModal(whisperModal));
  whisperModal.addEventListener('click', (ev) => {
    if (ev.target === whisperModal) closeModal(whisperModal);
  });

  closeTranscriptModalBtn.addEventListener('click', () => closeModal(transcriptModal));
  doneTranscriptModalBtn.addEventListener('click', () => closeModal(transcriptModal));
  transcriptModal.addEventListener('click', (ev) => {
    if (ev.target === transcriptModal) closeModal(transcriptModal);
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      closeModal(whisperModal);
      closeModal(transcriptModal);
    }
  });

  copyTranscriptBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(currentTranscriptText);
      const prev = copyTranscriptBtn.textContent;
      copyTranscriptBtn.textContent = 'Copied!';
      setTimeout(() => {
        copyTranscriptBtn.textContent = prev;
      }, 1500);
    } catch (_e) {
      showAlert('Could not copy transcript to clipboard.');
    }
  });

  whisperModelsListEl.addEventListener('change', (ev) => {
    if (ev.target && ev.target.name === 'whisperModelRadio') {
      whisperState.config.modelId = ev.target.value;
      saveWhisperSettings({ immediate: true });
    }
  });

  whisperModelsListEl.addEventListener('click', (ev) => {
    const dlBtn = ev.target.closest('[data-download-model]');
    if (dlBtn) {
      startModelDownload(dlBtn.getAttribute('data-download-model'));
      return;
    }
    const delBtn = ev.target.closest('[data-delete-model]');
    if (delBtn) {
      removeDownloadedModel(delBtn.getAttribute('data-delete-model'));
    }
  });

  whisperEnabledInput.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  whisperAutoTranscribeInput.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  whisperDtypeSelect.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  whisperDeviceSelect.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  whisperLanguageSelect.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  whisperTaskSelect.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  whisperReturnTimestampsInput.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  whisperChunkLengthInput.addEventListener('change', () => saveWhisperSettings());
  whisperStrideLengthInput.addEventListener('change', () => saveWhisperSettings());

  // --- Server-Sent Events (SSE) ---
  function connectSSE() {
    const es = new EventSource('/api/events');

    es.onopen = () => {
      sseStatus.textContent = 'Live Connected';
      sseStatus.classList.add('connected');
    };

    es.onerror = () => {
      sseStatus.textContent = 'Reconnecting…';
      sseStatus.classList.remove('connected');
    };

    es.addEventListener('init', (ev) => {
      const payload = JSON.parse(ev.data);
      allLogs = payload.logs || [];
      if (payload.whisper) {
        whisperState = {
          ...payload.whisper,
          config: { ...payload.whisper.config, ...(readStorage(STORAGE_KEYS.whisper) || {}) },
        };
        renderWhisperUI();
      }
      updateStatusUI(payload.status);
      renderLogs();
      renderRecordings(payload.recordings || []);
    });

    es.addEventListener('status', (ev) => {
      updateStatusUI(JSON.parse(ev.data));
    });

    es.addEventListener('telemetry', (ev) => {
      const status = JSON.parse(ev.data);
      updateStatusUI(status);
      pushTelemetryFrame(status);
    });

    es.addEventListener('log', (ev) => {
      const entry = JSON.parse(ev.data);
      allLogs.push(entry);
      if (allLogs.length > 1000) allLogs.shift();

      if (entry.type === 'SIZE_LIMIT_REACHED') {
        const mb = currentStatus.config?.maxFileSizeMb || 20;
        pendingCanvasMarker = { type: 'SIZE_LIMIT_REACHED', label: `${mb}MB` };
      } else if (entry.type === 'QUIET_SPLIT') {
        pendingCanvasMarker = {
          type: 'QUIET_SPLIT',
          label: `SPLIT #${entry.details?.newFile?.partNumber || ''}`,
        };
      } else if (entry.type === 'MANUAL_SPLIT' || entry.type === 'MARKER') {
        pendingCanvasMarker = {
          type: entry.type,
          label: entry.type === 'MANUAL_SPLIT' ? 'SPLIT' : 'MARK',
        };
      }

      renderLogs();
    });

    es.addEventListener('logsCleared', () => {
      allLogs = [];
      renderLogs();
    });

    es.addEventListener('recordingsChanged', (ev) => {
      renderRecordings(JSON.parse(ev.data));
    });

    es.addEventListener('whisperConfig', (ev) => {
      whisperState.config = JSON.parse(ev.data);
      applyWhisperFormFromConfig(whisperState.config);
      renderWhisperUI();
    });

    es.addEventListener('whisperModels', (ev) => {
      whisperState.models = JSON.parse(ev.data);
      renderWhisperUI();
    });

    es.addEventListener('whisperDownload', (ev) => {
      whisperState.download = JSON.parse(ev.data);
      renderWhisperUI();
    });

    es.addEventListener('whisperQueue', (ev) => {
      whisperState.queue = JSON.parse(ev.data);
      renderWhisperUI();
    });

    es.addEventListener('whisperTranscript', () => {
      renderWhisperUI();
    });
  }

  // Initial render — restore saved settings from localStorage first
  loadRecorderSettings();
  loadLlmSettingsLocal();
  loadWhisperSettingsLocal();
  updateStatusUI(currentStatus);
  renderLogs();
  renderRecordings(recordings);
  drawTimeline();
  connectSSE();
})();
