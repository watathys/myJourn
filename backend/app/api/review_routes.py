"""Routes for the private review tab. Only the account in MYJOURN_OWNER_EMAIL can use them."""

from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager
from datetime import datetime
from typing import Annotated, Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from sqlalchemy.orm import Session

from app.api.dependencies import get_current_user_id, is_owner_login
from app.db import get_db
from app.models import ReviewItem
from app.services import review

router = APIRouter(prefix="/review")

DbSession = Annotated[Session, Depends(get_db)]
CurrentUserId = Annotated[str, Depends(get_current_user_id)]
IsOwner = Annotated[bool, Depends(is_owner_login)]


def require_owner(user_id: CurrentUserId, is_owner: IsOwner) -> str:
    # 404 rather than 403, so other accounts can't tell that this exists.
    if not is_owner:
        raise HTTPException(status_code=404, detail="Not Found")
    return user_id


OwnerId = Annotated[str, Depends(require_owner)]


class ReviewAccessResponse(BaseModel):
    enabled: bool


class ReviewJobResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    kind: str
    status: str
    error: Optional[str] = None


class ReviewVideoResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    notes: str
    version: int
    feedback: Optional[review.DraftFeedback] = None
    created_at: datetime


class ReviewItemResponse(BaseModel):
    id: str
    project: str
    project_name: str
    kind: str
    title: str
    content: review.ScriptContent
    status: str
    decision_note: Optional[str] = None
    decided_at: Optional[datetime] = None
    created_at: datetime
    job: Optional[ReviewJobResponse] = None
    video: Optional[ReviewVideoResponse] = None


class EditScriptRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Optional[str] = None
    body: Optional[str] = None
    title_card: Optional[str] = None
    caption: Optional[str] = None
    hooks: Optional[list[review.Hook]] = None

    @model_validator(mode="after")
    def _require_a_change(self) -> EditScriptRequest:
        if not self.changes():
            raise ValueError("Nothing to change")
        return self

    def changes(self) -> dict[str, Any]:
        return self.model_dump(exclude_none=True)


class DraftNotesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The version being watched, so notes never land on a newer one unseen.
    version: int = Field(ge=1)
    feedback: review.DraftFeedback


class FinalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The version being watched, so a newer one is never finalised unseen.
    version: int = Field(ge=1)


class RejectRequest(BaseModel):
    reason: Optional[str] = Field(default=None, max_length=1000)


@contextmanager
def _review_errors() -> Generator[None, None, None]:
    try:
        yield
    except review.ReviewItemNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except review.ReviewConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValidationError as exc:
        detail = "; ".join(error["msg"] for error in exc.errors())
        raise HTTPException(status_code=422, detail=detail) from exc


def _response(item: ReviewItem) -> ReviewItemResponse:
    return ReviewItemResponse(
        id=item.id,
        project=item.project.slug,
        project_name=item.project.name,
        kind=item.kind,
        title=item.title,
        content=review.ScriptContent.model_validate(item.content),
        status=item.status,
        decision_note=item.decision_note,
        decided_at=item.decided_at,
        created_at=item.created_at,
        job=ReviewJobResponse.model_validate(item.job) if item.job else None,
        video=ReviewVideoResponse.model_validate(item.video) if item.video else None,
    )


@router.get("/access", response_model=ReviewAccessResponse)
def get_review_access(_user_id: CurrentUserId, is_owner: IsOwner) -> ReviewAccessResponse:
    """Whether the signed-in account has the review tab; the app asks before showing it."""

    return ReviewAccessResponse(enabled=is_owner)


@router.get("/items", response_model=list[ReviewItemResponse])
def list_review_items(owner_id: OwnerId, session: DbSession) -> list[ReviewItemResponse]:
    return [_response(item) for item in review.list_items(session, owner_id)]


@router.patch("/items/{item_id}", response_model=ReviewItemResponse)
def edit_review_item(
    item_id: str, payload: EditScriptRequest, owner_id: OwnerId, session: DbSession
) -> ReviewItemResponse:
    with _review_errors():
        return _response(review.edit_script(session, owner_id, item_id, payload.changes()))


@router.post("/items/{item_id}/approve", response_model=ReviewItemResponse)
def approve_review_item(
    item_id: str, owner_id: OwnerId, session: DbSession
) -> ReviewItemResponse:
    with _review_errors():
        return _response(review.approve(session, owner_id, item_id))


@router.post("/items/{item_id}/reject", response_model=ReviewItemResponse)
def reject_review_item(
    item_id: str, payload: RejectRequest, owner_id: OwnerId, session: DbSession
) -> ReviewItemResponse:
    with _review_errors():
        return _response(review.reject(session, owner_id, item_id, payload.reason))


@router.post("/items/{item_id}/reopen", response_model=ReviewItemResponse)
def reopen_review_item(
    item_id: str, owner_id: OwnerId, session: DbSession
) -> ReviewItemResponse:
    with _review_errors():
        return _response(review.reopen(session, owner_id, item_id))


@router.post("/items/{item_id}/notes", response_model=ReviewItemResponse)
def send_draft_notes(
    item_id: str, payload: DraftNotesRequest, owner_id: OwnerId, session: DbSession
) -> ReviewItemResponse:
    with _review_errors():
        return _response(
            review.send_notes(session, owner_id, item_id, payload.version, payload.feedback)
        )


@router.post("/items/{item_id}/final", response_model=ReviewItemResponse)
def make_final(
    item_id: str, payload: FinalRequest, owner_id: OwnerId, session: DbSession
) -> ReviewItemResponse:
    with _review_errors():
        return _response(review.request_final(session, owner_id, item_id, payload.version))


@router.get("/items/{item_id}/video", response_class=Response)
def watch_review_video(item_id: str, owner_id: OwnerId, session: DbSession) -> Response:
    with _review_errors():
        video = review.get_video(session, owner_id, item_id)
    return Response(video, media_type="video/mp4", headers={"Cache-Control": "private, no-store"})
