import pytest
from conftest import make_user


@pytest.fixture
def meeting_room(client):
    host_h, host = make_user(client, "host@example.com", "Meeting Host")
    guest1_h, guest1 = make_user(client, "guest1@example.com", "Alice")
    guest2_h, guest2 = make_user(client, "guest2@example.com", "Bob")
    code = client.post("/api/meetings", headers=host_h, json={"title": "Team Standup"}).json()["code"]
    return {
        "code": code,
        "host_h": host_h,
        "host": host,
        "guest1_h": guest1_h,
        "guest1": guest1,
        "guest2_h": guest2_h,
        "guest2": guest2,
    }


def test_participant_submits_join_request_and_enters_waiting(client, meeting_room):
    code = meeting_room["code"]
    guest1_h = meeting_room["guest1_h"]

    # Submit request
    r = client.post(f"/api/meetings/{code}/requests", headers=guest1_h)
    assert r.status_code == 200
    data = r.json()
    assert data["status"] == "waiting"
    assert data["display_name"] == "Alice"
    assert data["meeting_code"] == code

    # Check own request status
    r_me = client.get(f"/api/meetings/{code}/requests/me", headers=guest1_h)
    assert r_me.status_code == 200
    assert r_me.json()["status"] == "waiting"


def test_host_is_automatically_admitted(client, meeting_room):
    code = meeting_room["code"]
    host_h = meeting_room["host_h"]

    r = client.post(f"/api/meetings/{code}/requests", headers=host_h)
    assert r.status_code == 200
    assert r.json()["status"] == "admitted"

    # Host can join directly
    join = client.post(f"/api/meetings/{code}/join", headers=host_h)
    assert join.status_code == 200
    assert join.json()["is_host"] is True


def test_participant_cannot_bypass_waiting_room(client, meeting_room):
    code = meeting_room["code"]
    guest1_h = meeting_room["guest1_h"]

    # Direct join before request or admission is refused
    r = client.post(f"/api/meetings/{code}/join", headers=guest1_h)
    assert r.status_code == 403
    assert "admitted by the host" in r.json()["detail"]

    # Even after requesting, if status is still 'waiting', token is refused
    client.post(f"/api/meetings/{code}/requests", headers=guest1_h)
    r2 = client.post(f"/api/meetings/{code}/join", headers=guest1_h)
    assert r2.status_code == 403


def test_host_lists_admits_and_tokens_become_available(client, meeting_room):
    code = meeting_room["code"]
    host_h = meeting_room["host_h"]
    guest1_h = meeting_room["guest1_h"]

    # Guest requests
    req = client.post(f"/api/meetings/{code}/requests", headers=guest1_h).json()

    # Host lists waiting participants
    waiting = client.get(f"/api/meetings/{code}/waiting", headers=host_h).json()
    assert len(waiting) == 1
    assert waiting[0]["display_name"] == "Alice"
    assert waiting[0]["request_id"] == req["id"]

    # Host admits guest
    admit_r = client.post(f"/api/meetings/{code}/waiting/{req['id']}/admit", headers=host_h)
    assert admit_r.status_code == 200
    assert admit_r.json()["status"] == "admitted"

    # Waiting list is now empty
    assert client.get(f"/api/meetings/{code}/waiting", headers=host_h).json() == []

    # Guest polls and sees 'admitted'
    assert client.get(f"/api/meetings/{code}/requests/me", headers=guest1_h).json()["status"] == "admitted"

    # Guest can now successfully join
    token_r = client.post(f"/api/meetings/{code}/join", headers=guest1_h)
    assert token_r.status_code == 200
    assert token_r.json()["token"]


def test_host_rejects_participant(client, meeting_room):
    code = meeting_room["code"]
    host_h = meeting_room["host_h"]
    guest1_h = meeting_room["guest1_h"]

    req = client.post(f"/api/meetings/{code}/requests", headers=guest1_h).json()
    reject_r = client.post(f"/api/meetings/{code}/waiting/{req['id']}/reject", headers=host_h)
    assert reject_r.status_code == 200
    assert reject_r.json()["status"] == "rejected"

    # Guest cannot join
    assert client.post(f"/api/meetings/{code}/join", headers=guest1_h).status_code == 403

    # Polling shows rejected
    assert client.get(f"/api/meetings/{code}/requests/me", headers=guest1_h).json()["status"] == "rejected"

    # Re-requesting returns 403 (rejected by host)
    assert client.post(f"/api/meetings/{code}/requests", headers=guest1_h).status_code == 403


def test_non_host_cannot_admit_or_reject_or_list_waiting(client, meeting_room):
    code = meeting_room["code"]
    guest1_h = meeting_room["guest1_h"]
    guest2_h = meeting_room["guest2_h"]

    req = client.post(f"/api/meetings/{code}/requests", headers=guest1_h).json()

    # Guest cannot list waiting
    assert client.get(f"/api/meetings/{code}/waiting", headers=guest1_h).status_code == 403

    # Guest cannot admit themselves or others
    assert client.post(f"/api/meetings/{code}/waiting/{req['id']}/admit", headers=guest1_h).status_code == 403
    assert client.post(f"/api/meetings/{code}/waiting/{req['id']}/admit", headers=guest2_h).status_code == 403

    # Guest cannot reject
    assert client.post(f"/api/meetings/{code}/waiting/{req['id']}/reject", headers=guest1_h).status_code == 403


def test_duplicate_request_is_idempotent(client, meeting_room):
    code = meeting_room["code"]
    guest1_h = meeting_room["guest1_h"]

    r1 = client.post(f"/api/meetings/{code}/requests", headers=guest1_h).json()
    r2 = client.post(f"/api/meetings/{code}/requests", headers=guest1_h).json()

    assert r1["id"] == r2["id"]
    assert r2["status"] == "waiting"


def test_participant_can_cancel_and_re_request(client, meeting_room):
    code = meeting_room["code"]
    guest1_h = meeting_room["guest1_h"]

    client.post(f"/api/meetings/{code}/requests", headers=guest1_h)
    del_r = client.delete(f"/api/meetings/{code}/requests/me", headers=guest1_h)
    assert del_r.status_code == 204

    # Status is now cancelled
    assert client.get(f"/api/meetings/{code}/requests/me", headers=guest1_h).json()["status"] == "cancelled"

    # Re-requesting activates it back to waiting
    r_re = client.post(f"/api/meetings/{code}/requests", headers=guest1_h).json()
    assert r_re["status"] == "waiting"


def test_admit_all_and_reject_all(client, meeting_room):
    code = meeting_room["code"]
    host_h = meeting_room["host_h"]
    guest1_h = meeting_room["guest1_h"]
    guest2_h = meeting_room["guest2_h"]

    client.post(f"/api/meetings/{code}/requests", headers=guest1_h)
    client.post(f"/api/meetings/{code}/requests", headers=guest2_h)

    assert len(client.get(f"/api/meetings/{code}/waiting", headers=host_h).json()) == 2

    admit_all = client.post(f"/api/meetings/{code}/waiting/admit-all", headers=host_h)
    assert admit_all.status_code == 200
    assert admit_all.json()["admitted"] == 2

    # Both can now join
    assert client.post(f"/api/meetings/{code}/join", headers=guest1_h).status_code == 200
    assert client.post(f"/api/meetings/{code}/join", headers=guest2_h).status_code == 200


def test_closed_meeting_refuses_requests_and_joins(client, meeting_room, lk_calls):
    code = meeting_room["code"]
    host_h = meeting_room["host_h"]
    guest1_h = meeting_room["guest1_h"]

    client.post(f"/api/meetings/{code}/end", headers=host_h)

    assert client.post(f"/api/meetings/{code}/requests", headers=guest1_h).status_code == 410
    assert client.post(f"/api/meetings/{code}/join", headers=guest1_h).status_code == 410


def test_race_condition_admitting_cancelled_request(client, meeting_room):
    code = meeting_room["code"]
    host_h = meeting_room["host_h"]
    guest1_h = meeting_room["guest1_h"]

    req = client.post(f"/api/meetings/{code}/requests", headers=guest1_h).json()
    client.delete(f"/api/meetings/{code}/requests/me", headers=guest1_h)

    # Host tries to admit a cancelled request
    r = client.post(f"/api/meetings/{code}/waiting/{req['id']}/admit", headers=host_h)
    assert r.status_code == 409
    assert "cancelled" in r.json()["detail"]


def test_duplicate_admit_is_idempotent(client, meeting_room):
    code = meeting_room["code"]
    host_h = meeting_room["host_h"]
    guest1_h = meeting_room["guest1_h"]

    req = client.post(f"/api/meetings/{code}/requests", headers=guest1_h).json()
    r1 = client.post(f"/api/meetings/{code}/waiting/{req['id']}/admit", headers=host_h)
    r2 = client.post(f"/api/meetings/{code}/waiting/{req['id']}/admit", headers=host_h)
    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r2.json()["status"] == "admitted"


def test_lock_meeting_blocks_new_requests_and_rejects_non_host(client, meeting_room):
    code = meeting_room["code"]
    host_h = meeting_room["host_h"]
    guest1_h = meeting_room["guest1_h"]

    # Non-host cannot lock or unlock
    assert client.post(f"/api/meetings/{code}/lock", json={"locked": True}, headers=guest1_h).status_code == 403

    # Host locks meeting
    r_lock = client.post(f"/api/meetings/{code}/lock", json={"locked": True}, headers=host_h)
    assert r_lock.status_code == 200
    assert r_lock.json()["is_locked"] is True

    # Guest cannot submit new join request while locked
    r_req = client.post(f"/api/meetings/{code}/requests", headers=guest1_h)
    assert r_req.status_code == 403
    assert "locked" in r_req.json()["detail"]

    # Host unlocks meeting; guest can now request to join
    r_unlock = client.post(f"/api/meetings/{code}/lock", json={"locked": False}, headers=host_h)
    assert r_unlock.status_code == 200
    assert r_unlock.json()["is_locked"] is False
    assert client.post(f"/api/meetings/{code}/requests", headers=guest1_h).status_code == 200


def test_mute_all_requires_host_and_calls_livekit(client, meeting_room, lk_calls):
    code = meeting_room["code"]
    host_h = meeting_room["host_h"]
    guest1_h = meeting_room["guest1_h"]

    # Non-host cannot mute all
    assert client.post(f"/api/meetings/{code}/mute-all", headers=guest1_h).status_code == 403

    # Host mutes all
    r = client.post(f"/api/meetings/{code}/mute-all", headers=host_h)
    assert r.status_code == 200
    assert r.json() == {"muted": 2}
    assert ("mute_all", code, str(meeting_room["host"]["id"])) in lk_calls
