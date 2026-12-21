"""Routes for phone calls: the user's call mode setting and the phone agent's endpoints.

The user edits their call mode with their normal login. The phone agent (an
external service with no user login) authenticates with a shared secret in the
X-Call-Agent-Key header and names the user it is calling.
"""

from __future__ import annotations

import hmac
import logging
from collections.abc import Generator
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.ai.call_prompts import CALL_MODE_DESCRIPTIONS, CALL_MODE_LABELS, CallMode
from app.ai.client import JournalAI
from app.api.dependencies import get_current_user_id, get_journal_ai
from app.config import Settings, get_settings
from app.constants import ASSISTANT_NAME
from app.db import get_db
from app.models import User
from app.rls import bind_user_rls
from app.schemas import (
    CallBriefResponse,
    CallModeOption,
    CallSettingsResponse,
    CallTranscriptRequest,
    CallTranscriptResponse,
    PhoneCallResponse,
    SyncPhoneCallRequest,
    UpdateCallSettingsRequest,
)
from app.services.atonom_calls import (
    CallInProgressError,
    CallsNotConfiguredError,
    normalize_phone_number,
    start_call,
    sync_call,
)
from app.services.atonom_client import AtonomAPI, AtonomClient, AtonomError
from app.services.phone_calls import (
    TranscriptTurn,
    build_call_brief,
    save_call_transcript,
    user_call_mode,
)

logger = logging.getLogger(__name__)

router = APIRouter()
DbSession = Annotated[Session, Depends(get_db)]
AppSettings = Annotated[Settings, Depends(get_settings)]
CurrentUserId = Annotated[str, Depends(get_current_user_id)]


def require_call_agent(
    settings: AppSettings,
    x_call_agent_key: Annotated[Optional[str], Header()] = None,
) -> None:
    """Allow the request only when it carries the configured phone-agent secret."""

    expected = (settings.call_agent_secret or "").strip()
    if not expected:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Phone calls are not configured",
        )
    if not x_call_agent_key or not hmac.compare_digest(
        x_call_agent_key.encode(), expected.encode()
    ):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid agent key")


CallAgent = Annotated[None, Depends(require_call_agent)]


def get_atonom_api(settings: AppSettings) -> Generator[Optional[AtonomAPI], None, None]:
    """An Atonom client when an API key is set, else None."""

    if not settings.atonom_api_key:
        yield None
        return
    client = AtonomClient(settings.atonom_api_key, settings.atonom_api_url)
    try:
        yield client
    finally:
        client.close()


AtonomDep = Annotated[Optional[AtonomAPI], Depends(get_atonom_api)]


def _call_settings(user: User, settings: Settings) -> CallSettingsResponse:
    return CallSettingsResponse(
        call_mode=user_call_mode(user),
        phone_e164=user.phone_e164,
        calls_available=settings.atonom_configured,
        options=[
            CallModeOption(
                value=mode,
                label=CALL_MODE_LABELS[mode],
                description=CALL_MODE_DESCRIPTIONS[mode],
            )
            for mode in CallMode
        ],
    )


def _parse_phone(raw: str) -> Optional[str]:
    if not raw.strip():
        return None
    try:
        return normalize_phone_number(raw)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _load_user(session: Session, user_id: str) -> User:
    user = session.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    return user


@router.get("/users/{user_id}/call-settings", response_model=CallSettingsResponse)
def get_call_settings(
    user_id: str, current_user_id: CurrentUserId, session: DbSession, settings: AppSettings
) -> CallSettingsResponse:
    return _call_settings(_load_user(session, current_user_id), settings)


@router.put("/users/{user_id}/call-settings", response_model=CallSettingsResponse)
def update_call_settings(
    user_id: str,
    payload: UpdateCallSettingsRequest,
    current_user_id: CurrentUserId,
    session: DbSession,
    settings: AppSettings,
) -> CallSettingsResponse:
    user = _load_user(session, current_user_id)
    if payload.call_mode is not None:
        user.call_mode = payload.call_mode.value
    if payload.phone is not None:
        user.phone_e164 = _parse_phone(payload.phone)
    session.commit()
    return _call_settings(user, settings)


@router.post(
    "/users/{user_id}/calls",
    response_model=PhoneCallResponse,
    status_code=status.HTTP_201_CREATED,
)
def start_phone_call(
    user_id: str,
    current_user_id: CurrentUserId,
    session: DbSession,
    settings: AppSettings,
    api: AtonomDep,
) -> PhoneCallResponse:
    """Ask Wren to call the signed-in user's own saved number now."""

    if api is None:
        raise HTTPException(status_code=503, detail="Phone calls are not set up yet.")
    try:
        call = start_call(session=session, api=api, settings=settings, user_id=current_user_id)
    except CallsNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except CallInProgressError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="User not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except AtonomError as exc:
        logger.warning("Atonom refused to start a call: %s", exc)
        raise HTTPException(
            status_code=502, detail=f"The phone service couldn't place the call: {exc.message}"
        ) from exc
    return PhoneCallResponse.model_validate(call)


@router.post("/users/{user_id}/calls/{call_id}/sync", response_model=PhoneCallResponse)
def sync_phone_call(
    user_id: str,
    call_id: str,
    payload: SyncPhoneCallRequest,
    current_user_id: CurrentUserId,
    session: DbSession,
    settings: AppSettings,
    api: AtonomDep,
    ai: Annotated[JournalAI, Depends(get_journal_ai)],
) -> PhoneCallResponse:
    """Check on a call; once it has ended, its transcript becomes a journal entry."""

    if api is None:
        raise HTTPException(status_code=503, detail="Phone calls are not set up yet.")
    try:
        call = sync_call(
            session=session,
            api=api,
            ai=ai,
            settings=settings,
            user_id=current_user_id,
            call_id=call_id,
            entry_date=payload.date,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="Call not found") from exc
    except AtonomError as exc:
        logger.warning("Atonom error while syncing call %s: %s", call_id, exc)
        raise HTTPException(
            status_code=502, detail=f"The phone service didn't respond: {exc.message}"
        ) from exc
    return PhoneCallResponse.model_validate(call)


@router.get("/calls/brief", response_model=CallBriefResponse)
def get_call_brief(
    _agent: CallAgent,
    session: DbSession,
    user_id: Annotated[str, Query(min_length=1, max_length=64)],
) -> CallBriefResponse:
    bind_user_rls(session, user_id)
    try:
        brief = build_call_brief(session, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="User not found") from exc
    return CallBriefResponse(
        user_id=brief.user_id,
        assistant_name=ASSISTANT_NAME,
        call_mode=brief.call_mode,
        opening_line=brief.opening_line,
        instructions=brief.instructions,
    )


@router.post(
    "/calls/transcript",
    response_model=CallTranscriptResponse,
    status_code=status.HTTP_201_CREATED,
)
def post_call_transcript(
    _agent: CallAgent,
    payload: CallTranscriptRequest,
    session: DbSession,
    ai: Annotated[JournalAI, Depends(get_journal_ai)],
    settings: AppSettings,
) -> CallTranscriptResponse:
    bind_user_rls(session, payload.user_id)
    turns = [TranscriptTurn(speaker=turn.speaker, text=turn.text) for turn in payload.turns]
    try:
        result = save_call_transcript(
            session=session,
            ai=ai,
            settings=settings,
            user_id=payload.user_id,
            entry_date=payload.date,
            turns=turns,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="User not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    logger.info(
        "Saved call transcript for user %s as entry %s",
        payload.user_id,
        result.journal_entry.id,
    )
    return CallTranscriptResponse(
        journal_entry_id=result.journal_entry.id, date=result.journal_entry.date
    )
