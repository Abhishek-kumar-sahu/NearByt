"""Meeting-history retention. Run periodically (e.g. daily cron): ``python -m app.retention``."""

import logging
from datetime import timedelta

from sqlalchemy import delete, select

from app.config import get_settings
from app.db import SessionLocal
from app.models import JoinRequest, Meeting, MeetingRemoval, utcnow

log = logging.getLogger("nearbyt.retention")


def purge_expired_meetings() -> int:
    cutoff = utcnow() - timedelta(days=get_settings().meeting_retention_days)
    with SessionLocal() as db:
        expired = db.scalars(select(Meeting.id).where(Meeting.created_at < cutoff)).all()
        if expired:
            db.execute(delete(JoinRequest).where(JoinRequest.meeting_id.in_(expired)))
            db.execute(delete(MeetingRemoval).where(MeetingRemoval.meeting_id.in_(expired)))
            db.execute(delete(Meeting).where(Meeting.id.in_(expired)))
            db.commit()
    log.info("retention purge removed %d meetings", len(expired))
    return len(expired)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    purge_expired_meetings()
