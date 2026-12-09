# Piece Recorder

A Node.js / Express + EJS local audio recorder that detects audio capture devices on the host machine, records 16-bit PCM `.wav` segments up to **20 MB**, waits for a **quiet moment** to cleanly close the file and start the next segment, logs every split with exact timing on screen, and optionally transcribes each saved piece locally using **Whisper AI**.

---

## Features

- **Local Recording Device Detection**: Automatically discovers local audio input devices via bundled `ffmpeg-static` (Windows DirectShow, macOS AVFoundation, Linux PulseAudio/ALSA) with one-click refresh.
- **20 MB Quiet-Moment Auto-Splitting**:
  - Records into valid RIFF/WAVE `.wav` files in `recordings/`.
  - Once a file reaches **20 MB** (configurable), enters **`WAITING FOR QUIET`** mode and monitors audio levels in 50 ms frames.
  - When input stays at or below the quiet threshold (default `-40 dBFS`, adjustable live while recording) for the configured hold duration (default `400 ms`), seamlessly closes the current `.wav`, finalizes its header, and opens the next numbered part (`rec_<session>_part002.wav`, etc.) with no lost audio.
- **Live Audio Monitor & Timing Log**:
  - Real-time Server-Sent Events (`/api/events`) driving a dBFS VU meter, quiet-threshold indicator, file-size progress bar, quiet-hold progress meter, and a scrolling canvas timeline with vertical marker lines for `SIZE LIMIT`, `QUIET SPLIT`, and `MARKER` events.
  - On-screen **Split Timing & Event Log** with wall-clock time (`HH:MM:SS.mmm`), session elapsed time, wait duration after hitting 20 MB, closed/opened filenames, filter toggle, and **JSON / CSV** export.
  - Automatically persists a session timing log (`rec_<session>_timing_log.json`) when recording stops.
- **Built-in Whisper AI (Local ONNX)**:
  - Runs locally in a dedicated Node.js `worker_threads` worker using `@huggingface/transformers` and `onnxruntime-node` (CPU or Windows DirectML GPU) so live recording is never interrupted.
  - **Whisper AI Settings Modal** to browse, download (with live progress), select, or delete 9 Whisper models (`tiny`, `base`, `small`, `medium`, `large-v3-turbo` — English & multilingual), set quantization (`q8`, `q4`, `fp32`, `fp16`), compute device, language, task (`transcribe` / `translate`), timestamps, and chunk/stride lengths.
  - **Auto-transcribe** each closed `.wav` piece on split/stop or transcribe any saved segment manually, saving `.transcript.json` and timestamped `.transcript.txt` files with an in-app **Transcript Viewer** modal.
- **LLM API Configuration (Local or External)**:
  - Preconfigured presets for **LM Studio**, **Ollama**, **Custom OpenAI-compatible**, **Google Gemini**, and **OpenAI**.
  - Includes live **Test Connection** (discovers available models), redacted server-side key storage (`config/llm.config.json`), environment variable fallbacks, and a reusable `generateText()` helper for future summarization/analysis workflows.
- **Automatic Settings Persistence**:
  - All recorder settings (including chosen device), Whisper settings, and LLM settings are saved automatically in browser `localStorage` and restored on reload.

---

## Project Structure

```text
piece-recorder/
├── server.js               # Express app, EJS rendering, REST API, and SSE broadcaster
├── ecosystem.config.js     # PM2 configuration (port 3001, watch enabled with ignore rules)
├── package.json
├── src/
│   ├── devices.js          # Cross-platform local audio device detection (ffmpeg-static)
│   ├── wavWriter.js        # Streaming 16-bit PCM WAV writer with RIFF header finalization
│   ├── recorder.js         # AudioRecorder engine: 50ms RMS/dBFS analysis & 20MB quiet-split logic
│   ├── whisperConfig.js    # Whisper model catalog, local disk status, and config persistence
│   ├── whisperWorker.js    # Dedicated Worker Thread running @huggingface/transformers + ffmpeg decode
│   ├── whisperService.js   # Background transcription queue, download tracker, and transcript writer
│   └── llmConfig.js        # Local/External LLM config persistence, connection tester, and text helper
├── views/
│   └── index.ejs           # Main EJS UI, LLM config panel, Whisper settings modal, Transcript modal
├── public/
│   ├── css/style.css       # Dark studio UI styling
│   └── js/app.js           # SSE client, live meters/canvas, localStorage sync, modals
├── recordings/             # Saved .wav segments, _timing_log.json, .transcript.json/.txt (gitignored)
├── models/whisper/         # Downloaded Whisper ONNX models (gitignored)
└── config/                 # Server-persisted llm.config.json & whisper.config.json (gitignored)
```

---

## Installation

### Prerequisites
- **Node.js** 18+ (tested on Node.js v26 on Windows)
- No separate `ffmpeg` or Python installation is required — `ffmpeg-static` and `onnxruntime-node` binaries are bundled via npm.

```powershell
npm install
```

---

## Running the App

### Direct (Port `3000`)

```powershell
npm start
```

Open `http://localhost:3000`. You can override the port with the `PORT` environment variable.

### With PM2 (Port `3001`)

The included `ecosystem.config.js` runs a single `fork` instance on port **`3001`** with `watch: true` and `kill_timeout: 5000` (giving active recordings time to finalize WAV headers on restart/shutdown).

```powershell
pm2 start ecosystem.config.js
```

Open `http://localhost:3001`.

**PM2 Watch Ignore List**: `node_modules`, `public`, `recordings`, `models`, `config`, `**/*.css`, `*.css`, and `.git` are excluded from file watching so saving recordings, downloading models, updating configs, or editing stylesheets will not restart the server.

Useful PM2 commands:

```powershell
pm2 status
pm2 logs piece-recorder
pm2 restart piece-recorder
pm2 stop piece-recorder
```

---

## Recording & Splitting Workflow

1. **Select a Device**: Pick any detected local audio input from the dropdown (click **Refresh Devices** if you plug in a new mic/interface).
2. **Configure Split Rules** (saved automatically to `localStorage`):
   - **Max File Size (MB)**: Defaults to `20` MB (~2 minutes of 44.1 kHz Stereo 16-bit WAV, or ~4 minutes Mono).
   - **Quiet Threshold (dBFS)**: Defaults to `-40 dBFS`. Can be dragged **live while recording** to match your room's noise floor.
   - **Quiet Hold Duration (ms)**: Defaults to `400 ms` of continuous audio at or below the threshold before splitting.
   - **Audio Format**: `44.1 kHz`, `48 kHz`, or `16 kHz`, Stereo or Mono (16-bit PCM WAV).
3. **Record**: Click **Start Recording**.
   - Use **Mark** to drop manual timestamped markers into the log and timeline.
   - Use **Split Now** to manually close the current file and start the next part immediately.
   - When the active file crosses 20 MB, the status switches to **`WAITING FOR QUIET`**, an amber indicator shows elapsed wait time and quiet-hold progress, and as soon as a quiet moment occurs the split is executed and logged with exact timing.
4. **Review & Export**: Completed segments appear immediately in **Saved Recording Segments** with inline playback, download, delete, and Whisper transcription controls. Timing logs can be filtered to **Splits & Markers only** and exported as **JSON** or **CSV**.

---

## Whisper AI Setup

Piece Recorder processes **saved `.wav` pieces** rather than raw live streams. Because splits occur at quiet moments, Whisper receives clean sentence boundaries in a background worker thread without risking dropped live audio frames.

1. Click **Whisper AI** in the top header bar (or **Whisper Settings** in Section 4) to open the **Whisper AI Settings & Models** modal.
2. Select a model (e.g., **Base (English)** or **Medium (English)**) and click **Download**. Progress streams live and models are stored under `models/whisper/`.
3. Enable **Whisper AI** and optionally **Auto-transcribe saved pieces on split / stop**.
4. Configure **Quantization** (`q8` recommended for speed/size, `q4` for minimal RAM, `fp32`/`fp16` for full/half precision), **Compute Device** (`CPU` or Windows `DirectML GPU`), **Language**, **Task**, and **Chunk/Stride** lengths.
5. Click **Transcribe** on any saved `.wav` segment, or click **View Transcript** once complete to read timestamped chunks, copy text, or download `.txt` / `.json`.

---

## LLM API Configuration

Expand **5. LLM API Configuration (Local / External)** to configure an LLM backend for future post-processing (such as summarizing transcripts or tagging splits):

- **Local presets**: LM Studio (`http://localhost:1234/v1`), Ollama (`http://localhost:11434/v1`), or custom OpenAI-compatible URL.
- **External presets**: Google Gemini (`https://generativelanguage.googleapis.com/v1beta`), OpenAI (`https://api.openai.com/v1`).
- Click **Test Connection** to verify reachability and auto-populate available model names.
- Click **Save LLM Config to Server** to persist to `config/llm.config.json` (gitignored).

Optional environment variable defaults:

| Variable | Description |
| --- | --- |
| `PORT` | HTTP server port (default `3000`; `3001` in `ecosystem.config.js`) |
| `LLM_ENABLED` | Set to `true` to enable LLM config by default |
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
| `GET /` | Render EJS web interface |
| `GET /api/events` | Server-Sent Events stream (`init`, `telemetry`, `status`, `log`, `split`, `recordingsChanged`, `whisper*`) |
| `GET /api/devices` | Refresh and list detected local audio recording devices |
| `GET /api/status` | Get current recorder state, telemetry, and event logs |
| `POST /api/record/start` | Start recording (`deviceId`, `deviceName`, `maxFileSizeMb`, `quietThresholdDb`, `quietDurationMs`, `sampleRate`, `channels`) |
| `POST /api/record/stop` | Stop recording and finalize active `.wav` and timing log JSON |
| `POST /api/record/split` | Manually close active `.wav` and open the next part |
| `POST /api/record/marker` | Add a manual timestamped marker to the log |
| `POST /api/record/settings` | Live-update `quietThresholdDb` and `quietDurationMs` during recording |
| `POST /api/logs/clear` | Clear in-memory event logs |
| `GET /api/recordings` | List saved `.wav` segments and session timing logs |
| `DELETE /api/recordings/:filename` | Delete a saved file (and paired `.transcript.*` files for `.wav` segments) |
| `GET /api/llm/config` | Get sanitized LLM configuration and provider presets |
| `POST /api/llm/config` | Save LLM configuration to `config/llm.config.json` |
| `POST /api/llm/test` | Test LLM endpoint connectivity and list available models |
| `GET /api/whisper/state` | Get Whisper config, model catalog/download status, and transcription queue |
| `POST /api/whisper/config` | Update and save Whisper settings to `config/whisper.config.json` |
| `POST /api/whisper/models/download` | Start downloading a Whisper ONNX model (`202 Accepted`, progress over SSE) |
| `DELETE /api/whisper/models/:owner/:repo` | Delete a downloaded Whisper model from `models/whisper/` |
| `POST /api/whisper/transcribe` | Enqueue a saved `.wav` file for background Whisper transcription |
| `GET /api/whisper/transcript/:filename` | Retrieve saved JSON transcript for a `.wav` file |
