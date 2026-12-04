#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
umask 077
model_directory=.formroom-ai
model_sha=1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6
model_revision=c3c0c9e468934d62e79c329e35d82dd09ff8c444

python3 -m venv "$model_directory/venv"
"$model_directory/venv/bin/python" -m pip --disable-pip-version-check install \
  'onnxruntime==1.23.2' 'Pillow==12.1.1'
if ! printf '%s  %s\n' "$model_sha" "$model_directory/lama.onnx" | sha256sum --check --status; then
  temporary_model=$(mktemp "$model_directory/lama.XXXXXX")
  trap 'rm -f -- "$temporary_model"' EXIT
  curl --fail --location --silent --show-error --retry 2 --max-time 300 \
    "https://huggingface.co/Carve/LaMa-ONNX/resolve/$model_revision/lama_fp32.onnx" -o "$temporary_model"
  printf '%s  %s\n' "$model_sha" "$temporary_model" | sha256sum --check
  mv "$temporary_model" "$model_directory/lama.onnx"
fi
printf '%s\n' 'Local AI installed. Run npm start to enable it.'
