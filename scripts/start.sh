#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-8090}"

exec "$ROOT_DIR/backend/pocketbase" serve \
  --http="127.0.0.1:${PORT}" \
  --dir="$ROOT_DIR/backend/pb_data" \
  --migrationsDir="$ROOT_DIR/backend/pb_migrations" \
  --hooksDir="$ROOT_DIR/backend/pb_hooks" \
  --publicDir="$ROOT_DIR/frontend"
