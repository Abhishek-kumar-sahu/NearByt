# Deploying NearByt on EthioDeploy (Production Docker Guide)

This guide details how to deploy NearByt to [EthioDeploy](https://ethiodeploy.com) as a production Web Service using the repository's root multi-stage `Dockerfile` and a managed MySQL 8 database addon.

---

## 1. Why Docker Deployment on EthioDeploy?

The previous build using Nixpacks failed with:
```
ERROR: nixpacks build failed (exit 1)
Command: cd frontend && npm install && npm run build && cd ../backend && pip install -r requirements.txt
Terminated with exit code 127
```
**Root Cause:** Nixpacks creates a single-stack buildpack container. Chaining directory switches and executing both `npm` and `pip` in different subdirectories failed because one of the toolchains was missing in that buildpack environment (exit 127 = command not found).

**The Solution:** Use EthioDeploy's native **Docker builder** with the included multi-stage `Dockerfile`:
- **Stage 1 (Node.js 22):** Deterministically compiles the React/TypeScript/Vite frontend into `dist/`.
- **Stage 2 (Python 3.12):** Installs backend Python dependencies and packages the FastAPI app, Alembic migrations, and static assets into a lean, secure, unprivileged runtime container.

---

## 2. EthioDeploy Web Service Settings

Configure your Web Service in the EthioDeploy dashboard with the following exact settings:

| Setting Field | Recommended Value | Notes |
|---|---|---|
| **Service Type** | `Web Service` | Persistent HTTP/WSS web service |
| **Root Directory** | `.` | Root of the git repository |
| **Builder** | `Dockerfile` *(or `Auto`)* | EthioDeploy detects the root `Dockerfile` |
| **Dockerfile Path** | `Dockerfile` | Path relative to root directory |
| **Health Check Path** | `/` *(or `/api/health`)* | Both endpoints return HTTP `200 OK` |
| **Port** | Dynamically assigned (`$PORT`) | The container automatically binds to `0.0.0.0:$PORT` |

---

## 3. Step-by-Step Deployment Walkthrough

### Step 1: Provision the MySQL Database Addon
1. In your EthioDeploy project dashboard, click **Addons**.
2. Select **MySQL 8** and click **Create Addon**.
3. Note the connection details. EthioDeploy automatically injects `DATABASE_URL` (e.g. `mysql://user:pass@host:3306/db`) into your linked web service, or provides `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD`.

### Step 2: Configure Environment Variables
In your Web Service under **Settings** $\to$ **Environment Variables**, configure:

| Variable | Required | Description / Example |
|---|---|---|
| `DATABASE_URL` | **Yes** | Injected automatically by MySQL Addon (or construct via `DB_*`) |
| `DB_HOST` | Optional | MySQL Host (used if `DATABASE_URL` is omitted) |
| `DB_PORT` | Optional | MySQL Port (default: `3306`) |
| `DB_NAME` | Optional | Database Name |
| `DB_USER` | Optional | Database User |
| `DB_PASSWORD` | Optional | Database Password |
| `JWT_SECRET` | **Yes** | Secret key for JWT auth (min 32 chars): `python -c "import secrets; print(secrets.token_urlsafe(48))"` |
| `JWT_TTL_MINUTES` | Optional | Token lifetime in minutes (default: `720` = 12 hours) |
| `LIVEKIT_URL` | **Yes** | LiveKit SFU URL (MUST start with `wss://`, e.g. `wss://your-project.livekit.cloud`) |
| `LIVEKIT_API_KEY` | **Yes** | API Key from LiveKit Cloud / Server |
| `LIVEKIT_API_SECRET` | **Yes** | API Secret from LiveKit Cloud / Server (min 32 chars) |
| `CORS_ORIGINS` | Optional | Allowed browser origins (e.g. `["https://your-app.ethiodeploy.com"]` or `*`) |
| `MEETING_RETENTION_DAYS`| Optional | Days before ended meetings are purged (default: `30`) |

> [!IMPORTANT]
> Mark sensitive credentials (`JWT_SECRET`, `LIVEKIT_API_SECRET`, `DB_PASSWORD`) as **Runtime Only** in the EthioDeploy dashboard so they are not printed in build logs.

### Step 3: Trigger Deployment
1. Go to the **Deployments** tab and click **Deploy**.
2. EthioDeploy will:
   - Build the React SPA with Node 22 (`npm ci && npm run build`).
   - Build the Python 3.12 container and install `requirements.txt`.
   - Copy the compiled SPA to `/app/frontend/dist`.
   - Run `entrypoint.sh`, which automatically executes `alembic upgrade head` with a connection retry loop for the MySQL addon.
   - Start Uvicorn bound to `0.0.0.0:$PORT` with proxy headers enabled.

---

## 4. Verification Checklist

1. **Root Page (SPA):** Visit `https://<your-app>.ethiodeploy.com/` — it should render the NearByt landing page with HTTP 200.
2. **Liveness Probe:** `GET /api/health` returns `{"status": "ok"}` with HTTP 200.
3. **Database Readiness Probe:** `GET /health` returns `{"status": "ok", "database": "connected"}` with HTTP 200.
4. **Authentication:** Create an account at `/register` and sign in.
5. **Meeting Room & Waiting Room:**
   - Create a meeting as host.
   - Join as a second participant — verify the Waiting Room screen displays *"Waiting for host to admit you"*.
   - In the host tab, verify the notification badge appears on "People" and click **Admit**.
   - Verify the participant is admitted into the call with E2EE active.

---

## 5. Troubleshooting Common Issues

| Issue / Error | Root Cause | Solution |
|---|---|---|
| `nixpacks build failed (exit 127)` | Using Nixpacks builder with manual compound script | Change builder to **Dockerfile** in EthioDeploy settings. |
| `Can't connect to MySQL server` | MySQL addon still booting when web service starts | Handled automatically by the 30-second retry loop in `entrypoint.sh`. If it persists, verify `DATABASE_URL` in Settings. |
| `Health check failed` on `/` | Health check path configuration mismatch | Both `/` and `/api/health` return HTTP 200 OK. Set Health Check Path to `/` or `/api/health`. |
| `Value error, jwt_secret must be at least 32 characters` | `JWT_SECRET` is too short or missing | Generate a strong key: `python -c "import secrets; print(secrets.token_urlsafe(48))"` and set it in Environment Variables. |
| `LiveKit connection failed` in meeting | Using insecure `ws://` instead of `wss://` | Browsers block camera/mic and WebSockets on insecure links. Ensure `LIVEKIT_URL` starts with `wss://`. |
| `502 Bad Gateway` on startup | Server failed to bind to `$PORT` | The Dockerfile entrypoint binds to `0.0.0.0:$PORT` dynamically using the port injected by EthioDeploy. Do not set a hardcoded port. |
