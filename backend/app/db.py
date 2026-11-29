from collections.abc import Iterator

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import get_settings


class Base(DeclarativeBase):
    pass


_url = get_settings().database_url
_is_sqlite = _url.startswith("sqlite")
_connect_args = {"check_same_thread": False} if _is_sqlite else {"connect_timeout": 10}
_engine_kwargs = {
    "pool_pre_ping": True,
    "connect_args": _connect_args,
}

# Production MySQL connection pooling and retry/recycle configuration
if not _is_sqlite:
    _engine_kwargs.update({
        "pool_recycle": 1800,  # Recycle connections before MySQL wait_timeout
        "pool_size": 10,
        "max_overflow": 20,
        "pool_timeout": 10,
    })

engine = create_engine(_url, **_engine_kwargs)

if engine.dialect.name == "sqlite":
    @event.listens_for(engine, "connect")
    def _set_sqlite_pragma(dbapi_connection, _):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

SessionLocal = sessionmaker(engine, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    with SessionLocal() as db:
        yield db
