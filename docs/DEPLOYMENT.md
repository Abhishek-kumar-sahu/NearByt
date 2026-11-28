# NearByt Production Deployment Guide

This guide covers deploying **NearByt** to production in a secure, scalable, and isolated environment.

---

## 1. Architecture Overview

NearByt consists of three primary tiers:

```
                  ┌──────────────────────────────────────────────┐
                  │                 Internet                     │
                  └───────┬──────────────────────────────┬───────┘
                          │ HTTPS (:443)                 │ WSS (:443)
                          ▼                              ▼
             ┌─────────────────────────┐     ┌────────────────────────┐
             │     Nginx Gateway       │     │     LiveKit SFU        │
             │  (SSL, Rate Limiting)   │     │ (LiveKit Cloud / Host) │
             └────┬───────────────┬────┘     └────────────────────────┘
                  │               │                      ▲
                  │ /             │ /api/*               │ Media / Tokens
                  ▼               ▼                      │
         ┌────────────────┐ ┌────────────────┐           │
         │ Frontend SPA   │ │  FastAPI API   │───────────┘
         │ (Nginx static) │ │  (Uvicorn)     │
         └────────────────┘ └───────┬────────┘
                                    │
                                    ▼
                            ┌────────────────┐
                            │   MySQL 8.4    │
                            │  (Encrypted)   │
                            └────────────────┘
```

1. **Gateway (Nginx / Edge):** Unified public entrypoint handling rate limiting, WebSockets, and strict security headers (`CSP`, `HSTS`, `Permissions-Policy`).
2. **Frontend:** React 19 SPA pre-compiled into static assets, served via an optimized Nginx container with 1-year cache for hashed assets.
3. **Backend API:** FastAPI application running on Uvicorn behind reverse-proxy headers with auto-running Alembic migrations.
4. **Database:** MySQL 8.4 with persistent encrypted volumes.
5. **Media SFU:** LiveKit Cloud (recommended) or self-hosted LiveKit handling end-to-end encrypted WebSockets and WebRTC media.

---

## 2. Server Requirements

- **OS:** Ubuntu 22.04 LTS / 24.04 LTS, Debian 12, or any modern Linux distribution.
- **Hardware:** 2 vCPU, 4 GB RAM (minimum for full stack with MySQL).
- **Installed Software:**
  - Docker Engine (v24+)
  - Docker Compose (v2.20+)
  - Git

---

## 3. Quickstart: Docker Compose Deployment

### Step 1: Clone the repository to your server

```bash
git clone <your-repo-url> nearbyt
cd nearbyt
```

### Step 2: Configure Production Environment Variables

Copy the environment template:

```bash
cp .env.example .env
```

Generate secure secrets using Python or OpenSSL:

```bash
python3 -c "import secrets; print(secrets.token_urlsafe(48))"
```

Edit `.env` with your values:

```env
APP_ORIGIN=https://meet.yourdomain.com
PORT=80

# Database Credentials
MYSQL_DATABASE=nearbyt
MYSQL_USER=nearbyt
MYSQL_PASSWORD=<generated_secure_password>
MYSQL_ROOT_PASSWORD=<generated_secure_root_password>

# JWT Authentication (at least 32 characters)
JWT_SECRET=<generated_secure_secret>
JWT_TTL_MINUTES=720

# LiveKit Media Server
LIVEKIT_URL=wss://your-project.livekit.cloud
LIVEKIT_API_KEY=<your_livekit_key>
LIVEKIT_API_SECRET=<your_livekit_secret>
LIVEKIT_TOKEN_TTL_SECONDS=600

# Retention (days before meeting records are purged)
MEETING_RETENTION_DAYS=30
```

### Step 3: Launch the Stack

Run the stack in detached mode with automated build:

```bash
docker compose -f docker-compose.prod.yml --env-file .env up -d --build
```

Docker will:
1. Spin up the MySQL 8.4 database and wait for it to be healthy.
2. Build the backend image, apply all Alembic migrations (`alembic upgrade head`), and start Uvicorn.
3. Build the frontend static assets and boot the Nginx server.
4. Start the gateway routing requests.

---

## 4. Setting up HTTPS / SSL

WebRTC, camera/mic permissions, and the WebCrypto API (`crypto.subtle`) **strictly require HTTPS**.

### Option A: Using Cloudflare (Easiest)

1. Point your domain DNS (A record) to your server IP with Cloudflare Proxy enabled (Orange Cloud).
2. In Cloudflare SSL/TLS Settings, set encryption mode to **Full (Strict)** or **Full**.
3. NearByt Gateway listens on port 80 and receives forwarded HTTPS requests securely.

### Option B: Certbot / Let's Encrypt with Host Nginx / Caddy

If terminating SSL directly on the VPS host:

#### Using Caddy (Automatic SSL):
Add to `/etc/caddy/Caddyfile`:
```caddy
meet.yourdomain.com {
    reverse_proxy 127.0.0.1:80
}
```

#### Using Certbot on Host Nginx:
```bash
sudo apt install certbot python3-certbot-nginx -y
sudo certbot --nginx -d meet.yourdomain.com
```

---

## 5. LiveKit Cloud Setup

1. Sign up at [LiveKit Cloud](https://cloud.livekit.io/).
2. Create a new project named e.g. `nearbyt-prod`.
3. In Project Settings → **Keys**:
   - Copy the WebSocket URL (`wss://<project>.livekit.cloud`) into `LIVEKIT_URL`.
   - Copy the **API Key** into `LIVEKIT_API_KEY`.
   - Copy the **API Secret** into `LIVEKIT_API_SECRET`.
4. LiveKit Cloud handles worldwide WebRTC TURN/STUN relays, global edge distribution, and auto-scaling out of the box with zero server configuration.

---

## 6. Maintenance & Operational Commands

### Checking Container Status
```bash
docker compose -f docker-compose.prod.yml ps
```

### Viewing Logs
```bash
# All services:
docker compose -f docker-compose.prod.yml logs -f

# Specific service:
docker compose -f docker-compose.prod.yml logs -f backend
```

### Database Backups
```bash
docker compose -f docker-compose.prod.yml exec mysql sh -c \
  'mysqldump -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"' > backup_$(date +%F).sql
```

### Purging Expired Meetings Manually
The backend automatically purges expired meetings on startup, but you can also run it on a cron schedule:
```bash
docker compose -f docker-compose.prod.yml exec backend python -m app.retention
```

### Zero-Downtime Application Update
```bash
git pull origin main
docker compose -f docker-compose.prod.yml --env-file .env up -d --build
```
