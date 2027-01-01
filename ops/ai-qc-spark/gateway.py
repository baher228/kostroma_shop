import hmac
import json
import os
import shutil
import subprocess
import tempfile
import time
import wave
import gpu_priority
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from queue import Empty, SimpleQueue
from threading import BoundedSemaphore
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

AUDIO_TYPES = {
    "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "mov", "audio/mpeg": "mp3",
    "audio/webm": "matroska", "audio/ogg": "ogg", "audio/flac": "flac",
    "audio/aac": "aac", "audio/3gpp": "mov",
}


class GatewayError(Exception):
    def __init__(self, status, code):
        self.status = status
        self.code = code


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def expected_wav(path, max_seconds):
    try:
        with wave.open(str(path), "rb") as audio:
            if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, 16000):
                raise GatewayError(415, "PCM_16KHZ_MONO_REQUIRED")
            frames = audio.getnframes()
            duration = frames / 16000
            if duration > max_seconds or not frames:
                raise GatewayError(422, "WAV_DURATION_INVALID")
            if len(audio.readframes(frames)) != 2 * frames:
                raise GatewayError(422, "WAV_TRUNCATED")
            return duration
    except (wave.Error, EOFError):
        raise GatewayError(422, "WAV_INVALID") from None


def align_segments(items, turns, duration):
    segments = []
    for item in items:
        text = item["text"].strip()
        start = max(0, item["offsets"]["from"] / 1000)
        end = min(duration, item["offsets"]["to"] / 1000)
        if not text or end <= start:
            continue
        speaker, overlap = "unknown", 0
        for turn in turns:
            shared = min(end, turn.end) - max(start, turn.start)
            if shared > overlap:
                speaker, overlap = f"speaker_{turn.speaker}", shared
        segments.append({"start": start, "end": end, "speaker": speaker, "text": text})
    return sorted(segments, key=lambda segment: segment["start"])


class Gateway:
    def __init__(self):
        self.key = os.environ["QC_GATEWAY_API_KEY"]
        if len(self.key) < 32:
            raise ValueError("QC_GATEWAY_API_KEY is too short")
        self.whisper = Path(os.environ["QC_WHISPER_BIN"])
        self.whisper_model = Path(os.environ["QC_WHISPER_MODEL"])
        self.segmentation_model = Path(os.environ["QC_SEGMENTATION_MODEL"])
        self.embedding_model = Path(os.environ["QC_EMBEDDING_MODEL"])
        self.llm_model = os.environ["QC_LLM_MODEL"]
        self.llm_key = os.environ["QC_LLM_UPSTREAM_API_KEY"]
        self.llm_url = "http://127.0.0.1:" + str(int(os.environ.get("QC_LLM_PORT", "18191")))
        self.max_wav_bytes = 50 * 1024 * 1024
        self.max_wav_seconds = 1600
        self.max_json_bytes = 512 * 1024
        self.max_response_bytes = 4 * 1024 * 1024
        stt_slots = int(os.environ.get("QC_STT_SLOTS", "1"))
        llm_slots = int(os.environ.get("QC_LLM_SLOTS", "1"))
        if not 1 <= stt_slots <= 4 or llm_slots < 1:
            raise ValueError("Invalid inference concurrency")
        self.inference_slots = BoundedSemaphore(int(os.environ.get("QC_INFERENCE_JOBS", stt_slots + llm_slots)))
        self.stt_slots = BoundedSemaphore(stt_slots)
        self.llm_slots = BoundedSemaphore(llm_slots)
        self.whisper_threads = 8 // stt_slots
        self.cuda = os.environ.get("QC_ACCELERATOR", "cpu") == "cuda"
        self.interactive_port = int(os.environ.get("QC_INTERACTIVE_PORT", "8189"))
        self.client = build_opener(NoRedirect)
        self.diarizers = SimpleQueue()

    def stt(self, data, mime_type):
        with tempfile.TemporaryDirectory(prefix="audio-qc-") as work:
            wav = Path(work) / "dialog.wav"
            self.normalize_audio(data, mime_type, wav)
            duration = expected_wav(wav, self.max_wav_seconds)
            prefix = Path(work) / "transcript"
            try:
                args = [str(self.whisper), "-m", str(self.whisper_model), "-f", str(wav), "-l", "ru",
                        "-t", str(self.whisper_threads), "-oj", "-of", str(prefix), "-ml", "80", "-sow", "-sns"]
                options = dict(timeout=300, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                if self.cuda:
                    if gpu_priority.run(args, **options):
                        raise GatewayError(500, "WHISPER_FAILED")
                else:
                    subprocess.run([*args, "-ng"], check=True, env={**os.environ, "CUDA_VISIBLE_DEVICES": ""}, **options)
                output = prefix.with_suffix(".json")
                if output.stat().st_size > self.max_response_bytes:
                    raise GatewayError(500, "WHISPER_OUTPUT_TOO_LARGE")
                items = json.loads(output.read_text(encoding="utf-8"))["transcription"]
            except subprocess.TimeoutExpired:
                raise GatewayError(500, "WHISPER_TIMEOUT") from None
            except (OSError, ValueError, KeyError, subprocess.CalledProcessError):
                raise GatewayError(500, "WHISPER_FAILED") from None
            turns = self.speaker_turns(wav) if items else []
            return {
                "model": self.whisper_model.stem + "+sherpa-onnx", "language": "ru", "duration": duration,
                "segments": align_segments(items, turns, duration),
            }

    def normalize_audio(self, data, mime_type, wav):
        source = wav.with_name("ingest")
        source.write_bytes(data)
        if AUDIO_TYPES[mime_type] == "wav":
            try:
                expected_wav(source, self.max_wav_seconds)
                source.replace(wav)
                return
            except GatewayError as error:
                if error.code not in ("PCM_16KHZ_MONO_REQUIRED", "WAV_INVALID"):
                    raise
        try:
            subprocess.run(
                ["ffmpeg", "-v", "error", "-nostdin", "-threads", "1", "-protocol_whitelist", "file",
                 "-f", AUDIO_TYPES[mime_type], "-i", str(source), "-map", "0:a:0", "-vn", "-sn", "-dn",
                 "-t", str(self.max_wav_seconds + 1), "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(wav)],
                check=True, timeout=30, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
        except subprocess.CalledProcessError:
            raise GatewayError(422, "AUDIO_DECODING_FAILED") from None
        except (OSError, subprocess.TimeoutExpired):
            raise GatewayError(500, "AUDIO_DECODER_FAILED") from None
        finally:
            source.unlink(missing_ok=True)

    def speaker_turns(self, wav):
        import numpy as np
        if self.cuda:
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline and gpu_priority.interactive(self.interactive_port):
                time.sleep(0.1)
        with wave.open(str(wav), "rb") as audio:
            samples = np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2").astype(np.float32) / 32768
        try:
            diarizer = self.diarizers.get_nowait()
        except Empty:
            diarizer = self.make_diarizer()
        turns = diarizer.process(samples).sort_by_start_time()
        self.diarizers.put(diarizer)
        return turns

    def make_diarizer(self):
        if self.cuda:
            import _sherpa_onnx as sherpa_onnx
        else:
            import sherpa_onnx
        provider = "cuda" if self.cuda else "cpu"
        config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
            segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
                pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=str(self.segmentation_model)),
                num_threads=2, provider=provider,
            ),
            embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(self.embedding_model), num_threads=2, provider=provider),
            clustering=sherpa_onnx.FastClusteringConfig(num_clusters=-1, threshold=0.5),
            min_duration_on=0.2,
            min_duration_off=0.4,
        )
        if not config.validate():
            raise GatewayError(500, "DIARIZATION_CONFIG_INVALID")
        return sherpa_onnx.OfflineSpeakerDiarization(config)

    def call_llm(self, path, body=None, timeout=225):
        request = Request(self.llm_url + path, data=body, headers={
            "Authorization": "Bearer " + self.llm_key, "Content-Type": "application/json",
        })
        try:
            with self.client.open(request, timeout=timeout) as response:
                data = response.read(self.max_response_bytes + 1)
            if len(data) > self.max_response_bytes:
                raise GatewayError(500, "LLM_OUTPUT_TOO_LARGE")
            return json.loads(data)
        except HTTPError as error:
            if error.code in (400, 413, 422):
                raise GatewayError(422, "LLM_INPUT_INVALID") from None
            if error.code in (429, 503):
                raise GatewayError(503, "LLM_BUSY") from None
            raise GatewayError(500, "LLM_PROVIDER_ERROR") from None
        except TimeoutError:
            raise GatewayError(500, "LLM_PROCESSING_TIMEOUT") from None
        except (URLError, ConnectionError):
            raise GatewayError(503, "LLM_UNAVAILABLE") from None
        except (ValueError, OSError):
            raise GatewayError(500, "LLM_RESPONSE_INVALID") from None

    def llm(self, data):
        try:
            payload = json.loads(data)
            if payload["model"] != self.llm_model or payload.get("stream") or len(payload["messages"]) != 2:
                raise ValueError()
            if not (1 <= int(payload["max_tokens"]) <= 8192):
                raise ValueError()
        except (KeyError, ValueError, TypeError):
            raise GatewayError(400, "LLM_REQUEST_INVALID") from None
        return self.call_llm("/v1/chat/completions", data)

    def ready(self):
        if not shutil.which("ffmpeg") or not all(path.is_file() for path in (
            self.whisper, self.whisper_model, self.segmentation_model, self.embedding_model,
        )):
            raise GatewayError(503, "STT_NOT_READY")
        model_ids = {entry.get("id") for entry in self.call_llm("/v1/models", timeout=4).get("data", [])}
        if self.llm_model not in model_ids:
            raise GatewayError(503, "LLM_MODEL_NOT_READY")
        return {"stt": "ready", "llm": "ready", "model": self.llm_model}


def handler(gateway):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, _format, *args):
            pass

        def setup(self):
            self.request.settimeout(20)
            super().setup()

        def send_json(self, status, data):
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def authorized(self):
            return hmac.compare_digest(
                self.headers.get("Authorization", "").encode("latin-1"), ("Bearer " + gateway.key).encode(),
            )

        def do_GET(self):
            self.dispatch(lambda: gateway.ready() if self.path == "/ready" else self.missing())

        def do_POST(self):
            mime_type = self.headers.get_content_type()
            operations = {
                "/stt": (AUDIO_TYPES, gateway.max_wav_bytes, gateway.stt_slots, lambda data: gateway.stt(data, mime_type)),
                "/llm": ({"application/json"}, gateway.max_json_bytes, gateway.llm_slots, gateway.llm),
            }
            self.dispatch(lambda: self.run(*operations[self.path]) if self.path in operations else self.missing())

        def missing(self):
            raise GatewayError(404, "ROUTE_NOT_FOUND")

        def dispatch(self, action):
            try:
                if not self.authorized():
                    raise GatewayError(401, "AUTH_REQUIRED")
                status, result = 200, action()
            except GatewayError as error:
                status, result = error.status, {"code": error.code}
            except (OSError, ValueError, KeyError, TypeError, RuntimeError):
                status, result = 500, {"code": "INFERENCE_FAILED"}
            try:
                self.send_json(status, result)
            except OSError:
                pass

        def run(self, content_types, limit, slots, operation):
            if self.headers.get_content_type() not in content_types or self.headers.get("Transfer-Encoding"):
                raise GatewayError(415, "CONTENT_TYPE_INVALID")
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                raise GatewayError(400, "CONTENT_LENGTH_INVALID") from None
            if not 0 < length <= limit:
                raise GatewayError(413, "BODY_SIZE_INVALID")
            if not slots.acquire(blocking=False):
                raise GatewayError(429, "STAGE_BUSY")
            try:
                if not gateway.inference_slots.acquire(blocking=False):
                    raise GatewayError(429, "INFERENCE_BUSY")
                try:
                    body = self.rfile.read(length)
                    if len(body) != length:
                        raise GatewayError(400, "BODY_TRUNCATED")
                    return operation(body)
                finally:
                    gateway.inference_slots.release()
            finally:
                slots.release()

    return Handler


if __name__ == "__main__":
    gateway = Gateway()
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("QC_GATEWAY_PORT", "18190"))), handler(gateway)).serve_forever()
