#!/bin/sh
set -e

PORT="${PORT:-8000}"

cd backend
echo "Applying database migrations..."
alembic upgrade head || echo "Warning: migrations failed, continuing..."

echo "Starting NearByt API on 0.0.0.0:$PORT..."
exec uvicorn app.main:app --host 0.0.0.0 --port "$PORT" --proxy-headers --forwarded-allow-ips='*'
