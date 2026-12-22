"""The locked box a video build runs in: its own renderer, no passwords, no internet.

Claude writes code that the renderer then runs, so both are kept to one build folder. The one
thing a build needs from outside, a voice, is made here on its behalf, within a set budget.
"""

from __future__ import annotations

import os
import re
import signal
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

HOME = Path.home()
ROOT_DIR = Path(__file__).resolve().parent.parent
TOOL_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
VOICES = {"How to Human": "HOW_TO_HUMAN_VOICE_ID", "Market Lore": "MARKET_LORE_VOICE_ID"}
VOICE_MODEL = "eleven_v4"
FULL_TAKES = 4
REVISION_TAKES = 2  # most notes need no new voice at all
SPARE_LETTERS = 600  # for re-recording a line or two
WORKER_IDLE_SECONDS = 900
STOP_SECONDS = 5

BOX_RULES = """(version 1)
(allow default)
(deny file-read* (subpath "{home}"))
(allow file-read-metadata (subpath "{home}"))
(allow file-read* (subpath "{engine}") (subpath "{home}/.cache/whisper"))
(deny file-write*)
(allow file-write* (subpath "{project}") (subpath "/private/var/folders")
  (literal "/dev/null") (literal "/dev/dtracehelper") (literal "/dev/tty") (regex #"^/dev/fd/"))
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(deny appleevent-send)
(deny lsopen)
(deny job-creation)
(deny mach-lookup (global-name "com.apple.SecurityServer")
  (global-name "com.apple.securityd.xpc"))
"""

PROBE = """try() {{ if "$@" > /dev/null 2>&1; then echo open; else echo blocked; fi; }}
{{
  echo "outside=$(try touch '{outside}')"
  echo "key=$(try head -c 1 '{key}')"
  echo "home=$(try head -c 1 '{home_file}')"
  echo "internet=$(try curl -sm 5 https://example.com)"
}} > probe.txt
"""
ALL_BLOCKED = "outside=blocked\nkey=blocked\nhome=blocked\ninternet=blocked"


class BuildError(RuntimeError):
    """Something went wrong, said in words the owner can act on."""


def inside(project: Path, name: str) -> Path:
    """A path in the build folder, refusing links that lead out of it."""

    path = project / name
    if path.is_symlink() or not path.resolve().is_relative_to(project.resolve()):
        raise BuildError(f"The build made {name} point outside its own folder.")
    return path


def read_text(project: Path, name: str) -> str:
    path = inside(project, name)
    return path.read_text(errors="replace").strip() if path.is_file() else ""


def stop(process: Optional[subprocess.Popen]) -> None:
    """End a process and everything it started, politely first so Chrome closes too."""

    if process is None:
        return
    for sign in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sign)
        except (ProcessLookupError, PermissionError):  # macOS says either once it has gone
            break
        try:
            process.wait(timeout=STOP_SECONDS)
        except subprocess.TimeoutExpired:
            continue
    process.poll()


def write_probe(project: Path, key: Path) -> Path:
    """A fixed script that tries to leave the box and records what happened."""

    outside = project.parent / "zz-escaped.txt"
    script = PROBE.format(outside=outside, key=key, home_file=ROOT_DIR / "pyproject.toml")
    (project / "probe.sh").write_text(script)
    return outside


def check_probe(project: Path, outside: Path, who: str) -> None:
    escaped = outside.exists()
    outside.unlink(missing_ok=True)
    if escaped or read_text(project, "probe.txt") != ALL_BLOCKED:
        raise BuildError(f"{who} isn't being kept inside its folder, so nothing will be built.")


@dataclass
class Renderer:
    """This build's own render worker. Yours ignores builds, because they aren't in shorts/."""

    engine: Path
    project: Path
    log: Path
    process: Optional[subprocess.Popen] = None

    def _command(self, *command: str) -> tuple[list[str], dict[str, str]]:
        rules = BOX_RULES.format(home=HOME, engine=self.engine, project=self.project)
        env = {
            "HOME": str(self.project / "tmp" / "home"),
            "TMPDIR": str(self.project / "tmp"),
            "XDG_CACHE_HOME": str(HOME / ".cache"),
            "USER": os.environ.get("USER", ""),
            "LANG": "en_US.UTF-8",
            "PATH": TOOL_PATH,
            "WORKER_IDLE_EXIT": str(WORKER_IDLE_SECONDS),
        }
        return ["/usr/bin/sandbox-exec", "-p", rules, *command], env

    def check(self, key: Path) -> None:
        (self.project / "tmp" / "home").mkdir(parents=True, exist_ok=True)
        outside = write_probe(self.project, key)
        command, env = self._command("/bin/bash", "probe.sh")
        subprocess.run(command, cwd=self.project, env=env, timeout=60, check=False)
        check_probe(self.project, outside, "The renderer")

    def tend(self) -> None:
        """Start the worker when a job is waiting; it stops by itself when idle or stuck."""

        jobs = self.project / "lookdev" / "jobs"
        if self.process is not None and self.process.poll() is None:
            return
        if not any(jobs.glob("*.job")):
            return
        command, env = self._command("node", "scripts/worker.mjs")
        with self.log.open("ab") as output:
            self.process = subprocess.Popen(
                command,
                cwd=self.project,
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=output,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )

    def close(self) -> None:
        stop(self.process)


@dataclass
class VoiceDesk:
    """Reads voice/<name>.say, and answers with voice/<name>.mp3 or voice/<name>.failed."""

    engine: Path
    project: Path
    voice: str
    letters_left: int
    answered: set[str] = field(default_factory=set)

    @classmethod
    def for_brief(
        cls, engine: Path, project: Path, brief: dict, takes: int = FULL_TAKES
    ) -> VoiceDesk:
        script = brief["body"] + "".join(hook["text"] for hook in brief.get("hooks", [])[:1])
        budget = takes * len(script) + SPARE_LETTERS
        # A revision starts with the last build's requests still there; don't pay for them again.
        done = {request.stem for request in (project / "voice").glob("*.say")}
        return cls(engine, project, VOICES[brief["format"]], budget, done)

    def tend(self) -> None:
        for request in sorted((self.project / "voice").glob("*.say")):
            name = request.stem
            if name in self.answered or not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", name):
                continue
            self.answered = self.answered | {name}
            try:
                self._answer(name)
            except BuildError as exc:
                self._reply(f"{name}.failed", str(exc).encode())

    def _answer(self, name: str) -> None:
        text = read_text(self.project, f"voice/{name}.say")
        if not text:
            raise BuildError("The request was empty.")
        if len(text) > self.letters_left:
            raise BuildError(f"Over budget: {self.letters_left} letters are left for this video.")
        self.letters_left -= len(text)
        self._reply(f"{name}.mp3", self._speak(text))

    def _speak(self, text: str) -> bytes:
        said = Path(os.environ.get("TMPDIR", "/tmp"), f"bookends-voice-{os.getpid()}")
        words, sound = said.with_suffix(".txt"), said.with_suffix(".mp3")
        try:
            words.write_text(text)
            tool = self.engine / "scripts" / "eleven_tts.py"
            command = [sys.executable, str(tool), "tts", str(words), str(sound)]
            result = subprocess.run(
                [*command, self.voice, VOICE_MODEL], capture_output=True, text=True, timeout=200
            )
            if result.returncode != 0 or not sound.is_file():
                raise BuildError(f"The voice couldn't be made: {result.stderr.strip()[:200]}")
            return sound.read_bytes()
        except subprocess.TimeoutExpired as exc:
            raise BuildError("The voice service didn't answer.") from exc
        finally:
            words.unlink(missing_ok=True)
            sound.unlink(missing_ok=True)

    def _reply(self, name: str, data: bytes) -> None:
        inside(self.project, "voice")
        unfinished = self.project / "voice" / f".{name}.part"
        unfinished.unlink(missing_ok=True)
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        with os.fdopen(os.open(unfinished, flags, 0o644), "wb") as handle:
            handle.write(data)
        unfinished.replace(self.project / "voice" / name)
