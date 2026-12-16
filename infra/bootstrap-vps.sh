#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/Tools90/AI-Advent-Challenge-33.git"
APP_DIR="/opt/ai-trainer-33"

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl git unzip

if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker

if [ ! -d "$APP_DIR/.git" ]; then
  mkdir -p "$(dirname "$APP_DIR")"
  git clone "$REPO_URL" "$APP_DIR"
fi

cd "$APP_DIR"
if [ ! -f .env ]; then
  echo "Создайте $APP_DIR/.env с DEEPSEEK_API_KEY перед запуском"
  exit 1
fi

docker compose -f infra/compose.yaml up -d --build --remove-orphans
docker compose -f infra/compose.yaml ps
