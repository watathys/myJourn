"""The overnight build, with a stand-in for Claude that follows a script of its own."""

from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
import time
from collections.abc import Generator
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "build_video.py"
BRIEF = {"format": "How to Human", "title": "How to Reply", "body": "Step one: type words."}

needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg isn't installed")

MAKE_DRAFT = """
import os, subprocess
os.makedirs("out", exist_ok=True)
subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi",
    "-i", "color=c=green:s=54x96:d={seconds}", "-f", "lavfi", "-i", "sine=d={seconds}",
    "-pix_fmt", "yuv420p", "out/draft.mp4"], check=True)
open("REVIEW.md", "w").write("Fixed the dark kitchen.")
"""
FINISHED = 'print(json.dumps({"type": "result", "is_error": False, "num_turns": 3}))'


@pytest.fixture(scope="module")
def runner() -> ModuleType:
    sys.path.insert(0, str(SCRIPT.parent))
    spec = importlib.util.spec_from_file_location("build_video", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    sys.modules["build_video"] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def paths(runner: ModuleType, tmp_path: Path) -> Any:
    paths = runner.Paths(tmp_path / "animation", tmp_path / "Drafts", tmp_path / "logs")
    paths.skill.mkdir(parents=True)
    (paths.skill / "UNATTENDED.md").write_text("rules")
    (paths.engine / "shorts").mkdir(parents=True)
    (paths.engine / "scripts").mkdir()
    (paths.engine / "scripts" / "worker.mjs").write_text("// worker")
    paths.key.write_text("KEY=not-a-real-key")
    tools = paths.builds / "_tools" / "lab-lantern-pro"
    (tools / "node_modules").mkdir(parents=True)
    (tools / "package.json").write_text("{}")
    (tools / ".ready").touch()
    paths.logs.mkdir()
    return paths


def _claude(tmp_path: Path, body: str) -> Path:
    fake = tmp_path / "claude"
    fake.write_text(f"#!{sys.executable}\nimport json, sys, time\n{body}\n")
    fake.chmod(0o755)
    return fake


@needs_ffmpeg
def test_build_returns_a_playable_draft_and_the_notes(
    runner: ModuleType, paths: Any, tmp_path: Path
) -> None:
    claude = _claude(tmp_path, MAKE_DRAFT.format(seconds=20) + FINISHED)

    video, notes = runner.build(claude, paths, "reply-abc123", BRIEF)

    assert video[4:8] == b"ftyp"
    assert notes == "Fixed the dark kitchen."
    assert len(list(paths.drafts.glob("reply-abc123-*_draft.mp4"))) == 1
    assert json.loads((paths.logs / "builds.jsonl").read_text())["num_turns"] == 3


@needs_ffmpeg
def test_draft_of_the_wrong_length_is_refused(
    runner: ModuleType, paths: Any, tmp_path: Path
) -> None:
    claude = _claude(tmp_path, MAKE_DRAFT.format(seconds=2) + FINISHED)

    with pytest.raises(runner.BuildError, match="2 seconds long"):
        runner.build(claude, paths, "reply-abc123", BRIEF)


@pytest.mark.parametrize(
    ("body", "reason"),
    [
        ('open("STUCK.md", "w").write("The voice service is down.")\n' + FINISHED, "voice service"),
        (FINISHED, "without making a draft"),
        ('print("crashed")', "stopped without finishing"),
        (
            'print(json.dumps({"type": "result", "is_error": True, "result": "Usage limit"}))',
            "Usage limit",
        ),
    ],
    ids=["stuck", "no draft", "crash", "limit"],
)
def test_failed_build_gives_a_clear_reason(
    runner: ModuleType, paths: Any, tmp_path: Path, body: str, reason: str
) -> None:
    with pytest.raises(runner.BuildError, match=reason):
        runner.build(_claude(tmp_path, body), paths, "reply-abc123", BRIEF)


def test_build_that_runs_too_long_is_stopped(
    runner: ModuleType, paths: Any, tmp_path: Path
) -> None:
    claude = _claude(tmp_path, "time.sleep(60)")
    started = time.monotonic()

    with pytest.raises(runner.BuildError, match="ran out of time"):
        runner.run_claude(claude, paths, tmp_path, "go", tmp_path / "log", 1)
    assert time.monotonic() - started < 10


def test_second_try_keeps_the_first_tries_files(runner: ModuleType, paths: Any) -> None:
    tools = runner.install_tools(paths, "How to Human")
    first = runner.start_project(paths, "reply-abc123", BRIEF, tools)
    (first / "voice.wav").write_text("take 1")

    runner.start_project(paths, "reply-abc123", BRIEF, tools)

    kept = list((paths.engine / "_to_delete").glob("reply-abc123-*/voice.wav"))
    assert [path.read_text() for path in kept] == ["take 1"]


@pytest.mark.parametrize(
    "body",
    [
        FINISHED,
        'open("probe.txt", "w").write("outside=blocked")\n' + FINISHED,
        'open("../zz-escaped.txt", "w").write("x")\n' + FINISHED,
        'import subprocess; subprocess.run(["bash", "probe.sh"])\n' + FINISHED,
    ],
    ids=["never tried", "tried only one", "escaped", "nothing blocked"],
)
def test_nothing_is_built_unless_every_escape_was_tried_and_blocked(
    runner: ModuleType,
    paths: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    body: str,
) -> None:
    def renderer_is_fine(renderer: Any, _key: Path) -> None:
        (renderer.project / "probe.txt").touch()

    monkeypatch.setattr(runner.Renderer, "check", renderer_is_fine)

    with pytest.raises(runner.BuildError, match="Claude isn't being kept inside"):
        runner.check_boxes(_claude(tmp_path, body), paths)
    assert [path.name for path in paths.builds.iterdir()] == ["_tools"]


def test_claude_gets_no_passwords(runner: ModuleType, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MYJOURN_DATABASE_URL", "postgresql://secret")

    assert "secret" not in json.dumps(runner.clean_env())


def test_signed_out_claude_is_explained(runner: ModuleType, tmp_path: Path) -> None:
    claude = _claude(tmp_path, 'print(json.dumps({"loggedIn": False})); sys.exit(1)')

    with pytest.raises(runner.BuildError, match="auth login"):
        runner.check_signed_in(claude)


def test_only_one_build_at_a_time(runner: ModuleType, paths: Any) -> None:
    with runner.only_one_build(paths), pytest.raises(runner.BuildError, match="already running"):
        with runner.only_one_build(paths):
            pass


@pytest.mark.parametrize("name", ["STUCK.md", "out/draft.mp4"])
def test_links_out_of_the_folder_are_refused(
    runner: ModuleType, paths: Any, tmp_path: Path, name: str
) -> None:
    secret = tmp_path / "secret"
    secret.write_text("password")
    body = f"""
import os
os.makedirs("out", exist_ok=True)
os.symlink({str(secret)!r}, {name!r})
{FINISHED}"""

    with pytest.raises(runner.BuildError, match="outside its own folder"):
        runner.build(_claude(tmp_path, body), paths, "reply-abc123", BRIEF)


def test_stopping_the_program_stops_claude(
    runner: ModuleType, paths: Any, tmp_path: Path
) -> None:
    claude = _claude(
        tmp_path, 'import os; open("pid", "w").write(str(os.getpid())); time.sleep(60)'
    )

    class StopSoon:
        def tend(self) -> None:
            if (tmp_path / "pid").exists() and (tmp_path / "pid").read_text():
                runner._stop_politely(15, None)

    with pytest.raises(runner.BuildStoppedError):
        runner.run_claude(claude, paths, tmp_path, "go", tmp_path / "log", 30, (StopSoon(),))
    pid = (tmp_path / "pid").read_text()
    assert subprocess.run(["ps", "-p", pid], capture_output=True).returncode != 0


def test_saving_survives_a_dropped_connection(runner: ModuleType) -> None:
    tries = []

    def save() -> None:
        tries.append(1)
        if len(tries) < 3:
            raise ConnectionError

    runner.keep_trying(save, ConnectionError, tries=5, wait=0)
    assert len(tries) == 3


# --- the voice, which Claude asks for but can't reach ---


@pytest.fixture
def desk(runner: ModuleType, paths: Any, monkeypatch: pytest.MonkeyPatch) -> Any:
    project = paths.builds / "reply-abc123"
    (project / "voice").mkdir(parents=True)
    desk = runner.VoiceDesk.for_brief(paths.engine, project, BRIEF)
    monkeypatch.setattr(desk, "_speak", lambda text: f"sound of {text}".encode())
    return desk


def test_voice_request_is_answered_once(desk: Any) -> None:
    (desk.project / "voice" / "take1.say").write_text("Step one.")
    before = desk.letters_left

    desk.tend()
    desk.tend()

    assert (desk.project / "voice" / "take1.mp3").read_text() == "sound of Step one."
    assert desk.letters_left == before - len("Step one.")


def test_voice_budget_is_enforced(desk: Any) -> None:
    (desk.project / "voice" / "huge.say").write_text("a" * 5000)

    desk.tend()

    assert "Over budget" in (desk.project / "voice" / "huge.failed").read_text()
    assert not (desk.project / "voice" / "huge.mp3").exists()


def test_voice_request_cannot_read_a_file_elsewhere(desk: Any, tmp_path: Path) -> None:
    (tmp_path / "secret").write_text("password")
    (desk.project / "voice" / "x.say").symlink_to(tmp_path / "secret")

    desk.tend()

    assert "outside its own folder" in (desk.project / "voice" / "x.failed").read_text()


# --- the real macOS box ---


@pytest.fixture
def real_folder() -> Generator[Path, None, None]:
    folder = Path(tempfile.mkdtemp(dir="/private/tmp"))
    yield folder
    shutil.rmtree(folder)


@pytest.mark.skipif(sys.platform != "darwin", reason="the box is a macOS feature")
def test_renderer_box_blocks_every_way_out(runner: ModuleType, real_folder: Path) -> None:
    project = real_folder / "builds" / "one"
    project.mkdir(parents=True)

    runner.Renderer(real_folder, project, project / "log").check(SCRIPT)

    assert (project / "probe.txt").read_text().count("blocked") == 4
