import logging

from sqlalchemy import select

from app.db import SessionLocal
from app.models import User
from conftest import make_user

PW = "correct horse battery"


def test_register_hashes_with_argon2id_and_never_returns_hash(client):
    headers, user = make_user(client)
    assert "password" not in str(user) and "hash" not in str(user)
    with SessionLocal() as db:
        stored = db.scalar(select(User)).password_hash
    assert stored.startswith("$argon2id$") and PW not in stored
    assert client.get("/api/users/me", headers=headers).json()["email"] == "host@example.com"


def test_duplicate_email_is_case_insensitive(client):
    make_user(client, email="a@example.com")
    r = client.post("/api/auth/register", json={"email": "A@Example.com", "display_name": "x", "password": PW})
    assert r.status_code == 409


def test_register_validation(client):
    short = client.post("/api/auth/register", json={"email": "a@example.com", "display_name": "x", "password": "short"})
    blank = client.post("/api/auth/register", json={"email": "a@example.com", "display_name": "   ", "password": PW})
    bad_email = client.post("/api/auth/register", json={"email": "nope", "display_name": "x", "password": PW})
    assert {short.status_code, blank.status_code, bad_email.status_code} == {422}


def test_login_success_and_generic_failure(client):
    make_user(client)
    ok = client.post("/api/auth/login", json={"email": "HOST@example.com", "password": PW})
    assert ok.status_code == 200 and ok.json()["access_token"]
    wrong_pw = client.post("/api/auth/login", json={"email": "host@example.com", "password": "wrong password"})
    no_user = client.post("/api/auth/login", json={"email": "ghost@example.com", "password": PW})
    assert wrong_pw.status_code == no_user.status_code == 401
    assert wrong_pw.json() == no_user.json()  # no account enumeration


def test_login_rate_limited(client):
    make_user(client)
    codes = [client.post("/api/auth/login", json={"email": "host@example.com", "password": "nope"}).status_code for _ in range(11)]
    assert codes[:10] == [401] * 10 and codes[10] == 429


def test_protected_routes_reject_missing_or_forged_tokens(client):
    assert client.get("/api/users/me").status_code == 401
    assert client.get("/api/users/me", headers={"Authorization": "Bearer garbage"}).status_code == 401
    import jwt

    forged = jwt.encode({"sub": "1", "exp": 9999999999, "typ": "access"}, "not-the-secret-" + "z" * 32, algorithm="HS256")
    assert client.get("/api/users/me", headers={"Authorization": f"Bearer {forged}"}).status_code == 401


def test_update_and_delete_profile(client):
    headers, _ = make_user(client)
    assert client.patch("/api/users/me", headers=headers, json={"display_name": "  New   Name "}).json()["display_name"] == "New Name"
    assert client.delete("/api/users/me", headers=headers).status_code == 204
    assert client.get("/api/users/me", headers=headers).status_code == 401


def test_passwords_and_tokens_never_logged(client, caplog):
    caplog.set_level(logging.DEBUG)
    headers, _ = make_user(client)
    client.post("/api/auth/login", json={"email": "host@example.com", "password": PW})
    code = client.post("/api/meetings", headers=headers, json={"title": "t"}).json()["code"]
    token = client.post(f"/api/meetings/{code}/join", headers=headers).json()["token"]
    assert PW not in caplog.text
    assert token not in caplog.text
    assert headers["Authorization"].split()[1] not in caplog.text
