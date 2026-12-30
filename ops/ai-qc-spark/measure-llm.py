import argparse
import concurrent.futures
import json
import math
import statistics
import threading
import time
from pathlib import Path
from urllib.request import Request, urlopen


def load_model(port, key):
    with urlopen(Request(f"http://127.0.0.1:{port}/v1/models",
                         headers={"Authorization": "Bearer " + key}), timeout=10) as response:
        return json.load(response)["data"][0]["id"]


def measure(port, key, model, nonce, tokens):
    payload = {
        "model": model, "max_tokens": tokens, "temperature": 0.1, "stream": True,
        "messages": [{"role": "user", "content": f"Тест {nonce}. Дай подробный список советов по уходу за комнатными растениями."}],
    }
    request = Request(f"http://127.0.0.1:{port}/v1/chat/completions", json.dumps(payload).encode(),
                      {"Authorization": "Bearer " + key, "Content-Type": "application/json"})
    started = time.monotonic()
    first = None
    with urlopen(request, timeout=90) as response:
        for line in response:
            if not line.startswith(b"data: ") or line.startswith(b"data: [DONE]"):
                continue
            event = json.loads(line[6:])
            choices = event.get("choices", [])
            delta = choices[0].get("delta", {}) if choices else {}
            if first is None and (delta.get("content") or delta.get("reasoning_content") or delta.get("reasoning")):
                first = time.monotonic() - started
    if first is None:
        raise RuntimeError("No streaming token received")
    return first, time.monotonic() - started


def summary(samples):
    first = sorted(row[0] for row in samples)
    full = sorted(row[1] for row in samples)
    return {
        "count": len(samples),
        "ttft_p50": round(statistics.median(first), 3),
        "ttft_p95": round(first[math.ceil(0.95 * len(first)) - 1], 3),
        "total_p95": round(full[math.ceil(0.95 * len(full)) - 1], 3),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--interactive-key-file", type=Path, required=True)
    parser.add_argument("--qc-key-file", type=Path, required=True)
    parser.add_argument("--samples", type=int, default=12)
    parser.add_argument("--streams", type=int, choices=[1, 2], default=1)
    parser.add_argument("--audio", type=Path)
    parser.add_argument("--gateway-env", type=Path)
    args = parser.parse_args()
    if bool(args.audio) != bool(args.gateway_env):
        parser.error("--audio and --gateway-env must be supplied together")
    interactive_key = args.interactive_key_file.read_text().strip()
    qc_key = args.qc_key_file.read_text().strip()
    ordinary = (8189, interactive_key, load_model(8189, interactive_key))
    background = (18191, qc_key, load_model(18191, qc_key))
    for engine in (ordinary, background):
        measure(*engine, "warmup", 8)
    baseline = summary([measure(*ordinary, str(i), 32) for i in range(args.samples)])
    print(json.dumps({"baseline": baseline}), flush=True)
    stop = threading.Event()

    def background_worker(number):
        completed = 0
        while not stop.is_set():
            measure(*background, f"qc-{number}-{completed}", 96)
            completed += 1
        return completed

    def background_stt():
        key = next(line.split("=", 1)[1] for line in args.gateway_env.read_text().splitlines()
                   if line.startswith("QC_GATEWAY_API_KEY="))
        request = Request("http://127.0.0.1:18190/stt", args.audio.read_bytes(), {
            "Authorization": "Bearer " + key, "Content-Type": "audio/wav",
        })
        started = time.monotonic()
        with urlopen(request, timeout=360) as response:
            result = json.load(response)
        if not result["segments"]:
            raise RuntimeError("The benchmark WAV produced no transcript")
        return round(time.monotonic() - started, 3)

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.streams + bool(args.audio)) as pool:
        stt = pool.submit(background_stt) if args.audio else None
        jobs = [pool.submit(background_worker, number) for number in range(args.streams)]
        try:
            time.sleep(0.5)
            loaded = summary([measure(*ordinary, f"loaded-{i}", 32) for i in range(args.samples)])
        finally:
            stop.set()
        completed = sum(job.result() for job in jobs)
        stt_seconds = stt.result() if stt else None
    print(json.dumps({"streams": args.streams, "background_completed": completed, "loaded": loaded,
                      "simultaneous_stt_seconds": stt_seconds,
                      "ttft_p95_ratio": round(loaded["ttft_p95"] / baseline["ttft_p95"], 2)}))


if __name__ == "__main__":
    main()
