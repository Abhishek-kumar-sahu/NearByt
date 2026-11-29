# NearByt — Production Performance & Architecture Audit Report

**Report Date:** 2026-11-30  
**Target Platform:** EthioDeploy (Docker Web Service + MySQL 8) & LiveKit Cloud  
**Detailed Phase Log:** [docs/NEARBYT_AUDIT.md](./NEARBYT_AUDIT.md)

---

## 1. Initial State (Phase 0 Baseline)

### Existing Architecture
- **Frontend (`frontend/`):** React 19, TypeScript 6, Vite 8, Tailwind CSS v4, shadcn/ui (Radix), `livekit-client` (`2.23.0`), `@livekit/components-react` (`2.9.24`), lazy-loaded `/app` (`Dashboard`) and `/m/:code` (`MeetingPage`).
- **Backend (`backend/`):** Python 3.12, FastAPI, SQLAlchemy 2.0, Alembic (`0001_initial`, `0002_waiting_room`), PyMySQL, Argon2id (`argon2-cffi`), PyJWT (`HS256`), `livekit-api`.
- **Database:** MySQL 8 in production (SQLite for local dev/tests). Models: `User`, `Meeting`, `MeetingRemoval`, `JoinRequest`.
- **Real-Time Media & E2EE:** LiveKit Cloud SFU + WebCrypto E2EE (`MeetingKeyManager`: `#k=` fragment secret, HKDF-SHA256, P-256 ECDH, HMAC-SHA256 peer auth, AES-GCM key wrapping, LiveKit `E2EEWorker`).
- **Deployment:** Root multi-stage `Dockerfile` (`node:22-alpine` $\to$ `python:3.12-slim-bookworm`), `entrypoint.sh` (`alembic upgrade head` retry loop + Uvicorn on `0.0.0.0:$PORT`), FastAPI serving `frontend/dist`.

### Existing Features Verified at Baseline
- User registration/login/profile management, CSPRNG meeting creation & link sharing, Waiting Room (`JoinRequest` + server-enforced token gating on `/join`), E2EE audio/video/chat, screen sharing, and host moderation (mute track, remove + key epoch rotation, end meeting).

### Baseline Test Results (Phase 0)
- **Backend Pytest (`cd backend; .venv\Scripts\python -m pytest -v`):** **42 passed, 0 failed** in `6.95s`.
- **Frontend Build (`npm --prefix frontend run build`):** **Passed** (`703ms`, 0 errors; `index` chunk `582.62 kB`, `e2ee` chunk `547.75 kB`).
- **Frontend Linter (`npm --prefix frontend run lint`):** **Passed** (`oxlint`: 0 errors, 13 warnings).

### Known Baseline Issues
- Redundant SQL round-trips and `db.refresh()` calls on join/waiting-room endpoints, missing composite DB indexes, `Cache-Control: no-store` on hashed `/assets/*`, unguarded `RateLimiter._hits` growth, unbounded LiveKit RPCs, sequential `api.join()` + `km.init()`, portrait video zoom/face cropping (`object-cover` on 9:16 inside 16:9), no participant pinning, no active speaker priority, no PiP/mini mode, no Raise Hand/Reactions, no Mute All / Lock Meeting, and no device selector / mic meter.

---

## 2. Root Causes (Categorized)

### Backend / API Bottlenecks
- `_load()` executed `MeetingRemoval` lookups even for the meeting host.
- `get_meeting()` lazy-loaded `meeting.host` in a separate `SELECT`, while `create_meeting()` / `my_meetings()` accessed `m.host` instead of reusing `user.display_name`.
- `request_to_join()`, `admit_participant()`, and `reject_participant()` called `db.refresh()` after `db.commit()` despite `SessionLocal(expire_on_commit=False)`.
- `livekit_service._run()` had no explicit timeout around `LiveKitAPI` HTTP calls.
- `security_headers` middleware applied `Cache-Control: no-store` to immutable `/assets/*` bundles.
- `RateLimiter._hits` never pruned expired empty buckets.

### MySQL Bottlenecks
- Missing composite indexes on `meetings (host_id, created_at)` for `GET /api/meetings` and `join_requests (meeting_id, status, created_at)` for `GET /api/meetings/{code}/waiting`.
- Missing `pool_timeout` on the SQLAlchemy MySQL engine.

### Frontend Rendering & Interaction Bottlenecks
- `api.join()` and `MeetingKeyManager.init()` ran sequentially instead of in parallel.
- 2s/3s waiting-room polling lacked `inFlight` guards, `document.hidden` visibility throttling, and `AbortController` timeouts.
- `ParticipantTile` and Lobby preview applied `object-cover` unconditionally, causing up to `3.16x` zoom on portrait (`9:16`) cameras in landscape (`16:9`) tiles.
- Single `index` (`582.62 kB`) and `e2ee` (`547.75 kB`) chunks lacked vendor splitting.

### LiveKit / WebRTC Bottlenecks
- `e2ee.ts` `JSON.parse(existing)` on participant wrap attributes could throw and halt key distribution if malformed.
- No on-demand WebRTC diagnostics (`RTT`, packet loss, ICE candidate path) or `ConnectionQualityChanged` surfacing.

### Hosting, Network & Browser Limitations (External to Code)
- **Hosting:** EthioDeploy free-tier single-worker web service (in-memory `RateLimiter` assumes 1 worker; scaling to multiple workers requires Redis). Local Docker Desktop daemon was stopped on this Windows host, so `docker build` was not run locally.
- **LiveKit Region & Network:** Baseline WebRTC RTT depends on geographic distance to the configured `LIVEKIT_URL` LiveKit Cloud region; symmetric NATs/firewalls force `TURN Relay`, adding latency and packet-loss sensitivity.
- **Browser Limitations:** Firefox and iOS Safari do not support `HTMLVideoElement.requestPictureInPicture()`; native Video PiP requires an active video frame (`videoWidth > 0`) and user activation; in-page Mini Mode cannot float outside the browser tab over OS apps.

---

## 3. Implemented Improvements

1. **Backend & MySQL Performance (Phases 1, 10, 14):**
   - Skipped `MeetingRemoval` check for hosts in `_load()`, added `joinedload(Meeting.host)` only where needed, reused `user.display_name` in `create_meeting()`/`my_meetings()`, removed redundant `db.refresh()` calls, made `admit_participant()`/`reject_participant()` idempotent with atomic conditional `UPDATE ... WHERE status = 'waiting'`.
   - Added composite indexes `ix_meetings_host_created` and `ix_join_requests_meeting_status_created` (`0003_perf_indexes.py`), `pool_timeout=10`, `engine.dispose()` on shutdown, `asyncio.wait_for(..., timeout=10.0)` in `livekit_service.py`, and stale-key pruning in `RateLimiter`.
   - Added privacy-safe API and operation timing logs (`duration_ms`).
   - Configured `Cache-Control: public, max-age=31536000, immutable` for `/assets/*`, `X-Frame-Options: DENY`, and `os.path.commonpath` guard on `serve_spa`.
2. **Frontend Join, Retries & Bundle Splitting (Phases 1, 14):**
   - Parallelized `api.join()` and `km.init()`, added `joiningRef` + `pendingRequestIds` + `admittingAll` duplicate-action locks, added 15s `AbortController` timeouts + safe single retry for idempotent `GET` requests, added `document.hidden` visibility-aware polling, and split `livekit` and `ui-vendor` chunks in `vite.config.ts`.
3. **Media Diagnostics, Framing, Grid, Pinning & Active Speaker (Phases 2–6):**
   - Added `MediaDiagnosticsDialog` (`RTCPeerConnection.getStats()` only while open: RTT, packet loss %, Direct/STUN/TURN Relay, bitrate, E2EE epoch) and `ConnectionQuality` indicator (`Excellent`, `Good`, `Unstable`, `Poor`).
   - Added `useVideoFit` (`shouldContainVideo`) to switch automatically to `object-contain` when aspect mismatch exceeds `1.35x` (fixing portrait/landscape zoom), and `object-[center_20%]` when matched.
   - Added Pin/Unpin controls with touch-friendly visibility, `Pinned` badge, and automatic cleanup on `ParticipantDisconnected`/`TrackUnpublished`.
   - Added `useActiveSpeakerId` (`RoomEvent.ActiveSpeakersChanged` with `1500ms` hysteresis) and `orderWithActiveSpeaker` (zero jumping for `<=4` tiles; off-fold promotion for `>4`).
4. **Screen Sharing, PiP / Mini Mode, Interactions, Host Controls & Settings (Phases 7–13):**
   - Improved screen-share cancel/permission error handling (`toggleScreenShare`) and responsive strip sizing (`lg:w-52 xl:w-64`).
   - Added Native Video PiP (priority: pinned $\to$ screen $\to$ speaker $\to$ playable video) with graceful fallback to state-preserving In-Page Mini Mode (`<Stage mini />` stays mounted, zero reconnect).
   - Added E2EE `nearbyt-interact` Raise Hand queue (with host-verified `lower-hand` and disconnect cleanup), temporary `ReactionOverlay` (`👍 👏 😂 ❤️ 🎉`), and Chat URL linkification + Copy button.
   - Added `Meeting.is_locked` (`0004_meeting_lock.py`, `POST /lock`) and `POST /mute-all` (`livekit_service.mute_all_microphones`).
   - Added `MediaSettingsDialog` (mic/camera/speaker selectors, WebAudio `AnalyserNode` mic meter, noise suppression, echo cancellation, AGC, low-bandwidth 360p mode), Lobby display-name editor, camera-off avatar, meeting duration timer, participant count, fullscreen toggle, host leave confirmation, mobile-wrapping toolbar, and keyboard shortcuts (`M`, `V`, `H`, `C`, `P`, `Escape`).

---

## 4. Exact Files Modified & Created

### Modified (`17` files)
- `backend/app/db.py`
- `backend/app/livekit_service.py`
- `backend/app/main.py`
- `backend/app/models.py`
- `backend/app/routers/meetings.py`
- `backend/app/schemas.py`
- `backend/app/security.py`
- `backend/tests/conftest.py`
- `backend/tests/test_health.py`
- `backend/tests/test_waiting_room.py`
- `frontend/src/lib/api.ts`
- `frontend/src/lib/e2ee.ts`
- `frontend/src/meeting/MeetingRoom.tsx`
- `frontend/src/meeting/Panels.tsx`
- `frontend/src/meeting/Tiles.tsx`
- `frontend/src/pages/MeetingPage.tsx`
- `frontend/vite.config.ts`

### Created (`8` files)
- `backend/alembic/versions/0003_perf_indexes.py`
- `backend/alembic/versions/0004_meeting_lock.py`
- `docs/NEARBYT_AUDIT.md`
- `docs/PRODUCTION_PERFORMANCE_AUDIT.md`
- `frontend/src/lib/mediaPrefs.ts`
- `frontend/src/lib/useVideoFit.ts`
- `frontend/src/meeting/Diagnostics.tsx`
- `frontend/src/meeting/Interactions.tsx`
- `frontend/src/meeting/MediaSettings.tsx`

---

## 5. Test Results

| Command | Result | Scope |
|---|---|---|
| `cd backend; .venv\Scripts\python -m pytest -v` | **45 passed, 0 failed** (`8.25s`) | Backend unit + SQLite API integration tests (LiveKit RPCs mocked via `lk_calls`) |
| `npm --prefix frontend run build` | **Passed** (`723ms`, 0 errors) | TypeScript (`tsc -b`) + Vite production bundle |
| `npm --prefix frontend run lint` | **Passed** (`46ms`, 0 errors, 13 warnings) | `oxlint` across 34 files, 116 rules |
| `node -e "..."` (grid/framing/speaker assertions) | **Passed** | Pure logic tests for `computeGrid` (`n=1..24`), `shouldContainVideo`, `orderWithActiveSpeaker` |
| `tests/e2e/` (`app.spec.ts`, `e2ee.spec.ts`, `layout.spec.ts`) | **Not Executed Offline** | Requires live backend + frontend + LiveKit SFU |
| `docker build` | **Not Executed Locally** | Local Docker Desktop daemon was stopped |

---

## 6. Measured Performance Comparison

### Backend SQL Queries per Request (SQLite `TestClient`)

| Endpoint | Before | After | Reduction |
|---|---|---|---|
| `GET /api/meetings/{code}` (host) | 3 queries | 2 queries | -33% |
| `GET /api/meetings/{code}` (guest) | 4 queries | 3 queries | -25% |
| `POST /api/meetings/{code}/requests` (guest) | 6 queries | 5 queries | -17% |
| `GET /api/meetings/{code}/waiting` (host) | 4 queries | 3 queries | -25% |
| `POST /api/meetings/{code}/waiting/{id}/admit` | 6 queries | 4 queries | -33% |
| `POST /api/meetings/{code}/waiting/{id}/admit` (repeat) | 6 queries | 3 queries (0 writes) | -50% |
| `POST /api/meetings/{code}/join` (host) | 3 queries | 2 queries | -33% |

### Frontend Main Entry Chunk (`vite build`)
- **`index` entry chunk:** `582.99 kB` (`189.21 kB` gzip) $\to$ **`433.26 kB`** (`138.93 kB` gzip) (**-25.7%**; `livekit` split into `590.83 kB` lazy chunk loaded only on `/m/:code`).

---

## 7. Remaining Issues & Dependencies

1. **Live Multi-Participant E2EE / WebRTC Verification (LiveKit Configuration + Multi-Device):** Requires deploying or running against a live LiveKit Cloud SFU and testing `tests/e2e/` (`e2ee.spec.ts`, `layout.spec.ts`) + native PiP across Chrome/Edge/Firefox/Safari.
2. **Container Build Verification (Hosting / Local Docker Daemon):** Local `docker build` was not run because Docker Desktop daemon was offline; EthioDeploy's Docker builder will build the root `Dockerfile` on push.
3. **Alembic Migrations `0003` & `0004` (EthioDeploy MySQL):** Will be applied automatically on container startup by `entrypoint.sh` (`alembic upgrade head`).
4. **Multi-Worker Rate Limiting (Hosting Resources / Redis):** If scaled beyond 1 Uvicorn worker in the future, `RateLimiter` in `backend/app/security.py` should be backed by Redis (not needed on single-worker free tier).

---

## 8. Deployment Readiness Verdict

**Safe to deploy to EthioDeploy** once changes are committed and pushed to GitHub (`main`), provided:
1. EthioDeploy Builder is set to **Dockerfile** (`Dockerfile` at root `.`), Health Check Path is `/` or `/api/health`.
2. `DATABASE_URL`, `JWT_SECRET` ($\ge 32$ chars), `LIVEKIT_URL` (`wss://...`), `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and `CORS_ORIGINS` are configured in EthioDeploy Environment Variables.
3. Post-deploy smoke test verifies `GET /`, `GET /health` (`database: connected`), waiting room admission, and a 2-browser live LiveKit call.
