"""Let the owner send notes on a draft, and count its versions.

Revision ID: 0024_add_draft_notes
Revises: 0023_add_review_videos
Create Date: 2026-12-22
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0024_add_draft_notes"
down_revision: str | None = "0023_add_review_videos"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "review_videos", sa.Column("version", sa.Integer(), server_default="1", nullable=False)
    )
    op.add_column("review_videos", sa.Column("feedback", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("review_videos", "feedback")
    op.drop_column("review_videos", "version")
