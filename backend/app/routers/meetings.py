import logging
import secrets
import string

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import livekit_service
from app.config import get_settings
from app.db import get_db
from app.models import JoinRequest, Meeting, MeetingRemoval, User, utcnow
from app.schemas import (
    EpochOut,
    JoinOut,
    JoinRequestOut,
    MeetingCreate,
    MeetingOut,
    MuteIn,
    WaitingParticipantOut,
)
from app.security import RateLimiter, current_user

log = logging.getLogger("nearbyt.meetings")
router = APIRouter(prefix="/api/meetings", tags=["meetings"])
lookup_limiter = RateLimiter(limit=60, window_seconds=60)


def new_meeting_code() -> str:
    """Meet-style code, e.g. ``kqd-rtwp-mzx``: 10 letters from a CSPRNG ≈ 47 bits of entropy."""
    letters = "".join(secrets.choice(string.ascii_lowercase) for _ in range(10))
    return f"{letters[:3]}-{letters[3:7]}-{letters[7:]}"


def identity_of(user_id: int) -> str:
    return str(user_id)


def _out(m: Meeting, user: User) -> MeetingOut:
    return MeetingOut(
        code=m.code, title=m.title, host_name=m.host.display_name, is_host=m.host_id == user.id,
        created_at=m.created_at, ended_at=m.ended_at, key_epoch=m.key_epoch,
    )


def _req_out(r: JoinRequest, code: str, user: User) -> JoinRequestOut:
    return JoinRequestOut(
        id=r.id,
        meeting_code=code,
        user_id=user.id,
        display_name=user.display_name,
        status=r.status,
        created_at=r.created_at,
        updated_at=r.updated_at,
    )


def _load(code: str, user: User, db: Session) -> Meeting:
    """Authorization gate shared by every per-meeting endpoint."""
    lookup_limiter.check(f"lookup:{user.id}")
    meeting = db.scalar(select(Meeting).where(Meeting.code == code.lower()))
    if meeting is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Meeting not found")
    removed = db.scalar(
        select(MeetingRemoval.id).where(MeetingRemoval.meeting_id == meeting.id, MeetingRemoval.user_id == user.id)
    )
    if removed:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You were removed from this meeting by the host")
    return meeting


def _load_as_host(code: str, user: User, db: Session) -> Meeting:
    meeting = _load(code, user, db)
    if meeting.host_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the host can do that")
    if meeting.ended_at:
        raise HTTPException(status.HTTP_410_GONE, "This meeting has ended")
    return meeting


def _bump_epoch(meeting: Meeting, db: Session) -> int:
    db.execute(update(Meeting).where(Meeting.id == meeting.id).values(key_epoch=Meeting.key_epoch + 1))
    db.commit()
    db.refresh(meeting)
    return meeting.key_epoch


@router.post("", response_model=MeetingOut, status_code=status.HTTP_201_CREATED)
def create_meeting(body: MeetingCreate, user: User = Depends(current_user), db: Session = Depends(get_db)):
    for _ in range(5):  # collisions are astronomically unlikely; retry anyway
        meeting = Meeting(code=new_meeting_code(), title=body.title, host_id=user.id)
        db.add(meeting)
        try:
            db.commit()
            return _out(meeting, user)
        except IntegrityError:
            db.rollback()
    raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, "Could not allocate a meeting code")


@router.get("", response_model=list[MeetingOut])
def my_meetings(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(Meeting).where(Meeting.host_id == user.id).order_by(Meeting.created_at.desc()).limit(50))
    return [_out(m, user) for m in rows]


@router.get("/{code}", response_model=MeetingOut)
def get_meeting(code: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return _out(_load(code, user, db), user)


@router.post("/{code}/requests", response_model=JoinRequestOut)
def request_to_join(code: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Participant submits a request to join the meeting (or checks their existing request)."""
    meeting = _load(code, user, db)
    if meeting.ended_at:
        raise HTTPException(status.HTTP_410_GONE, "This meeting has ended")
    # Host is automatically admitted
    if meeting.host_id == user.id:
        return JoinRequestOut(
            id=0,
            meeting_code=meeting.code,
            user_id=user.id,
            display_name=user.display_name,
            status="admitted",
            created_at=meeting.created_at,
            updated_at=meeting.created_at,
        )
    req = db.scalar(
        select(JoinRequest).where(JoinRequest.meeting_id == meeting.id, JoinRequest.user_id == user.id)
    )
    if req is not None:
        if req.status in ("waiting", "admitted"):
            return _req_out(req, meeting.code, user)
        if req.status == "rejected":
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Your request to join this meeting was declined by the host")
        if req.status == "cancelled":
            req.status = "waiting"
            req.created_at = utcnow()
            req.updated_at = utcnow()
            db.commit()
            db.refresh(req)
            return _req_out(req, meeting.code, user)

    new_req = JoinRequest(
        meeting_id=meeting.id,
        user_id=user.id,
        status="waiting",
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    db.add(new_req)
    try:
        db.commit()
        db.refresh(new_req)
        return _req_out(new_req, meeting.code, user)
    except IntegrityError:
        db.rollback()
        existing = db.scalar(
            select(JoinRequest).where(JoinRequest.meeting_id == meeting.id, JoinRequest.user_id == user.id)
        )
        if existing:
            return _req_out(existing, meeting.code, user)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, "Failed to register join request")


@router.get("/{code}/requests/me", response_model=JoinRequestOut)
def get_my_join_request(code: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Participant polls their admission status."""
    meeting = _load(code, user, db)
    if meeting.ended_at:
        raise HTTPException(status.HTTP_410_GONE, "This meeting has ended")
    if meeting.host_id == user.id:
        return JoinRequestOut(
            id=0,
            meeting_code=meeting.code,
            user_id=user.id,
            display_name=user.display_name,
            status="admitted",
            created_at=meeting.created_at,
            updated_at=meeting.created_at,
        )
    req = db.scalar(
        select(JoinRequest).where(JoinRequest.meeting_id == meeting.id, JoinRequest.user_id == user.id)
    )
    if req is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No join request found")
    return _req_out(req, meeting.code, user)


@router.delete("/{code}/requests/me", status_code=status.HTTP_204_NO_CONTENT)
def cancel_my_join_request(code: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Participant cancels their waiting join request."""
    meeting = _load(code, user, db)
    if meeting.host_id == user.id:
        return
    req = db.scalar(
        select(JoinRequest).where(JoinRequest.meeting_id == meeting.id, JoinRequest.user_id == user.id)
    )
    if req and req.status == "waiting":
        req.status = "cancelled"
        req.updated_at = utcnow()
        db.commit()


@router.get("/{code}/waiting", response_model=list[WaitingParticipantOut])
def list_waiting_participants(code: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Host-only: list all participants waiting for admission."""
    meeting = _load_as_host(code, user, db)
    rows = db.execute(
        select(JoinRequest, User)
        .join(User, JoinRequest.user_id == User.id)
        .where(JoinRequest.meeting_id == meeting.id, JoinRequest.status == "waiting")
        .order_by(JoinRequest.created_at.asc())
    ).all()
    return [
        WaitingParticipantOut(
            request_id=r.id,
            user_id=u.id,
            display_name=u.display_name,
            status=r.status,
            created_at=r.created_at,
        )
        for r, u in rows
    ]


@router.post("/{code}/waiting/{request_id}/admit", response_model=WaitingParticipantOut)
def admit_participant(
    code: str, request_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    """Host-only: admit a waiting participant."""
    meeting = _load_as_host(code, user, db)
    row = db.execute(
        select(JoinRequest, User)
        .join(User, JoinRequest.user_id == User.id)
        .where(JoinRequest.id == request_id, JoinRequest.meeting_id == meeting.id)
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Waiting request not found")
    r, u = row
    if r.status == "cancelled":
        raise HTTPException(status.HTTP_409_CONFLICT, "Participant cancelled their request")
    if r.status == "rejected":
        raise HTTPException(status.HTTP_409_CONFLICT, "Participant was already rejected")
    r.status = "admitted"
    r.updated_at = utcnow()
    db.commit()
    db.refresh(r)
    return WaitingParticipantOut(
        request_id=r.id,
        user_id=u.id,
        display_name=u.display_name,
        status=r.status,
        created_at=r.created_at,
    )


@router.post("/{code}/waiting/{request_id}/reject", response_model=WaitingParticipantOut)
def reject_participant(
    code: str, request_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    """Host-only: decline/reject a waiting participant."""
    meeting = _load_as_host(code, user, db)
    row = db.execute(
        select(JoinRequest, User)
        .join(User, JoinRequest.user_id == User.id)
        .where(JoinRequest.id == request_id, JoinRequest.meeting_id == meeting.id)
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Waiting request not found")
    r, u = row
    r.status = "rejected"
    r.updated_at = utcnow()
    db.commit()
    db.refresh(r)
    return WaitingParticipantOut(
        request_id=r.id,
        user_id=u.id,
        display_name=u.display_name,
        status=r.status,
        created_at=r.created_at,
    )


@router.post("/{code}/waiting/admit-all")
def admit_all_waiting(code: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Host-only: admit all currently waiting participants."""
    meeting = _load_as_host(code, user, db)
    res = db.execute(
        update(JoinRequest)
        .where(JoinRequest.meeting_id == meeting.id, JoinRequest.status == "waiting")
        .values(status="admitted", updated_at=utcnow())
    )
    db.commit()
    return {"admitted": res.rowcount}


@router.post("/{code}/waiting/reject-all")
def reject_all_waiting(code: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Host-only: decline all currently waiting participants."""
    meeting = _load_as_host(code, user, db)
    res = db.execute(
        update(JoinRequest)
        .where(JoinRequest.meeting_id == meeting.id, JoinRequest.status == "waiting")
        .values(status="rejected", updated_at=utcnow())
    )
    db.commit()
    return {"rejected": res.rowcount}


@router.post("/{code}/join", response_model=JoinOut)
def join_meeting(code: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    meeting = _load(code, user, db)
    if meeting.ended_at:
        raise HTTPException(status.HTTP_410_GONE, "This meeting has ended")
    # Security gate: only the host or explicitly admitted participants can obtain a LiveKit token!
    if meeting.host_id != user.id:
        req = db.scalar(
            select(JoinRequest).where(JoinRequest.meeting_id == meeting.id, JoinRequest.user_id == user.id)
        )
        if req is None or req.status != "admitted":
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                "You must be admitted by the host before joining this meeting",
            )
    s = get_settings()
    token = livekit_service.room_token(room=meeting.code, identity=identity_of(user.id), name=user.display_name)
    log.info("join token issued meeting=%s user=%s", meeting.code, user.id)  # never log the token itself
    return JoinOut(
        livekit_url=s.livekit_url, token=token, identity=identity_of(user.id), is_host=meeting.host_id == user.id,
        key_epoch=meeting.key_epoch, host_identity=identity_of(meeting.host_id),
    )


@router.post("/{code}/participants/{identity}/remove", response_model=EpochOut)
def remove_participant(code: str, identity: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    meeting = _load_as_host(code, user, db)
    if not identity.isdigit() or db.get(User, int(identity)) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Participant not found")
    if int(identity) == user.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "The host cannot remove themselves; end the meeting instead")
    if not db.scalar(
        select(MeetingRemoval.id).where(MeetingRemoval.meeting_id == meeting.id, MeetingRemoval.user_id == int(identity))
    ):
        db.add(MeetingRemoval(meeting_id=meeting.id, user_id=int(identity)))
    # Invalidate their waiting room / join request status
    db.execute(
        update(JoinRequest)
        .where(JoinRequest.meeting_id == meeting.id, JoinRequest.user_id == int(identity))
        .values(status="rejected", updated_at=utcnow())
    )
    db.commit()
    # Ban first, then kick: a reconnect attempt after the kick is refused a new token.
    livekit_service.remove_participant(meeting.code, identity)
    # A removal invalidates the current media key; the host's client distributes a fresh one.
    return EpochOut(key_epoch=_bump_epoch(meeting, db))


@router.post("/{code}/participants/{identity}/mute", status_code=status.HTTP_204_NO_CONTENT)
def mute_participant(
    code: str, identity: str, body: MuteIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    meeting = _load_as_host(code, user, db)
    livekit_service.mute_track(meeting.code, identity, body.track_sid)


@router.post("/{code}/rotate-key", response_model=EpochOut)
def rotate_key(code: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Host-only: advance the key epoch (used when no participant still holds the current key)."""
    return EpochOut(key_epoch=_bump_epoch(_load_as_host(code, user, db), db))


@router.post("/{code}/end", status_code=status.HTTP_204_NO_CONTENT)
def end_meeting(code: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    meeting = _load_as_host(code, user, db)
    meeting.ended_at = utcnow()
    db.execute(
        update(JoinRequest)
        .where(JoinRequest.meeting_id == meeting.id, JoinRequest.status == "waiting")
        .values(status="rejected", updated_at=utcnow())
    )
    db.commit()
    livekit_service.delete_room(meeting.code)  # disconnects everyone
