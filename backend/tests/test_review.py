"""The owner-only review tab: who gets in, and what approving a script does."""

from __future__ import annotations

from collections.abc import Generator
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import jwt
import pytest
from app.api.dependencies import get_current_user_id
from app.config import Settings, get_settings
from app.main import app
from app.models import ReviewItem, ReviewJob, User
from app.services.review import ProposalBatch, add_proposals
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

SECRET = "a-test-signing-secret-that-is-long-enough"
OWNER_EMAIL = "owner@example.com"
OWNER_ID = "owner-user"
OTHER_ID = "other-user"

MARKET_LORE = {
    "project": "market_lore",
    "title": "A shop chime",
    "content": {
        "body": "It began as a doorbell.",
        "hooks": [{"label": "A", "text": "This jingle is a doorbell."}],
        "sources": [{"claim": "It was a doorbell", "name": "Example", "url": "https://example.com/a"}],
        "simplifications": [],
        "why": "Viewers asked for it.",
    },
}
HOW_TO_HUMAN = {
    "project": "how_to_human",
    "title": "How to Reply",
    "content": {
        "title_card": "How to Reply",
        "body": "Step one: type words.",
        "caption": "Send this to someone who only likes messages",
        "why": "Texting episodes do best.",
    },
}


def _token(user_id: str, email: Optional[str], secret: str = SECRET) -> dict[str, str]:
    claims: dict[str, Any] = {
        "sub": user_id,
        "role": "authenticated",
        "exp": datetime.now(timezone.utc) + timedelta(minutes=5),
    }
    if email is not None:
        claims["email"] = email
    return {"Authorization": f"Bearer {jwt.encode(claims, secret, algorithm='HS256')}"}


OWNER = _token(OWNER_ID, OWNER_EMAIL)
OTHER = _token(OTHER_ID, "someone@example.com")


def _use_settings(owner_email: Optional[str]) -> None:
    settings = Settings(
        _env_file=None, SUPABASE_JWT_SECRET=SECRET, SUPABASE_URL=None, owner_email=owner_email
    )
    app.dependency_overrides[get_settings] = lambda: settings


@pytest.fixture
def api(client: TestClient, session: Session) -> Generator[TestClient, None, None]:
    """The real login check, so these tests cover the verified email end to end."""

    app.dependency_overrides.pop(get_current_user_id, None)
    _use_settings(OWNER_EMAIL)
    session.add_all([User(id=OWNER_ID), User(id=OTHER_ID)])
    session.commit()
    yield client


@pytest.fixture
def item_ids(api: TestClient, session: Session) -> list[str]:
    batch = ProposalBatch.model_validate({"proposals": [MARKET_LORE, HOW_TO_HUMAN]})
    return [item.id for item in add_proposals(session, OWNER_ID, batch)]


def _requests(item_id: str) -> list[tuple[str, str, Optional[dict]]]:
    return [
        ("GET", "/api/review/items", None),
        ("PATCH", f"/api/review/items/{item_id}", {"title": "Changed"}),
        ("POST", f"/api/review/items/{item_id}/approve", None),
        ("POST", f"/api/review/items/{item_id}/reject", {"reason": "no"}),
        ("POST", f"/api/review/items/{item_id}/reopen", None),
    ]


# --- who gets in ----------------------------------------------------------------


def test_owner_sees_the_review_tab(api: TestClient) -> None:
    assert api.get("/api/review/access", headers=OWNER).json() == {"enabled": True}


def test_owner_email_match_ignores_case_and_spaces(api: TestClient) -> None:
    _use_settings("  Owner@Example.com ")
    assert api.get("/api/review/access", headers=OWNER).json() == {"enabled": True}


def test_other_user_is_told_the_tab_is_off(api: TestClient) -> None:
    assert api.get("/api/review/access", headers=OTHER).json() == {"enabled": False}


@pytest.mark.parametrize(
    "headers",
    [OTHER, _token(OTHER_ID, None), _token(OTHER_ID, "")],
    ids=["another email", "no email", "blank email"],
)
def test_other_users_are_refused_every_review_request(
    api: TestClient, item_ids: list[str], session: Session, headers: dict[str, str]
) -> None:
    for method, path, body in _requests(item_ids[0]):
        response = api.request(method, path, headers=headers, json=body)
        assert response.status_code == 404, (method, path)

    session.expire_all()
    item = session.get(ReviewItem, item_ids[0])
    assert item is not None
    assert (item.status, item.title) == ("proposed", "A shop chime")
    assert session.scalars(select(ReviewJob)).all() == []


@pytest.mark.parametrize("setting", [None, "", "   "])
def test_feature_is_off_for_everyone_without_an_owner_setting(
    api: TestClient, item_ids: list[str], setting: Optional[str]
) -> None:
    _use_settings(setting)
    for headers in (OWNER, _token(OTHER_ID, "")):
        assert api.get("/api/review/access", headers=headers).json() == {"enabled": False}
        assert api.get("/api/review/items", headers=headers).status_code == 404


def test_missing_or_forged_login_is_rejected(api: TestClient) -> None:
    forged = _token(OWNER_ID, OWNER_EMAIL, secret="a-different-secret-that-is-long-enough")
    for headers in ({}, forged):
        assert api.get("/api/review/access", headers=headers).status_code == 401
        assert api.get("/api/review/items", headers=headers).status_code == 401


# --- reading and deciding -------------------------------------------------------


def test_owner_reads_proposals(api: TestClient, item_ids: list[str]) -> None:
    items = api.get("/api/review/items", headers=OWNER).json()
    assert {item["project"] for item in items} == {"market_lore", "how_to_human"}
    assert all(item["status"] == "proposed" and item["job"] is None for item in items)


def test_approving_queues_exactly_one_build(
    api: TestClient, item_ids: list[str], session: Session
) -> None:
    path = f"/api/review/items/{item_ids[0]}/approve"
    first = api.post(path, headers=OWNER)
    assert first.status_code == 200
    assert first.json()["status"] == "approved"
    assert first.json()["job"]["kind"] == "build_video"
    assert first.json()["job"]["status"] == "queued"

    assert api.post(path, headers=OWNER).status_code == 409
    assert len(session.scalars(select(ReviewJob)).all()) == 1


def test_rejecting_keeps_the_reason_and_queues_nothing(
    api: TestClient, item_ids: list[str], session: Session
) -> None:
    response = api.post(
        f"/api/review/items/{item_ids[0]}/reject", headers=OWNER, json={"reason": " Too slow "}
    )
    assert response.json()["status"] == "rejected"
    assert response.json()["decision_note"] == "Too slow"
    assert session.scalars(select(ReviewJob)).all() == []


def test_reopening_an_approval_takes_it_out_of_the_queue(
    api: TestClient, item_ids: list[str], session: Session
) -> None:
    base = f"/api/review/items/{item_ids[0]}"
    api.post(f"{base}/approve", headers=OWNER)
    reopened = api.post(f"{base}/reopen", headers=OWNER)
    assert (reopened.json()["status"], reopened.json()["job"]) == ("proposed", None)
    assert session.scalars(select(ReviewJob)).all() == []
    assert api.post(f"{base}/approve", headers=OWNER).status_code == 200


def test_cannot_reopen_once_the_build_has_started(
    api: TestClient, item_ids: list[str], session: Session
) -> None:
    base = f"/api/review/items/{item_ids[0]}"
    api.post(f"{base}/approve", headers=OWNER)
    job = session.scalars(select(ReviewJob)).one()
    job.status = "running"
    session.commit()
    assert api.post(f"{base}/reopen", headers=OWNER).status_code == 409
    assert session.get(ReviewItem, item_ids[0]).status == "approved"


def test_editing_a_script_keeps_its_sources(api: TestClient, item_ids: list[str]) -> None:
    response = api.patch(
        f"/api/review/items/{item_ids[0]}",
        headers=OWNER,
        json={"body": "A new body.", "hooks": [{"label": "A", "text": "A new hook."}]},
    )
    content = response.json()["content"]
    assert content["body"] == "A new body."
    assert content["hooks"] == [{"label": "A", "text": "A new hook."}]
    assert content["sources"][0]["url"] == "https://example.com/a"


@pytest.mark.parametrize("change", [{"body": "  "}, {"title": ""}, {"hooks": []}, {}])
def test_edits_that_would_break_the_script_are_refused(
    api: TestClient, item_ids: list[str], change: dict
) -> None:
    path = f"/api/review/items/{item_ids[0]}"
    assert api.patch(path, headers=OWNER, json=change).status_code == 422


def test_approved_scripts_cannot_be_edited(api: TestClient, item_ids: list[str]) -> None:
    path = f"/api/review/items/{item_ids[0]}"
    api.post(f"{path}/approve", headers=OWNER)
    assert api.patch(path, headers=OWNER, json={"body": "Late change"}).status_code == 409


def test_unknown_item_is_not_found(api: TestClient) -> None:
    assert api.post("/api/review/items/nope/approve", headers=OWNER).status_code == 404


# --- importing proposals --------------------------------------------------------


def test_importing_twice_does_not_duplicate(
    api: TestClient, item_ids: list[str], session: Session
) -> None:
    batch = ProposalBatch.model_validate({"proposals": [MARKET_LORE, HOW_TO_HUMAN]})
    assert add_proposals(session, OWNER_ID, batch) == []
    assert len(session.scalars(select(ReviewItem)).all()) == 2


def _without(proposal: dict, field: str) -> dict:
    content = {key: value for key, value in proposal["content"].items() if key != field}
    return {**proposal, "content": content}


@pytest.mark.parametrize(
    "bad",
    [
        _without(MARKET_LORE, "sources"),
        _without(MARKET_LORE, "hooks"),
        _without(HOW_TO_HUMAN, "title_card"),
        _without(HOW_TO_HUMAN, "caption"),
        {
            **MARKET_LORE,
            "content": {
                **MARKET_LORE["content"],
                "sources": [{"claim": "x", "name": "x", "url": "javascript:alert(1)"}],
            },
        },
    ],
    ids=["no sources", "no hooks", "no title card", "no caption", "unsafe link"],
)
def test_incomplete_proposals_are_refused(bad: dict) -> None:
    with pytest.raises(ValueError):
        ProposalBatch.model_validate({"proposals": [bad]})
