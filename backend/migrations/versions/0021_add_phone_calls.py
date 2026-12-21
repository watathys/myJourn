"""Add users.phone_e164 and phone_calls so Wren can call users through Atonom.

Revision ID: 0021_add_phone_calls
Revises: 0020_add_call_mode_to_users
Create Date: 2026-12-20
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0021_add_phone_calls"
down_revision: str | None = "0020_add_call_mode_to_users"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.add_column(sa.Column("phone_e164", sa.String(length=16), nullable=True))

    op.create_table(
        "phone_calls",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("to_e164", sa.String(length=16), nullable=False),
        sa.Column("call_mode", sa.String(length=20), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("conversation_id", sa.String(length=64), nullable=True),
        sa.Column("journal_entry_id", sa.String(length=36), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["journal_entry_id"], ["journal_entries.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_phone_calls_user_started", "phone_calls", ["user_id", "started_at"])

    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON phone_calls TO myjourn_app;")
        op.execute("ALTER TABLE phone_calls ENABLE ROW LEVEL SECURITY;")
        op.execute("ALTER TABLE phone_calls FORCE ROW LEVEL SECURITY;")
        op.execute("DROP POLICY IF EXISTS phone_calls_tenant_isolation ON phone_calls;")
        op.execute(
            """
            CREATE POLICY phone_calls_tenant_isolation ON phone_calls
            FOR ALL
            TO PUBLIC
            USING (user_id = app_effective_user_id())
            WITH CHECK (user_id = app_effective_user_id());
            """
        )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("DROP POLICY IF EXISTS phone_calls_tenant_isolation ON phone_calls;")
        op.execute("ALTER TABLE phone_calls NO FORCE ROW LEVEL SECURITY;")
        op.execute("ALTER TABLE phone_calls DISABLE ROW LEVEL SECURITY;")

    op.drop_index("ix_phone_calls_user_started", table_name="phone_calls")
    op.drop_table("phone_calls")
    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_column("phone_e164")
