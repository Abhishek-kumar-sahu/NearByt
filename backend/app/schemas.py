from datetime import datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator


def _clean_name(v: str) -> str:
    v = " ".join(v.split())
    if not v:
        raise ValueError("must not be blank")
    return v


class RegisterIn(BaseModel):
    email: EmailStr
    display_name: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=10, max_length=128)

    _name = field_validator("display_name")(_clean_name)


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    email: EmailStr
    display_name: str


class UserUpdate(BaseModel):
    display_name: str = Field(min_length=1, max_length=80)

    _name = field_validator("display_name")(_clean_name)


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


class MeetingCreate(BaseModel):
    title: str = Field(default="Untitled meeting", min_length=1, max_length=120)

    _title = field_validator("title")(_clean_name)


class MeetingOut(BaseModel):
    code: str
    title: str
    host_name: str
    is_host: bool
    created_at: datetime
    ended_at: datetime | None
    key_epoch: int
    is_locked: bool = False


class LockIn(BaseModel):
    locked: bool


class JoinOut(BaseModel):
    livekit_url: str
    token: str
    identity: str
    is_host: bool
    key_epoch: int
    host_identity: str


class MuteIn(BaseModel):
    track_sid: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_]+$")


class EpochOut(BaseModel):
    key_epoch: int


class JoinRequestOut(BaseModel):
    id: int
    meeting_code: str
    user_id: int
    display_name: str
    status: str
    created_at: datetime
    updated_at: datetime


class WaitingParticipantOut(BaseModel):
    request_id: int
    user_id: int
    display_name: str
    status: str
    created_at: datetime

