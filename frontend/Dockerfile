# ==============================================================================
# NearByt Frontend Production Dockerfile
# Multi-stage build: Vite compile -> Nginx static serving
# ==============================================================================

# Stage 1: Build static assets
FROM node:22-alpine AS builder

WORKDIR /app

# Install dependencies based on package lock
COPY package.json package-lock.json ./
RUN npm ci

# Copy source and configurations
COPY index.html tsconfig*.json vite.config.ts components.json ./
COPY src src
COPY public public

# Build argument for API URL if hosting frontend and backend on distinct origins
ARG VITE_API_URL=""
ENV VITE_API_URL=$VITE_API_URL

# Build application
RUN npm run build

# Stage 2: Serve with lightweight Nginx
FROM nginx:1.27-alpine-slim AS runner

# Replace default configuration
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Copy build output from builder stage
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=3s --retries=3 \
    CMD wget -qO- http://127.0.0.1/healthz || exit 1

CMD ["nginx", "-g", "daemon off;"]
