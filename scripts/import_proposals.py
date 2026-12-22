"""Put a file of proposed scripts into the owner's review tab.

Run from the project root. It only previews unless you add --save:

    python scripts/import_proposals.py proposals/2026-12-20.json
    python scripts/import_proposals.py proposals/2026-12-20.json --save

It writes to the database in MYJOURN_DATABASE_URL, for the account whose email is
MYJOURN_OWNER_EMAIL. Scripts that are already there are skipped.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Optional

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR / "backend"))

from app.config import get_settings  # noqa: E402
from app.db import SessionLocal, engine  # noqa: E402
from app.models import User  # noqa: E402
from app.rls import bind_user_rls  # noqa: E402
from app.services.review import PROJECT_NAMES, ProposalBatch, add_proposals  # noqa: E402
from pydantic import ValidationError  # noqa: E402
from sqlalchemy import text  # noqa: E402


def find_owner_id(email: Optional[str]) -> Optional[str]:
    """The owner's user id, from Supabase's own list of accounts."""

    if not email or engine.dialect.name != "postgresql":
        return None
    with engine.connect() as connection:
        return connection.scalar(
            text("SELECT id::text FROM auth.users WHERE lower(email) = :email"),
            {"email": email.strip().lower()},
        )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("file", type=Path)
    parser.add_argument("--save", action="store_true", help="Save them instead of previewing.")
    parser.add_argument("--user-id", help="The owner's user id, if it can't be looked up by email.")
    args = parser.parse_args()

    try:
        batch = ProposalBatch.model_validate_json(args.file.read_text(encoding="utf-8"))
    except (OSError, ValidationError) as exc:
        print(f"Couldn't read {args.file}: {exc}", file=sys.stderr)
        return 1

    for proposal in batch.proposals:
        words = len(proposal.content.body.split())
        print(f"{PROJECT_NAMES[proposal.project]}: {proposal.title} ({words} words)")
    if not args.save:
        print("\nPreview only. Add --save to put these in the review tab.")
        return 0

    owner_id = args.user_id or find_owner_id(get_settings().owner_email)
    if not owner_id:
        print("No account found. Set MYJOURN_OWNER_EMAIL, or pass --user-id.", file=sys.stderr)
        return 1

    with SessionLocal() as session:
        bind_user_rls(session, owner_id)
        if session.get(User, owner_id) is None:
            print("That account hasn't used Bookends yet. Sign in once first.", file=sys.stderr)
            return 1
        added = add_proposals(session, owner_id, batch)
    print(f"\nAdded {len(added)}, skipped {len(batch.proposals) - len(added)} already there.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
