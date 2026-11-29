# ==============================================================================
# NearByt Multi-Stage Production Dockerfile (EthioDeploy / Production)
# Stage 1: Build React/TypeScript/Vite Frontend
# Stage 2: Python 3.12 Runtime serving FastAPI, Alembic migrations, & Frontend SPA
# ==============================================================================

# ------------------------------------------------------------------------------
# Stage 1: Frontend Build
# ------------------------------------------------------------------------------
FROM node:22-alpine AS frontend-builder

WORKDIR /build/frontend

# Install dependencies deterministically
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

# Copy frontend source files
COPY frontend/index.html frontend/tsconfig*.json frontend/vite.config.ts frontend/components.json ./
COPY frontend/src src
COPY frontend/public public

# Optional API URL build arg (empty defaults to same-origin /api)
ARG VITE_API_URL=""
ENV VITE_API_URL=$VITE_API_URL

# Build production SPA assets to /build/frontend/dist
RUN npm run build

# ------------------------------------------------------------------------------
# Stage 2: Production Python Runtime
# ------------------------------------------------------------------------------
FROM python:3.12-slim-bookworm AS runner

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PORT=8000 \
    FRONTEND_DIST=/app/frontend/dist

WORKDIR /app

# Install runtime utilities (curl for container healthcheck)
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Create unprivileged application user
RUN groupadd -g 10001 appgroup && \
    useradd -u 10001 -g appgroup -s /bin/sh -m appuser

# Install backend dependencies
COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

# Copy backend application source and migrations
COPY backend/alembic.ini /app/backend/alembic.ini
COPY backend/alembic /app/backend/alembic
COPY backend/app /app/backend/app

# Copy compiled frontend SPA from Stage 1
COPY --from=frontend-builder /build/frontend/dist /app/frontend/dist

# Copy container entrypoint script
COPY entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh && chown -R appuser:appgroup /app

USER appuser

WORKDIR /app/backend

EXPOSE 8000

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -f http://127.0.0.1:${PORT:-8000}/api/health || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
