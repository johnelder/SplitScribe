(function () {
  function readInitialState() {
    if (window.__INITIAL_STATE__ && typeof window.__INITIAL_STATE__ === 'object') {
      return window.__INITIAL_STATE__;
    }
    const el = document.getElementById('initialStateData');
    if (el && el.textContent && el.textContent.trim()) {
      try {
        return JSON.parse(el.textContent);
      } catch (_err) {
        // Fall through to safe defaults; SSE 'init' will hydrate live state.
      }
    }
    return {};
  }

  const rawInitial = readInitialState();
  const initial = {
    status: { state: 'idle', rmsDb: -96, peakDb: -96, ...(rawInitial.status || {}) },
    logs: Array.isArray(rawInitial.logs) ? rawInitial.logs : [],
    recordings: Array.isArray(rawInitial.recordings) ? rawInitial.recordings : [],
    sessions: Array.isArray(rawInitial.sessions) ? rawInitial.sessions : [],
    llmConfig: rawInitial.llmConfig || {},
    llmPresets: rawInitial.llmPresets || {},
    whisperState: rawInitial.whisperState || {},
  };

  const STORAGE_KEYS = {
    recorder: 'splitScribe.settings.v1',
    llm: 'splitScribe.llmConfig.v1',
    whisper: 'splitScribe.whisperConfig.v1',
    ui: 'splitScribe.ui.v1',
    theme: 'splitScribe.theme.v1',
  };

  const LEGACY_STORAGE_KEYS = {
    'splitScribe.settings.v1': 'pieceRecorder.settings.v1',
    'splitScribe.llmConfig.v1': 'pieceRecorder.llmConfig.v1',
    'splitScribe.whisperConfig.v1': 'pieceRecorder.whisperConfig.v1',
    'splitScribe.ui.v1': 'pieceRecorder.ui.v1',
    'splitScribe.theme.v1': 'pieceRecorder.theme.v1',
  };

  const THEMES = [
    { id: 'midnight', label: '◐ Midnight' },
    { id: 'amber', label: '◈ Amber' },
    { id: 'daylight', label: '☀ Daylight' },
  ];

  const DEFAULT_RECORDER_SETTINGS = {
    deviceId: '',
    deviceName: '',
    maxFileSizeMb: 20,
    quietThresholdDb: -40,
    quietDurationMs: 400,
    autoStopSeconds: 0,
    sampleRate: 44100,
    channels: 2,
    splitsOnlyFilter: false,
  };

  // DOM Elements
  const headerRecDot = document.getElementById('headerRecDot');
  const sseStatus = document.getElementById('sseStatus');
  const stateBadge = document.getElementById('stateBadge');
  const themeToggleBtn = document.getElementById('themeToggleBtn');
  const themeToggleLabel = document.getElementById('themeToggleLabel');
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
  const autoStopSecondsInput = document.getElementById('autoStopSeconds');
  const sampleRateSelect = document.getElementById('sampleRate');
  const channelsSelect = document.getElementById('channels');

  const startBtn = document.getElementById('startBtn');
  const stopBtn = document.getElementById('stopBtn');
  const markerBtn = document.getElementById('markerBtn');
  const splitBtn = document.getElementById('splitBtn');

  const autoStopCountdownEl = document.getElementById('autoStopCountdown');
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
  const vuCanvas = document.getElementById('vuCanvas');
  const vuCtx = vuCanvas.getContext('2d');

  const levelCanvas = document.getElementById('levelCanvas');
  const canvasCtx = levelCanvas.getContext('2d');

  const splitsOnlyFilter = document.getElementById('splitsOnlyFilter');
  const splitMarkersRibbon = document.getElementById('splitMarkersRibbon');
  const logTableBody = document.getElementById('logTableBody');
  const clearLogsBtn = document.getElementById('clearLogsBtn');
  const exportJsonBtn = document.getElementById('exportJsonBtn');
  const exportCsvBtn = document.getElementById('exportCsvBtn');

  const section3Card = document.getElementById('section3Card');
  const section3Body = document.getElementById('section3Body');
  const toggleSection3Btn = document.getElementById('toggleSection3Btn');
  const section4Card = document.getElementById('section4Card');
  const section4Body = document.getElementById('section4Body');
  const toggleSection4Btn = document.getElementById('toggleSection4Btn');

  const recordingsListEl = document.getElementById('recordingsList');
  const refreshRecordingsBtn = document.getElementById('refreshRecordingsBtn');
  const recordingsSessionOnly = document.getElementById('recordingsSessionOnly');
  const recordingsSessionLabel = document.getElementById('recordingsSessionLabel');

  // Session Management Bar & Modal Elements
  const sessionSelect = document.getElementById('sessionSelect');
  const sessionMetaHint = document.getElementById('sessionMetaHint');
  const newSessionBtn = document.getElementById('newSessionBtn');
  const renameSessionBtn = document.getElementById('renameSessionBtn');
  const browseSessionsBtn = document.getElementById('browseSessionsBtn');

  const sessionEditModal = document.getElementById('sessionEditModal');
  const sessionEditModalTitle = document.getElementById('sessionEditModalTitle');
  const closeSessionEditModalBtn = document.getElementById('closeSessionEditModalBtn');
  const cancelSessionEditBtn = document.getElementById('cancelSessionEditBtn');
  const sessionEditForm = document.getElementById('sessionEditForm');
  const sessionNameInput = document.getElementById('sessionNameInput');
  const sessionNotesInput = document.getElementById('sessionNotesInput');
  const submitSessionEditBtn = document.getElementById('submitSessionEditBtn');

  const sessionsBrowserModal = document.getElementById('sessionsBrowserModal');
  const closeSessionsBrowserBtn = document.getElementById('closeSessionsBrowserBtn');
  const doneSessionsBrowserBtn = document.getElementById('doneSessionsBrowserBtn');
  const browserNewSessionBtn = document.getElementById('browserNewSessionBtn');
  const sessionsBrowserList = document.getElementById('sessionsBrowserList');

  // Section 4 Tabs & Running Transcript Elements
  const tabBtnRecordings = document.getElementById('tabBtnRecordings');
  const tabBtnTranscript = document.getElementById('tabBtnTranscript');
  const tabCountRecordings = document.getElementById('tabCountRecordings');
  const tabCountTranscript = document.getElementById('tabCountTranscript');
  const tabPanelRecordings = document.getElementById('tabPanelRecordings');
  const tabPanelTranscript = document.getElementById('tabPanelTranscript');

  const rtSessionSelect = document.getElementById('rtSessionSelect');
  const rtTranscribeMissingBtn = document.getElementById('rtTranscribeMissingBtn');
  const rtViewDocBtn = document.getElementById('rtViewDocBtn');
  const rtViewTimelineBtn = document.getElementById('rtViewTimelineBtn');
  const rtCopyBtn = document.getElementById('rtCopyBtn');
  const rtDownloadTxtBtn = document.getElementById('rtDownloadTxtBtn');
  const rtDownloadJsonBtn = document.getElementById('rtDownloadJsonBtn');
  const rtShowMarkers = document.getElementById('rtShowMarkers');
  const rtShowSplits = document.getElementById('rtShowSplits');
  const rtShowLimits = document.getElementById('rtShowLimits');
  const rtShowGaps = document.getElementById('rtShowGaps');
  const rtSummaryStrip = document.getElementById('rtSummaryStrip');
  const rtSpeakersBar = document.getElementById('rtSpeakersBar');
  const runningTranscriptBody = document.getElementById('runningTranscriptBody');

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
  const whisperRuntimeCard = document.getElementById('whisperRuntimeCard');
  const whisperRuntimeBadge = document.getElementById('whisperRuntimeBadge');
  const whisperRuntimeStatus = document.getElementById('whisperRuntimeStatus');
  const whisperRuntimeNote = document.getElementById('whisperRuntimeNote');
  const stopWhisperBtn = document.getElementById('stopWhisperBtn');
  const whisperDownloadBox = document.getElementById('whisperDownloadBox');
  const whisperDownloadTitle = document.getElementById('whisperDownloadTitle');
  const whisperDownloadPct = document.getElementById('whisperDownloadPct');
  const whisperDownloadBar = document.getElementById('whisperDownloadBar');
  const whisperDownloadFile = document.getElementById('whisperDownloadFile');
  const whisperModelsListEl = document.getElementById('whisperModelsList');
  const whisperDtypeSelect = document.getElementById('whisperDtype');
  const whisperCudaComputeSelect = document.getElementById('whisperCudaComputeType');
  const whisperBatchSizeInput = document.getElementById('whisperBatchSize');
  const whisperBatchVal = document.getElementById('whisperBatchVal');
  const whisperDeviceSelect = document.getElementById('whisperDevice');
  const whisperLanguageSelect = document.getElementById('whisperLanguage');
  const whisperLangHint = document.getElementById('whisperLangHint');
  const whisperTaskSelect = document.getElementById('whisperTask');
  const whisperChunkLengthInput = document.getElementById('whisperChunkLength');
  const whisperStrideLengthInput = document.getElementById('whisperStrideLength');
  const whisperReturnTimestampsInput = document.getElementById('whisperReturnTimestamps');

  // Hardware & Speaker Diarization Elements
  const refreshHardwareBtn = document.getElementById('refreshHardwareBtn');
  const hardwareDetailsEl = document.getElementById('hardwareDetails');
  const hardwareReasonEl = document.getElementById('hardwareReason');
  const diarModelBadge = document.getElementById('diarModelBadge');
  const downloadDiarBtn = document.getElementById('downloadDiarBtn');
  const deleteDiarBtn = document.getElementById('deleteDiarBtn');
  const diarDownloadBox = document.getElementById('diarDownloadBox');
  const diarDownloadTitle = document.getElementById('diarDownloadTitle');
  const diarDownloadPct = document.getElementById('diarDownloadPct');
  const diarDownloadBar = document.getElementById('diarDownloadBar');
  const diarDownloadFile = document.getElementById('diarDownloadFile');
  const diarizationEnabledInput = document.getElementById('diarizationEnabled');
  const diarizationNumSpeakersSelect = document.getElementById('diarizationNumSpeakers');
  const diarizationThresholdInput = document.getElementById('diarizationThreshold');
  const diarThresholdVal = document.getElementById('diarThresholdVal');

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
  let sessions = Array.isArray(initial.sessions) ? initial.sessions.slice() : [];
  let loadedSessionId = null;
  let sessionEditMode = 'create'; // 'create' | 'rename'
  let sessionEditTargetId = null;
  let activeSection4Tab = 'recordings';
  let rtViewMode = 'document'; // 'document' | 'timeline'
  let section3Collapsed = false;
  let section4Collapsed = false;
  let currentRunningTranscript = null;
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
      let raw = window.localStorage.getItem(key);
      if (!raw && LEGACY_STORAGE_KEYS[key]) {
        raw = window.localStorage.getItem(LEGACY_STORAGE_KEYS[key]);
        if (raw) {
          window.localStorage.setItem(key, raw);
        }
      }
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
      autoStopSeconds: Math.max(0, Math.round(Number(autoStopSecondsInput.value) || 0)),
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
    if (Number.isFinite(Number(saved.autoStopSeconds)) && Number(saved.autoStopSeconds) >= 0) {
      autoStopSecondsInput.value = String(Math.round(Number(saved.autoStopSeconds)));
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
    autoStopSecondsInput.value = String(DEFAULT_RECORDER_SETTINGS.autoStopSeconds);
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

  let lastVuRmsDb = -96;
  let lastVuPeakDb = -96;
  let lastVuThresholdDb = -40;

  function cssVar(name, fallback = '') {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  }

  function applyTheme(themeId, { save = true } = {}) {
    const entry = THEMES.find((t) => t.id === themeId) || THEMES[0];
    document.documentElement.setAttribute('data-theme', entry.id);
    if (themeToggleLabel) {
      themeToggleLabel.textContent = entry.label;
    }
    if (save) {
      try {
        window.localStorage.setItem(STORAGE_KEYS.theme, entry.id);
      } catch (_e) {
        // ignore storage errors
      }
    }
    drawVuMeter();
    drawTimeline();
  }

  function cycleTheme() {
    const currentId = document.documentElement.getAttribute('data-theme') || THEMES[0].id;
    const idx = THEMES.findIndex((t) => t.id === currentId);
    const next = THEMES[(idx + 1) % THEMES.length];
    applyTheme(next.id, { save: true });
  }

  function loadSavedTheme() {
    let saved = THEMES[0].id;
    try {
      const raw =
        window.localStorage.getItem(STORAGE_KEYS.theme) ||
        window.localStorage.getItem(LEGACY_STORAGE_KEYS[STORAGE_KEYS.theme]);
      if (raw && THEMES.some((t) => t.id === raw)) {
        saved = raw;
      }
    } catch (_e) {
      // ignore
    }
    applyTheme(saved, { save: true });
  }

  function drawVuMeter() {
    const w = vuCanvas.width;
    const h = vuCanvas.height;
    vuCtx.clearRect(0, 0, w, h);

    // Level gradient bar using theme CSS variables
    const rmsW = (dbToPct(lastVuRmsDb) / 100) * w;
    if (rmsW > 0) {
      const grad = vuCtx.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, cssVar('--green', '#10b981'));
      grad.addColorStop(0.55, cssVar('--green-bright', '#22c55e'));
      grad.addColorStop(0.82, cssVar('--amber', '#f59e0b'));
      grad.addColorStop(1, cssVar('--red', '#ef4444'));
      vuCtx.fillStyle = grad;
      vuCtx.fillRect(0, 0, rmsW, h);
    }

    // Peak tick
    const peakX = (dbToPct(lastVuPeakDb) / 100) * w;
    if (peakX > 1) {
      vuCtx.fillStyle = cssVar('--canvas-peak', '#ffffff');
      vuCtx.fillRect(Math.min(w - 2, peakX), 0, 2, h);
    }

    // Quiet threshold indicator line
    const threshX = (dbToPct(lastVuThresholdDb) / 100) * w;
    vuCtx.fillStyle = cssVar('--amber', '#f59e0b');
    vuCtx.fillRect(Math.max(0, Math.min(w - 2, threshX - 1)), 0, 2, h);
  }

  function updateThresholdIndicator(db) {
    quietThresholdVal.textContent = `${db} dB`;
    lastVuThresholdDb = Number(db);
    drawVuMeter();
  }

  function updateStatusUI(status) {
    const safeStatus = {
      state: 'idle',
      rmsDb: -96,
      peakDb: -96,
      ...(status || {}),
    };
    currentStatus = safeStatus;
    const state = safeStatus.state || 'idle';
    const isIdle = state === 'idle';
    const isWaiting = state === 'waiting_for_quiet';

    // Header badge & dot
    headerRecDot.className = `rec-dot ${state}`;
    stateBadge.className = `state-badge state-${state}`;
    stateBadge.textContent =
      state === 'idle'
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
    currentFilenameEl.textContent = safeStatus.currentFilename || '—';
    if (!isIdle && safeStatus.autoStopSeconds > 0 && safeStatus.autoStopRemainingMs !== null) {
      const remSec = Math.ceil(safeStatus.autoStopRemainingMs / 1000);
      const hrs = String(Math.floor(remSec / 3600)).padStart(2, '0');
      const mins = String(Math.floor((remSec % 3600) / 60)).padStart(2, '0');
      const secs = String(remSec % 60).padStart(2, '0');
      autoStopCountdownEl.textContent = `⏱ Auto-stop ${hrs}:${mins}:${secs}`;
      autoStopCountdownEl.classList.remove('hidden');
    } else {
      autoStopCountdownEl.classList.add('hidden');
    }
    sessionElapsedEl.textContent = safeStatus.sessionElapsedFormatted || '00:00:00.000';
    partDisplayEl.textContent =
      safeStatus.partNumber > 0
        ? `Part #${safeStatus.partNumber} (${formatDurationMs(safeStatus.currentFileDurationMs)})`
        : '—';
    splitCountDisplayEl.textContent = String(safeStatus.splitCount || 0);

    // File size bar
    const inputMaxBytes = (Number(maxFileSizeMbInput.value) || 20) * 1024 * 1024;
    const maxBytes = isIdle ? inputMaxBytes : safeStatus.maxFileSizeBytes || inputMaxBytes;
    const curBytes = safeStatus.currentFileBytes || 0;
    const pct = maxBytes > 0 ? (curBytes / maxBytes) * 100 : 0;
    fileSizeTextEl.textContent = `${formatBytes(curBytes)} / ${formatBytes(maxBytes)} (${pct.toFixed(1)}%)`;
    fileSizeBarEl.value = Math.min(100, pct);
    fileSizeBarEl.classList.toggle('over-limit', curBytes >= maxBytes);

    // Quiet wait panel
    if (isWaiting) {
      quietWaitBanner.classList.remove('hidden');
      waitDurationText.textContent = `waiting ${formatDurationMs(safeStatus.waitAfterLimitMs)}`;
      const holdPct = Math.min(
        100,
        ((safeStatus.quietAccumulatedMs || 0) / (safeStatus.quietDurationMs || 400)) * 100
      );
      quietHoldBar.value = holdPct;
      quietHoldText.textContent = `${safeStatus.quietAccumulatedMs || 0} / ${safeStatus.quietDurationMs || 400} ms`;
    } else {
      quietWaitBanner.classList.add('hidden');
    }

    // VU Meter
    const rmsDb = isIdle ? -96 : (Number.isFinite(safeStatus.rmsDb) ? safeStatus.rmsDb : -96);
    const peakDb = isIdle ? -96 : (Number.isFinite(safeStatus.peakDb) ? safeStatus.peakDb : -96);
    levelTextEl.textContent = isIdle
      ? '-96.0 dBFS'
      : `${rmsDb.toFixed(1)} dBFS (peak ${peakDb.toFixed(1)})${safeStatus.isQuiet ? ' · QUIET' : ''}`;
    lastVuRmsDb = rmsDb;
    lastVuPeakDb = peakDb;
    updateThresholdIndicator(isIdle ? Number(quietThresholdInput.value) : (safeStatus.quietThresholdDb ?? Number(quietThresholdInput.value)));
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

    const gridColor = cssVar('--canvas-grid', 'rgba(148, 163, 184, 0.12)');
    const barColor = cssVar('--canvas-bar', 'rgba(59, 130, 246, 0.85)');
    const barQuietColor = cssVar('--canvas-bar-quiet', 'rgba(59, 130, 246, 0.42)');
    const waitColor = cssVar('--canvas-bar-wait', 'rgba(245, 158, 11, 0.8)');
    const waitQuietColor = cssVar('--canvas-bar-wait-quiet', 'rgba(16, 185, 129, 0.85)');
    const greenColor = cssVar('--green', '#10b981');
    const amberColor = cssVar('--amber', '#f59e0b');
    const cyanColor = cssVar('--cyan', '#06b6d4');

    // Background grid
    canvasCtx.strokeStyle = gridColor;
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
        canvasCtx.fillStyle = item.isQuiet ? waitQuietColor : waitColor;
      } else {
        canvasCtx.fillStyle = item.isQuiet ? barQuietColor : barColor;
      }

      canvasCtx.fillRect(x, h - barH, Math.max(1.5, barStep - 0.5), barH);

      // Draw vertical split / limit / marker lines
      if (item.marker) {
        const color =
          item.marker.type === 'QUIET_SPLIT'
            ? greenColor
            : item.marker.type === 'SIZE_LIMIT_REACHED'
              ? amberColor
              : cyanColor;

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
    canvasCtx.strokeStyle = amberColor;
    canvasCtx.lineWidth = 1.5;
    canvasCtx.setLineDash([5, 4]);
    canvasCtx.beginPath();
    canvasCtx.moveTo(0, threshY);
    canvasCtx.lineTo(w, threshY);
    canvasCtx.stroke();
    canvasCtx.fillStyle = amberColor;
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
      AUTO_STOP: 'AUTO STOP',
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
    const activeMeta = sessions.find((s) => s.sessionId === loadedSessionId);
    const filterBySession = Boolean(recordingsSessionOnly && recordingsSessionOnly.checked && loadedSessionId);
    if (recordingsSessionLabel) {
      recordingsSessionLabel.textContent = filterBySession
        ? activeMeta?.name || loadedSessionId
        : 'All sessions';
    }

    const visibleRecordings = filterBySession
      ? recordings.filter((r) => r.sessionId === loadedSessionId)
      : recordings;

    if (tabCountRecordings) {
      tabCountRecordings.textContent = String(visibleRecordings.length);
    }
    if (visibleRecordings.length === 0) {
      recordingsListEl.innerHTML = `<div class="empty-state">${filterBySession
          ? 'No recordings in this session yet. Click Start Recording to capture Part #1.'
          : 'No recordings saved yet.'
        }</div>`;
      return;
    }

    recordingsListEl.innerHTML = visibleRecordings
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
              ${isAudio && !rec.isActive
            ? `<audio controls preload="none" src="${escapeHtml(rec.url)}"></audio>`
            : ''
          }
              ${whisperButtonsHtml}
              ${!rec.isActive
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
      const loadedMeta = sessions.find((s) => s.sessionId === loadedSessionId);
      const data = await apiRequest('/api/record/start', {
        method: 'POST',
        body: JSON.stringify({
          deviceId,
          deviceName,
          sessionId: loadedSessionId || undefined,
          sessionName: loadedMeta?.name || undefined,
          maxFileSizeMb: Number(maxFileSizeMbInput.value),
          quietThresholdDb: Number(quietThresholdInput.value),
          quietDurationMs: Number(quietDurationInput.value),
          autoStopSeconds: Math.max(0, Math.round(Number(autoStopSecondsInput.value) || 0)),
          sampleRate: Number(sampleRateSelect.value),
          channels: Number(channelsSelect.value),
        }),
      });
      if (data.session?.sessionId) {
        loadedSessionId = data.session.sessionId;
        if (Array.isArray(data.sessions)) {
          renderSessionsDropdown(data.sessions);
        }
        saveUiPrefs();
      }
    } catch (err) {
      showAlert(err.message);
      updateStatusUI(currentStatus);
    }
  }

  async function stopRecording() {
    showAlert(null);
    try {
      stopBtn.disabled = true;
      const data = await apiRequest('/api/record/stop', { method: 'POST' });
      if (data && data.status) {
        updateStatusUI(data.status);
      }
    } catch (err) {
      showAlert(err.message);
      updateStatusUI(currentStatus);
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
            autoStopSeconds: Math.max(0, Math.round(Number(autoStopSecondsInput.value) || 0)),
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
      cudaComputeType: whisperCudaComputeSelect.value,
      batchSize: Number(whisperBatchSizeInput.value) || 16,
      device: whisperDeviceSelect.value,
      language: whisperLanguageSelect.value,
      task: whisperTaskSelect.value,
      returnTimestamps: Boolean(whisperReturnTimestampsInput.checked),
      chunkLengthS: Number(whisperChunkLengthInput.value) || 30,
      strideLengthS: Number(whisperStrideLengthInput.value) || 5,
      diarizationEnabled: Boolean(diarizationEnabledInput.checked),
      diarizationNumSpeakers: Number(diarizationNumSpeakersSelect.value) || 0,
      diarizationThreshold: Number(diarizationThresholdInput.value) || 0.5,
    };
  }

  function applyWhisperFormFromConfig(cfg) {
    if (!cfg) return;
    whisperEnabledInput.checked = Boolean(cfg.enabled);
    whisperAutoTranscribeInput.checked = Boolean(cfg.autoTranscribe);
    if (cfg.dtype) whisperDtypeSelect.value = cfg.dtype;
    if (cfg.cudaComputeType) whisperCudaComputeSelect.value = cfg.cudaComputeType;
    if (cfg.batchSize) {
      whisperBatchSizeInput.value = String(cfg.batchSize);
      whisperBatchVal.textContent = String(cfg.batchSize);
    }
    if (cfg.device) whisperDeviceSelect.value = cfg.device;
    if (cfg.language) whisperLanguageSelect.value = cfg.language;
    if (cfg.task) whisperTaskSelect.value = cfg.task;
    whisperReturnTimestampsInput.checked = cfg.returnTimestamps !== false;
    if (cfg.chunkLengthS) whisperChunkLengthInput.value = String(cfg.chunkLengthS);
    if (cfg.strideLengthS !== undefined) whisperStrideLengthInput.value = String(cfg.strideLengthS);
    diarizationEnabledInput.checked = Boolean(cfg.diarizationEnabled);
    diarizationNumSpeakersSelect.value = String(cfg.diarizationNumSpeakers || 0);
    if (cfg.diarizationThreshold !== undefined) {
      diarizationThresholdInput.value = String(cfg.diarizationThreshold);
      diarThresholdVal.textContent = String(cfg.diarizationThreshold);
    }
    updateWhisperLanguageLock();
  }

  function isCudaBackendSelected() {
    const dev = whisperDeviceSelect.value || whisperState.config?.device || 'auto';
    if (dev === 'cuda') return true;
    if (dev === 'auto') {
      return whisperState.hardware?.recommendedDevice === 'cuda';
    }
    return false;
  }

  function speakerColorClass(speakerId) {
    const m = /(\d+)$/.exec(String(speakerId || '0'));
    const idx = m ? Number(m[1]) % 6 : 0;
    return `spk-${idx}`;
  }

  function renderHardwareInfo() {
    const hw = whisperState.hardware;
    if (!hw) {
      hardwareDetailsEl.textContent = 'Detecting local CPU & GPU…';
      hardwareReasonEl.textContent = '';
      return;
    }

    const gpuText =
      Array.isArray(hw.gpus) && hw.gpus.length > 0
        ? hw.gpus.map((g) => `${g.name} (${g.vramGb} GB VRAM, driver ${g.driverVersion})`).join(', ')
        : 'No NVIDIA GPU detected';
    const cudaText = hw.cudaRuntime?.available
      ? `Native CUDA: faster-whisper ${hw.cudaRuntime.fasterWhisperVersion} / CTranslate2 ${hw.cudaRuntime.ctranslate2Version}`
      : 'Native CUDA: unavailable';
    const backends = Array.isArray(hw.ortBackends) ? hw.ortBackends.join(', ') : 'cpu';

    hardwareDetailsEl.textContent =
      `GPU: ${gpuText} · ${cudaText} · CPU: ${hw.cpu?.cores || '?'} cores · RAM: ${hw.memory?.totalRamGb || '?'} GB · ONNX: ${backends}`;
    hardwareReasonEl.textContent = `Auto-detect selects: ${(hw.recommendedDevice || 'cpu').toUpperCase()} — ${hw.reason || ''}`;
  }

  function renderDiarizationUI() {
    const diar = whisperState.diarization || {};
    const st = diar.status || {};
    const dl = diar.download || {};

    diarThresholdVal.textContent = String(diarizationThresholdInput.value);

    if (st.downloaded) {
      diarModelBadge.textContent = `✓ Downloaded (${st.diskSizeFormatted})`;
      diarModelBadge.className = 'model-tag downloaded';
      downloadDiarBtn.textContent = dl.active ? `Downloading ${dl.overallPct || 0}%` : 'Verify Models';
      downloadDiarBtn.className = 'btn btn-ghost btn-sm';
      deleteDiarBtn.classList.remove('hidden');
    } else {
      diarModelBadge.textContent = 'Not downloaded (~42 MB)';
      diarModelBadge.className = 'model-tag';
      downloadDiarBtn.textContent = dl.active ? `Downloading ${dl.overallPct || 0}%` : 'Download (~42 MB)';
      downloadDiarBtn.className = 'btn btn-primary btn-sm';
      deleteDiarBtn.classList.add('hidden');
    }
    downloadDiarBtn.disabled = Boolean(dl.active);
    deleteDiarBtn.disabled = Boolean(dl.active);

    if (dl.active) {
      diarDownloadBox.classList.remove('hidden', 'error', 'ready');
      diarDownloadTitle.textContent = 'Downloading speaker diarization models…';
      diarDownloadPct.textContent = `${dl.overallPct || 0}%`;
      diarDownloadBar.value = dl.overallPct || 0;
      diarDownloadFile.textContent = dl.file ? `File: ${dl.file} (${dl.progress || 0}%)` : '';
    } else if (dl.status === 'error' && dl.error) {
      diarDownloadBox.classList.remove('hidden', 'ready');
      diarDownloadBox.classList.add('error');
      diarDownloadTitle.textContent = 'Diarization download failed';
      diarDownloadPct.textContent = 'Error';
      diarDownloadBar.value = 0;
      diarDownloadFile.textContent = dl.error;
    } else if (dl.status === 'ready') {
      diarDownloadBox.classList.remove('hidden', 'error');
      diarDownloadBox.classList.add('ready');
      diarDownloadTitle.textContent = 'Speaker diarization models ready';
      diarDownloadPct.textContent = '100%';
      diarDownloadBar.value = 100;
      diarDownloadFile.textContent = 'Cached locally in models/diarization/';
    } else {
      diarDownloadBox.classList.add('hidden');
    }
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
      whisperDownloadBar.value = dl.overallPct || 0;
      whisperDownloadFile.textContent = dl.file ? `File: ${dl.file} (${dl.progress || 0}%)` : '';
    } else if (dl.status === 'error' && dl.error) {
      whisperDownloadBox.classList.remove('hidden', 'ready');
      whisperDownloadBox.classList.add('error');
      whisperDownloadTitle.textContent = `Download failed (${dl.modelId || ''})`;
      whisperDownloadPct.textContent = 'Error';
      whisperDownloadBar.value = 0;
      whisperDownloadFile.textContent = dl.error;
    } else if (dl.status === 'ready' && dl.modelId) {
      whisperDownloadBox.classList.remove('hidden', 'error');
      whisperDownloadBox.classList.add('ready');
      whisperDownloadTitle.textContent = `Model ready: ${dl.modelId}`;
      whisperDownloadPct.textContent = '100%';
      whisperDownloadBar.value = 100;
      whisperDownloadFile.textContent =
        dl.backend === 'cuda'
          ? 'Cached locally in models/faster-whisper/'
          : 'Cached locally in models/whisper/';
    } else {
      whisperDownloadBox.classList.add('hidden');
    }
  }

  function renderWhisperQueueBanner() {
    const q = whisperState.queue || {};
    const dl = whisperState.download || {};
    const pendingCount = Array.isArray(q.pending) ? q.pending.length : 0;
    if (!q.activeJob && pendingCount === 0 && !dl.active) {
      whisperQueueBanner.classList.add('hidden');
      whisperQueueBanner.innerHTML = '';
      return;
    }
    whisperQueueBanner.classList.remove('hidden');
    if (dl.active) {
      const backendTag = dl.backend === 'cuda' ? 'CUDA' : 'ONNX';
      const filePart = dl.file ? ` · ${escapeHtml(dl.file)}` : '';
      const jobPart = q.activeJob
        ? ` (queued: <span class="mono">${escapeHtml(q.activeJob.filename)}</span>)`
        : '';
      whisperQueueBanner.innerHTML = `<span class="pulse-dot"></span> <strong>Downloading ${backendTag} model:</strong> <span class="mono">${escapeHtml(dl.modelId || '')}</span> — <strong>${dl.overallPct || 0}%</strong>${filePart}${jobPart}`;
      return;
    }
    const activeText = q.activeJob
      ? `<strong>Transcribing:</strong> <span class="mono">${escapeHtml(q.activeJob.filename)}</span> (${escapeHtml(q.activeJob.modelId)})`
      : 'Preparing next Whisper job…';
    const queueText = pendingCount > 0 ? `<span>· ${pendingCount} piece(s) queued</span>` : '';
    whisperQueueBanner.innerHTML = `<span class="pulse-dot"></span> ${activeText} ${queueText} <button type="button" class="btn btn-danger btn-sm whisper-queue-stop-btn" data-whisper-stop="1">■ Stop &amp; Release RAM</button>`;
  }

  function renderWhisperRuntimeUI() {
    if (!whisperRuntimeCard || !whisperRuntimeBadge || !whisperRuntimeStatus) return;
    const q = whisperState.queue || {};
    const w = whisperState.worker || {};
    const pendingCount = Array.isArray(q.pending) ? q.pending.length : 0;
    const loadedEngines = [];
    if (w.cudaLoaded) loadedEngines.push('Native CUDA');
    if (w.onnxLoaded) loadedEngines.push('ONNX');

    if (q.activeJob) {
      whisperRuntimeCard.classList.add('active');
      whisperRuntimeBadge.textContent = pendingCount > 0 ? `Transcribing (+${pendingCount} queued)` : 'Transcribing';
      whisperRuntimeBadge.className = 'model-tag busy';
      const eng = loadedEngines.length > 0 ? ` · ${loadedEngines.join(' + ')} loaded` : '';
      whisperRuntimeStatus.textContent = `Active: ${q.activeJob.filename} (${q.activeJob.modelId})${eng}`;
    } else if (pendingCount > 0) {
      whisperRuntimeCard.classList.add('active');
      whisperRuntimeBadge.textContent = `${pendingCount} Queued`;
      whisperRuntimeBadge.className = 'model-tag busy';
      whisperRuntimeStatus.textContent = `${pendingCount} piece(s) waiting in transcription queue.`;
    } else if (w.loaded) {
      whisperRuntimeCard.classList.add('active');
      whisperRuntimeBadge.textContent = 'Model Loaded';
      whisperRuntimeBadge.className = 'model-tag downloaded';
      whisperRuntimeStatus.textContent = `${loadedEngines.join(' + ')} worker warm in RAM/VRAM (auto-unloads after 45s idle).`;
    } else {
      whisperRuntimeCard.classList.remove('active');
      whisperRuntimeBadge.textContent = 'Idle';
      whisperRuntimeBadge.className = 'model-tag';
      whisperRuntimeStatus.textContent = 'Idle — no Whisper model loaded in RAM/VRAM.';
    }
  }

  function renderWhisperModels() {
    const models = whisperState.models || [];
    const selectedId = whisperState.config?.modelId;
    const useCuda = isCudaBackendSelected();
    const activeDtype = whisperDtypeSelect.value || whisperState.config?.dtype || 'q8';
    const dl = whisperState.download || {};

    whisperModelsListEl.innerHTML = models
      .map((m) => {
        const isSelected = m.id === selectedId;
        const isDownloadingThis = dl.active && dl.modelId === m.id;
        const dtypes = Array.isArray(m.downloadedDtypes) ? m.downloadedDtypes : [];
        const hasActiveTarget = useCuda ? Boolean(m.cudaDownloaded) : dtypes.includes(activeDtype);
        const anyDownloaded = Boolean(m.downloaded || m.cudaDownloaded);

        const tags = [];
        if (m.cudaDownloaded) {
          tags.push(`<span class="model-tag downloaded">✓ CUDA (${escapeHtml(m.cudaDiskSizeFormatted)})</span>`);
        }
        if (m.downloaded) {
          const dtText = dtypes.length > 0 ? `[${dtypes.join(', ')}]` : '';
          tags.push(`<span class="model-tag downloaded">✓ ONNX ${escapeHtml(dtText)} (${escapeHtml(m.diskSizeFormatted)})</span>`);
        }
        if (!anyDownloaded) {
          tags.push(`<span class="model-tag">${escapeHtml(m.approxSize)}</span>`);
        }

        const btnLabel = isDownloadingThis
          ? `Downloading ${dl.overallPct || 0}%`
          : useCuda
            ? hasActiveTarget
              ? 'Verify (CUDA)'
              : 'Download (CUDA)'
            : hasActiveTarget
              ? `Verify (${escapeHtml(activeDtype)})`
              : `Download (${escapeHtml(activeDtype)})`;

        return `
          <div class="model-row ${isSelected ? 'selected' : ''}">
            <label class="model-row-left">
              <input type="radio" name="whisperModelRadio" value="${escapeHtml(m.id)}" ${isSelected ? 'checked' : ''} />
              <div>
                <div class="model-title-line">
                  <span>${escapeHtml(m.name)}</span>
                  ${m.recommended ? '<span class="model-tag recommended">Recommended</span>' : ''}
                  ${tags.join('')}
                </div>
                <div class="model-desc">${escapeHtml(m.description)}</div>
                <div class="model-meta">
                  <span>Speed: ${escapeHtml(m.speed)}</span>
                  <span>·</span>
                  <span>Accuracy: ${escapeHtml(m.accuracy)}</span>
                  <span>·</span>
                  <span>${escapeHtml(useCuda ? m.ct2Repo || m.id : m.id)}</span>
                </div>
              </div>
            </label>
            <div class="model-row-actions">
              <button
                type="button"
                class="btn ${hasActiveTarget ? 'btn-ghost' : 'btn-primary'} btn-sm"
                data-download-model="${escapeHtml(m.id)}"
                ${dl.active ? 'disabled' : ''}
              >
                ${btnLabel}
              </button>
              ${anyDownloaded
            ? `<button type="button" class="btn btn-danger-ghost btn-sm" data-delete-model="${escapeHtml(m.id)}" ${dl.active ? 'disabled' : ''}>Delete</button>`
            : ''
          }
            </div>
          </div>`;
      })
      .join('');
  }

  function renderWhisperUI({ rebuildRecordings = false, rebuildModels = true } = {}) {
    updateWhisperNavUI();
    updateWhisperLanguageLock();
    renderHardwareInfo();
    renderWhisperRuntimeUI();
    renderWhisperDownloadBox();
    if (rebuildModels) {
      renderWhisperModels();
    }
    renderDiarizationUI();
    renderWhisperQueueBanner();
    if (rebuildRecordings) {
      renderRecordings(recordings);
    }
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
        .catch(() => { });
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

  let whisperRuntimeNoteTimer = null;
  function showWhisperRuntimeNote(text) {
    if (!whisperRuntimeNote) return;
    whisperRuntimeNote.textContent = text;
    whisperRuntimeNote.classList.remove('hidden');
    clearTimeout(whisperRuntimeNoteTimer);
    whisperRuntimeNoteTimer = setTimeout(() => {
      whisperRuntimeNote.classList.add('hidden');
    }, 6000);
  }

  async function stopWhisperAndReleaseRam() {
    if (stopWhisperBtn) stopWhisperBtn.disabled = true;
    showAlert(null);
    try {
      const data = await apiRequest('/api/whisper/stop', { method: 'POST' });
      if (data.state) {
        whisperState = {
          ...data.state,
          config: { ...data.state.config, ...(readStorage(STORAGE_KEYS.whisper) || {}) },
        };
      } else {
        whisperState.queue = data.queue || { activeJob: null, pending: [], recentCompleted: [] };
        whisperState.worker = data.worker || { loaded: false, cudaLoaded: false, onnxLoaded: false };
      }

      const actions = [];
      if (data.cancelledActive) actions.push(`halted ${data.cancelledActive}`);
      if (data.cancelledPendingCount > 0) actions.push(`cleared ${data.cancelledPendingCount} queued`);
      const freed = [];
      if (data.unloadedCuda) freed.push('CUDA');
      if (data.unloadedOnnx) freed.push('ONNX');
      if (freed.length > 0) actions.push(`unloaded ${freed.join(' + ')} model`);

      showWhisperRuntimeNote(
        actions.length > 0
          ? `Done: ${actions.join(', ')} — RAM/VRAM released.`
          : 'Already idle — no active transcription or loaded Whisper model in RAM.'
      );

      renderWhisperUI({ rebuildRecordings: true, rebuildModels: false });
      renderRunningTranscript();
    } catch (err) {
      showAlert(`Could not stop Whisper: ${err.message}`);
    } finally {
      if (stopWhisperBtn) stopWhisperBtn.disabled = false;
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
      downloadTranscriptTxt.href =
        data.transcriptTxtUrl || `/recordings/${encodeURIComponent(`${base}.transcript.txt`)}`;
      downloadTranscriptTxt.download = `${base}.transcript.txt`;
      downloadTranscriptJson.href =
        data.transcriptJsonUrl || `/recordings/${encodeURIComponent(`${base}.transcript.json`)}`;
      downloadTranscriptJson.download = `${base}.transcript.json`;

      transcriptFullText.textContent = t.text || '(No speech detected in this segment.)';

      if (Array.isArray(t.chunks) && t.chunks.length > 0) {
        transcriptChunksWrap.innerHTML = t.chunks
          .map((c) => {
            const start = Array.isArray(c.timestamp) ? formatSecondsClock(c.timestamp[0]) : '00:00.00';
            const end = Array.isArray(c.timestamp) && c.timestamp[1] != null ? formatSecondsClock(c.timestamp[1]) : '…';
            const spkHtml = c.speaker
              ? `<span class="speaker-pill ${speakerColorClass(c.speaker)}">${escapeHtml(c.speaker)}</span> `
              : '';
            return `
              <div class="transcript-chunk-row">
                <span class="transcript-chunk-time">[${start} → ${end}]</span>
                <span>${spkHtml}${escapeHtml(c.text || '')}</span>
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
  themeToggleBtn.addEventListener('click', cycleTheme);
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
  autoStopSecondsInput.addEventListener('change', () => {
    saveRecorderSettings();
    scheduleLiveQuietUpdate();
  });
  autoStopSecondsInput.addEventListener('input', () => {
    saveRecorderSettings();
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
      `splitscribe-timing-log-${Date.now()}.json`,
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
      `splitscribe-timing-log-${Date.now()}.csv`,
      'text/csv'
    );
  });

  refreshRecordingsBtn.addEventListener('click', async () => {
    try {
      const data = await apiRequest('/api/recordings');
      renderRecordings(data.recordings);
      await refreshSessionsAndTranscript();
    } catch (err) {
      showAlert(err.message);
    }
  });

  // Collapsible Section 3 & 4 Listeners
  document.querySelectorAll('[data-toggle-section]').forEach((el) => {
    el.addEventListener('click', () => {
      const key = el.getAttribute('data-toggle-section');
      if (key === 'section3') {
        setSectionCollapsed('section3', !section3Collapsed);
      } else if (key === 'section4') {
        setSectionCollapsed('section4', !section4Collapsed);
      }
    });
  });

  // Section 4 Tab & Running Transcript Listeners
  tabBtnRecordings.addEventListener('click', () => setSection4Tab('recordings'));
  tabBtnTranscript.addEventListener('click', () => setSection4Tab('transcript'));

  rtSessionSelect.addEventListener('change', () => {
    if (rtSessionSelect.value) {
      loadSession(rtSessionSelect.value);
    }
  });

  sessionSelect.addEventListener('change', () => {
    if (sessionSelect.value) {
      loadSession(sessionSelect.value);
    }
  });

  recordingsSessionOnly.addEventListener('change', () => {
    saveUiPrefs();
    renderRecordings(recordings);
  });

  newSessionBtn.addEventListener('click', () => openSessionEditModal('create'));
  browserNewSessionBtn.addEventListener('click', () => {
    closeModal(sessionsBrowserModal);
    openSessionEditModal('create');
  });
  renameSessionBtn.addEventListener('click', () => {
    if (!loadedSessionId) {
      openSessionEditModal('create');
      return;
    }
    openSessionEditModal('rename', loadedSessionId);
  });
  browseSessionsBtn.addEventListener('click', () => {
    renderSessionsBrowser();
    openModal(sessionsBrowserModal);
  });

  closeSessionEditModalBtn.addEventListener('click', () => closeModal(sessionEditModal));
  cancelSessionEditBtn.addEventListener('click', () => closeModal(sessionEditModal));
  sessionEditModal.addEventListener('click', (ev) => {
    if (ev.target === sessionEditModal) closeModal(sessionEditModal);
  });

  closeSessionsBrowserBtn.addEventListener('click', () => closeModal(sessionsBrowserModal));
  doneSessionsBrowserBtn.addEventListener('click', () => closeModal(sessionsBrowserModal));
  sessionsBrowserModal.addEventListener('click', (ev) => {
    if (ev.target === sessionsBrowserModal) closeModal(sessionsBrowserModal);
  });

  sessionEditForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const name = sessionNameInput.value.trim();
    const notes = sessionNotesInput.value.trim();
    if (!name) return;

    submitSessionEditBtn.disabled = true;
    try {
      if (sessionEditMode === 'rename' && sessionEditTargetId) {
        const data = await apiRequest(`/api/sessions/${encodeURIComponent(sessionEditTargetId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ name, notes }),
        });
        renderSessionsDropdown(data.sessions);
        if (loadedSessionId === sessionEditTargetId) {
          await loadSession(sessionEditTargetId, { preserveLiveLogs: currentStatus.state !== 'idle' });
        }
      } else {
        const data = await apiRequest('/api/sessions', {
          method: 'POST',
          body: JSON.stringify({ name, notes }),
        });
        renderSessionsDropdown(data.sessions);
        await loadSession(data.session.sessionId);
      }
      closeModal(sessionEditModal);
    } catch (err) {
      showAlert(err.message);
    } finally {
      submitSessionEditBtn.disabled = false;
    }
  });

  sessionsBrowserList.addEventListener('click', async (ev) => {
    const loadBtn = ev.target.closest('[data-session-load]');
    if (loadBtn) {
      const sid = loadBtn.getAttribute('data-session-load');
      closeModal(sessionsBrowserModal);
      await loadSession(sid);
      return;
    }

    const renameBtn = ev.target.closest('[data-session-rename]');
    if (renameBtn) {
      const sid = renameBtn.getAttribute('data-session-rename');
      closeModal(sessionsBrowserModal);
      openSessionEditModal('rename', sid);
      return;
    }

    const delBtn = ev.target.closest('[data-session-delete]');
    if (delBtn) {
      const sid = delBtn.getAttribute('data-session-delete');
      const meta = sessions.find((s) => s.sessionId === sid);
      const label = meta ? `${meta.name} (${sid})` : sid;
      if (!confirm(`Delete session "${label}" and ALL its recordings, transcripts, and timing logs?`)) {
        return;
      }
      try {
        const data = await apiRequest(`/api/sessions/${encodeURIComponent(sid)}`, {
          method: 'DELETE',
        });
        if (loadedSessionId === sid) {
          loadedSessionId = data.sessions[0]?.sessionId || null;
        }
        renderSessionsDropdown(data.sessions);
        renderSessionsBrowser();
        if (loadedSessionId) {
          await loadSession(loadedSessionId);
        } else {
          allLogs = [];
          currentRunningTranscript = null;
          renderLogs();
          renderRecordings(recordings);
          renderRunningTranscript();
        }
      } catch (err) {
        showAlert(err.message);
      }
    }
  });

  for (const cb of [rtShowMarkers, rtShowSplits, rtShowLimits, rtShowGaps]) {
    cb.addEventListener('change', () => {
      saveUiPrefs();
      renderRunningTranscript();
    });
  }

  rtTranscribeMissingBtn.addEventListener('click', async () => {
    const sid = rtSessionSelect.value;
    if (!sid) return;
    try {
      rtTranscribeMissingBtn.disabled = true;
      await apiRequest(`/api/sessions/${encodeURIComponent(sid)}/transcribe-missing`, {
        method: 'POST',
      });
    } catch (err) {
      showAlert(`Could not queue session transcription: ${err.message}`);
      renderRunningTranscript();
    }
  });

  async function copyCurrentRunningTranscript(buttonEl) {
    if (!currentRunningTranscript) return;
    const text =
      rtViewMode === 'document'
        ? buildRunningTranscriptDocumentText(currentRunningTranscript)
        : buildRunningTranscriptPlainText(currentRunningTranscript);
    try {
      await navigator.clipboard.writeText(text);
      const targetBtn = buttonEl || rtCopyBtn;
      const prev = targetBtn.textContent;
      targetBtn.textContent = 'Copied!';
      setTimeout(() => {
        targetBtn.textContent = prev;
      }, 1500);
    } catch (_err) {
      showAlert('Could not copy running transcript to clipboard.');
    }
  }

  rtViewDocBtn.addEventListener('click', () => setRtViewMode('document'));
  rtViewTimelineBtn.addEventListener('click', () => setRtViewMode('timeline'));
  rtCopyBtn.addEventListener('click', () => copyCurrentRunningTranscript(rtCopyBtn));

  async function promptRenameSpeaker(speakerId) {
    if (!currentRunningTranscript || !speakerId) return;
    const currentLabel =
      (currentRunningTranscript.speakerNames && currentRunningTranscript.speakerNames[speakerId]) || '';
    const nextName = prompt(
      `Assign a name for ${speakerId} in this session (leave blank to reset to ${speakerId}):`,
      currentLabel
    );
    if (nextName === null) return;
    try {
      await apiRequest(`/api/sessions/${encodeURIComponent(currentRunningTranscript.sessionId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          speakerNames: { [speakerId]: nextName.trim() },
        }),
      });
      await fetchRunningTranscript(currentRunningTranscript.sessionId);
    } catch (err) {
      showAlert(`Could not rename speaker: ${err.message}`);
    }
  }

  rtSpeakersBar.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-rename-speaker]');
    if (btn) promptRenameSpeaker(btn.getAttribute('data-rename-speaker'));
  });

  runningTranscriptBody.addEventListener('click', (ev) => {
    const copyDocBtn = ev.target.closest('[data-rt-copy-doc]');
    if (copyDocBtn) {
      copyCurrentRunningTranscript(copyDocBtn);
      return;
    }
    const renameBtn = ev.target.closest('[data-rename-speaker]');
    if (renameBtn) {
      promptRenameSpeaker(renameBtn.getAttribute('data-rename-speaker'));
      return;
    }
    const btn = ev.target.closest('[data-rt-transcribe]');
    if (!btn) return;
    requestTranscription(btn.getAttribute('data-rt-transcribe'));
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

  // --- Section 4 Tabs, Collapsible Sections, Session Management & Running Transcript ---
  function saveUiPrefs() {
    writeStorage(STORAGE_KEYS.ui, {
      activeTab: activeSection4Tab,
      rtViewMode,
      section3Collapsed,
      section4Collapsed,
      loadedSessionId,
      recordingsSessionOnly: Boolean(recordingsSessionOnly.checked),
      rtShowMarkers: Boolean(rtShowMarkers.checked),
      rtShowSplits: Boolean(rtShowSplits.checked),
      rtShowLimits: Boolean(rtShowLimits.checked),
      rtShowGaps: Boolean(rtShowGaps.checked),
    });
  }

  function setSectionCollapsed(sectionKey, collapsed, { save = true } = {}) {
    const isCollapsed = Boolean(collapsed);
    if (sectionKey === 'section3') {
      section3Collapsed = isCollapsed;
      section3Card.classList.toggle('collapsed', isCollapsed);
      section3Body.classList.toggle('hidden', isCollapsed);
      toggleSection3Btn.setAttribute('aria-expanded', String(!isCollapsed));
    } else if (sectionKey === 'section4') {
      section4Collapsed = isCollapsed;
      section4Card.classList.toggle('collapsed', isCollapsed);
      section4Body.classList.toggle('hidden', isCollapsed);
      toggleSection4Btn.setAttribute('aria-expanded', String(!isCollapsed));
    }
    if (save) saveUiPrefs();
  }

  function setRtViewMode(mode, { save = true } = {}) {
    rtViewMode = mode === 'timeline' ? 'timeline' : 'document';
    const isDoc = rtViewMode === 'document';
    rtViewDocBtn.classList.toggle('active', isDoc);
    rtViewTimelineBtn.classList.toggle('active', !isDoc);
    rtCopyBtn.textContent = isDoc ? 'Copy Document' : 'Copy Timeline';
    if (save) saveUiPrefs();
    renderRunningTranscript();
  }

  function setSection4Tab(tabName, { save = true } = {}) {
    activeSection4Tab = tabName === 'transcript' ? 'transcript' : 'recordings';
    const isRecs = activeSection4Tab === 'recordings';

    tabBtnRecordings.classList.toggle('active', isRecs);
    tabBtnRecordings.setAttribute('aria-selected', String(isRecs));
    tabPanelRecordings.classList.toggle('hidden', !isRecs);

    tabBtnTranscript.classList.toggle('active', !isRecs);
    tabBtnTranscript.setAttribute('aria-selected', String(!isRecs));
    tabPanelTranscript.classList.toggle('hidden', isRecs);

    if (save) saveUiPrefs();
    if (!isRecs && loadedSessionId) {
      fetchRunningTranscript(loadedSessionId);
    }
  }

  function loadUiPrefs() {
    const saved = readStorage(STORAGE_KEYS.ui);
    if (!saved) return;
    if (typeof saved.loadedSessionId === 'string' && saved.loadedSessionId) {
      loadedSessionId = saved.loadedSessionId;
    }
    if (typeof saved.recordingsSessionOnly === 'boolean') {
      recordingsSessionOnly.checked = saved.recordingsSessionOnly;
    }
    if (typeof saved.rtShowMarkers === 'boolean') rtShowMarkers.checked = saved.rtShowMarkers;
    if (typeof saved.rtShowSplits === 'boolean') rtShowSplits.checked = saved.rtShowSplits;
    if (typeof saved.rtShowLimits === 'boolean') rtShowLimits.checked = saved.rtShowLimits;
    if (typeof saved.rtShowGaps === 'boolean') rtShowGaps.checked = saved.rtShowGaps;
    if (typeof saved.section3Collapsed === 'boolean') {
      setSectionCollapsed('section3', saved.section3Collapsed, { save: false });
    }
    if (typeof saved.section4Collapsed === 'boolean') {
      setSectionCollapsed('section4', saved.section4Collapsed, { save: false });
    }
    if (saved.rtViewMode) setRtViewMode(saved.rtViewMode, { save: false });
    if (saved.activeTab) setSection4Tab(saved.activeTab, { save: false });
  }

  function updateSessionMetaHint() {
    const meta = sessions.find((s) => s.sessionId === loadedSessionId);
    const isRecording = currentStatus.state !== 'idle';
    sessionSelect.disabled = isRecording;
    newSessionBtn.disabled = isRecording;
    renameSessionBtn.disabled = !meta;

    if (!meta) {
      sessionMetaHint.textContent = 'Create a named session or click Start Recording to create one automatically.';
      return;
    }

    const notesPart = meta.notes ? ` · "${meta.notes}"` : '';
    if (meta.isActive) {
      sessionMetaHint.textContent = `Recording live into "${meta.name}"${notesPart}`;
    } else if (meta.partCount === 0) {
      sessionMetaHint.textContent = `New session ready — Start Recording begins Part #1${notesPart}`;
    } else {
      sessionMetaHint.textContent = `${meta.partCount} part(s) · ${meta.totalDurationFormatted} · Start Recording appends Part #${meta.partCount + 1}${notesPart}`;
    }
  }

  function openSessionEditModal(mode, targetSessionId = null) {
    sessionEditMode = mode;
    sessionEditTargetId = targetSessionId;
    if (mode === 'rename' && targetSessionId) {
      const meta = sessions.find((s) => s.sessionId === targetSessionId);
      sessionEditModalTitle.textContent = 'Rename Session';
      submitSessionEditBtn.textContent = 'Save Changes';
      sessionNameInput.value = meta?.name || '';
      sessionNotesInput.value = meta?.notes || '';
    } else {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const suggested = `Session ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
      sessionEditModalTitle.textContent = 'New Recording Session';
      submitSessionEditBtn.textContent = 'Create & Load Session';
      sessionNameInput.value = suggested;
      sessionNotesInput.value = '';
    }
    openModal(sessionEditModal);
    setTimeout(() => {
      sessionNameInput.focus();
      sessionNameInput.select();
    }, 30);
  }

  function renderSessionsBrowser() {
    if (!sessions || sessions.length === 0) {
      sessionsBrowserList.innerHTML = '<div class="empty-state">No sessions yet. Click "+ New Session" to create one.</div>';
      return;
    }

    sessionsBrowserList.innerHTML = sessions
      .map((s) => {
        const isLoaded = s.sessionId === loadedSessionId;
        const canSwitch = currentStatus.state === 'idle' || s.isActive;
        return `
          <div class="session-card ${isLoaded ? 'loaded' : ''}">
            <div class="session-card-info">
              <div class="session-card-title">
                <span>${escapeHtml(s.name)}</span>
                ${s.isActive ? '<span class="ev-badge ev-SESSION_START">LIVE</span>' : ''}
                ${isLoaded ? '<span class="model-tag recommended">Loaded</span>' : ''}
              </div>
              ${s.notes ? `<div class="session-card-notes">${escapeHtml(s.notes)}</div>` : ''}
              <div class="session-card-meta">
                ID: ${escapeHtml(s.sessionId)} · ${s.partCount} part(s) · ${s.transcribedCount}/${s.partCount} transcribed · ${escapeHtml(s.totalDurationFormatted)}${s.deviceName ? ` · ${escapeHtml(s.deviceName)}` : ''}
              </div>
            </div>
            <div class="session-card-actions">
              <button type="button" class="btn ${isLoaded ? 'btn-ghost' : 'btn-primary'} btn-sm" data-session-load="${escapeHtml(s.sessionId)}" ${!canSwitch ? 'disabled' : ''}>
                ${isLoaded ? 'Reload' : 'Load Session'}
              </button>
              <button type="button" class="btn btn-secondary btn-sm" data-session-rename="${escapeHtml(s.sessionId)}">Rename</button>
              <button type="button" class="btn btn-danger-ghost btn-sm" data-session-delete="${escapeHtml(s.sessionId)}" ${s.isActive ? 'disabled' : ''}>Delete</button>
            </div>
          </div>`;
      })
      .join('');
  }

  function renderSessionsDropdown(list, { autoSelectActive = false } = {}) {
    sessions = Array.isArray(list) ? list : [];

    if (sessions.length === 0) {
      loadedSessionId = null;
      sessionSelect.innerHTML = '<option value="">No sessions yet — click + New Session</option>';
      rtSessionSelect.innerHTML = '<option value="">No sessions yet</option>';
      tabCountTranscript.textContent = '0';
      rtTranscribeMissingBtn.disabled = true;
      currentRunningTranscript = null;
      updateSessionMetaHint();
      renderSessionsBrowser();
      renderRecordings(recordings);
      renderRunningTranscript();
      return;
    }

    sessionSelect.innerHTML = sessions
      .map(
        (s) =>
          `<option value="${escapeHtml(s.sessionId)}">${escapeHtml(s.name)}${s.isActive ? ' (LIVE)' : ''} — ${s.partCount} part${s.partCount === 1 ? '' : 's'} (${escapeHtml(s.totalDurationFormatted)})</option>`
      )
      .join('');

    rtSessionSelect.innerHTML = sessions
      .map(
        (s) =>
          `<option value="${escapeHtml(s.sessionId)}">${escapeHtml(s.name)}${s.isActive ? ' (LIVE)' : ''} — ${s.transcribedCount}/${s.partCount} transcribed</option>`
      )
      .join('');

    const activeSess = sessions.find((s) => s.isActive);
    if ((autoSelectActive || currentStatus.state !== 'idle') && activeSess) {
      loadedSessionId = activeSess.sessionId;
    } else if (!loadedSessionId || !sessions.some((s) => s.sessionId === loadedSessionId)) {
      loadedSessionId = sessions[0].sessionId;
    }

    sessionSelect.value = loadedSessionId;
    rtSessionSelect.value = loadedSessionId;

    const selected = sessions.find((s) => s.sessionId === loadedSessionId);
    if (selected) {
      tabCountTranscript.textContent = `${selected.transcribedCount}/${selected.partCount}`;
    }

    updateSessionMetaHint();
    renderSessionsBrowser();
    renderRecordings(recordings);
  }

  async function loadSession(sessionId, { preserveLiveLogs = false } = {}) {
    if (!sessionId) return;
    try {
      const data = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}`);
      loadedSessionId = data.session.sessionId;
      sessionSelect.value = loadedSessionId;
      rtSessionSelect.value = loadedSessionId;
      saveUiPrefs();

      // Load this session's timing log into Section 3 (unless we're preserving active live logs)
      if (!preserveLiveLogs) {
        allLogs = Array.isArray(data.session.logs) ? data.session.logs.slice() : [];
        renderLogs();
      }

      currentRunningTranscript = data.runningTranscript;
      tabCountTranscript.textContent = `${currentRunningTranscript.transcribedParts}/${currentRunningTranscript.totalParts}`;
      updateSessionMetaHint();
      renderSessionsBrowser();
      renderRecordings(recordings);
      renderRunningTranscript();
    } catch (err) {
      showAlert(`Could not load session: ${err.message}`);
    }
  }

  function updateRunningTranscriptExportLinks(sessionId) {
    if (!sessionId) {
      rtDownloadTxtBtn.href = '#';
      rtDownloadJsonBtn.href = '#';
      return;
    }
    const qs = new URLSearchParams({
      format: 'txt',
      style: rtViewMode === 'document' ? 'document' : 'timeline',
      download: '1',
      markers: rtShowMarkers.checked ? '1' : '0',
      splits: rtShowSplits.checked ? '1' : '0',
      limits: rtShowLimits.checked ? '1' : '0',
      gaps: rtShowGaps.checked ? '1' : '0',
    });
    rtDownloadTxtBtn.href = `/api/sessions/${encodeURIComponent(sessionId)}/transcript?${qs.toString()}`;
    rtDownloadJsonBtn.href = `/api/sessions/${encodeURIComponent(sessionId)}/transcript?download=1`;
  }

  async function fetchRunningTranscript(sessionId) {
    if (!sessionId) {
      currentRunningTranscript = null;
      renderRunningTranscript();
      return;
    }
    try {
      const data = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/transcript`);
      currentRunningTranscript = data.runningTranscript;
      tabCountTranscript.textContent = `${currentRunningTranscript.transcribedParts}/${currentRunningTranscript.totalParts}`;
      updateRunningTranscriptExportLinks(sessionId);
      renderRunningTranscript();
    } catch (err) {
      runningTranscriptBody.innerHTML = `<div class="empty-state">Could not load running transcript: ${escapeHtml(err.message)}</div>`;
    }
  }

  async function refreshSessionsAndTranscript({ autoSelectActive = false } = {}) {
    try {
      const data = await apiRequest('/api/sessions');
      renderSessionsDropdown(data.sessions, { autoSelectActive });
      if (rtSessionSelect.value) {
        await fetchRunningTranscript(rtSessionSelect.value);
      }
    } catch (_err) {
      // ignore transient errors
    }
  }

  function markTitleForRunningTranscript(type) {
    const map = {
      SESSION_START: 'SESSION START',
      MARKER: '⚑ MARKED TIME',
      SIZE_LIMIT_REACHED: 'MB LIMIT',
      QUIET_SPLIT: '✂ QUIET SPLIT',
      MANUAL_SPLIT: '✂ MANUAL SPLIT',
      SESSION_STOP: 'SESSION STOP',
    };
    return map[type] || type;
  }

  function buildRunningTranscriptPlainText(rt) {
    if (!rt) return '';
    const lines = [];
    const titleLabel =
      rt.sessionName && rt.sessionName !== rt.sessionId
        ? `${rt.sessionName} (${rt.sessionId})`
        : `Session ${rt.sessionId}`;
    lines.push(`=== SplitScribe Running Transcript — ${titleLabel} ===`);
    if (rt.sessionNotes) lines.push(`Notes: ${rt.sessionNotes}`);
    if (rt.deviceName) lines.push(`Device: ${rt.deviceName}`);
    lines.push(
      `Started: ${rt.sessionStartWall} | Parts transcribed: ${rt.transcribedParts}/${rt.totalParts} | Total audio: ${rt.totalDurationFormatted}`
    );
    lines.push('');

    for (const item of rt.items || []) {
      if (item.kind === 'mark') {
        if (item.eventType === 'MARKER' && !rtShowMarkers.checked) continue;
        if (
          (item.eventType === 'QUIET_SPLIT' || item.eventType === 'MANUAL_SPLIT') &&
          !rtShowSplits.checked
        ) {
          continue;
        }
        if (item.eventType === 'SIZE_LIMIT_REACHED' && !rtShowLimits.checked) continue;
        lines.push(
          `\n--- [${markTitleForRunningTranscript(item.eventType)} @ ${item.sessionFormatted} | Wall ${item.wallTime}] ${item.message} ---\n`
        );
      } else if (item.kind === 'speech') {
        const spk = item.speakerLabel || item.speaker;
        const spkTag = spk ? ` [${spk}]` : '';
        lines.push(`[${item.sessionFormatted} | ${item.wallTime} | Part #${item.partNumber}]${spkTag} ${item.text}`);
      } else if (item.kind === 'untranscribed_part' && rtShowGaps.checked) {
        lines.push(
          `[${item.sessionFormatted} | ${item.wallTime} | Part #${item.partNumber}] (${item.isActive ? 'Recording…' : `Not yet transcribed — ${item.filename}`})`
        );
      }
    }

    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  function buildDocumentBlocksClient(rt) {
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
        if (item.eventType === 'MARKER' && !rtShowMarkers.checked) continue;
        if (
          (item.eventType === 'QUIET_SPLIT' || item.eventType === 'MANUAL_SPLIT') &&
          !rtShowSplits.checked
        ) {
          continue;
        }
        if (item.eventType === 'SIZE_LIMIT_REACHED' && !rtShowLimits.checked) continue;
        if (item.eventType === 'SESSION_START' || item.eventType === 'SESSION_STOP') continue;

        flushPara();
        blocks.push({ kind: 'mark', item });
        continue;
      }

      if (item.kind === 'untranscribed_part') {
        if (rtShowGaps.checked) {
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
          item.sessionMs - currentPara.lastEndMs > 4500 ||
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

  function buildRunningTranscriptDocumentText(rt) {
    if (!rt) return '';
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

    const blocks = buildDocumentBlocksClient(rt);
    for (const b of blocks) {
      if (b.kind === 'mark') {
        lines.push(
          `— ${markTitleForRunningTranscript(b.item.eventType)} @ ${b.item.sessionFormatted} (${b.item.wallTime}) — ${b.item.message}`
        );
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

  function renderRunningTranscriptDocument(rt, activeFilename, pendingSet) {
    const blocks = buildDocumentBlocksClient(rt);
    const wordCount = blocks
      .filter((b) => b.kind === 'paragraph')
      .reduce((acc, b) => acc + b.text.split(/\s+/).filter(Boolean).length, 0);

    const titleLabel =
      rt.sessionName && rt.sessionName !== rt.sessionId ? rt.sessionName : `Session ${rt.sessionId}`;

    const bodyParts = [];
    for (const b of blocks) {
      if (b.kind === 'mark') {
        bodyParts.push(`
          <div class="rt-doc-divider mark-${escapeHtml(b.item.eventType)}" title="${escapeHtml(b.item.message)}">
            <span>${escapeHtml(markTitleForRunningTranscript(b.item.eventType))} · ${escapeHtml(b.item.sessionFormatted)} (${escapeHtml(b.item.wallTime)})</span>
          </div>`);
      } else if (b.kind === 'gap') {
        const isActiveJob = activeFilename === b.item.filename;
        const isQueued = pendingSet.has(b.item.filename);
        const actionHtml = b.item.isActive
          ? '<span class="ev-badge ev-SESSION_START">RECORDING…</span>'
          : isActiveJob
            ? '<span class="ev-badge ev-WHISPER_QUEUED">TRANSCRIBING…</span>'
            : isQueued
              ? '<span class="ev-badge ev-WHISPER_QUEUED">QUEUED</span>'
              : `<button type="button" class="btn btn-ghost btn-sm" data-rt-transcribe="${escapeHtml(b.item.filename)}">Transcribe Part #${b.item.partNumber}</button>`;
        bodyParts.push(`
          <div class="rt-doc-gap-note">
            <span>[Part #${b.item.partNumber} · ${escapeHtml(b.item.sessionFormatted)} (${escapeHtml(b.item.durationFormatted)}) — ${b.item.isActive ? 'Currently recording' : 'Not yet transcribed'}]</span>
            ${actionHtml}
          </div>`);
      } else if (b.kind === 'paragraph') {
        const headingHtml = b.speaker
          ? `<div class="rt-doc-speaker-heading">
               <button type="button" class="speaker-pill ${speakerColorClass(b.speaker)}" data-rename-speaker="${escapeHtml(b.speaker)}" title="Click to rename ${escapeHtml(b.speaker)}">${escapeHtml(b.speakerLabel || b.speaker)}</button>
               <span class="rt-doc-time-inline">${escapeHtml(b.startFormatted)} · Wall ${escapeHtml(b.wallTime)}</span>
             </div>`
          : `<div class="rt-doc-speaker-heading">
               <span class="rt-doc-time-inline">${escapeHtml(b.startFormatted)} · Wall ${escapeHtml(b.wallTime)} · Part #${b.partNumber}</span>
             </div>`;
        bodyParts.push(`
          <div class="rt-doc-para-group">
            ${headingHtml}
            <p class="rt-doc-para">${escapeHtml(b.text)}</p>
          </div>`);
      }
    }

    const contentHtml =
      bodyParts.length > 0
        ? bodyParts.join('')
        : '<div class="empty-state">No transcribed paragraphs yet. Transcribe one or more parts to view the full document.</div>';

    runningTranscriptBody.classList.add('document-mode');
    runningTranscriptBody.innerHTML = `
      <article class="rt-doc-sheet">
        <header class="rt-doc-header">
          <div>
            <h3 class="rt-doc-title">${escapeHtml(titleLabel)}</h3>
            <p class="rt-doc-subtitle">Started ${escapeHtml(rt.sessionStartWall)} · ${rt.transcribedParts}/${rt.totalParts} parts transcribed · ${wordCount.toLocaleString()} words</p>
            ${rt.sessionNotes ? `<p class="rt-doc-notes">${escapeHtml(rt.sessionNotes)}</p>` : ''}
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-rt-copy-doc="1">Copy Document</button>
        </header>
        ${contentHtml}
      </article>`;
  }

  function renderRunningTranscript() {
    const rt = currentRunningTranscript;
    if (!rt) {
      rtSummaryStrip.classList.add('hidden');
      rtSpeakersBar.classList.add('hidden');
      rtTranscribeMissingBtn.disabled = true;
      runningTranscriptBody.innerHTML =
        '<div class="empty-state">No recording session selected yet. Start a recording or select a saved session above.</div>';
      return;
    }

    updateRunningTranscriptExportLinks(rt.sessionId);

    const missingCount = Array.isArray(rt.untranscribedFiles) ? rt.untranscribedFiles.length : 0;
    rtTranscribeMissingBtn.disabled = missingCount === 0;
    rtTranscribeMissingBtn.textContent =
      missingCount > 0 ? `Transcribe Missing (${missingCount})` : 'All Parts Transcribed';

    rtSummaryStrip.classList.remove('hidden');
    const titleLabel =
      rt.sessionName && rt.sessionName !== rt.sessionId
        ? `${rt.sessionName} (${rt.sessionId})`
        : rt.sessionId;
    rtSummaryStrip.innerHTML = `
      <span>Session: <strong>${escapeHtml(titleLabel)}</strong>${rt.isActive ? ' <span class="ev-badge ev-SESSION_START">LIVE</span>' : ''}</span>
      <span>Started: <strong>${escapeHtml(rt.sessionStartWall)}</strong></span>
      <span>Total Audio: <strong>${escapeHtml(rt.totalDurationFormatted)}</strong></span>
      <span>Transcribed: <strong>${rt.transcribedParts}/${rt.totalParts}</strong></span>
      <span>Splits: <strong>${rt.splitCount}</strong></span>
      <span>Manual Markers: <strong>${rt.manualMarkerCount}</strong></span>
    `;

    const detectedSpeakers = Array.isArray(rt.speakers) ? rt.speakers : [];
    if (detectedSpeakers.length > 0) {
      rtSpeakersBar.classList.remove('hidden');
      rtSpeakersBar.innerHTML =
        '<span>Detected Speakers (click to rename):</span>' +
        detectedSpeakers
          .map((spkId) => {
            const label = (rt.speakerNames && rt.speakerNames[spkId]) || spkId;
            return `<button type="button" class="speaker-pill ${speakerColorClass(spkId)}" data-rename-speaker="${escapeHtml(spkId)}" title="Click to rename ${escapeHtml(spkId)}">${escapeHtml(label)} ✎</button>`;
          })
          .join('');
    } else {
      rtSpeakersBar.classList.add('hidden');
      rtSpeakersBar.innerHTML = '';
    }

    const activeFilename = whisperState.queue?.activeJob?.filename;
    const pendingSet = new Set((whisperState.queue?.pending || []).map((j) => j.filename));

    if (rtViewMode === 'document') {
      renderRunningTranscriptDocument(rt, activeFilename, pendingSet);
      return;
    }

    runningTranscriptBody.classList.remove('document-mode');
    const htmlRows = [];
    for (const item of rt.items || []) {
      if (item.kind === 'mark') {
        if (item.eventType === 'MARKER' && !rtShowMarkers.checked) continue;
        if (
          (item.eventType === 'QUIET_SPLIT' || item.eventType === 'MANUAL_SPLIT') &&
          !rtShowSplits.checked
        ) {
          continue;
        }
        if (item.eventType === 'SIZE_LIMIT_REACHED' && !rtShowLimits.checked) continue;

        htmlRows.push(`
          <div class="rt-mark-row mark-${escapeHtml(item.eventType)}">
            <span class="ev-badge ev-${escapeHtml(item.eventType)}">${escapeHtml(markTitleForRunningTranscript(item.eventType))}</span>
            <span class="rt-mark-time">${escapeHtml(item.sessionFormatted)} · Wall ${escapeHtml(item.wallTime)}</span>
            <span class="rt-mark-msg">${escapeHtml(item.message)}</span>
          </div>`);
        continue;
      }

      if (item.kind === 'speech') {
        const spkBadge = item.speaker
          ? `<div class="rt-speech-speaker-line"><button type="button" class="speaker-pill ${speakerColorClass(item.speaker)}" data-rename-speaker="${escapeHtml(item.speaker)}" title="Click to rename ${escapeHtml(item.speaker)}">${escapeHtml(item.speakerLabel || item.speaker)}</button>${item.speakerChanged ? '<span class="hint">speaker changed</span>' : ''}</div>`
          : '';
        htmlRows.push(`
          <div class="rt-speech-row ${item.speakerChanged ? 'speaker-changed' : ''}">
            <div class="rt-speech-time">
              <span>${escapeHtml(item.sessionFormatted)}</span>
              <span class="rt-speech-sub">Wall ${escapeHtml(item.wallTime)} · Part #${item.partNumber}</span>
            </div>
            <div class="rt-speech-body">
              ${spkBadge}
              <div class="rt-speech-text">${escapeHtml(item.text)}</div>
            </div>
          </div>`);
        continue;
      }

      if (item.kind === 'silence_part') {
        htmlRows.push(`
          <div class="rt-gap-row">
            <span class="mono">Part #${item.partNumber} · ${escapeHtml(item.sessionFormatted)} (Wall ${escapeHtml(item.wallTime)}) — ${escapeHtml(item.text)}</span>
          </div>`);
        continue;
      }

      if (item.kind === 'untranscribed_part' && rtShowGaps.checked) {
        const isActiveJob = activeFilename === item.filename;
        const isQueued = pendingSet.has(item.filename);
        const actionHtml = item.isActive
          ? '<span class="ev-badge ev-SESSION_START">RECORDING…</span>'
          : isActiveJob
            ? '<span class="ev-badge ev-WHISPER_QUEUED">TRANSCRIBING…</span>'
            : isQueued
              ? '<span class="ev-badge ev-WHISPER_QUEUED">QUEUED</span>'
              : `<button type="button" class="btn btn-secondary btn-sm" data-rt-transcribe="${escapeHtml(item.filename)}">Transcribe</button>`;

        htmlRows.push(`
          <div class="rt-gap-row">
            <span class="mono">Part #${item.partNumber} (${escapeHtml(item.durationFormatted)}) · ${escapeHtml(item.sessionFormatted)} · Wall ${escapeHtml(item.wallTime)} — ${item.isActive ? 'Currently recording' : 'Not yet transcribed'}</span>
            ${actionHtml}
          </div>`);
      }
    }

    runningTranscriptBody.innerHTML =
      htmlRows.length > 0
        ? htmlRows.join('')
        : '<div class="empty-state">No transcript entries match the current filters. Transcribe one or more parts to populate the running transcript.</div>';
  }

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
      closeModal(sessionEditModal);
      closeModal(sessionsBrowserModal);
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
  whisperCudaComputeSelect.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  whisperBatchSizeInput.addEventListener('input', () => {
    whisperBatchVal.textContent = String(whisperBatchSizeInput.value);
    saveWhisperSettings();
  });
  whisperDeviceSelect.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  whisperLanguageSelect.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  whisperTaskSelect.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  whisperReturnTimestampsInput.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  whisperChunkLengthInput.addEventListener('change', () => saveWhisperSettings());
  whisperStrideLengthInput.addEventListener('change', () => saveWhisperSettings());
  diarizationEnabledInput.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  diarizationNumSpeakersSelect.addEventListener('change', () => saveWhisperSettings({ immediate: true }));
  diarizationThresholdInput.addEventListener('input', () => {
    diarThresholdVal.textContent = String(diarizationThresholdInput.value);
    saveWhisperSettings();
  });

  refreshHardwareBtn.addEventListener('click', async () => {
    refreshHardwareBtn.disabled = true;
    try {
      const data = await apiRequest('/api/hardware?refresh=1');
      whisperState.hardware = data.hardware;
      renderHardwareInfo();
    } catch (err) {
      showAlert(`Hardware detection failed: ${err.message}`);
    } finally {
      refreshHardwareBtn.disabled = false;
    }
  });

  if (stopWhisperBtn) {
    stopWhisperBtn.addEventListener('click', stopWhisperAndReleaseRam);
  }

  whisperQueueBanner.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-whisper-stop]')) {
      stopWhisperAndReleaseRam();
    }
  });

  downloadDiarBtn.addEventListener('click', async () => {
    try {
      await apiRequest('/api/whisper/diarization/download', { method: 'POST' });
    } catch (err) {
      showAlert(`Could not download diarization models: ${err.message}`);
    }
  });

  deleteDiarBtn.addEventListener('click', async () => {
    if (!confirm('Delete downloaded speaker diarization models (~42 MB) from disk?')) return;
    try {
      const data = await apiRequest('/api/whisper/diarization/models', { method: 'DELETE' });
      whisperState.diarization = data.diarization;
      renderDiarizationUI();
    } catch (err) {
      showAlert(`Could not delete diarization models: ${err.message}`);
    }
  });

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
      if (payload.whisper) {
        whisperState = {
          ...payload.whisper,
          config: { ...payload.whisper.config, ...(readStorage(STORAGE_KEYS.whisper) || {}) },
        };
        renderWhisperUI();
      }
      updateStatusUI(payload.status);
      renderRecordings(payload.recordings || []);
      if (payload.sessions) {
        renderSessionsDropdown(payload.sessions);
      }
      if (payload.status?.state !== 'idle') {
        allLogs = payload.logs || [];
        renderLogs();
        if (loadedSessionId) {
          fetchRunningTranscript(loadedSessionId);
        }
      } else if (loadedSessionId) {
        loadSession(loadedSessionId);
      } else {
        allLogs = payload.logs || [];
        renderLogs();
      }
    });

    es.addEventListener('status', (ev) => {
      updateStatusUI(JSON.parse(ev.data));
      updateSessionMetaHint();
    });

    es.addEventListener('sessionsChanged', (ev) => {
      renderSessionsDropdown(JSON.parse(ev.data));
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

      // Keep the running transcript live-updated whenever markers, splits, or sessions change
      if (
        ['SESSION_START', 'SESSION_STOP', 'MARKER', 'QUIET_SPLIT', 'MANUAL_SPLIT', 'SIZE_LIMIT_REACHED'].includes(
          entry.type
        )
      ) {
        refreshSessionsAndTranscript({ autoSelectActive: entry.type === 'SESSION_START' });
      }
    });

    es.addEventListener('logsCleared', () => {
      allLogs = [];
      renderLogs();
    });

    es.addEventListener('recordingsChanged', (ev) => {
      renderRecordings(JSON.parse(ev.data));
      refreshSessionsAndTranscript();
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
      const prevActive = Boolean(whisperState.download?.active);
      const nextDl = JSON.parse(ev.data);
      whisperState.download = nextDl;

      // Update progress bars/nav in-place without destroying model cards or <audio> elements
      updateWhisperNavUI();
      renderWhisperDownloadBox();
      renderWhisperQueueBanner();

      if (prevActive !== Boolean(nextDl.active)) {
        renderWhisperModels();
      } else if (nextDl.active && nextDl.modelId) {
        const activeBtn = whisperModelsListEl.querySelector(
          `[data-download-model="${CSS.escape(nextDl.modelId)}"]`
        );
        if (activeBtn) {
          activeBtn.textContent = `Downloading ${nextDl.overallPct || 0}%`;
        }
      }
    });

    es.addEventListener('whisperDiarization', (ev) => {
      whisperState.diarization = JSON.parse(ev.data);
      renderDiarizationUI();
    });

    es.addEventListener('whisperHardware', (ev) => {
      whisperState.hardware = JSON.parse(ev.data);
      renderHardwareInfo();
    });

    es.addEventListener('whisperWorker', (ev) => {
      whisperState.worker = JSON.parse(ev.data);
      renderWhisperRuntimeUI();
    });

    es.addEventListener('whisperQueue', (ev) => {
      whisperState.queue = JSON.parse(ev.data);
      renderWhisperUI({ rebuildRecordings: true, rebuildModels: false });
      renderRunningTranscript();
    });

    es.addEventListener('whisperStopped', (ev) => {
      const info = JSON.parse(ev.data);
      if (info.worker) whisperState.worker = info.worker;
      if (info.queue) whisperState.queue = info.queue;
      renderWhisperUI({ rebuildRecordings: true, rebuildModels: false });
      renderRunningTranscript();
    });

    es.addEventListener('whisperTranscript', () => {
      renderWhisperUI({ rebuildRecordings: true, rebuildModels: false });
      refreshSessionsAndTranscript();
    });
  }

  // Initial render — restore saved settings from localStorage first
  loadSavedTheme();
  loadRecorderSettings();
  loadLlmSettingsLocal();
  loadWhisperSettingsLocal();
  loadUiPrefs();
  updateStatusUI(currentStatus);
  renderLogs();
  renderRecordings(recordings);
  renderSessionsDropdown(sessions);
  if (loadedSessionId && currentStatus.state === 'idle') {
    loadSession(loadedSessionId);
  } else if (loadedSessionId) {
    fetchRunningTranscript(loadedSessionId);
  }
  drawTimeline();
  connectSSE();
})();
