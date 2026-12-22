"""The owner's review queue: proposed scripts, decisions, and the work they start."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session, selectinload

from app.models import (
    ReviewItem,
    ReviewItemStatus,
    ReviewJob,
    ReviewJobStatus,
    ReviewProject,
)

ProjectSlug = Literal["market_lore", "how_to_human"]
PROJECT_NAMES: dict[str, str] = {
    "market_lore": "Market Lore",
    "how_to_human": "How to Human",
}
BUILD_VIDEO = "build_video"


class ReviewItemNotFoundError(LookupError):
    pass


class ReviewConflictError(RuntimeError):
    """The item is no longer in a state that allows this decision."""


class _Text(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")


class Hook(_Text):
    label: str = Field(min_length=1, max_length=10)
    text: str = Field(min_length=1, max_length=400)


class Source(_Text):
    claim: str = Field(min_length=1, max_length=600)
    name: str = Field(min_length=1, max_length=200)
    url: str = Field(min_length=1, max_length=1000)

    @field_validator("url")
    @classmethod
    def _only_web_links(cls, value: str) -> str:
        if not value.startswith(("https://", "http://")):
            raise ValueError("A source link must start with http:// or https://")
        return value


class ScriptContent(_Text):
    body: str = Field(min_length=1, max_length=5000)
    why: str = Field(min_length=1, max_length=1000)
    title_card: Optional[str] = Field(default=None, max_length=200)
    caption: Optional[str] = Field(default=None, max_length=400)
    hooks: list[Hook] = Field(default_factory=list, max_length=6)
    sources: list[Source] = Field(default_factory=list, max_length=20)
    simplifications: list[str] = Field(default_factory=list, max_length=20)


class Proposal(_Text):
    project: ProjectSlug
    title: str = Field(min_length=1, max_length=200)
    content: ScriptContent

    @model_validator(mode="after")
    def _has_what_its_format_needs(self) -> Proposal:
        required = {
            "market_lore": ("hooks", "sources"),
            "how_to_human": ("title_card", "caption"),
        }[self.project]
        missing = [field for field in required if not getattr(self.content, field)]
        if missing:
            raise ValueError(f"A {PROJECT_NAMES[self.project]} script needs: {', '.join(missing)}")
        return self


class ProposalBatch(_Text):
    proposals: list[Proposal] = Field(min_length=1, max_length=50)


def add_proposals(session: Session, user_id: str, batch: ProposalBatch) -> list[ReviewItem]:
    """Save new proposals, skipping any whose title that project already has."""

    added = []
    for proposal in batch.proposals:
        project = _get_or_create_project(session, user_id, proposal.project)
        duplicate = session.scalar(
            select(ReviewItem.id).where(
                ReviewItem.project_id == project.id, ReviewItem.title == proposal.title
            )
        )
        if duplicate:
            continue
        item = ReviewItem(
            user_id=user_id,
            project=project,
            title=proposal.title,
            content=proposal.content.model_dump(),
            status=ReviewItemStatus.PROPOSED.value,
        )
        session.add(item)
        session.flush()
        added.append(item)
    session.commit()
    return added


def list_items(session: Session, user_id: str) -> list[ReviewItem]:
    return list(
        session.scalars(
            select(ReviewItem)
            .where(ReviewItem.user_id == user_id)
            .join(ReviewItem.project)
            .options(selectinload(ReviewItem.project), selectinload(ReviewItem.job))
            .order_by(ReviewItem.created_at.desc(), ReviewProject.name.desc(), ReviewItem.title)
        )
    )


def edit_script(
    session: Session, user_id: str, item_id: str, changes: dict[str, Any]
) -> ReviewItem:
    """Apply the owner's edits; the result must still be a complete script."""

    item = _get_item(session, user_id, item_id)
    title = changes.get("title", item.title)
    content = {**item.content, **{k: v for k, v in changes.items() if k != "title"}}
    edited = Proposal.model_validate(
        {"project": item.project.slug, "title": title, "content": content}
    )
    _move(
        session,
        item,
        ReviewItemStatus.PROPOSED,
        {"title": edited.title, "content": edited.content.model_dump()},
    )
    return _saved(session, item)


def approve(session: Session, user_id: str, item_id: str) -> ReviewItem:
    item = _get_item(session, user_id, item_id)
    _move(session, item, ReviewItemStatus.PROPOSED, _decision(ReviewItemStatus.APPROVED))
    session.add(
        ReviewJob(
            user_id=user_id,
            item_id=item.id,
            kind=BUILD_VIDEO,
            status=ReviewJobStatus.QUEUED.value,
        )
    )
    return _saved(session, item)


def reject(session: Session, user_id: str, item_id: str, reason: Optional[str]) -> ReviewItem:
    item = _get_item(session, user_id, item_id)
    _move(session, item, ReviewItemStatus.PROPOSED, _decision(ReviewItemStatus.REJECTED, reason))
    return _saved(session, item)


def reopen(session: Session, user_id: str, item_id: str) -> ReviewItem:
    """Undo a decision, unless its video has already started."""

    item = _get_item(session, user_id, item_id)
    if item.status == ReviewItemStatus.PROPOSED.value:
        return item
    removed = session.execute(
        delete(ReviewJob)
        .where(ReviewJob.item_id == item.id, ReviewJob.status == ReviewJobStatus.QUEUED.value)
        .execution_options(synchronize_session=False)
    )
    if item.status == ReviewItemStatus.APPROVED.value and removed.rowcount == 0:
        session.rollback()
        raise ReviewConflictError("This video has already started, so it can't be undone.")
    undecided = {
        "status": ReviewItemStatus.PROPOSED.value,
        "decided_at": None,
        "decision_note": None,
    }
    _move(session, item, ReviewItemStatus(item.status), undecided)
    return _saved(session, item)


def _get_or_create_project(session: Session, user_id: str, slug: str) -> ReviewProject:
    project = session.scalar(
        select(ReviewProject).where(ReviewProject.user_id == user_id, ReviewProject.slug == slug)
    )
    if project is None:
        project = ReviewProject(user_id=user_id, slug=slug, name=PROJECT_NAMES[slug])
        session.add(project)
        session.flush()
    return project


def _get_item(session: Session, user_id: str, item_id: str) -> ReviewItem:
    item = session.scalar(
        select(ReviewItem).where(ReviewItem.id == item_id, ReviewItem.user_id == user_id)
    )
    if item is None:
        raise ReviewItemNotFoundError("That review item does not exist.")
    return item


def _decision(status: ReviewItemStatus, note: Optional[str] = None) -> dict[str, Any]:
    return {
        "status": status.value,
        "decided_at": datetime.now(timezone.utc),
        "decision_note": (note or "").strip() or None,
    }


def _move(
    session: Session, item: ReviewItem, expected: ReviewItemStatus, values: dict[str, Any]
) -> None:
    """Update the item only if nothing else has decided it since it was read."""

    moved = session.execute(
        update(ReviewItem)
        .where(ReviewItem.id == item.id, ReviewItem.status == expected.value)
        .values(**values)
        .execution_options(synchronize_session=False)
    )
    if moved.rowcount == 0:
        session.rollback()
        raise ReviewConflictError("This was already decided. Refresh to see the latest.")


def _saved(session: Session, item: ReviewItem) -> ReviewItem:
    session.commit()
    session.expire(item)
    return item
