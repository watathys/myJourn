"""Phone-call support: the call mode setting and the endpoints the phone agent uses."""

from datetime import date

import pytest
from app.ai.call_prompts import CallMode, build_call_instructions, build_opening_line
from app.ai.schemas import DailyAIResult, GeneratedFollowUpQuestion
from app.api.dependencies import get_journal_ai, set_test_user_id
from app.config import Settings, get_settings
from app.constants import ASSISTANT_NAME
from app.main import app
from app.models import JournalEntry, MissionStatement, QuestionDimension, User
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

AGENT_KEY = "test-call-agent-key"
AGENT_HEADERS = {"X-Call-Agent-Key": AGENT_KEY}


class CallAI:
    def __init__(self) -> None:
        self.user_prompts: list[str] = []

    def process(self, *, system_prompt: str, user_prompt: str) -> DailyAIResult:
        self.user_prompts.append(user_prompt)
        return DailyAIResult(
            praise_message=None,
            formatted_narrative="I felt drained and noticed scrolling at night doesn't help.",
            alignment_summary="What I'm Working On\n\nWinding down without my phone.",
            context_summary="Drained; scrolls reels at night to recharge.",
            completed_goal_ids=[],
            follow_up_questions=[
                GeneratedFollowUpQuestion(
                    question_text="What could you do instead of scrolling tonight?",
                    dimension=QuestionDimension.MENTAL,
                ),
                GeneratedFollowUpQuestion(
                    question_text="When do you feel most rested?",
                    dimension=QuestionDimension.PHYSICAL,
                ),
            ],
            answered_follow_up_question_ids=[],
        )


@pytest.fixture
def call_ai(client: TestClient) -> CallAI:
    ai = CallAI()
    app.dependency_overrides[get_journal_ai] = lambda: ai
    app.dependency_overrides[get_settings] = lambda: Settings(call_agent_secret=AGENT_KEY)
    return ai


@pytest.fixture
def user_id(client: TestClient) -> str:
    created = client.post("/api/users").json()["id"]
    set_test_user_id(created)
    return created


# --- call instructions -------------------------------------------------------


@pytest.mark.parametrize("mode", list(CallMode))
def test_every_mode_shares_safety_and_honesty_rules(mode: CallMode) -> None:
    instructions = build_call_instructions(mode)

    assert ASSISTANT_NAME in instructions
    assert "988" in instructions
    assert "Never name a specific study" in instructions
    assert "5 to 8 minutes" in instructions


def test_companion_mode_does_not_dig_or_advise() -> None:
    instructions = build_call_instructions(CallMode.COMPANION)

    assert "Do not give advice" in instructions
    assert "root cause" not in instructions


def test_coach_mode_digs_for_one_root_cause_and_next_step() -> None:
    instructions = build_call_instructions(CallMode.COACH)

    assert "root cause" in instructions
    assert "one small, concrete next step" in instructions


def test_opening_line_says_it_is_an_ai_and_is_recorded() -> None:
    line = build_opening_line(CallMode.JOURNAL)

    assert ASSISTANT_NAME in line
    assert "AI" in line
    assert "journal" in line


# --- call mode setting ---------------------------------------------------------


def test_call_mode_defaults_to_journal(client: TestClient, user_id: str) -> None:
    response = client.get(f"/api/users/{user_id}/call-settings")

    assert response.status_code == 200
    body = response.json()
    assert body["call_mode"] == "journal"
    assert {option["value"] for option in body["options"]} == {"journal", "companion", "coach"}


def test_call_mode_can_be_changed(client: TestClient, user_id: str, session: Session) -> None:
    response = client.put(f"/api/users/{user_id}/call-settings", json={"call_mode": "coach"})

    assert response.status_code == 200
    assert response.json()["call_mode"] == "coach"
    assert session.get(User, user_id).call_mode == "coach"


def test_unknown_call_mode_is_rejected(client: TestClient, user_id: str) -> None:
    response = client.put(f"/api/users/{user_id}/call-settings", json={"call_mode": "therapy"})

    assert response.status_code == 422


# --- agent authentication ----------------------------------------------------------


def test_brief_requires_the_agent_key(client: TestClient, call_ai: CallAI, user_id: str) -> None:
    missing = client.get("/api/calls/brief", params={"user_id": user_id})
    wrong = client.get(
        "/api/calls/brief", params={"user_id": user_id}, headers={"X-Call-Agent-Key": "nope"}
    )

    assert missing.status_code == 401
    assert wrong.status_code == 401


def test_agent_endpoints_are_off_when_no_key_is_configured(
    client: TestClient, user_id: str
) -> None:
    app.dependency_overrides[get_settings] = lambda: Settings(call_agent_secret=None)

    response = client.get("/api/calls/brief", params={"user_id": user_id}, headers=AGENT_HEADERS)

    assert response.status_code == 503


def test_brief_for_unknown_user_is_404(client: TestClient, call_ai: CallAI) -> None:
    response = client.get(
        "/api/calls/brief", params={"user_id": "no-such-user"}, headers=AGENT_HEADERS
    )

    assert response.status_code == 404


# --- call brief ------------------------------------------------------------------


def test_brief_carries_mode_instructions_and_context(
    client: TestClient, call_ai: CallAI, user_id: str, session: Session
) -> None:
    session.get(User, user_id).call_mode = "coach"
    session.add(MissionStatement(user_id=user_id, statement_text="Be present with family."))
    session.add(
        JournalEntry(
            user_id=user_id,
            date=date(2026, 12, 1),
            raw_transcript="raw",
            formatted_narrative="narrative",
            alignment_summary="summary",
            context_summary="Sister said people without jobs are pathetic.",
            follow_up_questions=[],
        )
    )
    session.commit()

    response = client.get("/api/calls/brief", params={"user_id": user_id}, headers=AGENT_HEADERS)

    assert response.status_code == 200
    brief = response.json()
    assert brief["assistant_name"] == ASSISTANT_NAME
    assert brief["call_mode"] == "coach"
    assert "root cause" in brief["instructions"]
    assert brief["opening_line"] == build_opening_line(CallMode.COACH)
    assert "Be present with family." in brief["instructions"]
    assert "Sister said people without jobs are pathetic." in brief["instructions"]


# --- call transcript -------------------------------------------------------------


def test_transcript_becomes_a_journal_entry(
    client: TestClient, call_ai: CallAI, user_id: str, session: Session
) -> None:
    payload = {
        "user_id": user_id,
        "date": "2026-12-09",
        "turns": [
            {"speaker": "agent", "text": "How did today go?"},
            {"speaker": "caller", "text": "I feel drained."},
            {"speaker": "agent", "text": "What do you do to recharge?"},
            {"speaker": "caller", "text": "I scroll reels at night."},
        ],
    }

    response = client.post("/api/calls/transcript", json=payload, headers=AGENT_HEADERS)

    assert response.status_code == 201
    entry = session.scalars(select(JournalEntry).where(JournalEntry.user_id == user_id)).one()
    assert response.json()["journal_entry_id"] == entry.id
    assert entry.raw_transcript == (
        f"{ASSISTANT_NAME}: How did today go?\n"
        "Me: I feel drained.\n"
        f"{ASSISTANT_NAME}: What do you do to recharge?\n"
        "Me: I scroll reels at night."
    )
    assert entry.formatted_narrative.startswith("I felt drained")


def test_transcript_without_anything_the_caller_said_is_rejected(
    client: TestClient, call_ai: CallAI, user_id: str
) -> None:
    payload = {
        "user_id": user_id,
        "date": "2026-12-09",
        "turns": [{"speaker": "agent", "text": "Hello? Are you there?"}],
    }

    response = client.post("/api/calls/transcript", json=payload, headers=AGENT_HEADERS)

    assert response.status_code == 422


def test_transcript_requires_the_agent_key(
    client: TestClient, call_ai: CallAI, user_id: str
) -> None:
    payload = {
        "user_id": user_id,
        "date": "2026-12-09",
        "turns": [{"speaker": "caller", "text": "Hi"}],
    }

    response = client.post("/api/calls/transcript", json=payload)

    assert response.status_code == 401
