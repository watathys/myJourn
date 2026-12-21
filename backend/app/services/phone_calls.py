"""Phone calls with the journal companion: the pre-call brief and saving the call.

The phone agent runs outside this app. Before dialling it fetches a brief (call
mode, instructions and what it should remember about the user); after hanging up
it sends the transcript, which becomes that day's journal entry.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from typing import Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai.call_prompts import (
    DEFAULT_CALL_MODE,
    CallMode,
    build_call_instructions,
    build_opening_line,
)
from app.ai.client import JournalAI
from app.config import Settings
from app.constants import ASSISTANT_NAME
from app.models import (
    FollowUpQuestion,
    GoalStatus,
    JournalEntry,
    LifeInsight,
    MissionStatement,
    OpenLoopAndGoal,
    User,
)
from app.services.daily_processing import DailyProcessingResult, DailyProcessingService
from app.services.percy_chat import relative_time_str

RECENT_ENTRY_LIMIT = 10
INSIGHT_LIMIT = 5
OPEN_ITEM_LIMIT = 10
UNANSWERED_QUESTION_LIMIT = 3
CALLER_LABEL = "Me"


@dataclass(frozen=True)
class CallBrief:
    user_id: str
    call_mode: CallMode
    opening_line: str
    instructions: str


@dataclass(frozen=True)
class TranscriptTurn:
    speaker: str  # "agent" or "caller"
    text: str


def user_call_mode(user: User) -> CallMode:
    """The user's saved call mode, falling back to the default for unknown values."""

    try:
        return CallMode(user.call_mode)
    except ValueError:
        return DEFAULT_CALL_MODE


def build_call_brief(session: Session, user_id: str, today: Optional[date] = None) -> CallBrief:
    user = session.get(User, user_id)
    if user is None:
        raise LookupError(f"user {user_id!r} does not exist")

    mode = user_call_mode(user)
    context = _user_context(session, user_id, today or date.today())
    instructions = f"{build_call_instructions(mode)}\nCONTEXT ABOUT THE USER:\n{context}"
    return CallBrief(
        user_id=user_id,
        call_mode=mode,
        opening_line=build_opening_line(mode),
        instructions=instructions,
    )


def format_transcript(turns: Sequence[TranscriptTurn]) -> str:
    """Label each turn so the journal shows who said what."""

    lines = []
    for turn in turns:
        text = turn.text.strip()
        if not text:
            continue
        speaker = ASSISTANT_NAME if turn.speaker == "agent" else CALLER_LABEL
        lines.append(f"{speaker}: {text}")
    return "\n".join(lines)


def save_call_transcript(
    *,
    session: Session,
    ai: JournalAI,
    settings: Settings,
    user_id: str,
    entry_date: date,
    turns: Sequence[TranscriptTurn],
) -> DailyProcessingResult:
    """Run the call through normal journal processing; the labelled transcript is kept as-is."""

    return DailyProcessingService(session=session, ai=ai, settings=settings).process(
        user_id=user_id,
        entry_date=entry_date,
        raw_transcript=format_transcript(turns),
        verbatim=False,
    )


def _user_context(session: Session, user_id: str, today: date) -> str:
    sections = [
        ("North Star", _north_star(session, user_id)),
        ("Recent journal entries (most recent first)", _recent_entries(session, user_id, today)),
        ("Insights noticed so far", _insights(session, user_id)),
        ("Open tasks and goals", _open_items(session, user_id)),
        ("Questions they haven't answered yet", _unanswered_questions(session, user_id)),
    ]
    return "\n\n".join(f"- {title}:\n{body}" for title, body in sections)


def _bullets(lines: Sequence[str], empty: str) -> str:
    return "\n".join(f"  - {line}" for line in lines) if lines else f"  {empty}"


def _north_star(session: Session, user_id: str) -> str:
    text = session.scalar(
        select(MissionStatement.statement_text).where(MissionStatement.user_id == user_id)
    )
    return f"  {text.strip()}" if text and text.strip() else "  Not set."


def _recent_entries(session: Session, user_id: str, today: date) -> str:
    entries = session.scalars(
        select(JournalEntry)
        .where(JournalEntry.user_id == user_id)
        .order_by(JournalEntry.date.desc(), JournalEntry.created_at.desc())
        .limit(RECENT_ENTRY_LIMIT)
    )
    lines = [
        f"{entry.date.isoformat()} ({relative_time_str(entry.date, today)}): "
        f"{(entry.context_summary or entry.alignment_summary).strip()}"
        for entry in entries
    ]
    return _bullets(lines, "No entries yet.")


def _insights(session: Session, user_id: str) -> str:
    insights = session.scalars(
        select(LifeInsight.insight_text)
        .where(LifeInsight.user_id == user_id, LifeInsight.is_dismissed.is_(False))
        .order_by(LifeInsight.created_at.desc())
        .limit(INSIGHT_LIMIT)
    )
    return _bullets(list(insights), "None yet.")


def _open_items(session: Session, user_id: str) -> str:
    items = session.scalars(
        select(OpenLoopAndGoal)
        .where(
            OpenLoopAndGoal.user_id == user_id,
            OpenLoopAndGoal.status.not_in([GoalStatus.ABANDONED, GoalStatus.COMPLETED]),
            OpenLoopAndGoal.archived_at.is_(None),
        )
        .order_by(OpenLoopAndGoal.created_at.desc())
        .limit(OPEN_ITEM_LIMIT)
    )
    lines = [f"[{item.kind.value}] {item.goal_text}" for item in items]
    return _bullets(lines, "None.")


def _unanswered_questions(session: Session, user_id: str) -> str:
    questions = session.scalars(
        select(FollowUpQuestion.question_text)
        .where(FollowUpQuestion.user_id == user_id, FollowUpQuestion.answered.is_(False))
        .order_by(FollowUpQuestion.asked_at.desc())
        .limit(UNANSWERED_QUESTION_LIMIT)
    )
    return _bullets(list(questions), "None.")
