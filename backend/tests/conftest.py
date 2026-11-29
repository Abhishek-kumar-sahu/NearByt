import os
import tempfile

# Test-only settings; set before the app (and its engine) is imported.
_db = os.path.join(tempfile.mkdtemp(), "test.db")
os.environ.update(
    DATABASE_URL=os.environ.get("TEST_DATABASE_URL", f"sqlite:///{_db}"),
    JWT_SECRET="test-jwt-secret-" + "x" * 32,
    LIVEKIT_API_KEY="testkey",
    LIVEKIT_API_SECRET="test-livekit-secret-" + "y" * 32,
    LIVEKIT_URL="ws://livekit.test:7880",
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import event  # noqa: E402

from app import livekit_service  # noqa: E402
from app.db import Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.routers import meetings  # noqa: E402
from app.security import login_limiter  # noqa: E402

if engine.dialect.name == "sqlite":
    event.listen(engine, "connect", lambda conn, _: conn.execute("PRAGMA foreign_keys=ON"))


@pytest.fixture(autouse=True)
def fresh_db():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    login_limiter._hits.clear()
    meetings.lookup_limiter._hits.clear()
    yield


@pytest.fixture
def lk_calls(monkeypatch):
    """Record LiveKit RoomService calls instead of hitting a server."""
    calls = []
    monkeypatch.setattr(livekit_service, "remove_participant", lambda *a: calls.append(("remove", *a)))
    monkeypatch.setattr(livekit_service, "mute_track", lambda *a: calls.append(("mute", *a)))
    monkeypatch.setattr(livekit_service, "mute_all_microphones", lambda *a: (calls.append(("mute_all", *a)), 2)[1])
    monkeypatch.setattr(livekit_service, "delete_room", lambda *a: calls.append(("delete", *a)))
    return calls


@pytest.fixture
def client():
    with TestClient(app) as c:
        yield c


def make_user(client, email="host@example.com", name="Host", password="correct horse battery"):
    r = client.post("/api/auth/register", json={"email": email, "display_name": name, "password": password})
    assert r.status_code == 201, r.text
    body = r.json()
    return {"Authorization": f"Bearer {body['access_token']}"}, body["user"]
