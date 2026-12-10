import gc
import json
import os
import sys
import time
from pathlib import Path


def _register_nvidia_dll_dirs():
    """Ensure pip-installed nvidia-cublas-cu12 and nvidia-cudnn-cu12 DLLs are discoverable on Windows."""
    if os.name != "nt":
        return

    site_packages = Path(sys.prefix) / "Lib" / "site-packages"
    nvidia_root = site_packages / "nvidia"
    if not nvidia_root.exists():
        return

    added = []
    for sub in ("cublas", "cudnn", "cuda_runtime", "cuda_nvrtc"):
        bin_dir = nvidia_root / sub / "bin"
        if bin_dir.is_dir():
            bin_str = str(bin_dir)
            added.append(bin_str)
            try:
                os.add_dll_directory(bin_str)
            except Exception:
                pass

    if added:
        os.environ["PATH"] = os.pathsep.join(added) + os.pathsep + os.environ.get("PATH", "")


_register_nvidia_dll_dirs()

import ctranslate2  # noqa: E402
from faster_whisper import BatchedInferencePipeline, WhisperModel, download_model  # noqa: E402


loaded_model = None
loaded_batched = None
loaded_key = None


def send_json(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def unload_model():
    global loaded_model, loaded_batched, loaded_key
    loaded_batched = None
    loaded_model = None
    loaded_key = None
    gc.collect()


def ensure_model(model_alias, compute_type, download_root):
    global loaded_model, loaded_batched, loaded_key
    key = f"{model_alias}|cuda|{compute_type}|{download_root}"
    if loaded_model is not None and loaded_key == key:
        return loaded_model, loaded_batched

    unload_model()

    local_dir = Path(download_root) / model_alias
    model_source = str(local_dir) if (local_dir / "model.bin").is_file() else model_alias

    model = WhisperModel(
        model_source,
        device="cuda",
        compute_type=compute_type,
        download_root=download_root,
    )
    batched = BatchedInferencePipeline(model=model)

    loaded_model = model
    loaded_batched = batched
    loaded_key = key
    return model, batched


def handle_download(payload):
    model_alias = payload["modelAlias"]
    download_root = payload["downloadRoot"]
    target_dir = Path(download_root) / model_alias
    target_dir.mkdir(parents=True, exist_ok=True)

    output_dir = download_model(model_alias, output_dir=str(target_dir))
    return {
        "modelAlias": model_alias,
        "outputDir": str(output_dir),
        "ready": True,
    }


def handle_transcribe(payload):
    file_path = payload["filePath"]
    filename = payload["filename"]
    cfg = payload["config"]

    model_alias = cfg["modelAlias"]
    model_id = cfg["modelId"]
    compute_type = cfg.get("cudaComputeType") or "float16"
    batch_size = int(cfg.get("batchSize") or 16)
    batch_size = max(1, min(32, batch_size))
    download_root = cfg["downloadRoot"]

    t0 = time.perf_counter()
    model, batched = ensure_model(model_alias, compute_type, download_root)

    is_english_only = model_alias.endswith(".en")
    language = None if (is_english_only or cfg.get("language") in (None, "", "auto")) else cfg.get("language")
    task = "transcribe" if is_english_only else (cfg.get("task") or "transcribe")
    chunk_length = int(cfg.get("chunkLengthS") or 30)

    vad_params = {"min_silence_duration_ms": 500, "max_speech_duration_s": 15}

    if batch_size > 1:
        segments_iter, info = batched.transcribe(
            file_path,
            batch_size=batch_size,
            language=language,
            task=task,
            chunk_length=chunk_length,
            vad_filter=True,
            vad_parameters=vad_params,
            beam_size=5,
        )
    else:
        segments_iter, info = model.transcribe(
            file_path,
            language=language,
            task=task,
            vad_filter=True,
            vad_parameters=vad_params,
            beam_size=5,
        )

    chunks = []
    text_parts = []
    for seg in segments_iter:
        clean = (seg.text or "").strip()
        if not clean:
            continue
        chunks.append(
            {
                "timestamp": [round(float(seg.start), 2), round(float(seg.end), 2)],
                "text": clean,
            }
        )
        text_parts.append(clean)

    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    audio_duration_ms = int(round(float(getattr(info, "duration", 0.0) or 0.0) * 1000))

    return {
        "filename": filename,
        "text": " ".join(text_parts).strip(),
        "chunks": chunks,
        "audioDurationMs": audio_duration_ms,
        "processingMs": elapsed_ms,
        "modelId": model_id,
        "device": "cuda",
        "computeType": compute_type,
        "batchSize": batch_size,
        "detectedLanguage": getattr(info, "language", None),
    }


def main():
    send_json(
        {
            "type": "ready",
            "cudaDeviceCount": ctranslate2.get_cuda_device_count(),
            "ctranslate2Version": ctranslate2.__version__,
        }
    )

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        msg_id = None
        try:
            msg = json.loads(line)
            msg_id = msg.get("id")
            msg_type = msg.get("type")
            payload = msg.get("payload") or {}

            if msg_type == "ping":
                send_json(
                    {
                        "id": msg_id,
                        "ok": True,
                        "result": {
                            "cudaDeviceCount": ctranslate2.get_cuda_device_count(),
                            "ctranslate2Version": ctranslate2.__version__,
                        },
                    }
                )
            elif msg_type == "unload":
                unload_model()
                send_json({"id": msg_id, "ok": True, "result": {"unloaded": True}})
            elif msg_type == "download":
                result = handle_download(payload)
                send_json({"id": msg_id, "ok": True, "result": result})
            elif msg_type == "transcribe":
                result = handle_transcribe(payload)
                send_json({"id": msg_id, "ok": True, "result": result})
            else:
                raise ValueError(f"Unknown message type: {msg_type}")
        except Exception as exc:
            send_json({"id": msg_id, "ok": False, "error": str(exc)})


if __name__ == "__main__":
    main()
