import re
import time
from datetime import timedelta

import jwt
import pytest

from app.db import SessionLocal
from app.models import Meeting, utcnow
from app.retention import purge_expired_meetings
from app.routers.meetings import new_meeting_code
from conftest import make_user

LK_SECRET = "test-livekit-secret-" + "y" * 32


@pytest.fixture
def room(client):
    host_h, host = make_user(client, "host@example.com", "Host")
    guest_h, guest = make_user(client, "guest@example.com", "Guest")
    code = client.post("/api/meetings", headers=host_h, json={"title": "Weekly sync"}).json()["code"]
    return {"code": code, "host_h": host_h, "host": host, "guest_h": guest_h, "guest": guest}


def test_meeting_codes_are_random_and_well_formed():
    codes = {new_meeting_code() for _ in range(2000)}
    assert len(codes) == 2000
    assert all(re.fullmatch(r"[a-z]{3}-[a-z]{4}-[a-z]{3}", c) for c in codes)


def test_create_list_and_get(client, room):
    mine = client.get("/api/meetings", headers=room["host_h"]).json()
    assert [m["code"] for m in mine] == [room["code"]] and mine[0]["is_host"]
    assert client.get("/api/meetings", headers=room["guest_h"]).json() == []  # history is per-host
    info = client.get(f"/api/meetings/{room['code']}", headers=room["guest_h"]).json()
    assert info["title"] == "Weekly sync" and not info["is_host"] and info["host_name"] == "Host"


def test_unauthenticated_and_unknown_room_access(client, room):
    assert client.post(f"/api/meetings/{room['code']}/join").status_code == 401
    assert client.get(f"/api/meetings/{room['code']}").status_code == 401
    assert client.post("/api/meetings/aaa-bbbb-ccc/join", headers=room["guest_h"]).status_code == 404


def test_join_token_is_short_lived_and_room_scoped(client, room):
    # Non-host cannot join without admission
    assert client.post(f"/api/meetings/{room['code']}/join", headers=room["guest_h"]).status_code == 403

    # Guest requests to join and host admits them
    req = client.post(f"/api/meetings/{room['code']}/requests", headers=room["guest_h"]).json()
    client.post(f"/api/meetings/{room['code']}/waiting/{req['id']}/admit", headers=room["host_h"])

    r = client.post(f"/api/meetings/{room['code']}/join", headers=room["guest_h"]).json()
    assert r["livekit_url"] == "ws://livekit.test:7880" and not r["is_host"]
    assert r["host_identity"] == str(room["host"]["id"]) and r["key_epoch"] == 0
    claims = jwt.decode(r["token"], LK_SECRET, algorithms=["HS256"])
    assert claims["iss"] == "testkey"
    assert claims["sub"] == r["identity"] == str(room["guest"]["id"])
    assert claims["name"] == "Guest"
    assert 0 < claims["exp"] - time.time() <= 600
    video = claims["video"]
    assert video["room"] == room["code"] and video["roomJoin"] is True
    for privileged in ("roomAdmin", "roomCreate", "roomList", "roomRecord", "ingressAdmin"):
        assert not video.get(privileged), privileged
    # E2EE key material is never part of the token
    assert not set(claims) & {"key", "e2ee", "secret"}


def test_host_token_has_no_admin_grants_either(client, room):
    token = client.post(f"/api/meetings/{room['code']}/join", headers=room["host_h"]).json()["token"]
    video = jwt.decode(token, LK_SECRET, algorithms=["HS256"])["video"]
    assert not video.get("roomAdmin")


@pytest.mark.parametrize(
    "path,body",
    [("participants/{host}/remove", None), ("participants/{host}/mute", {"track_sid": "TR_abc"}), ("rotate-key", None), ("end", None)],
)
def test_host_only_actions_reject_guests(client, room, lk_calls, path, body):
    url = f"/api/meetings/{room['code']}/" + path.format(host=room["host"]["id"])
    assert client.post(url, headers=room["guest_h"], json=body).status_code == 403
    assert lk_calls == []


def test_remove_participant_bans_kicks_and_rotates_epoch(client, room, lk_calls):
    gid = room["guest"]["id"]
    req = client.post(f"/api/meetings/{room['code']}/requests", headers=room["guest_h"]).json()
    client.post(f"/api/meetings/{room['code']}/waiting/{req['id']}/admit", headers=room["host_h"])
    client.post(f"/api/meetings/{room['code']}/join", headers=room["guest_h"])
    r = client.post(f"/api/meetings/{room['code']}/participants/{gid}/remove", headers=room["host_h"])
    assert r.status_code == 200 and r.json() == {"key_epoch": 1}
    assert lk_calls == [("remove", room["code"], str(gid))]
    # Removed user can't rejoin or even read meeting info
    assert client.post(f"/api/meetings/{room['code']}/join", headers=room["guest_h"]).status_code == 403
    assert client.get(f"/api/meetings/{room['code']}", headers=room["guest_h"]).status_code == 403
    # New joiners learn the new epoch (after being admitted)
    other_h, _ = make_user(client, "other@example.com", "Other")
    other_req = client.post(f"/api/meetings/{room['code']}/requests", headers=other_h).json()
    client.post(f"/api/meetings/{room['code']}/waiting/{other_req['id']}/admit", headers=room["host_h"])
    assert client.post(f"/api/meetings/{room['code']}/join", headers=other_h).json()["key_epoch"] == 1


def test_host_cannot_remove_self_or_unknown(client, room, lk_calls):
    base = f"/api/meetings/{room['code']}/participants"
    assert client.post(f"{base}/{room['host']['id']}/remove", headers=room["host_h"]).status_code == 400
    assert client.post(f"{base}/99999/remove", headers=room["host_h"]).status_code == 404
    assert client.post(f"{base}/not-a-number/remove", headers=room["host_h"]).status_code == 404
    assert lk_calls == []


def test_host_mute_validates_track_sid(client, room, lk_calls):
    url = f"/api/meetings/{room['code']}/participants/{room['guest']['id']}/mute"
    assert client.post(url, headers=room["host_h"], json={"track_sid": "../evil"}).status_code == 422
    assert client.post(url, headers=room["host_h"], json={"track_sid": "TR_abc"}).status_code == 204
    assert lk_calls == [("mute", room["code"], str(room["guest"]["id"]), "TR_abc")]


def test_rotate_key_increments_epoch(client, room):
    url = f"/api/meetings/{room['code']}/rotate-key"
    assert [client.post(url, headers=room["host_h"]).json()["key_epoch"] for _ in range(2)] == [1, 2]


def test_end_meeting_blocks_further_joins(client, room, lk_calls):
    assert client.post(f"/api/meetings/{room['code']}/end", headers=room["host_h"]).status_code == 204
    assert lk_calls == [("delete", room["code"])]
    assert client.post(f"/api/meetings/{room['code']}/join", headers=room["guest_h"]).status_code == 410
    assert client.post(f"/api/meetings/{room['code']}/end", headers=room["host_h"]).status_code == 410


def test_retention_purges_old_meetings(client, room):
    with SessionLocal() as db:
        db.query(Meeting).update({Meeting.created_at: utcnow() - timedelta(days=31)})
        db.commit()
    assert purge_expired_meetings() == 1
    assert client.get(f"/api/meetings/{room['code']}", headers=room["host_h"]).status_code == 404


def test_meeting_lookup_rate_limited(client, room):
    codes = [client.get("/api/meetings/zzz-zzzz-zzz", headers=room["guest_h"]).status_code for _ in range(61)]
    assert codes[-1] == 429 and set(codes[:60]) == {404}
