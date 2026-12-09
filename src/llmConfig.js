const fs = require('fs');
const path = require('path');

const CONFIG_DIR = path.join(__dirname, '..', 'config');
const CONFIG_FILE = path.join(CONFIG_DIR, 'llm.config.json');

const PROVIDER_PRESETS = {
  local_lmstudio: {
    label: 'Local — LM Studio (OpenAI-compatible)',
    mode: 'local',
    apiFormat: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    defaultModel: 'local-model',
    requiresApiKey: false,
  },
  local_ollama: {
    label: 'Local — Ollama (OpenAI-compatible)',
    mode: 'local',
    apiFormat: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.2',
    requiresApiKey: false,
  },
  local_custom: {
    label: 'Local — Custom OpenAI-compatible',
    mode: 'local',
    apiFormat: 'openai',
    baseUrl: 'http://localhost:8080/v1',
    defaultModel: '',
    requiresApiKey: false,
  },
  gemini: {
    label: 'External — Google Gemini',
    mode: 'external',
    apiFormat: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    requiresApiKey: true,
  },
  openai: {
    label: 'External — OpenAI / Compatible API',
    mode: 'external',
    apiFormat: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    requiresApiKey: true,
  },
};

function getDefaultLlmConfig() {
  const envProvider = process.env.LLM_PROVIDER || (process.env.GEMINI_API_KEY ? 'gemini' : 'local_lmstudio');
  const preset = PROVIDER_PRESETS[envProvider] || PROVIDER_PRESETS.local_lmstudio;

  return {
    enabled: Boolean(process.env.LLM_ENABLED === 'true' || process.env.GEMINI_API_KEY || process.env.LLM_API_KEY),
    provider: PROVIDER_PRESETS[envProvider] ? envProvider : 'local_lmstudio',
    mode: preset.mode,
    apiFormat: preset.apiFormat,
    baseUrl: process.env.LLM_BASE_URL || preset.baseUrl,
    model: process.env.LLM_MODEL || preset.defaultModel,
    apiKey: process.env.LLM_API_KEY || process.env.GEMINI_API_KEY || '',
    temperature: Number.isFinite(Number(process.env.LLM_TEMPERATURE)) ? Number(process.env.LLM_TEMPERATURE) : 0.3,
    systemPrompt: process.env.LLM_SYSTEM_PROMPT || '',
    updatedAt: null,
  };
}

function normalizeLlmConfig(input = {}, existing = null) {
  const base = existing || getDefaultLlmConfig();
  const providerKey = PROVIDER_PRESETS[input.provider] ? input.provider : base.provider;
  const preset = PROVIDER_PRESETS[providerKey] || PROVIDER_PRESETS.local_lmstudio;

  const baseUrl =
    typeof input.baseUrl === 'string' && input.baseUrl.trim()
      ? input.baseUrl.trim().replace(/\/+$/, '')
      : base.baseUrl || preset.baseUrl;

  const model =
    typeof input.model === 'string'
      ? input.model.trim()
      : base.model || preset.defaultModel;

  // Keep existing API key if UI sends undefined or masked placeholder
  let apiKey = base.apiKey || '';
  if (typeof input.apiKey === 'string' && input.apiKey !== '••••••••') {
    apiKey = input.apiKey.trim();
  }
  if (input.clearApiKey === true) {
    apiKey = '';
  }

  const parsedTemp = Number(input.temperature);
  const temperature =
    Number.isFinite(parsedTemp) && parsedTemp >= 0 && parsedTemp <= 2
      ? Number(parsedTemp.toFixed(2))
      : base.temperature;

  return {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : Boolean(base.enabled),
    provider: providerKey,
    mode: preset.mode,
    apiFormat: preset.apiFormat,
    baseUrl,
    model,
    apiKey,
    temperature,
    systemPrompt: typeof input.systemPrompt === 'string' ? input.systemPrompt : base.systemPrompt || '',
    updatedAt: new Date().toISOString(),
  };
}

function loadLlmConfig() {
  const defaults = getDefaultLlmConfig();
  if (!fs.existsSync(CONFIG_FILE)) {
    return defaults;
  }
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return normalizeLlmConfig(parsed, defaults);
  } catch (_err) {
    return defaults;
  }
}

function saveLlmConfig(partialConfig) {
  const current = loadLlmConfig();
  const next = normalizeLlmConfig(partialConfig, current);
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

/**
 * Redact API key before sending config to browser clients.
 */
function sanitizeLlmConfigForClient(cfg) {
  return {
    enabled: cfg.enabled,
    provider: cfg.provider,
    mode: cfg.mode,
    apiFormat: cfg.apiFormat,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    hasApiKey: Boolean(cfg.apiKey),
    apiKeyPreview: cfg.apiKey
      ? cfg.apiKey.length > 8
        ? `${cfg.apiKey.slice(0, 4)}…${cfg.apiKey.slice(-4)}`
        : '••••'
      : '',
    temperature: cfg.temperature,
    systemPrompt: cfg.systemPrompt,
    updatedAt: cfg.updatedAt,
  };
}

/**
 * Test connectivity to the configured local or external LLM API.
 */
async function testLlmConnection(overrideConfig = null) {
  const saved = loadLlmConfig();
  const cfg = overrideConfig ? normalizeLlmConfig(overrideConfig, saved) : saved;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    if (cfg.apiFormat === 'gemini') {
      if (!cfg.apiKey) {
        return { ok: false, error: 'Gemini API key is required to test connection.' };
      }
      const url = `${cfg.baseUrl}/models?key=${encodeURIComponent(cfg.apiKey)}`;
      const res = await fetch(url, { signal: controller.signal });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          error: data.error?.message || `Gemini API returned HTTP ${res.status}`,
        };
      }
      const models = (data.models || [])
        .map((m) => (m.name || '').replace(/^models\//, ''))
        .filter(Boolean)
        .slice(0, 25);
      return {
        ok: true,
        provider: cfg.provider,
        message: `Connected to Gemini API (${models.length} model(s) listed).`,
        models,
      };
    }

    // OpenAI-compatible endpoint (LM Studio, Ollama, OpenAI, OpenRouter, custom)
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.apiKey) {
      headers.Authorization = `Bearer ${cfg.apiKey}`;
    }
    const url = `${cfg.baseUrl}/models`;
    const res = await fetch(url, { headers, signal: controller.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: data.error?.message || `Endpoint returned HTTP ${res.status}`,
      };
    }
    const models = (data.data || []).map((m) => m.id).filter(Boolean).slice(0, 25);
    return {
      ok: true,
      provider: cfg.provider,
      message: `Connected to ${cfg.baseUrl} (${models.length} model(s) available).`,
      models,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err.name === 'AbortError'
          ? `Connection timed out reaching ${cfg.baseUrl}`
          : `Could not reach ${cfg.baseUrl}: ${err.message}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reusable text generation helper for future features (transcription notes, summaries, etc.).
 */
async function generateText({ prompt, systemPrompt, overrideConfig = null }) {
  const saved = loadLlmConfig();
  const cfg = overrideConfig ? normalizeLlmConfig(overrideConfig, saved) : saved;
  const sys = systemPrompt !== undefined ? systemPrompt : cfg.systemPrompt;

  if (cfg.apiFormat === 'gemini') {
    if (!cfg.apiKey) throw new Error('Gemini API key is not configured.');
    const model = cfg.model || 'gemini-2.5-flash';
    const url = `${cfg.baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
    const body = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: cfg.temperature },
    };
    if (sys) {
      body.systemInstruction = { parts: [{ text: sys }] };
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error?.message || `Gemini request failed (${res.status})`);
    }
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    return { text, raw: data };
  }

  // OpenAI-compatible chat completions
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  const messages = [];
  if (sys) messages.push({ role: 'system', content: sys });
  messages.push({ role: 'user', content: prompt });

  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: cfg.model,
      messages,
      temperature: cfg.temperature,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || `LLM request failed (${res.status})`);
  }
  const text = data.choices?.[0]?.message?.content || '';
  return { text, raw: data };
}

module.exports = {
  PROVIDER_PRESETS,
  loadLlmConfig,
  saveLlmConfig,
  sanitizeLlmConfigForClient,
  testLlmConnection,
  generateText,
};
