"""The owner's review queue: proposed scripts, decisions, and the work they start."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timezone
from typing import Annotated, Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session, selectinload

from app.models import (
    ReviewItem,
    ReviewItemStatus,
    ReviewJob,
    ReviewJobStatus,
    ReviewProject,
    ReviewVideo,
)

ProjectSlug = Literal["market_lore", "how_to_human"]
PROJECT_NAMES: dict[str, str] = {
    "market_lore": "Market Lore",
    "how_to_human": "How to Human",
}
BUILD_VIDEO = "build_video"
REVISE_VIDEO = "revise_video"
RENDER_FINAL = "render_final"
ALL_JOBS = (BUILD_VIDEO, REVISE_VIDEO, RENDER_FINAL)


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


Fraction = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]


class Mark(_Text):
    """Something the owner tapped (one point) or circled (many) on a paused draft."""

    seconds: float = Field(ge=0, le=600, allow_inf_nan=False)
    # Across and down the picture, each from 0 to 1.
    points: list[tuple[Fraction, Fraction]] = Field(min_length=1, max_length=200)
    text: str = Field(min_length=1, max_length=500)


class DraftFeedback(_Text):
    marks: list[Mark] = Field(default_factory=list, max_length=40)
    overall: str = Field(default="", max_length=4000)

    @model_validator(mode="after")
    def _says_something(self) -> DraftFeedback:
        if not self.marks and not self.overall:
            raise ValueError("Add a note first")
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
            .options(
                selectinload(ReviewItem.project),
                selectinload(ReviewItem.job),
                selectinload(ReviewItem.video),
            )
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
    """Undo a decision, unless its video is being made or finished."""

    item = _get_item(session, user_id, item_id)
    if item.status == ReviewItemStatus.PROPOSED.value:
        return item
    removed = session.execute(
        delete(ReviewJob)
        .where(
            ReviewJob.item_id == item.id,
            ReviewJob.kind == BUILD_VIDEO,
            ReviewJob.status.in_([ReviewJobStatus.QUEUED.value, ReviewJobStatus.FAILED.value]),
        )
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


def send_notes(
    session: Session, user_id: str, item_id: str, version: int, feedback: DraftFeedback
) -> ReviewItem:
    """Ask for the next version of a draft. Until that starts, sending again replaces the notes."""

    item = _get_item(session, user_id, item_id)
    noted = session.execute(
        update(ReviewVideo)
        .where(ReviewVideo.item_id == item.id, ReviewVideo.version == version)
        .values(feedback=feedback.model_dump(mode="json"))
        .execution_options(synchronize_session=False)
    )
    queued = session.execute(
        update(ReviewJob)
        .where(ReviewJob.item_id == item.id, ReviewJob.status != ReviewJobStatus.RUNNING.value)
        .values(
            kind=REVISE_VIDEO,
            status=ReviewJobStatus.QUEUED.value,
            error=None,
            created_at=datetime.now(timezone.utc),
        )
        .execution_options(synchronize_session=False)
    )
    if noted.rowcount == 0 or queued.rowcount == 0:
        session.rollback()
        raise ReviewConflictError("This draft has moved on. Refresh to see the latest.")
    session.expire_all()
    return _saved(session, item)


def request_final(session: Session, user_id: str, item_id: str, version: int) -> ReviewItem:
    """Ask for the full-size version of the draft the owner just watched."""

    item = _get_item(session, user_id, item_id)
    watched = item.video is not None and item.video.version == version
    settled = [ReviewJobStatus.DONE.value, ReviewJobStatus.FAILED.value]
    queued = session.execute(
        update(ReviewJob)
        .where(ReviewJob.item_id == item.id, ReviewJob.status.in_(settled))
        .values(
            kind=RENDER_FINAL,
            status=ReviewJobStatus.QUEUED.value,
            error=None,
            created_at=datetime.now(timezone.utc),
        )
        .execution_options(synchronize_session=False)
    )
    if not watched or queued.rowcount == 0:
        session.rollback()
        raise ReviewConflictError("This draft has moved on. Refresh to see the latest.")
    session.expire_all()
    return _saved(session, item)


def next_job(session: Session, user_id: str, kinds: Sequence[str]) -> Optional[ReviewJob]:
    return session.scalar(
        select(ReviewJob)
        .join(ReviewJob.item)
        .where(
            ReviewJob.user_id == user_id,
            ReviewJob.kind.in_(kinds),
            ReviewJob.status == ReviewJobStatus.QUEUED.value,
            ReviewItem.status == ReviewItemStatus.APPROVED.value,
        )
        .order_by(ReviewJob.created_at)
        .limit(1)
    )


def claim_next_build(
    session: Session, user_id: str, kinds: Sequence[str] = ALL_JOBS
) -> Optional[ReviewJob]:
    """Start the longest-waiting job, or return None if there is none."""

    job = next_job(session, user_id, kinds)
    if job is None or not _set_job(
        session, job, ReviewJobStatus.QUEUED, ReviewJobStatus.RUNNING
    ):
        session.rollback()
        return None
    session.commit()
    session.refresh(job)
    return job


def finish_build(session: Session, job: ReviewJob, video: bytes, notes: str) -> None:
    if not _set_job(session, job, ReviewJobStatus.RUNNING, ReviewJobStatus.DONE):
        session.rollback()
        raise ReviewConflictError("This build is no longer running.")
    replaced = session.execute(
        update(ReviewVideo)
        .where(ReviewVideo.item_id == job.item_id)
        .values(
            data=video,
            notes=notes,
            version=ReviewVideo.version + 1,
            created_at=datetime.now(timezone.utc),
        )
        .execution_options(synchronize_session=False)
    )
    if replaced.rowcount == 0:
        session.add(ReviewVideo(user_id=job.user_id, item_id=job.item_id, data=video, notes=notes))
    session.commit()
    session.expire_all()


def finish_final(session: Session, job: ReviewJob) -> None:
    if not _set_job(session, job, ReviewJobStatus.RUNNING, ReviewJobStatus.DONE):
        session.rollback()
        raise ReviewConflictError("This render is no longer running.")
    session.commit()
    session.expire_all()


def fail_build(session: Session, job: ReviewJob, reason: str) -> None:
    _set_job(session, job, ReviewJobStatus.RUNNING, ReviewJobStatus.FAILED, reason)
    session.commit()
    session.expire_all()


def fail_interrupted_builds(session: Session, user_id: str) -> int:
    """Mark builds that a crash or restart cut off. Only call when no build is running."""

    interrupted = session.execute(
        update(ReviewJob)
        .where(ReviewJob.user_id == user_id, ReviewJob.status == ReviewJobStatus.RUNNING.value)
        .values(status=ReviewJobStatus.FAILED.value, error="The build was cut off partway.")
        .execution_options(synchronize_session=False)
    )
    session.commit()
    session.expire_all()
    return interrupted.rowcount


def get_video(session: Session, user_id: str, item_id: str) -> bytes:
    data = session.scalar(
        select(ReviewVideo.data).where(
            ReviewVideo.item_id == item_id, ReviewVideo.user_id == user_id
        )
    )
    if data is None:
        raise ReviewItemNotFoundError("That video does not exist.")
    return data


def _set_job(
    session: Session,
    job: ReviewJob,
    expected: ReviewJobStatus,
    status: ReviewJobStatus,
    error: Optional[str] = None,
) -> bool:
    changed = session.execute(
        update(ReviewJob)
        .where(ReviewJob.id == job.id, ReviewJob.status == expected.value)
        .values(status=status.value, error=error)
        .execution_options(synchronize_session=False)
    )
    return changed.rowcount == 1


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
