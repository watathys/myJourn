"""Render the full-size final of a draft the owner approved, and check it matches that draft.

Nothing about the video changes here, so Claude isn't involved: the draft's own project is
rendered again at full size, inside the same locked box.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import time
from pathlib import Path

from video_box import BuildError, Renderer, inside

RENDER_TRIES = 2
RENDER_SECONDS = 40 * 60
POLL_SECONDS = 2
# How alike a frame of the final and of the draft must look, from 0 to 1. Good ones score 0.98.
MIN_LIKENESS = 0.9
DRAFT_JOB = re.compile(r"draft ([A-Za-z0-9]+)\b")


def make_final(engine: Path, project: Path, finals: Path, slug: str, log: Path) -> Path:
    """Render, check, and put the final in the Finals folder without replacing anything."""

    draft = inside(project, "out/draft.mp4")
    composition = _find_composition(project)
    shutil.copy2(engine / "scripts" / "worker.mjs", inside(project, "scripts/worker.mjs"))
    awake = subprocess.Popen(["/usr/bin/caffeinate", "-is"])
    renderer = Renderer(engine, project, log)
    try:
        for left in reversed(range(RENDER_TRIES)):
            final = _render(renderer, project, composition, left)
            problem = _compare(draft, final)
            if problem is None:
                break
            print(f"The final didn't match the draft: {problem}", flush=True)
        else:
            raise BuildError(f"The final came out damaged twice: {problem}")
    finally:
        renderer.close()
        awake.terminate()
        awake.wait()
    return _deliver(final, finals, slug)


def _find_composition(project: Path) -> str:
    """The scene the draft was made from: the last draft job that worked."""

    done = inside(project, "lookdev/done")
    jobs = sorted(done.glob("*.job"), key=lambda job: job.lstat().st_mtime, reverse=True)
    for job in jobs:
        name = job.relative_to(project).with_suffix("")
        found = DRAFT_JOB.match(inside(project, f"{name}.job").read_text())
        log = inside(project, f"{name}.log")
        if found and log.is_file() and "\nOK " in log.read_text(errors="replace"):
            return found[1]
    raise BuildError("The draft's project doesn't say which scene to render.")


def _render(renderer: Renderer, project: Path, composition: str, attempt: int) -> Path:
    name = f"final_{time.time_ns()}_{attempt}"
    final = inside(project, "out/full_final.mp4")
    final.unlink(missing_ok=True)
    # One frame at a time: heavy scenes come out broken when several render at once.
    job = inside(project, f"lookdev/jobs/{name}.job")
    unfinished = job.with_suffix(".tmp")
    unfinished.write_text(f"final {composition} full 1 noopen\n")
    unfinished.rename(job)
    log = inside(project, f"lookdev/done/{name}.log")
    deadline = time.monotonic() + RENDER_SECONDS
    while not log.is_file():
        if time.monotonic() > deadline:
            job.unlink(missing_ok=True)
            raise BuildError("The final took too long to render.")
        renderer.tend()
        time.sleep(POLL_SECONDS)
    if "FAILED" in log.read_text(errors="replace") or not final.is_file():
        raise BuildError("The final didn't render.")
    return final


def _compare(draft: Path, final: Path) -> str | None:
    """Say what is wrong with the final, or None if every frame matches the approved draft."""

    expected, found = _measure(draft), _measure(final)
    if found["frames"] != expected["frames"] or not found["sound"]:
        return "it's the wrong length or has no sound."
    alike = compare_frames(draft, final)
    broken = [frame for frame, likeness in enumerate(alike) if likeness < MIN_LIKENESS]
    if len(alike) != expected["frames"]:
        return "its frames couldn't be checked."
    if broken:
        count = "1 broken frame" if len(broken) == 1 else f"{len(broken)} broken frames"
        return f"{count}, the first at {broken[0] / expected['fps']:.1f} seconds."
    return None


def _measure(video: Path) -> dict:
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-f", "mov", "-show_entries",
         "stream=codec_type,nb_frames,r_frame_rate", "-of", "json", str(video)],
        capture_output=True, text=True, timeout=60,
    )  # fmt: skip
    try:
        streams = {stream["codec_type"]: stream for stream in json.loads(result.stdout)["streams"]}
        top, bottom = map(int, streams["video"]["r_frame_rate"].split("/"))
        return {
            "frames": int(streams["video"]["nb_frames"]),
            "fps": top / bottom,
            "sound": "audio" in streams,
        }
    except (ValueError, KeyError, ZeroDivisionError) as exc:
        raise BuildError("The video couldn't be read.") from exc


def compare_frames(draft: Path, final: Path) -> list[float]:
    """How alike each pair of frames is, small enough that only real differences show."""

    small = "scale=180:320,format=yuv420p,setpts=N"
    result = subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "mov", "-i", str(draft), "-f", "mov", "-i", str(final),
         "-lavfi", f"[0:v]{small}[a];[1:v]{small}[b];[a][b]ssim=stats_file=-", "-f", "null", "-"],
        capture_output=True, text=True, timeout=600,
    )  # fmt: skip
    if result.returncode != 0:
        raise BuildError("The final couldn't be compared with the draft.")
    return [float(value) for value in re.findall(r"All:([\d.]+)", result.stdout)]


def _deliver(final: Path, finals: Path, slug: str) -> Path:
    finals.mkdir(exist_ok=True)
    number = 1
    while True:
        extra = "" if number == 1 else f"_{number}"
        place = finals / f"{slug}{extra}_final.mp4"
        try:
            with final.open("rb") as source, place.open("xb") as target:
                shutil.copyfileobj(source, target)
            return place
        except FileExistsError:
            number += 1
