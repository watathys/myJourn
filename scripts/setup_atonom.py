"""Create or update "Wren", the Atonom cloud employee that places journal calls.

Run from the project root once ATONOM_SECRET is in .env:

    python scripts/setup_atonom.py

It finds the cloud employee named Wren (or creates one), configures its
outbound phone channel, and connects it to a phone number in your Atonom
account if one is free. It prints the line to add to .env:

    ATONOM_CLOUD_EMPLOYEE_ID=...

Running it again is safe; it updates the same employee. It never buys a phone
number: buying one is your call, in Atonom (Phone numbers), or with --buy-number.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Optional

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR / "backend"))

from app.ai.call_prompts import DEFAULT_CALL_MODE, build_call_instructions  # noqa: E402
from app.config import get_settings  # noqa: E402
from app.constants import ASSISTANT_NAME  # noqa: E402
from app.services.atonom_client import AtonomClient, AtonomError  # noqa: E402

MAX_CALL_MS = 12 * 60 * 1000  # hard stop well past the 5-8 minute target
END_ON_SILENCE_MS = 30 * 1000
RING_LIMIT_MS = 30 * 1000
GREETING_DELAY_MS = 1000

EMPLOYEE_PROFILE = {
    "name": ASSISTANT_NAME,
    "title": "Journal companion",
    "description": (
        "Calls MyJourn users in the evening, talks through their day in the call style "
        "they chose, and the conversation becomes their journal entry."
    ),
    # Replaced before every call with that user's brief; this is the fallback.
    "prompt": build_call_instructions(DEFAULT_CALL_MODE),
    "voice_settings": {
        "max_call_duration_ms": MAX_CALL_MS,
        "end_call_on_silence_ms": END_ON_SILENCE_MS,
    },
}

OUTBOUND_CHANNEL = {
    "status": "active",
    "call_initiation": {"kind": "dynamic", "delay_ms": GREETING_DELAY_MS},
    "ring_time_limit_ms": RING_LIMIT_MS,
    # Never leave journal details on a voicemail.
    "voicemail_settings": {"action": {"kind": "hang_up"}},
}


def find_or_create_employee(client: AtonomClient) -> str:
    existing = [e for e in client.list_cloud_employees() if e.get("name") == ASSISTANT_NAME]
    if existing:
        employee_id = existing[0]["id"]
        client.update_cloud_employee(employee_id, EMPLOYEE_PROFILE)
        print(f"Updated cloud employee {ASSISTANT_NAME} ({employee_id}).")
        return employee_id
    employee_id = client.create_cloud_employee(EMPLOYEE_PROFILE)["id"]
    print(f"Created cloud employee {ASSISTANT_NAME} ({employee_id}).")
    return employee_id


def connect_phone_number(client: AtonomClient, employee_id: str) -> Optional[str]:
    numbers = client.list_phone_numbers()
    for number in numbers:
        if number.get("outbound_cloud_employee_id") == employee_id:
            return number.get("e164") or number["id"]
    free = [n for n in numbers if not n.get("outbound_cloud_employee_id")]
    if not free:
        return None
    client.assign_outbound_phone_number(free[0]["id"], employee_id)
    return free[0].get("e164") or free[0]["id"]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument(
        "--buy-number",
        metavar="AREA_CODE",
        help="Buy a US phone number in this area code for Wren (this may cost money).",
    )
    args = parser.parse_args()

    settings = get_settings()
    if not settings.atonom_api_key:
        print("ATONOM_SECRET is not set in .env.", file=sys.stderr)
        return 1

    client = AtonomClient(settings.atonom_api_key, settings.atonom_api_url)
    try:
        employee_id = find_or_create_employee(client)
        client.put_outbound_phone_channel(employee_id, OUTBOUND_CHANNEL)
        print("Outbound phone channel is active.")
        if args.buy_number:
            client.buy_phone_number(args.buy_number, f"{ASSISTANT_NAME} calls", employee_id)
            print(f"Bought a phone number in area code {args.buy_number}.")
        number = connect_phone_number(client, employee_id)
    except AtonomError as exc:
        print(f"Atonom said no: {exc}", file=sys.stderr)
        return 1
    finally:
        client.close()

    if number:
        print(f"{ASSISTANT_NAME} calls from {number}.")
    else:
        print(
            f"No phone number yet. Buy one in Atonom (Phone numbers) and run this again, "
            f"or rerun with --buy-number <area code>. {ASSISTANT_NAME} can't call until then."
        )
    if settings.atonom_cloud_employee_id == employee_id:
        print("\n.env already has ATONOM_CLOUD_EMPLOYEE_ID set. Nothing else to do.")
    else:
        print("\nAdd this line to .env, then restart the backend:")
        print(f"ATONOM_CLOUD_EMPLOYEE_ID={employee_id}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
