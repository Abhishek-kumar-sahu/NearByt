from app.config import Settings


def test_settings_db_components(monkeypatch):
    monkeypatch.setenv("DB_HOST", "mysql.remote.internal")
    monkeypatch.setenv("DB_PORT", "3307")
    monkeypatch.setenv("DB_NAME", "nearbyt_prod")
    monkeypatch.setenv("DB_USER", "remote_user")
    monkeypatch.setenv("DB_PASSWORD", "p@ss/word#123")
    monkeypatch.setenv("JWT_SECRET", "x" * 32)
    monkeypatch.setenv("LIVEKIT_API_KEY", "key")
    monkeypatch.setenv("LIVEKIT_API_SECRET", "y" * 32)
    monkeypatch.delenv("DATABASE_URL", raising=False)

    s = Settings()
    assert s.database_url == "mysql+pymysql://remote_user:p%40ss%2Fword%23123@mysql.remote.internal:3307/nearbyt_prod?charset=utf8mb4"


def test_settings_database_url_normalization(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "mysql://usr:pwd@10.0.0.5:3306/db")
    monkeypatch.setenv("JWT_SECRET", "x" * 32)
    monkeypatch.setenv("LIVEKIT_API_KEY", "key")
    monkeypatch.setenv("LIVEKIT_API_SECRET", "y" * 32)
    monkeypatch.delenv("DB_HOST", raising=False)

    s = Settings()
    assert s.database_url == "mysql+pymysql://usr:pwd@10.0.0.5:3306/db?charset=utf8mb4"


def test_settings_cors_origins_parsing(monkeypatch):
    monkeypatch.setenv("CORS_ORIGINS", "https://app.com, https://meet.com")
    monkeypatch.setenv("JWT_SECRET", "x" * 32)
    monkeypatch.setenv("LIVEKIT_API_KEY", "key")
    monkeypatch.setenv("LIVEKIT_API_SECRET", "y" * 32)

    s = Settings()
    assert s.cors_origins == ["https://app.com", "https://meet.com"]

    monkeypatch.setenv("CORS_ORIGINS", '["https://json.com"]')
    s2 = Settings()
    assert s2.cors_origins == ["https://json.com"]

    monkeypatch.setenv("CORS_ORIGINS", "*")
    s3 = Settings()
    assert s3.cors_origins == ["*"]


def test_missing_jwt_secret_fails(monkeypatch):
    import pytest
    from pydantic import ValidationError

    monkeypatch.delenv("JWT_SECRET", raising=False)
    monkeypatch.setenv("LIVEKIT_API_KEY", "key")
    monkeypatch.setenv("LIVEKIT_API_SECRET", "y" * 32)

    with pytest.raises(ValidationError):
        Settings(_env_file=None)
