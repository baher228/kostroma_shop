#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$root"
overlay=${QC_RU_ENV_FILE:-"$(dirname -- "$root")/.config/analitika-qc/ru.env"}
args=(--env-file .env -f docker-compose.ru.yml)
if [[ -f "$overlay" ]]; then
  args+=(--env-file "$overlay" -f ops/ai-qc-spark/docker-compose.ru-tailnet.yml)
fi
exec docker compose "${args[@]}" "$@"
