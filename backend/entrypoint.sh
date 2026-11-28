#!/bin/sh
set -e

echo "Applying database migrations..."
# Run alembic migrations
alembic upgrade head
echo "Database migrations applied successfully."

# Execute main process
exec "$@"
