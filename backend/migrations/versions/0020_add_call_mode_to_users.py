"""Add call_mode to users so each person picks what their phone calls are for.

Revision ID: 0020_add_call_mode_to_users
Revises: 0019_add_task_sync_snapshots
Create Date: 2026-12-09
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0020_add_call_mode_to_users"
down_revision: str | None = "0019_add_task_sync_snapshots"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.add_column(
            sa.Column("call_mode", sa.String(length=20), nullable=False, server_default="journal")
        )


def downgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_column("call_mode")
