"""Server-side LiveKit access: room-scoped join tokens and RoomService moderation calls.

Media never flows through FastAPI; the backend only signs tokens and issues admin RPCs.
"""

import asyncio
from datetime import timedelta

from livekit import api

from app.config import get_settings


def room_token(*, room: str, identity: str, name: str) -> str:
    s = get_settings()
    grants = api.VideoGrants(
        room_join=True,
        room=room,  # token is valid for this one room only
        can_publish=True,
        can_subscribe=True,
        can_publish_data=True,
        # needed to publish the E2EE public key / wrapped keys as participant attributes
        can_update_own_metadata=True,
        # deliberately no room_admin / room_create / room_record: moderation goes through the backend
    )
    return (
        api.AccessToken(s.livekit_api_key, s.livekit_api_secret)
        .with_identity(identity)
        .with_name(name)
        .with_grants(grants)
        .with_ttl(timedelta(seconds=s.livekit_token_ttl_seconds))
        .to_jwt()
    )


def _api_url() -> str:
    s = get_settings()
    url = s.livekit_api_url or s.livekit_url
    return url.replace("wss://", "https://", 1).replace("ws://", "http://", 1)


async def _run(op, timeout: float = 10.0):
    s = get_settings()
    async with api.LiveKitAPI(_api_url(), s.livekit_api_key, s.livekit_api_secret) as lk:
        try:
            await asyncio.wait_for(op(lk.room), timeout=timeout)
        except api.TwirpError as e:
            if e.code != api.TwirpErrorCode.NOT_FOUND:  # participant already gone / room never started
                raise


# Called from sync FastAPI endpoints, which run in a worker thread without an event loop.
def remove_participant(room: str, identity: str) -> None:
    asyncio.run(_run(lambda rs: rs.remove_participant(api.RoomParticipantIdentity(room=room, identity=identity))))


def mute_track(room: str, identity: str, track_sid: str) -> None:
    req = api.MuteRoomTrackRequest(room=room, identity=identity, track_sid=track_sid, muted=True)
    asyncio.run(_run(lambda rs: rs.mute_published_track(req)))


def mute_all_microphones(room: str, exclude_identity: str) -> int:
    """Mute every active non-host microphone track currently published in the LiveKit room."""
    muted = 0

    async def _op(rs):
        nonlocal muted
        res = await rs.list_participants(api.ListParticipantsRequest(room=room))
        for p in res.participants:
            if p.identity == exclude_identity:
                continue
            for t in p.tracks:
                if t.source == api.TrackSource.MICROPHONE and not t.muted:
                    await rs.mute_published_track(
                        api.MuteRoomTrackRequest(room=room, identity=p.identity, track_sid=t.sid, muted=True)
                    )
                    muted += 1

    asyncio.run(_run(_op))
    return muted


def delete_room(room: str) -> None:
    asyncio.run(_run(lambda rs: rs.delete_room(api.DeleteRoomRequest(room=room))))
