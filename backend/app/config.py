from functools import lru_cache
from typing import Any
from urllib.parse import quote_plus

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), extra="ignore")

    # Standard database environment variables (EthioDeploy / cloud hosting)
    db_host: str | None = None
    db_port: int = 3306
    db_name: str | None = None
    db_user: str | None = None
    db_password: str | None = None

    # Full connection URL (if provided directly or via DATABASE_URL)
    database_url: str = "mysql+pymysql://nearbyt:nearbyt@127.0.0.1:3306/nearbyt?charset=utf8mb4"

    # Secrets have no defaults on purpose: the app refuses to start without them.
    jwt_secret: str = Field(min_length=32)
    jwt_ttl_minutes: int = 12 * 60

    livekit_url: str = "ws://127.0.0.1:7880"  # URL handed to browsers
    livekit_api_url: str | None = None  # URL the backend uses for RoomService (defaults to livekit_url)
    livekit_api_key: str
    livekit_api_secret: str = Field(min_length=32)
    livekit_token_ttl_seconds: int = 600

    cors_origins: list[str] | str = ["http://localhost:5173"]
    meeting_retention_days: int = 30

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, v: Any) -> list[str]:
        if isinstance(v, str):
            v = v.strip()
            if v.startswith("[") and v.endswith("]"):
                import json
                try:
                    return json.loads(v)
                except Exception:
                    pass
            if "," in v:
                return [s.strip() for s in v.split(",") if s.strip()]
            return [v] if v else []
        return v

    @model_validator(mode="after")
    def resolve_database_url(self) -> "Settings":
        # If discrete DB_* parameters are supplied, construct the MySQL URL
        if self.db_host and self.db_user and self.db_name:
            pwd = f":{quote_plus(self.db_password)}" if self.db_password else ""
            self.database_url = (
                f"mysql+pymysql://{self.db_user}{pwd}@{self.db_host}:{self.db_port}/{self.db_name}?charset=utf8mb4"
            )
        elif self.database_url:
            # Normalize standard mysql:// to mysql+pymysql:// for PyMySQL driver
            if self.database_url.startswith("mysql://"):
                self.database_url = "mysql+pymysql://" + self.database_url[len("mysql://"):]
            if self.database_url.startswith("mysql+pymysql://") and "charset=" not in self.database_url:
                delimiter = "&" if "?" in self.database_url else "?"
                self.database_url = f"{self.database_url}{delimiter}charset=utf8mb4"
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
