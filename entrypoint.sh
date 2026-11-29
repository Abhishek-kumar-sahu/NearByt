#!/bin/sh
set -e

PORT="${PORT:-8000}"

echo "=== NearByt Production Container Startup ==="
echo "Binding to 0.0.0.0:$PORT"

cd /app/backend

# Attempt database migrations with a retry loop in case MySQL addon is booting
echo "Applying database migrations..."
MAX_RETRIES=10
RETRY_COUNT=0
until alembic upgrade head || [ $RETRY_COUNT -eq $MAX_RETRIES ]; do
    RETRY_COUNT=$((RETRY_COUNT + 1))
    echo "Migration attempt $RETRY_COUNT/$MAX_RETRIES failed. Retrying in 3s..."
    sleep 3
done

if [ $RETRY_COUNT -eq $MAX_RETRIES ]; then
    echo "WARNING: Could not apply database migrations after $MAX_RETRIES attempts."
    echo "Proceeding with web server startup so health checks and diagnostics remain reachable."
else
    echo "Database migrations applied successfully."
fi

# Execute custom command if provided, otherwise default to uvicorn
if [ $# -gt 0 ]; then
    echo "Executing command: $@"
    exec "$@"
fi

echo "Starting NearByt API with Uvicorn on 0.0.0.0:$PORT..."
exec uvicorn app.main:app --host 0.0.0.0 --port "$PORT" --proxy-headers --forwarded-allow-ips='*'
