# NearByt

Private video meetings in the browser, with **end-to-end encrypted** audio, video, screen sharing and
chat.

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, shadcn/ui, Lucide, Framer Motion,
  LiveKit JS/React SDK
- **Backend:** Python 3.12, FastAPI, SQLAlchemy 2, Alembic, MySQL 8, Argon2id, JWT
- **Media:** LiveKit SFU over WebRTC, with LiveKit E2EE. Media never passes through FastAPI.
- **Tests:** Pytest for the API, Playwright for the UI and E2EE against a real SFU

```
.
├── backend/              FastAPI app, Alembic migrations, pytest suite
│   ├── app/              config, db, models, schemas, security, livekit_service, retention, routers/
│   ├── alembic/          migrations (0001_initial)
│   └── tests/            auth + authorization tests
├── frontend/             Vite React app
│   └── src/
│       ├── lib/          api client, auth context, e2ee.ts (key management)
│       ├── pages/        Landing, Auth, Dashboard, MeetingPage (lobby + lifecycle)
│       ├── meeting/      MeetingRoom (controls), Tiles (stage/grid), Panels (chat, people)
│       └── components/   brand, MeetingPreview (static mock), JoinByCode, ui/ (shadcn)
├── tests/e2e/            Playwright: app flows + E2EE verification
├── infra/livekit.yaml    LiveKit dev config
├── docs/E2EE.md          encryption design, threat model, limitations, verification
└── docker-compose.yml    MySQL 8 + LiveKit for local development
```

## Prerequisites
- Node.js 20+ (developed on Node 24)
- Python 3.12+
- Docker (for MySQL and LiveKit locally). You can also use your own MySQL 8 and a LiveKit server or
  LiveKit Cloud project.

## Setup

### 1. Configuration (secrets stay local)
```bash
cp .env.example .env                    # unified config: MySQL, Backend API + LiveKit keys
cp frontend/.env.example frontend/.env  # optional; public values only
```
Fill in the values. Generate secrets with
`python -c "import secrets; print(secrets.token_urlsafe(48))"`.

- `JWT_SECRET` must be at least 32 random characters. The API won't start without it.
- `LIVEKIT_API_SECRET` must be at least 32 characters.
- `.env` files are git-ignored. Only the `*.env.example` templates are meant to be committed.

### 2. Start MySQL and LiveKit
```bash
docker compose up -d
```
LiveKit listens on `7880` (signaling/API), `7881/tcp` and `7882/udp` (media, one multiplexed UDP
port, which avoids port ranges that Windows/Hyper-V reserves).

### 3. Backend
```bash
cd backend
python -m venv .venv
.venv/Scripts/activate        # Windows  (macOS/Linux: source .venv/bin/activate)
pip install -r requirements.txt
alembic upgrade head          # create/upgrade the schema
uvicorn app.main:app --reload --port 8000
```

### 4. Frontend
```bash
cd frontend
npm install
npm run dev                   # http://localhost:5173 (proxies /api to :8000)
```
Open http://localhost:5173, create an account and start a meeting. Open the invite link in another
browser or profile to join as a second person. Camera and microphone stay **off** until you turn
them on in the lobby, and the browser's permission prompt is respected.

## Database migrations
```bash
cd backend
alembic upgrade head                            # apply
alembic revision --autogenerate -m "describe"   # after changing app/models.py
alembic check                                   # verify models and migrations match
alembic downgrade -1                            # roll back one step
```

## Tests
```bash
# API: authorization, token scope, host-only actions, removal, retention, logging hygiene
cd backend && .venv/Scripts/python -m pytest -q
# Run against MySQL instead of the default temporary SQLite (tables are dropped/recreated — use a separate DB):
#   docker compose exec mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "CREATE DATABASE nearbyt_test; GRANT ALL ON nearbyt_test.* TO \"nearbyt\"@\"%\";"'
#   TEST_DATABASE_URL=mysql+pymysql://nearbyt:<pw>@127.0.0.1:3306/nearbyt_test?charset=utf8mb4 pytest -q

# UI + E2EE (needs docker compose up; starts the API/Vite if they aren't already running)
cd tests/e2e && npm install && npx playwright install chromium && npm test
```

Last verified results: pytest **24/24** (SQLite and MySQL 8.4) · Playwright **6/6** (Chromium 156, LiveKit 1.13.10),
two consecutive runs · `alembic check` clean · `tsc -b` and `vite build` clean.

## Features
| Area | Status |
|---|---|
| Landing page with a static room illustration (labelled "Preview", no media or network) | ✅ |
| Register / sign in / profile edit / account deletion | ✅ |
| Dashboard: new meeting, join by code or link, 30-day history, copy invite | ✅ |
| Lobby with opt-in camera preview and mic permission | ✅ |
| LiveKit rooms with short-lived (10 min), room-scoped tokens and no admin grants | ✅ |
| Camera, mic and screen share (with tab audio) | ✅ |
| Responsive grid, plus a spotlight layout while someone presents | ✅ |
| Reconnect banner, plus separate removed / ended / connection-lost screens | ✅ |
| Participant list with host badge | ✅ |
| Host actions (checked on the server): mute a participant's mic, remove a participant (ban + kick + key rotation), end the meeting for everyone | ✅ |
| Encrypted, **transient** chat (never stored) | ✅ |
| End-to-end encryption of media and chat, with key rotation on removal | ✅ verified, see [docs/E2EE.md](docs/E2EE.md) |
| Recording, transcription, dial-in | ❌ not offered (incompatible with E2EE) |

## Security & privacy

**Authentication.** Passwords are hashed with Argon2id (argon2-cffi defaults). Login takes about the
same time whether or not the account exists, and the error doesn't say which. Login and
registration are rate-limited per IP/email. JWTs are HS256, expire after 12 h by default and are
sent as Bearer tokens.

**Meeting access is enforced by the backend:**
- Meeting codes have about 47 bits of CSPRNG entropy (`abc-defg-hij`), and lookups are rate-limited
  per user.
- A room token is only issued to a signed-in user who hasn't been removed, for a meeting that hasn't
  ended.
- Tokens are scoped to one room, last 10 minutes, and carry no `roomAdmin`/`roomRecord`/`roomCreate`
  grants. Moderation goes through API endpoints that check the caller is the host.

**Secrets.** The LiveKit API secret, JWT secret and database password live only in server-side
`.env` files. The frontend bundle contains no secrets. Meeting encryption keys never reach any
server.

**Logging.** NearByt never logs passwords, access tokens, room tokens, chat, media or encryption
keys. A test checks that passwords and tokens don't show up in captured logs.

**No recording.** NearByt has no recording feature. Because of E2EE, the SFU couldn't record usable
media anyway. If recording is ever added, it must require explicit host action, show a clear notice
to every participant, and come with an honest explanation of how it affects E2EE.

### Data stored
| Data | Where | Retention |
|---|---|---|
| Email, display name, Argon2id hash, created time | MySQL `users` | Until the user deletes their account (deleting the account also deletes the meetings they host) |
| Meeting code, title, host, created/ended time, key epoch counter | MySQL `meetings` | **30 days** after creation (`MEETING_RETENTION_DAYS`). Purged at startup and by `python -m app.retention`, which you should run daily from cron |
| Removed-participant bans | MySQL `meeting_removals` | Deleted with the meeting |
| Chat messages | Participants' browser memory only | Gone when the tab leaves the meeting |
| Meeting secret (host's device) | Host browser `localStorage` | Until the host ends the meeting or clears site data |
| Media | Not stored anywhere | — |
| LiveKit room state | LiveKit server memory | While the room is active |

## Deployment to EthioDeploy (Free Python Hosting)

NearByt is prepared for deployment on [EthioDeploy](https://ethiodeploy.com) with MySQL:

1. **MySQL Database Addon:** In EthioDeploy, go to **Addons** and provision a **MySQL 8** instance. The `DATABASE_URL` is automatically injected into your service.
2. **Build Command:**
   ```bash
   cd frontend && npm install && npm run build && cd ../backend && pip install -r requirements.txt
   ```
3. **Start Command:**
   ```bash
   cd backend && alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port $PORT --proxy-headers
   ```
   *(Or simply run `sh start.sh`)*
4. **Environment Variables:** Set `JWT_SECRET` (32+ chars), `LIVEKIT_URL` (`wss://...`), `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET`.
5. **Health Check Endpoint:** `GET /health` (validates API liveness and MySQL database connectivity).

For the full step-by-step EthioDeploy walkthrough and troubleshooting guide, see **[docs/ETHIODEPLOY.md](docs/ETHIODEPLOY.md)**.

## Production Deployment (Docker Compose)

NearByt can also be self-hosted with Docker Compose:

```bash
# 1. Prepare configuration
cp .env.example .env
# Edit .env with your domain, secrets, and LiveKit Cloud credentials

# 2. Launch production stack (Gateway + Frontend + Backend + MySQL)
docker compose -f docker-compose.prod.yml --env-file .env up -d --build
```

For VPS, SSL termination, and self-hosted server setup, see **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**.

### Deployment Requirements & Notes
1. **HTTPS everywhere.** Browsers require a secure HTTPS context for camera, mic, WebCrypto and E2EE. LiveKit requires **WSS**.
2. **Reverse Proxy & Gateway.** The included `nginx/gateway.conf` enforces rate-limiting, proxy headers, SPA routing, and strict security headers (`Content-Security-Policy`, `Strict-Transport-Security`, `Permissions-Policy`, `Referrer-Policy`).
3. **Database migrations.** Handled automatically by `backend/entrypoint.sh` on container start (`alembic upgrade head`).
4. **LiveKit:** Recommended to use [LiveKit Cloud](https://cloud.livekit.io/) for global TURN/STUN relay scalability. Dev `infra/livekit.yaml` is for local offline development only.
5. **Meeting Retention.** The backend automatically purges expired meetings on startup, or you can run `python -m app.retention` daily via cron.

## Configuration you still need to supply
- Your own `.env` / `backend/.env` values. The local dev files in this workspace hold randomly
  generated development secrets only.
- For production: a domain, TLS certificates, a production MySQL and a LiveKit deployment or
  LiveKit Cloud project. No real credentials are included or invented here.
