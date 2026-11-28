# Deploying NearByt on EthioDeploy

This guide details how to deploy NearByt to [EthioDeploy](https://ethiodeploy.com) as a production Python web service with a managed MySQL 8 database.

---

## 1. Prerequisites

1. An account on [EthioDeploy](https://ethiodeploy.com).
2. A free account on [LiveKit Cloud](https://cloud.livekit.io/) (for WebRTC media relay).
3. Your NearByt repository pushed to GitHub.

---

## 2. Runtime & Architecture on EthioDeploy

- **Python Runtime:** 3.12 (pinned via `.python-version` and `backend/.python-version`).
- **Database:** Dedicated MySQL 8 addon on EthioDeploy.
- **Port:** Dynamically assigned via `$PORT` environment variable.
- **Reverse Proxy:** EthioDeploy terminates SSL (HTTPS) and automatically passes `X-Forwarded-For` and `X-Forwarded-Proto` to the application.
- **Single Service Mode:** The FastAPI application serves both `/api/*` endpoints and the compiled React frontend SPA from `frontend/dist`.

---

## 3. Step-by-Step Deployment Guide

### Step 1: Provision the MySQL Database on EthioDeploy
1. Go to your project dashboard on EthioDeploy.
2. Navigate to the **Addons** tab.
3. Select **MySQL 8** and click **Create Addon**.
4. EthioDeploy will create an isolated private MySQL instance and make `DATABASE_URL` (or discrete `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`) available to your service.

### Step 2: Create a New Web Service
1. In your EthioDeploy dashboard, click **New Project** $\to$ **Import Git Repository**.
2. Select your `NearByt` repository.
3. Configure the build and start settings:
   - **Root Directory:** Leave blank (or set to `backend` if deploying API only).
   - **Build Command:**
     ```bash
     cd frontend && npm install && npm run build && cd ../backend && pip install -r requirements.txt
     ```
     *(If deploying the backend API only without frontend, use: `cd backend && pip install -r requirements.txt`)*
   - **Start Command:**
     ```bash
     cd backend && alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port $PORT --proxy-headers
     ```
     *(Or simply use the included startup script: `sh start.sh`)*

### Step 3: Configure Environment Variables
In the EthioDeploy dashboard under **Settings** $\to$ **Environment Variables**, add:

| Variable | Description | Example / Required Format |
|---|---|---|
| `DATABASE_URL` | MySQL Connection String | Injected automatically by MySQL Addon (or construct via `DB_*`) |
| `DB_HOST` | MySQL Host | *(Optional if `DATABASE_URL` set)* e.g. `mysql.internal` |
| `DB_PORT` | MySQL Port | `3306` |
| `DB_NAME` | Database Name | e.g. `nearbyt` |
| `DB_USER` | Database User | e.g. `nearbyt` |
| `DB_PASSWORD` | Database Password | Strong password from addon |
| `JWT_SECRET` | Secret key for signing tokens | At least 32 random characters: `python -c "import secrets; print(secrets.token_urlsafe(48))"` |
| `JWT_TTL_MINUTES` | Token lifetime | `720` |
| `LIVEKIT_URL` | LiveKit SFU WebSocket URL | `wss://<your-project>.livekit.cloud` |
| `LIVEKIT_API_KEY` | LiveKit API Key | From LiveKit Cloud Project Settings |
| `LIVEKIT_API_SECRET` | LiveKit API Secret | At least 32 characters from LiveKit Cloud |
| `CORS_ORIGINS` | Allowed origins | `https://your-app.ethiodeploy.com` (or `*`) |
| `MEETING_RETENTION_DAYS` | Days before purge | `30` |

> [!NOTE]
> Mark sensitive variables (`JWT_SECRET`, `LIVEKIT_API_SECRET`, `DB_PASSWORD`) as **Runtime Only** in the EthioDeploy environment variables settings so they are never exposed in build logs.

### Step 4: Deploy & Verify
1. Click **Deploy**.
2. EthioDeploy will install dependencies, compile the frontend, run database migrations (`alembic upgrade head`), and boot Uvicorn.
3. Verify application health by visiting:
   ```
   https://<your-app>.ethiodeploy.com/health
   ```
   Expected response:
   ```json
   {
     "status": "ok",
     "database": "connected"
   }
   ```

---

## 4. Post-Deployment Verification Checklist

1. **Liveness Check:** `GET /api/health` returns `{"status": "ok"}` with HTTP 200.
2. **Database Connectivity:** `GET /health` returns `{"status": "ok", "database": "connected"}`.
3. **Frontend Rendering:** Navigating to `https://<your-app>.ethiodeploy.com/` serves the landing page.
4. **Authentication:** Create an account at `/register` and sign in.
5. **Meeting Creation:** Create a meeting on the dashboard and verify invite URL generation (`/m/<code-id>#k=<key>`).
6. **WebRTC Media:** Join the meeting room from two browser tabs/devices to ensure LiveKit media connects securely over HTTPS/WSS.

---

## 5. Troubleshooting Common Issues

| Symptom | Cause | Solution |
|---|---|---|
| `503 Service Unavailable` on `/health` | MySQL connection failed | Check `DATABASE_URL` or `DB_HOST`/`DB_USER`/`DB_PASSWORD` in Settings. Ensure MySQL addon is running. |
| `Port binding failed` / Deploy timeout | Hardcoded port or `127.0.0.1` | Ensure start command uses `--host 0.0.0.0 --port $PORT`. Do not hardcode `8000`. |
| `Value error, jwt_secret must be at least 32 characters` | `JWT_SECRET` is too short or missing | Generate a 48-char key: `python -c "import secrets; print(secrets.token_urlsafe(48))"` and set it in Environment Variables. |
| LiveKit connection fails in meeting | Insecure protocol or bad keys | Ensure `LIVEKIT_URL` starts with `wss://` and matches your LiveKit Cloud credentials. Browsers block WebRTC and microphone permissions on insecure HTTP. |
| `Table 'nearbyt.users' doesn't exist` | Migrations did not run | Ensure `alembic upgrade head` is included in the start command before `uvicorn`. |
