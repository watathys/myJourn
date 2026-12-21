"""Placing Wren's calls through Atonom and turning finished calls into journal entries.

Flow:
1. start_call: write tonight's brief into the Wren cloud employee's prompt, ask
   Atonom to dial the user, and log a PhoneCall.
2. sync_call (polled by the app): find the Atonom conversation for that call;
   once it has ended, save its transcript as the day's journal entry.

Atonom's start-call request returns no id and sends no webhooks, so a call is
matched to its conversation by the number dialled and the time it started.
"""

from __future__ import annotations

import re
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai.client import JournalAI
from app.config import Settings
from app.models import PhoneCall, PhoneCallStatus, User
from app.services.atonom_client import AtonomAPI, AtonomError
from app.services.phone_calls import (
    TranscriptTurn,
    build_call_brief,
    save_call_transcript,
)

OUTBOUND_CHANNEL = "outbound_phone"
# A call still "in flight" this long after starting blocks a new one.
ACTIVE_CALL_WINDOW = timedelta(minutes=15)
# Stop looking for a conversation Atonom never created after this long.
GIVE_UP_AFTER = timedelta(minutes=20)
# Atonom's clock and ours may differ slightly when matching a call to its conversation.
CLOCK_SKEW = timedelta(minutes=2)
RECENT_CONVERSATIONS_TO_SCAN = 25

_ACTIVE_STATUSES = (PhoneCallStatus.DIALING.value, PhoneCallStatus.IN_PROGRESS.value)
_FINISHED_CONVERSATION_STATUSES = ("closed", "analyzed")
_E164 = re.compile(r"^\+[1-9]\d{7,14}$")


class CallsNotConfiguredError(RuntimeError):
    pass


class CallInProgressError(RuntimeError):
    pass


def normalize_phone_number(raw: str) -> str:
    """Turn what the user typed into E.164. Bare 10-digit numbers are taken as US."""

    text = raw.strip()
    digits = re.sub(r"\D", "", text)
    if text.startswith("+"):
        candidate = f"+{digits}"
    elif len(digits) == 10:
        candidate = f"+1{digits}"
    elif len(digits) == 11 and digits.startswith("1"):
        candidate = f"+{digits}"
    else:
        candidate = f"+{digits}"
    if not _E164.match(candidate):
        raise ValueError(
            "Enter a full phone number, e.g. +1 555 123 4567 (include the country code)."
        )
    return candidate


def start_call(
    *,
    session: Session,
    api: AtonomAPI,
    settings: Settings,
    user_id: str,
    now: Optional[datetime] = None,
) -> PhoneCall:
    employee_id = settings.atonom_cloud_employee_id
    if not settings.atonom_configured or not employee_id:
        raise CallsNotConfiguredError("Phone calls are not set up yet.")

    user = session.get(User, user_id)
    if user is None:
        raise LookupError(f"user {user_id!r} does not exist")
    if not user.phone_e164:
        raise ValueError("Add your phone number first.")

    started_at = now or datetime.now(timezone.utc)
    if _active_call(session, user_id, started_at) is not None:
        raise CallInProgressError("Wren is already on a call with you.")

    brief = build_call_brief(session, user_id, today=started_at.date())
    prompt = (
        f"{brief.instructions}\n\nSTART THE CALL by saying, in your own natural words: "
        f'"{brief.opening_line}"'
    )
    call = PhoneCall(
        user_id=user_id,
        to_e164=user.phone_e164,
        call_mode=brief.call_mode.value,
        status=PhoneCallStatus.DIALING.value,
        started_at=started_at,
    )
    session.add(call)
    try:
        api.update_cloud_employee(employee_id, {"prompt": prompt})
        api.start_outbound_call(employee_id, user.phone_e164)
    except AtonomError as exc:
        call.status = PhoneCallStatus.FAILED.value
        call.error = exc.message
        session.commit()
        raise
    session.commit()
    return call


def sync_call(
    *,
    session: Session,
    api: AtonomAPI,
    ai: JournalAI,
    settings: Settings,
    user_id: str,
    call_id: str,
    entry_date: Optional[date] = None,
    now: Optional[datetime] = None,
) -> PhoneCall:
    """Advance a call: find its conversation, and save the transcript once it ends."""

    call = session.get(PhoneCall, call_id)
    if call is None or call.user_id != user_id:
        raise LookupError("call does not exist")
    if call.status not in _ACTIVE_STATUSES:
        return call

    current = now or datetime.now(timezone.utc)
    if call.conversation_id is None:
        call.conversation_id = _find_conversation_id(
            api.list_conversations(channel=OUTBOUND_CHANNEL, limit=RECENT_CONVERSATIONS_TO_SCAN),
            call,
            settings.atonom_cloud_employee_id,
        )
    if call.conversation_id is None:
        _give_up_if_stale(call, current, "Atonom never placed the call.")
        session.commit()
        return call

    conversation = api.get_conversation(call.conversation_id)
    if conversation.get("status") not in _FINISHED_CONVERSATION_STATUSES:
        call.status = PhoneCallStatus.IN_PROGRESS.value
        _give_up_if_stale(call, current, "The call never finished.")
        session.commit()
        return call

    turns = conversation_turns(conversation)
    if not any(turn.speaker == "caller" for turn in turns):
        call.status = PhoneCallStatus.NO_TRANSCRIPT.value
        session.commit()
        return call

    result = save_call_transcript(
        session=session,
        ai=ai,
        settings=settings,
        user_id=user_id,
        entry_date=entry_date or _as_utc(call.started_at).date(),
        turns=turns,
    )
    call.status = PhoneCallStatus.SAVED.value
    call.journal_entry_id = result.journal_entry.id
    session.commit()
    return call


def conversation_turns(conversation: dict) -> list[TranscriptTurn]:
    """Spoken turns from an Atonom transcript; tool calls and empty turns are dropped."""

    turns = []
    for item in conversation.get("transcript") or []:
        message = item.get("message") or {}
        body = (message.get("body") or "").strip()
        if message.get("kind") != "message" or not body:
            continue
        speaker = "caller" if item.get("role") == "contact" else "agent"
        turns.append(TranscriptTurn(speaker=speaker, text=body))
    return turns


def _active_call(session: Session, user_id: str, now: datetime) -> Optional[PhoneCall]:
    calls = session.scalars(
        select(PhoneCall)
        .where(PhoneCall.user_id == user_id, PhoneCall.status.in_(_ACTIVE_STATUSES))
        .order_by(PhoneCall.started_at.desc())
    )
    for call in calls:
        if now - _as_utc(call.started_at) < ACTIVE_CALL_WINDOW:
            return call
    return None


def _find_conversation_id(
    conversations: list[dict], call: PhoneCall, employee_id: Optional[str]
) -> Optional[str]:
    earliest = _as_utc(call.started_at) - CLOCK_SKEW
    matches = []
    for conversation in conversations:
        channel_data = conversation.get("channel_data") or {}
        if channel_data.get("to_number") != call.to_e164:
            continue
        employees = conversation.get("cloud_employee_ids") or []
        if employee_id and employees and employee_id not in employees:
            continue
        started = _parse_timestamp(
            channel_data.get("start_timestamp") or conversation.get("created_timestamp")
        )
        if started is None or started < earliest:
            continue
        matches.append((started, conversation["id"]))
    return min(matches)[1] if matches else None


def _give_up_if_stale(call: PhoneCall, now: datetime, reason: str) -> None:
    if now - _as_utc(call.started_at) > GIVE_UP_AFTER:
        call.status = PhoneCallStatus.FAILED.value
        call.error = reason


def _parse_timestamp(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        return _as_utc(datetime.fromisoformat(value.replace("Z", "+00:00")))
    except ValueError:
        return None


def _as_utc(moment: datetime) -> datetime:
    """SQLite drops timezone info; stored times are always UTC."""

    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)
