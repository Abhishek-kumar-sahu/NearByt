import logging
import os
import time
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import engine, get_db
from app.retention import purge_expired_meetings
from app.routers import auth, meetings

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("nearbyt.app")


@asynccontextmanager
async def lifespan(_: FastAPI):
    try:
        purge_expired_meetings()
    except Exception as exc:
        log.warning("Retention purge skipped during startup: %s", exc)
    yield
    engine.dispose()


app = FastAPI(title="NearByt API", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origins,
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Authorization", "Content-Type"],
)
app.include_router(auth.router)
app.include_router(meetings.router)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    t0 = time.perf_counter()
    response = await call_next(request)
    elapsed_ms = (time.perf_counter() - t0) * 1000
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    # Content-hashed Vite assets under /assets/ are immutable; keep HTML and API responses uncached.
    if request.url.path.startswith("/assets/"):
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    else:
        response.headers["Cache-Control"] = "no-store"
    if request.url.path.startswith("/api/") and request.url.path != "/api/health":
        log.info("api %s %s status=%d duration_ms=%.2f", request.method, request.url.path, response.status_code, elapsed_ms)
    return response


@app.get("/health", tags=["health"])
def health_check(db: Session = Depends(get_db)):
    """Production health check verifying application and database readiness."""
    try:
        db.execute(text("SELECT 1"))
        return {"status": "ok", "database": "connected"}
    except Exception as exc:
        log.warning("Health check DB probe failed: %s", type(exc).__name__)
        return JSONResponse(
            status_code=503,
            content={"status": "degraded", "database": "unavailable"},
        )


@app.get("/api/health", tags=["health"])
def api_health():
    """Liveness probe endpoint."""
    return {"status": "ok"}


# Serve compiled frontend SPA if frontend/dist exists (single-service deployment)
_candidate_dirs = [
    os.environ.get("FRONTEND_DIST"),
    os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "frontend", "dist")),
    "/app/frontend/dist",
    os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "frontend", "dist")),
]
_dist_dir = next((d for d in _candidate_dirs if d and os.path.isdir(d)), None)

if _dist_dir:
    _assets_dir = os.path.join(_dist_dir, "assets")
    if os.path.isdir(_assets_dir):
        app.mount("/assets", StaticFiles(directory=_assets_dir), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_spa(full_path: str):
        file_path = os.path.abspath(os.path.join(_dist_dir, full_path))
        if (
            full_path
            and os.path.commonpath([_dist_dir, file_path]) == _dist_dir
            and os.path.isfile(file_path)
        ):
            return FileResponse(file_path)
        index_file = os.path.join(_dist_dir, "index.html")
        if os.path.isfile(index_file):
            return FileResponse(index_file)
        if not full_path:
            return JSONResponse(status_code=200, content={"status": "ok", "service": "nearbyt"})
        return JSONResponse(status_code=404, content={"detail": "Not found"})
else:
    @app.get("/", include_in_schema=False)
    async def root_fallback():
        return JSONResponse(status_code=200, content={"status": "ok", "service": "nearbyt"})

