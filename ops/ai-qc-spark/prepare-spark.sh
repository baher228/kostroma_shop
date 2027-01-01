#!/usr/bin/env bash
set -euo pipefail
umask 077

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
command -v ffmpeg >/dev/null || { echo 'Install ffmpeg before provisioning the Spark gateway.' >&2; exit 1; }
state="$HOME/.local/share/analitika-qc"
config="$HOME/.config/analitika-qc"
units="$HOME/.config/systemd/user"
install -d -m 700 "$state/models" "$config" "$units"
export PATH="/usr/local/cuda/bin:$PATH"
for cmd in ss nvcc nvidia-smi; do command -v "$cmd" >/dev/null; done
nvidia-smi --query-gpu=compute_cap --format=csv,noheader | grep -Fxq '12.1'

if [[ ! -s "$config/upstream.key" ]]; then
  python3 -c 'import secrets; print(secrets.token_urlsafe(48))' > "$config/upstream.key"
fi
if [[ ! -s "$config/spark.env" ]]; then
  {
    printf 'QC_GATEWAY_API_KEY='
    python3 -c 'import secrets; print(secrets.token_urlsafe(48))'
    printf 'QC_LLM_UPSTREAM_API_KEY=%s\n' "$(cat "$config/upstream.key")"
    printf 'QC_LLM_MODEL=qwen3-4b-instruct-q4km\nQC_INFERENCE_JOBS=2\nQC_STT_SLOTS=1\nQC_LLM_SLOTS=1\n'
    printf 'QC_WHISPER_BIN=%s/whisper-build/bin/whisper-cli\n' "$state"
    printf 'QC_WHISPER_MODEL=%s/models/ggml-large-v3-turbo-q5_0.bin\n' "$state"
    printf 'QC_SEGMENTATION_MODEL=%s/models/speaker-segmentation.onnx\n' "$state"
    printf 'QC_EMBEDDING_MODEL=%s/models/speaker-embedding.onnx\n' "$state"
  } > "$config/spark.env"
fi

bash "$source_dir/build-diarization.sh"

check_sha() {
  printf '%s  %s\n' "$1" "$2" | sha256sum --check --status
}

fetch_model() {
  local url=$1 file=$2 hash=$3
  if ! check_sha "$hash" "$file"; then
    curl --proto '=https' --proto-redir '=https' -fLsS --retry 4 -o "$file.part" "$url"
    check_sha "$hash" "$file.part"
    mv -f -- "$file.part" "$file"
  fi
}

cd "$state/models"
fetch_model https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin \
  ggml-large-v3-turbo-q5_0.bin 394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2
fetch_model https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf \
  Qwen3-4B-Instruct-2507-Q4_K_M.gguf 3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597
fetch_model https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx \
  speaker-embedding.onnx f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498
segmentation_sha=220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079
if ! check_sha "$segmentation_sha" speaker-segmentation.onnx; then
  curl --proto '=https' --proto-redir '=https' -fLsS --retry 4 -o segmentation.tar.bz2.part \
    https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2
  tar -xOjf segmentation.tar.bz2.part sherpa-onnx-pyannote-segmentation-3-0/model.onnx > speaker-segmentation.onnx.part
  check_sha "$segmentation_sha" speaker-segmentation.onnx.part
  mv -f -- speaker-segmentation.onnx.part speaker-segmentation.onnx
  rm -- segmentation.tar.bz2.part
fi

if [[ ! -d "$state/whisper.cpp/.git" ]]; then
  git clone --depth 1 --branch v1.8.4 https://github.com/ggml-org/whisper.cpp.git "$state/whisper.cpp"
fi
test "$(git -C "$state/whisper.cpp" rev-parse HEAD)" = "9386f239401074690479731c1e41683fbbeac557"
nice -n 15 cmake -S "$state/whisper.cpp" -B "$state/whisper-build" \
  -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=121 -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON \
  -DWHISPER_BUILD_SERVER=OFF -DCMAKE_BUILD_TYPE=Release
nice -n 15 cmake --build "$state/whisper-build" --target whisper-cli --parallel 3

if [[ ! -d "$state/llama.cpp/.git" ]]; then
  git clone --depth 1 --branch v1.2.0 https://github.com/ggml-org/llama.cpp.git "$state/llama.cpp"
fi
test "$(git -C "$state/llama.cpp" rev-parse HEAD)" = "7b923e60af99239b876f33c192b736623ab573cf"
nice -n 15 cmake -S "$state/llama.cpp" -B "$state/llama-cuda" -DGGML_NATIVE=ON -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=121 \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=ON -DCMAKE_BUILD_TYPE=Release
nice -n 15 cmake --build "$state/llama-cuda" --target llama-server --parallel 4
install -m 600 "$source_dir/gateway.py" "$source_dir/gpu_priority.py" "$state/"
install -m 600 "$source_dir/"*.service "$units/"
systemctl --user daemon-reload
