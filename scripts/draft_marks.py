"""Turn the owner's marks on a draft into notes and pictures Claude can act on."""

from __future__ import annotations

import json
import subprocess
from math import cos, pi, sin
from pathlib import Path
from typing import Any

from video_box import BuildError, inside

LINE_COLOR = "red"
DOTS_PER_LINE = 6  # fills the gaps between the points of a drawn line
TAP_DOTS = 40


def write_feedback(project: Path, version: int, feedback: dict[str, Any]) -> str:
    """Draw each mark on its frame of the draft, and describe them all in words."""

    draft = inside(project, "out/draft.mp4")
    lines = [f"## Notes on version {version}", ""]
    if feedback["overall"]:
        lines += [feedback["overall"], ""]
    if feedback["marks"]:
        picture = _describe(draft)
        folder = inside(project, "feedback")
        folder.mkdir(exist_ok=True)
        for number, mark in enumerate(feedback["marks"], start=1):
            name = f"feedback/v{version}_{number}.png"
            frame = min(int(mark["seconds"] * picture["fps"] + 1e-3), picture["frames"] - 1)
            _draw(draft, inside(project, name), mark["points"], frame, picture)
            minutes, seconds = divmod(mark["seconds"], 60)
            lines += [
                f"{number}. **{int(minutes)}:{seconds:04.1f}, frame {frame}**, {_where(mark)}: "
                f"{mark['text']} (see `{name}`)"
            ]
        lines.append("")
    return "\n".join(lines)


def _where(mark: dict[str, Any]) -> str:
    across, down = zip(*mark["points"])
    if len(mark["points"]) == 1:
        return f"tapped at {across[0]:.0%} across, {down[0]:.0%} down"
    return (
        f"circled from {min(across):.0%} to {max(across):.0%} across, "
        f"{min(down):.0%} to {max(down):.0%} down"
    )


def _describe(draft: Path) -> dict[str, Any]:
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-f", "mov", "-select_streams", "v:0", "-show_entries",
         "stream=width,height,r_frame_rate,nb_frames", "-of", "json", str(draft)],
        capture_output=True, text=True, timeout=60,
    )  # fmt: skip
    try:
        stream = json.loads(result.stdout)["streams"][0]
        top, bottom = map(int, stream["r_frame_rate"].split("/"))
        return {
            "fps": top / bottom,
            "frames": int(stream["nb_frames"]),
            "size": (stream["width"], stream["height"]),
        }
    except (ValueError, KeyError, IndexError, ZeroDivisionError) as exc:
        raise BuildError("The last draft couldn't be read, so your marks can't be shown.") from exc


def _draw(
    draft: Path, picture: Path, points: list[list[float]], frame: int, about: dict[str, Any]
) -> None:
    width, height = about["size"]
    dot = max(2, width // 110)
    boxes = ",".join(
        f"drawbox=x={x * width - dot / 2:.0f}:y={y * height - dot / 2:.0f}"
        f":w={dot}:h={dot}:color={LINE_COLOR}:t=fill"
        for x, y in _dots(points, width / height)
    )
    # Half a frame early, so rounding can't land on the frame after.
    start = max(0.0, (frame - 0.5) / about["fps"])
    result = subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-ss", f"{start:.4f}", "-f", "mov", "-i", str(draft),
         "-frames:v", "1", "-vf", boxes, str(picture)],
        capture_output=True, text=True, timeout=120,
    )  # fmt: skip
    if result.returncode != 0 or not picture.is_file():
        raise BuildError("Your marks couldn't be drawn on the draft.")


def _dots(points: list[list[float]], shape: float) -> list[tuple[float, float]]:
    """The points to paint: along the drawn line, or a small ring around a tap."""

    if len(points) == 1:
        x, y = points[0]
        turns = [2 * pi * step / TAP_DOTS for step in range(TAP_DOTS)]
        return [(x + 0.06 * cos(turn), y + 0.06 * shape * sin(turn)) for turn in turns]
    return [
        (x1 + (x2 - x1) * step / DOTS_PER_LINE, y1 + (y2 - y1) * step / DOTS_PER_LINE)
        for (x1, y1), (x2, y2) in zip(points, points[1:])
        for step in range(DOTS_PER_LINE + 1)
    ]
