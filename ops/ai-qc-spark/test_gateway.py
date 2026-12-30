import json
import tempfile
import threading
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from gateway import GatewayError, ThreadingHTTPServer, align_segments, expected_wav, handler


class GatewayTests(unittest.TestCase):
    def test_alignment_preserves_times_and_does_not_invent_speakers(self):
        source = [
            {"offsets": {"from": 0, "to": 1100}, "text": " первый "},
            {"offsets": {"from": 1300, "to": 3300}, "text": "второй"},
            {"offsets": {"from": 3500, "to": 3900}, "text": "неясно"},
        ]
        turns = [SimpleNamespace(start=0, end=1.2, speaker=0), SimpleNamespace(start=1.1, end=3.1, speaker=1)]
        result = align_segments(source, turns, 3.8)
        self.assertEqual([segment["speaker"] for segment in result], ["speaker_0", "speaker_1", "unknown"])
        self.assertEqual(result[-1]["end"], 3.8)

    def test_audio_validation(self):
        with tempfile.TemporaryDirectory() as work:
            wav = Path(work) / "control.wav"
            with wave.open(str(wav), "wb") as stream:
                stream.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                stream.writeframes(bytes(32000))
            self.assertEqual(expected_wav(wav, 3), 1)
            wav.write_bytes(wav.read_bytes()[:-1000])
            with self.assertRaises(GatewayError) as raised:
                expected_wav(wav, 3)
            self.assertEqual(raised.exception.code, "WAV_TRUNCATED")

    def test_auth_and_capacity(self):
        slots = threading.BoundedSemaphore(1)
        gateway = SimpleNamespace(key="test-key", max_wav_bytes=100, max_json_bytes=100,
                                  inference_slots=slots, stt_slots=threading.BoundedSemaphore(1),
                                  llm_slots=threading.BoundedSemaphore(1), stt=lambda body, _: {"size": len(body)},
                                  llm=lambda _: {}, ready=lambda: {"stt": "ready", "llm": "ready"})
        with ThreadingHTTPServer(("127.0.0.1", 0), handler(gateway)) as server:
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                base = f"http://127.0.0.1:{server.server_port}"
                with self.assertRaises(HTTPError) as denied:
                    urlopen(base + "/ready", timeout=2)
                self.assertEqual(denied.exception.code, 401)
                request = Request(base + "/stt", data=b"wav", headers={
                    "Authorization": "Bearer test-key", "Content-Type": "audio/wav",
                })
                with slots:
                    with self.assertRaises(HTTPError) as busy:
                        urlopen(request, timeout=2)
                    self.assertEqual(busy.exception.code, 429)
                with urlopen(request, timeout=2) as response:
                    self.assertEqual(json.load(response), {"size": 3})
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    unittest.main()
