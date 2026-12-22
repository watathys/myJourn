"""Add the drafts that approved scripts turn into, for the owner to watch.

Revision ID: 0023_add_review_videos
Revises: 0022_add_review_queue
Create Date: 2026-12-22
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0023_add_review_videos"
down_revision: str | None = "0022_add_review_queue"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "review_videos",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("item_id", sa.String(length=36), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["item_id"], ["review_items.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("item_id", name="uq_review_videos_item"),
    )
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON review_videos TO myjourn_app;")
    op.execute("ALTER TABLE review_videos ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE review_videos FORCE ROW LEVEL SECURITY;")
    op.execute(
        """
        CREATE POLICY review_videos_tenant_isolation ON review_videos
        FOR ALL
        TO PUBLIC
        USING (user_id = app_effective_user_id())
        WITH CHECK (user_id = app_effective_user_id());
        """
    )


def downgrade() -> None:
    op.drop_table("review_videos")
