# NearByt — Production Audit, Inventory & Baseline

**Audit Date:** 2026-11-29  
**Phase:** Phase 0 — Project Inventory & Baseline  
**Target Environment:** EthioDeploy (Docker Web Service + MySQL 8) & LiveKit Cloud  

---

## 1. Architecture Overview

NearByt is a full-stack, end-to-end encrypted (E2EE) video conferencing platform built with a decoupled React SPA and FastAPI backend, packaged into a single multi-stage Docker container for EthioDeploy.

- **Frontend (`frontend/`):** React 19, TypeScript 6, Vite 8, Tailwind CSS v4, shadcn/ui (Radix), `livekit-client` (`2.23.0`), `@livekit/components-react` (`2.9.24`).
  - Entry point: `frontend/src/main.tsx` with `ErrorBoundary`, `BrowserRouter`, `AuthProvider`, `TooltipProvider`, `Toaster`, and lazy-loaded `Dashboard` (`/app`) and `MeetingPage` (`/m/:code`).
  - Styling: `frontend/src/index.css` — single dark theme (`color-scheme: dark`) using OKLCH ink neutrals and mint primary accent (`oklch(0.84 0.14 168)`).
- **Backend (`backend/`):** Python 3.12, FastAPI, SQLAlchemy 2.0, Alembic, PyMySQL, Argon2id (`argon2-cffi`), PyJWT (`HS256`), `livekit-api`.
  - Entry point: `backend/app/main.py` (`app`), served by Uvicorn via `entrypoint.sh`.
  - Single-Service Serving: FastAPI serves `/api/*`, `/health`, `/api/health`, and mounts compiled `frontend/dist` at `/assets` with SPA fallback at `/{full_path:path}`.
- **Database & Migrations (`backend/alembic/`):** MySQL 8 in production (SQLite supported locally for dev/tests).
  - Models (`backend/app/models.py`): `User`, `Meeting`, `MeetingRemoval`, `JoinRequest`.
  - Migrations: `0001_initial.py`, `0002_waiting_room.py`.
  - Cleanup (`backend/app/retention.py`): `purge_expired_meetings()` runs on FastAPI startup lifespan and via `python -m app.retention`.
- **Real-Time Media & E2EE:**
  - LiveKit Cloud SFU handles WebRTC media/data transport (`backend/app/livekit_service.py`).
  - E2EE (`frontend/src/lib/e2ee.ts`, `docs/E2EE.md`): 256-bit meeting secret stays in URL `#k=` fragment; Epoch 0 derived via HKDF-SHA256; post-removal epochs rotated via ephemeral P-256 ECDH + HMAC-SHA256 peer auth + AES-GCM key wrapping; LiveKit `E2EEWorker` encrypts all media & chat frames.

---

## 2. Feature Inventory (Verified in Code)

| Feature | Status | Implementation Location | Notes |
|---|---|---|---|
| **User Authentication** | Implemented | `backend/app/routers/auth.py`, `backend/app/security.py`, `frontend/src/lib/auth.tsx`, `frontend/src/pages/Auth.tsx` | Register, login, profile update/delete, Argon2id with dummy hash timing equalization, JWT `HS256`, rate limiter. |
| **Meeting Creation & Listing** | Implemented | `backend/app/routers/meetings.py`, `frontend/src/pages/Dashboard.tsx` | 10-letter CSPRNG code (`xxx-xxxx-xxx`), host history (limit 50), browser-generated `#k=` secret stored in `localStorage`. |
| **Meeting Joining & Link Sharing** | Implemented | `frontend/src/components/JoinByCode.tsx`, `frontend/src/pages/MeetingPage.tsx`, `frontend/src/meeting/MeetingRoom.tsx` | Lobby with mic/cam preview, invite link copy button, missing-key rejection. |
| **Waiting Room & Host Admission** | Implemented | `backend/app/models.py` (`JoinRequest`), `backend/app/routers/meetings.py`, `frontend/src/pages/MeetingPage.tsx`, `frontend/src/meeting/MeetingRoom.tsx`, `frontend/src/meeting/Panels.tsx` | Non-hosts must submit join request and wait; LiveKit token withheld until `status == "admitted"`. Host polls every 3s, sees badge + toast + Waiting Room list (Admit / Decline / Admit All). Participant polls every 2s. |
| **Audio, Video & Screen Sharing** | Implemented | `frontend/src/meeting/MeetingRoom.tsx`, `frontend/src/meeting/Tiles.tsx` | Mic/cam toggles, screen share with `selfBrowserSurface: 'exclude'`, `OwnScreenNotice` to prevent mirror recursion, `SafeAudio` blocks unencrypted audio. |
| **Participant Layout & Grid** | Implemented | `frontend/src/meeting/Tiles.tsx` (`Stage`, `useMeetGrid`, `computeGrid`) | Meet-style responsive grid via `ResizeObserver`; switches to featured screen + sidebar strip when screen sharing is active. **No participant pinning/spotlight** currently exists. |
| **Meeting Chat** | Implemented | `frontend/src/meeting/Panels.tsx` (`useChat`, `ChatPanel`) | Transient E2EE chat over LiveKit text stream (`nearbyt-chat` topic), unread counter badge. |
| **Host Moderation Controls** | Implemented | `backend/app/routers/meetings.py`, `frontend/src/meeting/Panels.tsx`, `frontend/src/meeting/MeetingRoom.tsx` | Server-enforced remote mute, participant removal (DB ban + LiveKit kick + key epoch rotation), end meeting for all. |
| **Deployment & Docker** | Implemented | `Dockerfile`, `.dockerignore`, `entrypoint.sh`, `start.sh`, `docker-compose.yml`, `docker-compose.prod.yml`, `nginx/gateway.conf`, `docs/ETHIODEPLOY.md` | Multi-stage Docker build (Node 22 + Python 3.12), dynamic `$PORT`, Alembic retry loop on startup. |

---

## 3. Current Test Baseline

Executed prior to any modifications:

1. **Backend Test Suite (`cd backend; .venv\Scripts\python -m pytest -v`):**
   - **Result:** **42 passed, 0 failed** in `6.95s`
   - Files: `test_auth.py` (8), `test_config.py` (4), `test_health.py` (3), `test_meetings.py` (16), `test_waiting_room.py` (11).
   - Note: LiveKit RoomService RPCs are mocked via `lk_calls` fixture in `conftest.py`; tests run against SQLite in-memory/temp DB.
2. **Frontend Production Build (`npm --prefix frontend run build`):**
   - **Result:** **Passed** (`tsc -b && vite build` in `703ms`, 0 errors).
   - Warning: Vite reports `e2ee` chunk (`547.75 kB`) and `index` chunk (`582.62 kB`) exceed 500 kB.
3. **Frontend Linter (`npm --prefix frontend run lint`):**
   - **Result:** **Passed with 13 warnings, 0 errors** (`oxlint` on 29 files).
   - Notable warnings: `react-hooks/exhaustive-deps` in `MeetingPage.tsx:155` (`join`) and `MeetingRoom.tsx:107` (`handleAdmit`), `react/purity` in `Landing.tsx:77`.
4. **E2E Suite (`tests/e2e/`):**
   - Not executed in Phase 0 (requires live backend, frontend, and LiveKit SFU instance).

---

## 4. Existing Bugs & UX Gaps

1. **Silent Join Failure After Admission (`frontend/src/pages/MeetingPage.tsx:131-147`):**
   - When the 2s waiting-room poll detects `status === 'admitted'`, it sets `waiting` to `false` and calls `await join(savedPrefs)`. The `try/catch` only surfaces `404` or `410` errors; any other failure (e.g., `ApiError(0)` for loopback LiveKit or transient network error) is swallowed, silently returning the user to `Lobby` without an error message.
2. **Stale Hook Dependencies in Polling Effects (`MeetingPage.tsx:155`, `MeetingRoom.tsx:107`):**
   - Flagged by `oxlint`: `join` and `handleAdmit` are referenced inside `useEffect` intervals without being stabilized via `useCallback` or refs.
3. **Missing Participant Pinning / Spotlight & View Controls (`frontend/src/meeting/Tiles.tsx`):**
   - Users cannot pin/spotlight a specific participant's video tile or screen share when multiple people are in a call.
4. **No In-Call or Lobby Device Selector:**
   - Users can toggle mic/camera on/off, but cannot switch between multiple microphones, cameras, or audio output devices.
5. **No Mute Feedback for Host Actions (`frontend/src/meeting/MeetingRoom.tsx`):**
   - Muting a participant via the People panel has no success toast confirmation (only error toast).

---

## 5. Performance Concerns

1. **`Cache-Control: no-store` Applied to Static Assets (`backend/app/main.py:46`):**
   - The `security_headers` HTTP middleware unconditionally sets `Cache-Control: no-store` on **every** response, including content-hashed Vite bundles under `/assets/*` (`.js`, `.css`, `.woff2`). This prevents browser caching and forces ~1.3 MB of static assets to be re-downloaded on every navigation/reload.
2. **Large Frontend Chunks (>500 kB):**
   - `index` (`582.62 kB`) and `e2ee` (`547.75 kB`) exceed Vite's 500 kB warning limit. `manualChunks` / `codeSplitting` in `vite.config.ts` can split vendor libraries (`livekit-client`, `framer-motion`, `lucide-react`, `radix-ui`) for faster caching and parallel loading.
3. **Continuous Unthrottled Waiting Room Polling:**
   - Host polls `/waiting` every 3s continuously for the entire meeting duration even when the tab is hidden. Checking `document.visibilityState` or pausing/backing off when hidden reduces unnecessary MySQL queries on free/shared hosting.
4. **Missing Composite Index on `meetings (host_id, created_at)`:**
   - `GET /api/meetings` (`my_meetings`) filters by `host_id` and orders by `created_at DESC`. Adding a composite index avoids filesort on MySQL as the table grows.
5. **Per-Call `asyncio.run` in `livekit_service.py`:**
   - Sync endpoints spawn a new event loop and `LiveKitAPI` `aiohttp` session on each moderation call. Acceptable for low moderation volume, but worth noting.

---

## 6. Security Concerns

1. **In-Memory `RateLimiter` Memory Growth (`backend/app/security.py:61-77`):**
   - `_hits` dictionary stores a `deque` per unique key (`login:{ip}:{email}`, `lookup:{user_id}`) and never evicts expired empty keys. Over long uptime, unique failed keys accumulate in memory. Also, per-worker only (acceptable while running single Uvicorn worker on EthioDeploy free tier).
2. **SPA Path Resolution Hardening (`backend/app/main.py:86-88`):**
   - `os.path.join(_dist_dir, full_path)` should explicitly verify `os.path.commonpath([_dist_dir, os.path.abspath(file_path)]) == _dist_dir` as defense-in-depth against path traversal.
3. **Missing `X-Frame-Options` / Frame Protection in Single-Container Mode (`backend/app/main.py:41-47`):**
   - `nginx/gateway.conf` sets `X-Frame-Options` / CSP, but when deployed directly via FastAPI on EthioDeploy (without Nginx gateway), `security_headers` does not set `X-Frame-Options: DENY`.
4. **Verified Strong Areas:**
   - Argon2id password hashing + dummy hash timing protection.
   - JWT `HS256` with `exp`/`sub`/`typ` validation and minimum 32-char secret enforcement.
   - E2EE keys never touch the server; `SafeAudio` and `ParticipantTile` block unencrypted remote media.
   - Waiting room token gating strictly enforced server-side on `POST /api/meetings/{code}/join`.

---

## 7. Technical Debt

1. **Legacy `vyntra` / `vy.*` Artifacts:**
   - E2EE participant attributes use `vy.pub`, `vy.tag`, `vy.epoch`, `vy.w.` (`frontend/src/lib/e2ee.ts:23`). (Keep as-is unless coordinating a breaking protocol version bump.)
   - CSS class `.vy-backdrop` in `frontend/src/index.css:111`.
   - LocalStorage legacy fallbacks (`vyntra:token`, `vyntra:k:`) and `window.__vyntra`.
2. **Lint Warnings:** 13 `oxlint` warnings (`only-export-components`, `exhaustive-deps`, `purity`) to clean up.
3. **Duplicate `backend/Dockerfile` & `frontend/Dockerfile` vs Root `Dockerfile`:**
   - Root `Dockerfile` is used for EthioDeploy single-service deployment; `backend/Dockerfile` and `frontend/Dockerfile` are used by `docker-compose.prod.yml`. Both paths are valid and should be kept in sync.

---

## 8. Deployment Limitations

1. **Local Docker Daemon Unavailable:** Docker Desktop daemon is not running on the local Windows host, so `docker build` could not be executed locally during Phase 0.
2. **Free/Single-Worker Constraint on EthioDeploy:** In-memory `RateLimiter` assumes a single Uvicorn worker process (which matches the default `Dockerfile` / `entrypoint.sh` configuration). Scaling to multiple workers later will require Redis-backed rate limiting.
3. **LiveKit Cloud Dependency:** WebRTC SFU requires `LIVEKIT_URL` (`wss://...`), `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` configured in EthioDeploy environment variables.

---

## 9. Phase 1 — Join, Waiting Room & API Performance Results

### Root Bottlenecks Identified
1. **Redundant DB Round-Trips per Request:**
   - `_load()` checked `MeetingRemoval` even for the meeting host (who can never be removed).
   - `get_meeting()` lazy-loaded `meeting.host` in a separate `SELECT` instead of `joinedload`, and `create_meeting()` / `my_meetings()` touched `m.host` instead of reusing `user.display_name`.
   - `request_to_join()`, `admit_participant()`, and `reject_participant()` called `db.refresh()` after `db.commit()` despite `SessionLocal(expire_on_commit=False)`.
   - `admit_participant()` and `reject_participant()` executed unnecessary `UPDATE` + `commit()` even when already in the target state.
2. **Missing Composite Indexes:** `meetings (host_id, created_at)` and `join_requests (meeting_id, status, created_at)` were missing (`0003_perf_indexes.py` added).
3. **Unbounded LiveKit RPC & RateLimiter Growth:** `livekit_service._run` lacked a timeout (`asyncio.wait_for(..., timeout=10.0)` added); `RateLimiter._hits` never pruned stale keys.
4. **Sequential Frontend Join & Unbounded Polling:** `api.join()` and `km.init()` ran sequentially; 2s/3s polling intervals lacked in-flight guards, `document.hidden` visibility throttling, and `AbortController` timeouts; host Admit/Reject/Admit All buttons lacked duplicate-click guards.

### Measured Before / After SQL Query Counts (SQLite TestClient)

| Endpoint | Before | After | Improvement |
|---|---|---|---|
| `GET /api/meetings/{code}` (host) | 3 queries | 2 queries | -33% |
| `GET /api/meetings/{code}` (guest) | 4 queries | 3 queries | -25% |
| `POST /api/meetings/{code}/requests` (guest) | 6 queries | 5 queries | -17% |
| `GET /api/meetings/{code}/waiting` (host) | 4 queries | 3 queries | -25% |
| `POST /api/meetings/{code}/waiting/{id}/admit` | 6 queries | 4 queries | -33% |
| `POST /api/meetings/{code}/waiting/{id}/admit` (repeat) | 6 queries | 3 queries (0 writes) | -50% |
| `POST /api/meetings/{code}/join` (host) | 3 queries | 2 queries | -33% |

### Phase 1 Verification Results
- **Backend Pytest:** **43 passed, 0 failed** in `8.18s` (added `test_duplicate_admit_is_idempotent`).
- **Frontend Build:** `tsc -b && vite build` passed in `707ms` (0 errors).
- **Frontend Lint:** `oxlint` passed with 0 errors (and 0 warnings in `MeetingPage.tsx` and `MeetingRoom.tsx`).

---

## 10. Phase 2 — LiveKit, WebRTC & Media Performance Audit

### Code-Related Findings & Fixes
1. **Token & Permissions (`backend/app/livekit_service.py`):** Verified room-scoped short-lived JWTs (`600s` default) with `room_join`, `can_publish`, `can_subscribe`, `can_publish_data`, `can_update_own_metadata`, and no `room_admin`/`room_record`.
2. **E2EE Attribute Parsing Hardening (`frontend/src/lib/e2ee.ts:288-297`):** Added `try/catch` around `JSON.parse(existing)` in `sync()` so a malformed attribute cannot abort key wrapping for remaining peers.
3. **Media Diagnostics & Quality Monitoring (`frontend/src/meeting/Diagnostics.tsx`, `MeetingRoom.tsx`):** Added `RoomEvent.ConnectionQualityChanged` monitoring and an on-demand **Connection & Media Diagnostics** dialog polling `RTCPeerConnection.getStats()` only while open (reports RTT, packet loss %, ICE connection path Direct/STUN/TURN Relay, media bitrate, E2EE epoch/verified peers, and local track states without exposing IPs or ICE credentials).
4. **Adaptive Subscriptions Verified:** `adaptiveStream: { pixelDensity: 'screen' }`, `dynacast: true`, and `VideoPresets.h360`/`h720` simulcast layers are active in `MeetingPage.tsx`.

### Hosting, Region & Network Limitations (External to Code)
- **LiveKit Cloud Region:** Baseline RTT depends on the geographic distance between participants and the configured LiveKit Cloud project region (`LIVEKIT_URL`).
- **TURN Relay Fallback:** Corporate firewalls or symmetric NATs force WebRTC through TURN relay (`icePath: 'TURN Relay'`), increasing RTT and jitter independently of NearByt code.
- **Live SFU E2E Suite:** Live multi-participant WebRTC media/E2EE verification requires a running LiveKit SFU (`tests/e2e/e2ee.spec.ts`) and was not run offline.

---

## 11. Phase 3 — Google Meet-Style Dynamic Video Grid

### Improvements Implemented (`frontend/src/meeting/Tiles.tsx`)
1. **Participant Pinning & Spotlight Stage:** Added `pinKey` state and Pin/Unpin controls on every `ParticipantTile` (`Pin` / `PinOff` button, keyboard-accessible). Pinning any participant or screen share transitions `Stage` into the responsive stage + strip layout without reconnecting LiveKit; unpinning or participant disconnect automatically restores the grid.
2. **Active Speaker Indicator:** Added a pulsing speaking indicator dot in the tile nameplate alongside the existing primary ring (`speaking && !isScreen`), scoped per-tile via `useIsSpeaking(p)` so only the speaking tile re-renders.
3. **Adaptive Grid Math Verified Across Viewports:**
   - **Laptop (`1366x768`, canvas `1334x628`):** `n=1` (`1116x628`, 84% fill), `n=2` (`2 cols`, `661x495`, 78% fill), `n=3` (`2 cols`, `547x308`), `n=4` (`2x2`, `547x308`, 80% fill), `n=6` (`3x2`, `436x308`, 96% fill), `n=12` (`4x3`, `324x201`, 93% fill).
   - **Laptop + Chat Open (`1002x628`):** Cleanly reflows (`n=4` -> `495x308`, 97% fill; `n=6` -> `326x244`, 76% fill) without overlap or clipping.
   - **Mobile (`390x844`, canvas `366x704`):** `n=1..4` (`1 col`), `n=5..12` (`2 cols`, `minTileW=177 >= 140`).
   - **Overflow (>20 participants):** Tiles cap at `minTileWidth` (`180px` desktop / `140px` mobile) and scroll vertically inside `<main>` without covering the bottom control bar.

---

## 12. Phase 4 — Video Zoom & Camera Framing

### Root Cause Found
- Both Lobby local preview (`MeetingPage.tsx`) and in-call `ParticipantTile` (`Tiles.tsx`) unconditionally applied `object-cover` to camera feeds. When a portrait camera (`720x1280`, `9:16`) rendered inside a landscape `16:9` tile (or a `16:9` camera inside a `1:1` mobile tile), `object-cover` zoomed in up to `3.16x`, cropping heads and chins.

### Fix Implemented (`frontend/src/lib/useVideoFit.ts`, `Tiles.tsx`, `MeetingPage.tsx`)
1. Added `shouldContainVideo(srcW, srcH, boxW, boxH)` & `useVideoFit()` hook measuring `<video>` `videoWidth`/`videoHeight` (`onLoadedMetadata`, `onResize`) against the tile's `ResizeObserver` box dimensions.
2. When aspect-ratio mismatch exceeds `1.35x` (or for screen shares / pinned featured tiles), the video switches automatically to `object-contain` (zero zoom, zero stretching, full portrait/landscape frame preserved).
3. When orientation/aspect matches (`<= 1.35x`), `object-cover object-[center_20%]` fills the tile cleanly while biasing upward to preserve head room.

---

## 13. Phase 5 — Pin Participant

### Enhancements Implemented (`frontend/src/meeting/Tiles.tsx`)
1. **Touch-Friendly Pin/Unpin Controls & Pinned Badge:** Pin button is subtly visible on mobile/touch viewports (`opacity-80 md:opacity-0 md:group-hover:opacity-100`) and always visible when pinned or focused (`aria-pressed`). Pinned tiles show a subtle `Pinned` pill badge in the top-left corner.
2. **Disconnect & Unpublish Cleanup:** `Stage` subscribes to `RoomEvent.ParticipantDisconnected` and `RoomEvent.TrackUnpublished` so `pinKey` is cleared immediately when a pinned participant leaves or stops screen sharing (preventing stale re-pinning if they rejoin).
3. **Local-Only Priority:** Pinning is stored in local `Stage` state (`pinKey`), does not touch server permissions or reconnect LiveKit, and takes priority over screen-share auto-selection if the user explicitly pins another tile.

---

## 14. Phase 6 — Active Speaker Detection

### Signal & Implementation Verified (`frontend/src/meeting/Tiles.tsx`)
1. **Verified LiveKit Signals:** Tile highlighting uses `useIsSpeaking(p)` (`ParticipantEvent.IsSpeakingChanged`) and `Stage` priority uses `RoomEvent.ActiveSpeakersChanged` (driven by the LiveKit SFU; no fake detection).
2. **Hysteresis & Anti-Jump Guard (`useActiveSpeakerId`, `orderWithActiveSpeaker`):**
   - `SPEAKER_HOLD_MS = 1500` debounces rapid speaker switching and skips redundant state updates when the top speaker is unchanged.
   - `orderWithActiveSpeaker` never reorders tiles when `items.length <= visibleThreshold` (e.g. `<= 4` participants in grid or `<= 3` in strip) or when the speaker is already in the top visible slots; it promotes off-fold speakers in large calls (`> 4`) or screen-share strips.
   - Manual pinning (`pinKey`) strictly overrides active speaker priority.

---

## 15. Phase 7 — Screen Sharing Experience

### Enhancements Implemented (`MeetingRoom.tsx`, `Tiles.tsx`)
1. **Priority Stage & Uncropped Framing:** Screen shares automatically take the primary featured stage (`useVideoFit(true)` forces `object-contain` to preserve source aspect ratio with zero cropping), while participants move to a responsive side/bottom strip (`lg:w-52 xl:w-64`, `aspect-video` tiles) with active speaker promotion when `>3` strip items exist.
2. **Graceful Permission & Cancel Handling (`MeetingRoom.tsx:177-197`):** Added `toggleScreenShare()` checking `getDisplayMedia` support, suppressing noisy error toasts on picker cancel (`AbortError` / user-cancelled `NotAllowedError`), and surfacing clear OS-level permission errors when blocked by system settings.
3. **Clean Restore on Stop/Disconnect:** `TrackUnpublished` and `ParticipantDisconnected` clear screen-share pins automatically without reconnecting LiveKit or restarting unrelated camera/mic tracks.

---

## 16. Phase 8 — Mini Meeting & Picture-in-Picture

### Architecture & Implementation (`MeetingRoom.tsx`, `Tiles.tsx`)
1. **Native Browser Picture-in-Picture (`togglePip`, `selectPipVideo`):**
   - Uses `document.pictureInPictureEnabled` and `video.requestPictureInPicture()` directly inside the user click handler (respecting browser user-activation requirements).
   - Video selection priority: Pinned participant $\to$ Screen share $\to$ Active speaker $\to$ Any playable `<video>` (`readyState >= 1 && videoWidth > 0`).
   - Listens to `enterpictureinpicture` / `leavepictureinpicture` events on `document` (capture phase) to keep UI state synced.
2. **In-Page Compact Mini Mode (`miniMode`):**
   - Explicitly distinct from OS-level floating PiP (renders as an in-page floating card `fixed right-4 bottom-4 z-40` with title, E2EE lock, participant count, primary video, mic/cam toggles, **Restore**, and **Leave**).
   - Automatically used as a graceful fallback when native PiP is unsupported, blocked, or no active video track exists (e.g. all cameras off).
3. **Zero-Reconnect State Preservation:**
   - One `<Stage mini={miniMode} />`, `<SafeAudio />`, and `useChat()` instance stay mounted in `RoomInner` across mode switches, preserving LiveKit connection, media tracks, chat history, pin state, active speaker, and E2EE.

### Browser-Specific Limitations
- **Firefox / iOS Safari:** Do not support `HTMLVideoElement.requestPictureInPicture()` (`pipSupported === false`); clicking the control automatically toggles the in-page compact view instead.
- **No Active Video (`videoWidth === 0`):** Native Video PiP cannot open on an audio-only/avatar-only tile; falls back cleanly to in-page compact view.
- **In-Page Mini View:** Cannot float outside the browser tab/window over other OS applications (only native Video PiP floats OS-wide).

---

## 17. Phase 9 — Meeting Interactions

### Features Implemented (`Interactions.tsx`, `Panels.tsx`, `Tiles.tsx`, `MeetingRoom.tsx`)
1. **Raise Hand (E2EE via `nearbyt-interact` text stream):**
   - `Hand` toggle button in the control bar; visible `Hand` badge on the participant's video tile and in the People panel.
   - Host receives a toast notification when a participant raises their hand and can lower any hand from the oldest-first **Raised hands** queue in `ParticipantsPanel`.
   - Automatic cleanup on `ParticipantDisconnected` and re-announcement on `ParticipantConnected` for latecomers.
2. **Temporary Reactions (`👍`, `👏`, `😂`, `❤️`, `🎉`):**
   - `SmilePlus` reaction picker in the control bar, rate-limited (`350ms` cooldown), E2EE-synced over `nearbyt-interact`, rendered in a non-blocking `ReactionOverlay` (capped at 8 items, auto-removed after `2.8s`).
3. **Chat Improvements (`Panels.tsx`):**
   - Safe `https?://` linkification (`target="_blank" rel="noopener noreferrer"`) and hover/focus **Copy message** button with visual `Check` feedback, preserving the existing E2EE `nearbyt-chat` architecture.

---

## 18. Phase 10 — Host Controls & Meeting Security

### Audit & Improvements Implemented
1. **Backend-Enforced Host Controls:** All host actions (`waiting`, `admit`, `reject`, `admit-all`, `reject-all`, `remove`, `mute`, `mute-all`, `lock`, `rotate-key`, `end`) strictly validate `meeting.host_id == user.id` via `_load_as_host()` (returning `403 Forbidden` for non-hosts).
2. **Lock Meeting (`models.py`, `0004_meeting_lock.py`, `POST /api/meetings/{code}/lock`):**
   - Host can lock/unlock the meeting from `ParticipantsPanel`. While locked, new join requests (`POST /requests`) are rejected with `403 Forbidden`.
3. **Mute All (`livekit_service.mute_all_microphones`, `POST /api/meetings/{code}/mute-all`):**
   - Host can mute all non-host microphones via LiveKit RoomService RPC from `ParticipantsPanel`.
4. **Raise-Hand Lowering Authorization (`Interactions.tsx`):**
   - Remote `lower-hand` E2EE interaction events are ignored unless `identity === hostIdentity`, preventing non-hosts from lowering another participant's hand.
5. **Host Transfer:** Intentionally omitted because `MeetingKeyManager.isHost` and `JoinOut.host_identity` are bound to `meeting.host_id` at join time.

---

## 19. Phase 11 — Audio & Video Settings

### Features Implemented (`mediaPrefs.ts`, `MediaSettings.tsx`, `MeetingPage.tsx`, `MeetingRoom.tsx`, `Diagnostics.tsx`)
1. **Device Selectors & Permissions:** Microphone (`audioinput`), Camera (`videoinput`), and Speaker (`audiooutput`, gated on `HTMLMediaElement.prototype.setSinkId` support) selectors with `devicechange` listener and permission error handling.
2. **Real Audio Level Meter:** WebAudio `AudioContext` + `AnalyserNode` (`getByteTimeDomainData`) live input meter in `MediaSettingsDialog` (only active while the dialog is open, with full track/context cleanup on close).
3. **Audio Processing & Low-Bandwidth Mode:** Configurable `noiseSuppression`, `echoCancellation`, `autoGainControl`, and `lowBandwidth` (360p capture/publish preset) persisted in `localStorage` (`nearbyt:media-prefs`), applied at `Room` creation and live via `room.switchActiveDevice()` / `MediaStreamTrack.applyConstraints()`.
4. **Lobby Camera-Off Avatar:** Displays the participant's deterministic initials avatar when camera is off.
5. **Connection Quality Indicator (`Diagnostics.tsx`):** Maps real LiveKit `ConnectionQuality` and `ConnectionState` to `Excellent`, `Good`, `Unstable`, and `Poor`.

---

## 20. Phase 12 — Pre-Join & Meeting Experience

### Improvements Implemented (`MeetingPage.tsx`, `MeetingRoom.tsx`)
1. **Pre-Join Lobby (`MeetingPage.tsx`):** Added inline **Display name** editor (saved via `api.updateMe()` on join), live mic/cam readiness summary (`Mic muted · Camera off`), and a **Back to dashboard** exit button when `ended && !ended.canRejoin`.
2. **In-Meeting Header & Controls (`MeetingRoom.tsx`):** Added live **MeetingDuration** timer (`MM:SS` / `H:MM:SS` from `meeting.created_at`), live **participant count** (`useParticipants().length`), **Locked** badge, **Full screen** toggle (`requestFullscreen` / `exitFullscreen` gated on `document.fullscreenEnabled`), and quick **Settings**.
3. **Host Leave Confirmation (`MeetingRoom.tsx`):** When the host clicks Leave while other participants remain in the call, prompts to either **Leave meeting** or **End for all**.

---

## 21. Phase 13 — UI/UX Polish

### Improvements Implemented (`MeetingRoom.tsx`, `Panels.tsx`)
1. **Mobile-Safe Toolbar & Header:** Control bar wraps cleanly (`flex-wrap`, `size-11 sm:size-12`) so all controls fit at `375px` mobile widths without horizontal overflow; `e2ee-badge` collapses its text label on `<sm` screens while preserving `aria-label` and `data-state`.
2. **Keyboard Shortcuts & Tooltips:** Added global in-call shortcuts (`M` mic, `V` camera, `H` hand, `C` chat, `P` people, `Escape` close side panel) ignored inside form inputs, with shortcut hints in tooltips and a tooltip on the Reactions button.
3. **Empty State Polish:** Updated `ChatPanel` empty state with `Lock` icon and clear E2EE note while preserving NearByt's dark OKLCH ink + mint palette.

---

## 22. Phase 14 — Production Reliability

### Hardening & Reliability Fixes Implemented
1. **Static Asset Caching & Security Headers (`backend/app/main.py`):**
   - Changed `/assets/*` responses from `Cache-Control: no-store` to `Cache-Control: public, max-age=31536000, immutable` while keeping `no-store` on HTML and `/api/*`.
   - Added `X-Frame-Options: DENY` and explicit `os.path.commonpath` path-traversal guard on `serve_spa`.
   - Added `engine.dispose()` in FastAPI `lifespan` shutdown to close MySQL pooled connections cleanly on container `SIGTERM`.
2. **Safe Idempotent Retries (`frontend/src/lib/api.ts`):**
   - Added a single `400ms` retry for idempotent `GET` requests on transient network failures or `502`/`503`/`504` gateway responses (never retrying `POST`/`PATCH`/`DELETE` mutations).
3. **Bundle Splitting (`frontend/vite.config.ts`):**
   - Split `livekit` (`livekit-client`, `@livekit/*`) and `ui-vendor` (`framer-motion`, `lucide-react`) into dedicated cacheable chunks.

---

## 23. Phase 15 — Regression Testing Matrix

| Test Category | Scope & Coverage | Status | Notes |
|---|---|---|---|
| **Unit Tests (Backend)** | `test_config.py`, `RateLimiter`, Argon2id/JWT (`test_auth.py`), meeting code CSPRNG | **45/45 Passed** (`8.25s`) | Executed via `pytest -v`. |
| **API Integration Tests (Backend + SQLite DB)** | Auth, meeting lifecycle, waiting room (`JoinRequest`), admission, lock/unlock, mute-all, removal, retention, headers (`test_health.py`, `test_meetings.py`, `test_waiting_room.py`) | **Included in 45/45 Passed** | Uses FastAPI `TestClient` + real SQLite DB; LiveKit RoomService RPCs mocked via `lk_calls`. **Does not prove live LiveKit SFU connectivity.** |
| **Unit Tests (Frontend Logic)** | `computeGrid` (`n=1,2,3,4,6,12,24` across 4 viewports), `shouldContainVideo` (portrait/landscape framing), `orderWithActiveSpeaker` (no-jump & priority) | **Passed** (`node -e` assertions) | Pure deterministic JS/TS math verification. |
| **Frontend Build & Static Analysis** | TypeScript (`tsc -b`), Vite production bundle, `oxlint` (34 files, 116 rules) | **Passed** (`723ms` build, 0 errors) | 13 non-blocking `oxlint` warnings (`only-export-components`, `purity`). |
| **Browser Tests (Playwright)** | `tests/e2e/app.spec.ts`, `layout.spec.ts` | **Not Executed Offline** | Requires running backend + frontend + LiveKit SFU. |
| **Real LiveKit & Multi-Device Tests** | `tests/e2e/e2ee.spec.ts`, live WebRTC media, TURN relay, native PiP, multi-browser audio/video/screen share | **Not Executed Offline** | Requires live LiveKit Cloud / SFU credentials & multiple browser/device sessions. |
