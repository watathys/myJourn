"""The full-size final: made from the right scene, checked against the draft, never overwriting."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

import final_video  # noqa: E402
from video_box import BuildError  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg isn't installed")

GLITCH = ",drawbox=c=red:t=fill:enable='eq(n,20)'"


def _video(place: Path, size: str, extra: str = "", seconds: int = 2) -> None:
    command = [
        "ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"testsrc=s=540x960:r=30:d={seconds}",
        "-f", "lavfi", "-i", f"sine=d={seconds}", "-vf", f"null{extra},scale={size}",
        "-pix_fmt", "yuv420p", str(place),
    ]  # fmt: skip
    subprocess.run(command, check=True)


class FakeRenderer:
    """Answers each job with the next video in line."""

    videos: list[tuple[str, int]] = []
    jobs: list[str] = []

    def __init__(self, _engine: Path, project: Path, _log: Path) -> None:
        self.project = project

    def tend(self) -> None:
        for job in (self.project / "lookdev" / "jobs").glob("*.job"):
            FakeRenderer.jobs.append(job.read_text().strip())
            extra, seconds = FakeRenderer.videos.pop(0)
            _video(self.project / "out" / "full_final.mp4", "720:1280", extra, seconds)
            job.rename(self.project / "lookdev" / "done" / job.name)
            (self.project / "lookdev" / "done" / f"{job.stem}.log").write_text("x\nOK 1s\n")

    def close(self) -> None:
        pass


@pytest.fixture
def project(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    project = tmp_path / "nightly" / "reply-abc123"
    for folder in ("out", "scripts", "lookdev/jobs", "lookdev/done"):
        (project / folder).mkdir(parents=True)
    (tmp_path / "scripts").mkdir()
    (tmp_path / "scripts" / "worker.mjs").write_text("// worker")
    _video(project / "out" / "draft.mp4", "540:960")
    scenes = [("d1", "Old", "OK 1s"), ("d2", "Reply", "OK 1s"), ("d3", "Broken", "FAILED")]
    for age, (name, scene, result) in enumerate(scenes):
        job = project / "lookdev" / "done" / f"{name}.job"
        job.write_text(f"draft {scene} short 1 noopen")
        os.utime(job, (1000 + age, 1000 + age))
        job.with_suffix(".log").write_text(f"draft 100%\n{result}\n")
    monkeypatch.setattr(final_video, "Renderer", FakeRenderer)
    monkeypatch.setattr(final_video, "POLL_SECONDS", 0)
    FakeRenderer.jobs = []
    return project


def _make(project: Path) -> Path:
    engine = project.parent.parent
    return final_video.make_final(engine, project, engine / "Finals", "reply", engine / "log")


def test_final_is_rendered_from_the_drafts_scene_without_replacing_an_older_one(
    project: Path,
) -> None:
    FakeRenderer.videos = [("", 2), ("", 2)]

    assert _make(project).name == "reply_final.mp4"
    assert _make(project).name == "reply_2_final.mp4"
    assert FakeRenderer.jobs[0] == "final Reply full 1 noopen"


def test_one_broken_frame_means_another_try(project: Path) -> None:
    FakeRenderer.videos = [(GLITCH, 2), ("", 2)]

    assert _make(project).is_file()
    assert len(FakeRenderer.jobs) == 2


@pytest.mark.parametrize(
    ("bad", "reason"),
    [((GLITCH, 2), "1 broken frame, the first at 0.7"), (("", 1), "wrong length")],
)
def test_damaged_finals_never_reach_the_finals_folder(
    project: Path, bad: tuple[str, int], reason: str
) -> None:
    FakeRenderer.videos = [bad, bad]

    with pytest.raises(BuildError, match=reason):
        _make(project)
    assert not (project.parent.parent / "Finals").exists()


def test_unknown_scene_is_explained(project: Path) -> None:
    shutil.rmtree(project / "lookdev" / "done")
    (project / "lookdev" / "done").mkdir()

    with pytest.raises(BuildError, match="which scene"):
        _make(project)
