"""Wren's calls through Atonom: phone numbers, starting calls, and saving finished calls."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import httpx
import pytest
from app.ai.schemas import DailyAIResult, GeneratedFollowUpQuestion
from app.api.call_routes import get_atonom_api
from app.api.dependencies import get_journal_ai, set_test_user_id
from app.config import Settings, get_settings
from app.main import app
from app.models import JournalEntry, PhoneCall, QuestionDimension, User
from app.services.atonom_calls import (
    GIVE_UP_AFTER,
    conversation_turns,
    normalize_phone_number,
)
from app.services.atonom_client import AtonomClient, AtonomError
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

# Settings below use the env names (ATONOM_SECRET=...) so a developer's real .env can't win.
EMPLOYEE_ID = "ce_wren"
USER_PHONE = "+15551234567"


class FakeAtonom:
    def __init__(self) -> None:
        self.prompts: list[str] = []
        self.dialled: list[str] = []
        self.conversations: list[dict] = []
        self.fail_with: Optional[AtonomError] = None

    def update_cloud_employee(self, employee_id: str, changes: dict[str, Any]) -> dict:
        assert employee_id == EMPLOYEE_ID
        self.prompts.append(changes["prompt"])
        return {"id": employee_id}

    def start_outbound_call(self, employee_id: str, to_e164: str) -> None:
        if self.fail_with:
            raise self.fail_with
        self.dialled.append(to_e164)

    def list_conversations(self, *, channel: str, limit: int = 20) -> list[dict]:
        assert channel == "outbound_phone"
        return [{k: v for k, v in c.items() if k != "transcript"} for c in self.conversations]

    def get_conversation(self, conversation_id: str) -> dict:
        return next(c for c in self.conversations if c["id"] == conversation_id)


class JournalFakeAI:
    def process(self, *, system_prompt: str, user_prompt: str) -> DailyAIResult:
        return DailyAIResult(
            praise_message=None,
            formatted_narrative="I talked with Wren about feeling drained.",
            alignment_summary="What I'm Working On\n\nRest better.",
            context_summary="Drained after work.",
            completed_goal_ids=[],
            follow_up_questions=[
                GeneratedFollowUpQuestion(
                    question_text="What helps you rest?", dimension=QuestionDimension.MENTAL
                ),
                GeneratedFollowUpQuestion(
                    question_text="How did you sleep?", dimension=QuestionDimension.PHYSICAL
                ),
            ],
            answered_follow_up_question_ids=[],
        )


def _conversation(
    conv_id: str,
    *,
    to: str = USER_PHONE,
    started: datetime,
    status: str = "closed",
    transcript: Optional[list[dict]] = None,
) -> dict:
    return {
        "id": conv_id,
        "status": status,
        "cloud_employee_ids": [EMPLOYEE_ID],
        "created_timestamp": started.isoformat(),
        "channel_data": {
            "kind": "outbound_phone",
            "to_number": to,
            "start_timestamp": started.isoformat().replace("+00:00", "Z"),
        },
        "transcript": transcript or [],
    }


def _turn(role: str, body: str, kind: str = "message") -> dict:
    return {"role": role, "offset_ms": 0, "message": {"kind": kind, "body": body}}


@pytest.fixture
def atonom(client: TestClient) -> FakeAtonom:
    fake = FakeAtonom()
    app.dependency_overrides[get_atonom_api] = lambda: fake
    app.dependency_overrides[get_journal_ai] = lambda: JournalFakeAI()
    app.dependency_overrides[get_settings] = lambda: Settings(
        ATONOM_SECRET="sk_test", ATONOM_CLOUD_EMPLOYEE_ID=EMPLOYEE_ID
    )
    return fake


@pytest.fixture
def user_id(client: TestClient, session: Session) -> str:
    created = client.post("/api/users").json()["id"]
    set_test_user_id(created)
    return created


@pytest.fixture
def phone_user(user_id: str, session: Session) -> str:
    session.get(User, user_id).phone_e164 = USER_PHONE
    session.commit()
    return user_id


def _start(client: TestClient, user_id: str) -> Any:
    return client.post(f"/api/users/{user_id}/calls")


def _sync(client: TestClient, user_id: str, call_id: str, day: str = "2026-12-20") -> Any:
    return client.post(f"/api/users/{user_id}/calls/{call_id}/sync", json={"date": day})


# --- phone numbers ----------------------------------------------------------------


@pytest.mark.parametrize(
    ("typed", "expected"),
    [
        ("(555) 123-4567", "+15551234567"),
        ("1-555-123-4567", "+15551234567"),
        ("+44 20 7946 0958", "+442079460958"),
    ],
)
def test_phone_numbers_are_normalized_to_e164(typed: str, expected: str) -> None:
    assert normalize_phone_number(typed) == expected


@pytest.mark.parametrize("typed", ["123", "+0123456789", "not a number"])
def test_incomplete_phone_numbers_are_rejected(typed: str) -> None:
    with pytest.raises(ValueError):
        normalize_phone_number(typed)


def test_phone_number_is_saved_and_cleared_in_call_settings(
    client: TestClient, atonom: FakeAtonom, user_id: str
) -> None:
    endpoint = f"/api/users/{user_id}/call-settings"

    saved = client.put(endpoint, json={"phone": "(555) 123-4567"})
    cleared = client.put(endpoint, json={"phone": ""})

    assert saved.status_code == 200
    assert saved.json()["phone_e164"] == USER_PHONE
    assert saved.json()["calls_available"] is True
    assert saved.json()["call_mode"] == "journal"
    assert cleared.json()["phone_e164"] is None


def test_bad_phone_number_is_a_422(client: TestClient, atonom: FakeAtonom, user_id: str) -> None:
    response = client.put(f"/api/users/{user_id}/call-settings", json={"phone": "123"})

    assert response.status_code == 422


def test_calls_unavailable_without_atonom_setup(client: TestClient, user_id: str) -> None:
    app.dependency_overrides[get_settings] = lambda: Settings(
        ATONOM_SECRET=None, ATONOM_CLOUD_EMPLOYEE_ID=None
    )

    body = client.get(f"/api/users/{user_id}/call-settings").json()

    assert body["calls_available"] is False


# --- starting a call -------------------------------------------------------------


def test_start_call_writes_the_brief_and_dials_the_users_own_number(
    client: TestClient, atonom: FakeAtonom, phone_user: str, session: Session
) -> None:
    session.get(User, phone_user).call_mode = "coach"
    session.commit()

    response = _start(client, phone_user)

    assert response.status_code == 201
    assert response.json()["status"] == "dialing"
    assert response.json()["call_mode"] == "coach"
    assert atonom.dialled == [USER_PHONE]
    assert "root cause" in atonom.prompts[0]
    assert "START THE CALL" in atonom.prompts[0]


def test_start_call_needs_a_phone_number(
    client: TestClient, atonom: FakeAtonom, user_id: str
) -> None:
    response = _start(client, user_id)

    assert response.status_code == 422
    assert atonom.dialled == []


def test_start_call_is_unavailable_until_atonom_is_set_up(
    client: TestClient, atonom: FakeAtonom, phone_user: str
) -> None:
    app.dependency_overrides[get_settings] = lambda: Settings(
        ATONOM_SECRET="sk_test", ATONOM_CLOUD_EMPLOYEE_ID=None
    )

    response = _start(client, phone_user)

    assert response.status_code == 503


def test_a_second_call_while_one_is_active_is_refused(
    client: TestClient, atonom: FakeAtonom, phone_user: str
) -> None:
    first = _start(client, phone_user)
    second = _start(client, phone_user)

    assert first.status_code == 201
    assert second.status_code == 409
    assert atonom.dialled == [USER_PHONE]


def test_atonom_refusing_the_call_is_a_502_and_logs_a_failed_call(
    client: TestClient, atonom: FakeAtonom, phone_user: str, session: Session
) -> None:
    atonom.fail_with = AtonomError(422, "No phone number is assigned to this cloud employee")

    response = _start(client, phone_user)

    assert response.status_code == 502
    assert "No phone number" in response.json()["detail"]
    call = session.scalars(select(PhoneCall)).one()
    assert call.status == "failed"


# --- syncing a call ----------------------------------------------------------------


def test_sync_before_atonom_creates_the_conversation_keeps_dialing(
    client: TestClient, atonom: FakeAtonom, phone_user: str
) -> None:
    call_id = _start(client, phone_user).json()["id"]

    response = _sync(client, phone_user, call_id)

    assert response.json()["status"] == "dialing"


def test_sync_while_the_call_is_open_is_in_progress(
    client: TestClient, atonom: FakeAtonom, phone_user: str
) -> None:
    call_id = _start(client, phone_user).json()["id"]
    atonom.conversations.append(
        _conversation("conv_1", started=datetime.now(timezone.utc), status="open")
    )

    response = _sync(client, phone_user, call_id)

    assert response.json()["status"] == "in_progress"


def test_finished_call_becomes_a_journal_entry_on_the_users_date(
    client: TestClient, atonom: FakeAtonom, phone_user: str, session: Session
) -> None:
    call_id = _start(client, phone_user).json()["id"]
    now = datetime.now(timezone.utc)
    atonom.conversations += [
        _conversation("conv_other_number", to="+15559999999", started=now),
        _conversation("conv_old", started=now - timedelta(hours=3)),
        _conversation(
            "conv_1",
            started=now,
            status="analyzed",
            transcript=[
                _turn("cloud_employee", "Hi, it's Wren. How did today go?"),
                _turn("contact", "Honestly I feel drained."),
                _turn("cloud_employee", "lookup", kind="tool_call"),
                _turn("cloud_employee", "What do you do to recharge?"),
                _turn("contact", "I scroll reels at night."),
            ],
        ),
    ]

    response = _sync(client, phone_user, call_id, day="2026-12-19")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "saved"
    entry = session.get(JournalEntry, body["journal_entry_id"])
    assert entry.date.isoformat() == "2026-12-19"
    assert entry.raw_transcript == (
        "Wren: Hi, it's Wren. How did today go?\n"
        "Me: Honestly I feel drained.\n"
        "Wren: What do you do to recharge?\n"
        "Me: I scroll reels at night."
    )
    assert session.get(PhoneCall, call_id).conversation_id == "conv_1"


def test_syncing_a_saved_call_again_does_not_duplicate_the_entry(
    client: TestClient, atonom: FakeAtonom, phone_user: str, session: Session
) -> None:
    call_id = _start(client, phone_user).json()["id"]
    atonom.conversations.append(
        _conversation(
            "conv_1",
            started=datetime.now(timezone.utc),
            transcript=[_turn("contact", "Long day.")],
        )
    )

    _sync(client, phone_user, call_id)
    again = _sync(client, phone_user, call_id)

    assert again.json()["status"] == "saved"
    assert len(session.scalars(select(JournalEntry)).all()) == 1


def test_call_where_the_user_never_spoke_saves_nothing(
    client: TestClient, atonom: FakeAtonom, phone_user: str, session: Session
) -> None:
    call_id = _start(client, phone_user).json()["id"]
    atonom.conversations.append(
        _conversation(
            "conv_1",
            started=datetime.now(timezone.utc),
            transcript=[_turn("cloud_employee", "Hi, it's Wren. Are you there?")],
        )
    )

    response = _sync(client, phone_user, call_id)

    assert response.json()["status"] == "no_transcript"
    assert session.scalars(select(JournalEntry)).all() == []


def test_call_atonom_never_places_eventually_fails(
    client: TestClient, atonom: FakeAtonom, phone_user: str, session: Session
) -> None:
    call_id = _start(client, phone_user).json()["id"]
    call = session.get(PhoneCall, call_id)
    call.started_at = datetime.now(timezone.utc) - GIVE_UP_AFTER - timedelta(minutes=1)
    session.commit()

    response = _sync(client, phone_user, call_id)

    assert response.json()["status"] == "failed"
    assert response.json()["error"] == "Atonom never placed the call."


def test_cannot_sync_someone_elses_call(
    client: TestClient, atonom: FakeAtonom, phone_user: str, session: Session
) -> None:
    call_id = _start(client, phone_user).json()["id"]
    stranger = User()
    session.add(stranger)
    session.commit()
    set_test_user_id(stranger.id)

    response = _sync(client, stranger.id, call_id)

    assert response.status_code == 404


def test_conversation_turns_keep_only_spoken_messages() -> None:
    turns = conversation_turns(
        {
            "transcript": [
                _turn("contact", "  "),
                _turn("human_agent", "A person joined."),
                _turn("cloud_employee", "{}", kind="tool_call"),
            ]
        }
    )

    assert [(t.speaker, t.text) for t in turns] == [("agent", "A person joined.")]


# --- HTTP client -------------------------------------------------------------------


def test_client_sends_the_api_key_and_call_request() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(201)

    client = AtonomClient("sk_test", transport=httpx.MockTransport(handler))
    client.start_outbound_call(EMPLOYEE_ID, USER_PHONE)

    request = seen[0]
    assert request.headers["X-Api-Key"] == "sk_test"
    assert request.url.path == f"/beta/cloud-employees/{EMPLOYEE_ID}/channels/outbound-phone/calls"
    assert json.loads(request.content) == {"to_e164": USER_PHONE}


def test_client_turns_problem_details_into_an_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            403,
            json={"title": "Forbidden", "detail": "Sign the Public API beta agreement"},
            headers={"Content-Type": "application/problem+json"},
        )

    client = AtonomClient("sk_test", transport=httpx.MockTransport(handler))

    with pytest.raises(AtonomError) as caught:
        client.list_conversations(channel="outbound_phone")

    assert caught.value.status_code == 403
    assert caught.value.message == "Forbidden - Sign the Public API beta agreement"
