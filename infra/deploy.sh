#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

docker compose -f infra/compose.yaml up -d --build --remove-orphans
docker compose -f infra/compose.yaml ps
