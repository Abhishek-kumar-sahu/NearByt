"""performance composite indexes

Revision ID: 0003
Revises: 0002
"""
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index("ix_meetings_host_created", "meetings", ["host_id", "created_at"])
    op.create_index("ix_join_requests_meeting_status_created", "join_requests", ["meeting_id", "status", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_join_requests_meeting_status_created", table_name="join_requests")
    op.drop_index("ix_meetings_host_created", table_name="meetings")
