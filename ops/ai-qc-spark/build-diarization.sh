#!/usr/bin/env bash
# GB10 / Ubuntu arm64 / Python 3.12. Keep the CPU virtualenv intact for rollback.
set -euo pipefail
umask 077
cd "$HOME/.local/share/analitika-qc"
python3.12 -m venv gpu-ort
gpu-ort/bin/pip install --disable-pip-version-check --only-binary=:all: --no-deps \
  numpy==2.2.6 nvidia-cudnn-cu13==9.17.1.4 onnxruntime-gpu==1.32.0
if [[ ! -d sherpa-src/.git ]]; then
  git clone --depth 1 -b v2.0.4 https://github.com/k2-fsa/sherpa-onnx.git sherpa-src
fi
test "$(git -C sherpa-src rev-parse HEAD)" = "4d40f91e0ddedf4bc7937aee5a2ca5862785a745"

export SHERPA_ONNXRUNTIME_INCLUDE_DIR="$PWD/gpu-ort/include/ort" SHERPA_ONNXRUNTIME_LIB_DIR="$PWD/gpu-ort/lib/python3.12/site-packages/onnxruntime/capi"
mkdir -p "$SHERPA_ONNXRUNTIME_INCLUDE_DIR"
cd "$SHERPA_ONNXRUNTIME_LIB_DIR"
ln -sfn libonnxruntime.so.1.32.0 libonnxruntime.so; ln -sfn libonnxruntime.so.1.32.0 libonnxruntime.so.1
cd - >/dev/null
for f in onnxruntime_cxx_api.h onnxruntime_cxx_inline.h onnxruntime_c_api.h onnxruntime_error_code.h onnxruntime_ep_c_api.h onnxruntime_float16.h; do
curl --retry 2 -fsSL "https://raw.githubusercontent.com/microsoft/onnxruntime/v1.32.0/include/onnxruntime/core/session/$f" -o "$SHERPA_ONNXRUNTIME_INCLUDE_DIR/$f"
done
sha256sum --check <<'HASHES'
4a8df643e1667147db6a9de16570aac452cc17fb2423984530c964363d6ff5f8  gpu-ort/include/ort/onnxruntime_c_api.h
ff6d027e767d8249942c075789aedbb0a2bbeef826cb87064a276c5abf4fa265  gpu-ort/include/ort/onnxruntime_cxx_api.h
58f9c4ca7a329fc398743fde87bfa16d3f768f0de6c30fca5532c2787a9dbeb0  gpu-ort/include/ort/onnxruntime_cxx_inline.h
7ca769301114baeb8cb7e0aed901b44a0b3726079fd908daada68fb47bd33bb2  gpu-ort/include/ort/onnxruntime_ep_c_api.h
5ce3b054e798eced8d14f5b86e98692fd33470463f96194ce0700a2d53dd8721  gpu-ort/include/ort/onnxruntime_error_code.h
88b242845d25981633a0bbd1c148e273cf8bfb016ea3f57c4af41a06530f72b0  gpu-ort/include/ort/onnxruntime_float16.h
HASHES

# The distribution's Python headers match the system interpreter.
inc=/usr/include
test -f "$inc/python3.12/Python.h" || { echo "Install libpython3.12-dev first" >&2; exit 1; }
nice -n 15 cmake -S sherpa-src -B sherpa-cuda \
  -DCMAKE_BUILD_TYPE=Release \
  -DSHERPA_ONNX_ENABLE_GPU=ON \
  -DSHERPA_ONNX_ENABLE_PYTHON=ON \
  -DSHERPA_ONNX_ENABLE_PORTAUDIO=OFF \
  -DSHERPA_ONNX_ENABLE_WEBSOCKET=OFF \
  -DSHERPA_ONNX_ENABLE_TTS=OFF \
  -DSHERPA_ONNX_ENABLE_BINARY=OFF \
  -DSHERPA_ONNX_ENABLE_C_API=OFF \
  -DSHERPA_ONNX_BUILD_C_API_EXAMPLES=OFF \
  -DPython_EXECUTABLE="$PWD/gpu-ort/bin/python" \
  -DPython_INCLUDE_DIR="$inc/python3.12" \
  -DPython_LIBRARY=/usr/lib/aarch64-linux-gnu/libpython3.12.so.1.0 \
  -DCMAKE_CXX_FLAGS="-I$inc" \
  -DCMAKE_INTERPROCEDURAL_OPTIMIZATION=OFF
nice -n 15 cmake --build sherpa-cuda --target _sherpa_onnx --parallel 6
# Only the native module is used. Importing the complete package also requires TTS.
install -m 755 sherpa-cuda/lib/_sherpa_onnx*.so gpu-ort/lib/python3.12/site-packages/
gpu-ort/bin/python -c 'from _sherpa_onnx import OfflineSpeakerDiarization'
