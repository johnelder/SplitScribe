# SplitScribe (Open-Source Power-User & Server Edition)

A self-hosted **Node.js / Express + EJS** local audio capture, quiet-moment auto-splitting, and AI transcription workbench built for **developers, audio engineers, researchers, and power users** who want full control over capture parameters, hardware acceleration backends, and local inference pipelines.

SplitScribe discovers local audio capture devices on the host machine, records 16-bit PCM `.wav` segments up to **20 MB**, waits for a **quiet moment** to cleanly finalize each RIFF/WAVE header and open the next file without dropping audio, organizes recordings into **portable per-session folders**, transcribes pieces locally using **Native CUDA `faster-whisper`** (with ONNX WebGPU/DirectML/CPU fallback) and pure-Node **Speaker Diarization (`sherpa-onnx`)**, and assembles a live **Document / Timeline Running Transcript** with all marked times inline.

> **Open-Source & Self-Hosted:** This repository is the free, open-source edition designed to run locally or on a workstation/home server—exposing granular dBFS threshold controls, real-time SSE telemetry, PM2 process management, full REST/SSE APIs, and direct Whisper/CUDA tuning.

![SplitScribe live recording dashboard showing device selection, 20 MB quiet-split monitor, dBFS VU meter, and rolling timeline](docs/screenshot.jpg)

---

## Features

### Audio Capture & Smart Splitting
- **Local Recording Device Detection**: Automatically discovers local audio input devices via bundled `ffmpeg-static` (Windows DirectShow, macOS AVFoundation, Linux PulseAudio/ALSA) with one-click refresh.
- **20 MB Quiet-Moment Auto-Splitting**:
  - Records valid RIFF/WAVE `.wav` files (16-bit PCM, `44.1 / 48 / 16 kHz`, Stereo or Mono).
  - Once the active file reaches **20 MB** (configurable), enters **`WAITING FOR QUIET`** mode and monitors audio levels in 50 ms frames.
  - When input stays at or below the quiet threshold (default `-40 dBFS`, adjustable live) for the configured hold duration (default `400 ms`), finalizes the current `.wav` header and seamlessly opens the next numbered part (`part002.wav`, etc.) without dropping audio.
- **Auto-Stop Timer**: Optional **Auto-Stop Recording After (seconds)** setting (`0` = off / manual stop, adjustable live while recording) with a live `⏱ Auto-stop HH:MM:SS` countdown pill and `AUTO_STOP` log marker.
- **Live Audio Monitor & Timing Log**:
  - Real-time Server-Sent Events (`/api/events`) driving a dBFS VU meter, quiet-threshold indicator, file-size progress bar, quiet-hold meter, and scrolling canvas timeline with vertical marker lines (`20MB`, `SPLIT`, `MARK`).
  - Manual **Mark** and **Split Now** controls during recording.
  - On-screen **Split Timing & Event Log** with wall-clock time (`HH:MM:SS.mmm`), session elapsed time, wait duration after hitting 20 MB, filter toggle (**Splits & Markers only**), and **JSON / CSV** export.

### Session Management & Per-Session Folders
- **Create, Name, Load, Resume, Rename & Delete Sessions**:
  - Top **Session Bar** with session picker, **`+ New Session`**, **`✎ Rename`**, and **`Browse Past Sessions`** modal.
  - Loading a past session restores its full timing log (Section 3), filters Section 4 to that session's files, and loads its Running Transcript.
  - Starting a recording while a past session is loaded safely appends as `part(N+1).wav`, continues cumulative elapsed time, and merges prior timing events without overwriting earlier parts.
- **Organized Folder Layout**: Every session gets its own subfolder inside `recordings/<sessionId>/` containing its `.wav` files, `.transcript.json`/`.txt`, `_timing_log.json`, and portable `session.json`. Any legacy flat `rec_<sessionId>_*` files are migrated automatically on startup.

### Whisper AI (Native CUDA + ONNX) & Hardware Auto-Detection
- **Automatic Hardware Detection** (`GET /api/hardware`):
  - Probes local NVIDIA GPUs (`nvidia-smi`), `.venv-cuda` `ctranslate2` CUDA device count, CPU cores, RAM, and bundled `onnxruntime-node` backends (`cpu`, `webgpu`, `dml`).
  - **`Auto-detect` Compute Device**: Selects **Native CUDA (`faster-whisper`)** first on NVIDIA RTX GPUs (falls back to **WebGPU GPU**, then **CPU**).
- **Native CUDA `faster-whisper` (CTranslate2)**:
  - Uses **`float16` / `int8_float16` / `int8`** on NVIDIA Tensor Cores and **`BatchedInferencePipeline`** (`batch_size=1–32`, default `16`) with Silero VAD — transcribing a 2-minute `.wav` piece in **~0.5–1.5 seconds** on an RTX 3080.
- **Isolated Background Workers & Low-RAM Streaming**:
  - Both CUDA (`.venv-cuda` Python subprocess) and ONNX (Node `child_process.fork`) workers run in isolated OS processes so GPU/native errors never interrupt live recording, and automatically fall back to CPU if a GPU backend fails.
  - Model downloads stream directly to disk (`models/faster-whisper/` or `models/whisper/`) without buffering gigabytes in RAM, and idle workers automatically terminate after **45 seconds** to free VRAM and RAM.
- **Whisper AI Settings Modal**: Choose from 9 models (`tiny`, `base`, `small`, `medium`, `large-v3-turbo` — English & multilingual), download/verify/delete models with live progress, and toggle **Auto-transcribe saved pieces on split / stop**.

### Pure Node.js Speaker Diarization (`sherpa-onnx-node`)
- Detects speaker changes (`SPEAKER_00`, `SPEAKER_01`, …) with **zero Python** and **no Hugging Face token** using **Pyannote 3.0 Segmentation (int8 ONNX)** + **NVIDIA NeMo TitaNet Small Embeddings (ONNX)** (~42 MB total, stored in `models/diarization/`).
- Works seamlessly with both Native CUDA `faster-whisper` and ONNX Whisper transcripts.
- Configurable **Number of Speakers** (`Auto-detect` or fixed `2`–`6`) and **Clustering Threshold** (`0.2`–`0.9`).
- Click any color-coded speaker pill in the Running Transcript to assign a real name per session (e.g., `SPEAKER_00` → `John`), persisted in `sessions.json` / `session.json` and included in exports.

### Two-Tab Section 4: Recordings & Running Transcript
- **Tab 1 — Recordings**: Session-filtered (or all-sessions) `.wav` list with inline `<audio>` players, **Transcribe / Re-transcribe**, **View Transcript** modal, Download, and Delete.
- **Tab 2 — Running Transcript**:
  - **Document View (default)**: Renders the full session transcript as flowing, readable paragraphs on a single document sheet (auto-breaking on speaker changes, marked times, >4.5s pauses, or ~480-character sentence boundaries) with word count, inline **Copy Document**, and clean `.txt` document export.
  - **Timeline View**: Chunk-by-chunk `[Session Time | Wall Time | Part #]` breakdown.
  - Interleaves all marked times (**Manual Markers**, **Quiet / Manual Splits**, optional **20 MB Limit Marks**) chronologically.
  - One-click **Transcribe Missing (N)** batch button to transcribe all remaining pieces of a session in order.

### LLM API Configuration & Persistence
- **Local & External LLM Presets**: Preconfigured for **LM Studio**, **Ollama**, **Custom OpenAI-compatible**, **Google Gemini**, and **OpenAI**, with live **Test Connection** (auto-discovers models), redacted server-side key persistence (`config/llm.config.json`), env variable defaults, and a reusable `generateText()` helper in `src/llmConfig.js`.
- **Browser `localStorage` Persistence**: Automatically saves recorder settings, active tab, Document/Timeline view mode, loaded session, Whisper settings, and LLM settings locally across reloads.

---

## Project Structure

```text
splitscribe/
├── server.js                    # Express app, EJS rendering, REST API, SSE broadcaster
├── ecosystem.config.js          # PM2 config (port 3001, scoped watch & ignore rules)
├── package.json
├── src/
│   ├── devices.js               # Cross-platform local audio device detection (ffmpeg-static)
│   ├── wavWriter.js             # Streaming 16-bit PCM WAV writer with RIFF header finalization
│   ├── recorder.js              # AudioRecorder engine: 50ms RMS/dBFS, 20MB quiet-split, auto-stop
│   ├── recordingPaths.js        # Per-session folder path resolution & legacy flat-file migrator
│   ├── sessionStore.js          # Named session metadata (sessions.json + per-folder session.json)
│   ├── runningTranscript.js     # Chronological timeline & paragraph document assembler
│   ├── hardware.js              # CPU, RAM, NVIDIA GPU, CUDA faster-whisper & ONNX backend detector
│   ├── whisperConfig.js         # 9-model Whisper catalog (CUDA + ONNX) & config persistence
│   ├── fasterWhisperWorker.py   # Persistent Native CUDA faster-whisper + BatchedInferencePipeline worker
│   ├── whisperWorker.js         # Isolated Node ONNX Whisper + sherpa-onnx diarization worker
│   ├── whisperService.js        # Streaming model downloader, queue manager, GPU->CPU fallback
│   ├── diarizer.js              # sherpa-onnx diarization downloader & chunk-to-speaker alignment
│   └── llmConfig.js             # Local/External LLM config, connection tester & generateText() helper
├── views/
│   └── index.ejs                # Main UI, Session bar, 2-tab Section 4, LLM panel & modals
├── public/
│   ├── css/style.css            # Single tokenized CSS stylesheet (Midnight, Amber, Daylight themes)
│   └── js/app.js                # SSE client, meters/canvas, localStorage sync, modals, Document view
├── docs/
│   └── screenshot.jpg           # Application screenshot used in README.md
├── .venv-cuda/                  # Optional local Python venv for Native CUDA faster-whisper (gitignored)
├── recordings/                  # Session folders + sessions.json (gitignored)
│   ├── sessions.json
│   └── <sessionId>/
│       ├── session.json
│       ├── rec_<sessionId>_part001.wav
│       ├── rec_<sessionId>_part001.transcript.json
│       ├── rec_<sessionId>_part001.transcript.txt
│       └── rec_<sessionId>_timing_log.json
├── models/
│   ├── faster-whisper/          # Downloaded CTranslate2 CUDA models (gitignored)
│   ├── whisper/                 # Downloaded ONNX Whisper models (gitignored)
│   └── diarization/             # Downloaded sherpa-onnx diarization models (gitignored)
└── config/                      # Server-persisted llm.config.json & whisper.config.json (gitignored)
```

---

## Installation

### 1. Node.js Dependencies (Required)
- **Node.js 18+** (tested on Node.js v26 on Windows)
- `ffmpeg-static`, `@huggingface/transformers`, `onnxruntime-node`, and `sherpa-onnx-node` are bundled via npm — no system `ffmpeg` or compiler needed.

```powershell
npm install
```

### 2. Native CUDA `faster-whisper` (Recommended for NVIDIA RTX GPUs)
Requires **Python 3.10–3.12** (tested on Python 3.11) and an NVIDIA GPU with CUDA-capable driver. Does **not** require installing the 4 GB PyTorch package or a global CUDA Toolkit — CTranslate2 uses pip-installed CUDA 12 / cuDNN 9 DLLs directly:

```powershell
python -m venv .venv-cuda
.\.venv-cuda\Scripts\pip.exe install faster-whisper nvidia-cublas-cu12 nvidia-cudnn-cu12
```

Once `.venv-cuda` is present, **Hardware Detection** automatically detects Native CUDA and selects `cuda` (`float16`, `batch_size=16`) when **Compute Device** is set to **Auto-detect**.

---

## Running the App

### Direct (Port `3000`)

```powershell
npm start
```

Open `http://localhost:3000` (override with `PORT`).

### With PM2 (Port `3001`)

`ecosystem.config.js` runs a single `fork` instance on port **`3001`** with `kill_timeout: 5000` (giving active recordings time to finalize WAV headers) and scoped watching on `['server.js', 'src', 'views']`.

```powershell
pm2 start ecosystem.config.js
```

Open `http://localhost:3001`.

**PM2 Watch Scope**: Only `server.js`, `src/`, and `views/` are watched, and `node_modules`, `.venv-cuda`, `public`, `recordings`, `models`, `config`, `**/__pycache__`, `*.pyc`, `*.css`, and `.git` are ignored so downloading models, recording audio, updating configs, or running Python never restarts the server.

Useful PM2 commands:

```powershell
pm2 status
pm2 logs splitscribe
pm2 delete splitscribe; pm2 start ecosystem.config.js
```

---

## Typical Workflow

1. **Create or Load a Session**: Use the top **Session Bar** to click **`+ New Session`**, give it a name and optional notes, or select/browse any past session.
2. **Select Input & Split Rules**: Choose your local recording device, **Max File Size** (`20` MB default), **Quiet Threshold** (`-40` dBFS, live-adjustable), **Quiet Hold Duration** (`400` ms), **Audio Format**, and optional **Auto-Stop After (seconds)**.
3. **Configure Whisper AI & Diarization**: Open **Whisper AI** in the top bar:
   - Check the **Detected Hardware** card.
   - Keep **Compute Device** on **Auto-detect** (selects Native CUDA on RTX) or choose a specific backend, pick **CUDA Precision** (`float16` / `int8_float16`) and **Batched Inference Size** (`8`–`16`), and download your preferred model.
   - Optionally download the ~42 MB **Speaker Diarization** models and enable **Speaker Diarization during transcription**.
4. **Record**: Click **Start Recording**. Drop manual **Mark** timestamps or trigger **Split Now** anytime. Every 20 MB limit crossing and quiet-moment split is marked on the timeline and logged in Section 3.
5. **Read & Export**: Open **Section 4 → Running Transcript** to read the continuous **Document** view (or switch to **Timeline**), click any speaker pill to rename speakers, click **Transcribe Missing** for any untranscribed parts, and **Copy Document** or download `.txt` / `.json`.

---

## LLM Environment Variable Defaults

LLM settings can be configured in the UI (**5. LLM API Configuration**) or seeded via environment variables:

| Variable | Description |
| --- | --- |
| `PORT` | HTTP server port (default `3000`; `3001` in `ecosystem.config.js`) |
| `LLM_ENABLED` | Set to `true` to enable LLM integration by default |
| `LLM_PROVIDER` | `local_lmstudio`, `local_ollama`, `local_custom`, `gemini`, or `openai` |
| `LLM_BASE_URL` | Override API base URL |
| `LLM_MODEL` | Default model ID (e.g. `gemini-2.5-flash`) |
| `LLM_API_KEY` / `GEMINI_API_KEY` | API key for external providers |
| `LLM_TEMPERATURE` | Sampling temperature (`0`–`2`, default `0.3`) |
| `LLM_SYSTEM_PROMPT` | Optional default system prompt |

---

## API Reference

| Method & Path | Description |
| --- | --- |
| `GET /` | Render main EJS interface |
| `GET /api/events` | Server-Sent Events stream (`init`, `telemetry`, `status`, `log`, `split`, `recordingsChanged`, `sessionsChanged`, `whisper*`) |
| `GET /api/devices` | Refresh and list detected local audio recording devices |
| `GET /api/status` | Get current recorder state, telemetry, and event logs |
| `POST /api/record/start` | Start/resume recording (`deviceId`, `deviceName`, `sessionId`, `sessionName`, `maxFileSizeMb`, `quietThresholdDb`, `quietDurationMs`, `autoStopSeconds`, `sampleRate`, `channels`) |
| `POST /api/record/stop` | Stop recording and finalize active `.wav` and `_timing_log.json` |
| `POST /api/record/split` | Manually close active `.wav` and open the next part |
| `POST /api/record/marker` | Add a manual timestamped marker to the active session |
| `POST /api/record/settings` | Live-update `quietThresholdDb`, `quietDurationMs`, and `autoStopSeconds` |
| `POST /api/logs/clear` | Clear in-memory event logs |
| `GET /api/recordings` | List saved `.wav` segments and timing logs across session folders |
| `DELETE /api/recordings/:filename` | Delete a saved file (and paired `.transcript.*` files) inside its session folder |
| `GET /api/sessions` | List all sessions with metadata, part counts, and transcribed counts |
| `POST /api/sessions` | Create a new named session (`name`, `notes`) and its folder |
| `GET /api/sessions/:sessionId` | Load a session's metadata, timing log events, recordings, and running transcript |
| `PATCH /api/sessions/:sessionId` | Rename session, update notes, or update `speakerNames` mapping |
| `DELETE /api/sessions/:sessionId` | Delete a non-active session and its entire `recordings/<sessionId>/` folder |
| `GET /api/sessions/:sessionId/transcript` | Get running transcript JSON or text (`?format=txt&style=document\|timeline&download=1&markers=1&splits=1&limits=0&gaps=0`) |
| `POST /api/sessions/:sessionId/transcribe-missing` | Queue all untranscribed completed `.wav` parts of a session in order |
| `GET /api/hardware` | Detect local CPU, RAM, NVIDIA GPU, Native CUDA faster-whisper, and ONNX backends (`?refresh=1` to re-probe) |
| `GET /api/whisper/state` | Get Whisper config, CUDA/ONNX model cache status, diarization status, hardware, and queue |
| `POST /api/whisper/config` | Update and save Whisper & diarization settings to `config/whisper.config.json` |
| `POST /api/whisper/models/download` | Stream-download a Whisper model for CUDA or ONNX (`202 Accepted`, progress over SSE) |
| `DELETE /api/whisper/models/:owner/:repo` | Delete downloaded CUDA and ONNX files for a model |
| `POST /api/whisper/diarization/download` | Stream-download `sherpa-onnx` speaker diarization models (~42 MB, `202 Accepted`) |
| `DELETE /api/whisper/diarization/models` | Delete downloaded speaker diarization models from `models/diarization/` |
| `POST /api/whisper/transcribe` | Enqueue a saved `.wav` piece for background transcription |
| `GET /api/whisper/transcript/:filename` | Retrieve saved JSON transcript and download URLs for a `.wav` piece |
| `GET /api/llm/config` | Get sanitized LLM configuration and provider presets |
| `POST /api/llm/config` | Save LLM configuration to `config/llm.config.json` |
| `POST /api/llm/test` | Test LLM endpoint connectivity and list available models |

---

## License

Open-source and free for personal, research, and self-hosted use.
