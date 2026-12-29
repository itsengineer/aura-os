"""Local Windows speech for AURA Voice when OpenCode Infinite is the brain.

OpenCode Infinite powers the conversation through AURA's loopback gateway; no
Gemini or other provider API key is required. This module supplies the two
local halves of the voice loop on Windows:

  LocalSpeech    reply text -> WAV in the active character's voice, using the
                 built-in Windows SAPI voices (System.Speech.Synthesis) with a
                 per-character voice choice, rate and pitch preset. Output is
                 24 kHz mono 16-bit PCM, the same format as Gemini TTS.

  LocalSTTService speech -> text. SegmentedSTTService waits for the pipeline's
                 VAD turn boundary and sends each utterance to the Windows
                 desktop speech recognizer (System.Speech.Recognition).

Both helpers run PowerShell out-of-process with -NoProfile; requests travel in
a UTF-8 JSON file so arbitrary reply text cannot affect the command line.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
import tempfile
import uuid
from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any

from loguru import logger
from pipecat.frames.frames import Frame, TranscriptionFrame
from pipecat.services.stt_service import SegmentedSTTService
from pipecat.utils.time import time_now_iso8601

from aura_voice.tts_gemini import SpeechUnavailable

_HELPER = Path(__file__).with_name("local_sapi.ps1")
_IS_WINDOWS = os.name == "nt"
_STT_LANGUAGES = ["en-US", "en-GB", "en-AU", "en-CA", "en-IN", "en-PK"]

# Each character gets its own local-voice colour: preferred installed voice
# names first, then a SAPI gender, then rate/pitch adjustments. On a PC that
# only has female voices (common on Windows), a male character still sounds
# different from a female one through a lower pitch and slower delivery.
_PRESETS: dict[str, dict[str, Any]] = {
    "female_girlfriend": {
        "candidates": ["Microsoft Zira Desktop", "Microsoft Hazel Desktop"],
        "gender": "Female",
        "rate": -1,
        "rate_percent": -4,
        "pitch": -4,
        "lang": "en-US",
    },
    "female_soulmate": {
        "candidates": ["Microsoft Hazel Desktop", "Microsoft Zira Desktop"],
        "gender": "Female",
        "rate": 0,
        "rate_percent": 0,
        "pitch": -2,
        "lang": "en-GB",
    },
    "female_listener": {
        "candidates": ["Microsoft Zira Desktop", "Microsoft Hazel Desktop"],
        "gender": "Female",
        "rate": 1,
        "rate_percent": 3,
        "pitch": 2,
        "lang": "en-US",
    },
    "male_jarvis": {
        "candidates": [
            "Microsoft David Desktop",
            "Microsoft Mark Desktop",
            "Microsoft George Desktop",
            "Microsoft Ryan Desktop",
        ],
        "gender": "Male",
        "rate": -1,
        "rate_percent": -8,
        "pitch": -11,
        "lang": "en-US",
    },
    "male_boyfriend": {
        "candidates": [
            "Microsoft Mark Desktop",
            "Microsoft David Desktop",
            "Microsoft George Desktop",
        ],
        "gender": "Male",
        "rate": 0,
        "rate_percent": 0,
        "pitch": -6,
        "lang": "en-US",
    },
    "male_bro": {
        "candidates": [
            "Microsoft Mark Desktop",
            "Microsoft David Desktop",
            "Microsoft George Desktop",
        ],
        "gender": "Male",
        "rate": 1,
        "rate_percent": 5,
        "pitch": -3,
        "lang": "en-US",
    },
    "male_mentor": {
        "candidates": [
            "Microsoft George Desktop",
            "Microsoft David Desktop",
            "Microsoft Mark Desktop",
        ],
        "gender": "Male",
        "rate": -1,
        "rate_percent": -6,
        "pitch": -8,
        "lang": "en-US",
    },
}

_TAG = re.compile(r"<[^<>]*>|\[[^\[\]]*\]")
_MARKDOWN = re.compile(r"[*_`#~]+")


def _clamp(value: int, low: int, high: int) -> int:
    return max(low, min(high, value))


def local_preset(character_id: str, gender: str, style_hint: str = "") -> dict[str, Any]:
    """Pick a local voice preset for a character (id -> gender -> hint)."""
    key = (character_id or "").strip().lower()
    if key in _PRESETS:
        preset = dict(_PRESETS[key])
    else:
        if gender == "female":
            preset = {
                "candidates": ["Microsoft Zira Desktop", "Microsoft Hazel Desktop"],
                "gender": "Female",
                "rate": 0,
                "rate_percent": 0,
                "pitch": 0,
                "lang": "en-US",
            }
        else:
            preset = {
                "candidates": [
                    "Microsoft David Desktop",
                    "Microsoft Mark Desktop",
                    "Microsoft George Desktop",
                ],
                "gender": "Male",
                "rate": 0,
                "rate_percent": 0,
                "pitch": -7,
                "lang": "en-US",
            }
        preset["candidates"] = list(preset["candidates"]) + [
            "Microsoft Hazel Desktop",
            "Microsoft Zira Desktop",
        ]

    hint = (style_hint or "").lower()
    if any(word in hint for word in ("husky", "seductive", "soft", "warm", "gently", "gentle")):
        preset["rate_percent"] = _clamp(int(preset["rate_percent"]) - 3, -10, 10)
        preset["pitch"] = _clamp(int(preset["pitch"]) - 2, -20, 20)
    if any(word in hint for word in ("playful", "bright", "curious", "smile")):
        preset["rate_percent"] = _clamp(int(preset["rate_percent"]) + 2, -10, 10)
        preset["pitch"] = _clamp(int(preset["pitch"]) + 2, -20, 20)
    if any(word in hint for word in ("calm", "composed", "dry")):
        preset["rate_percent"] = _clamp(int(preset["rate_percent"]) - 2, -10, 10)
    return preset


def clean_for_speech(text: str) -> str:
    """Strip performance tags/markdown so a local voice reads only the words."""
    clean = _TAG.sub(" ", str(text or ""))
    clean = _MARKDOWN.sub(" ", clean)
    clean = clean.replace("\u2014", ", ").replace("\u2013", ", ")
    clean = re.sub(r"\s+", " ", clean).strip()
    return clean


def _apply_style(preset: dict[str, Any], style: str) -> dict[str, Any]:
    out = dict(preset)
    mood = (style or "").lower()
    if any(word in mood for word in ("soft", "slow", "gentle", "tender", "sad", "sleepy", "quiet")):
        out["rate_percent"] = _clamp(int(out["rate_percent"]) - 7, -10, 10)
        out["pitch"] = _clamp(int(out["pitch"]) - 2, -20, 20)
    if any(word in mood for word in ("excited", "fast", "quick", "happy", "cheerful", "bright", "laugh")):
        out["rate_percent"] = _clamp(int(out["rate_percent"]) + 8, -10, 10)
        out["pitch"] = _clamp(int(out["pitch"]) + 4, -20, 20)
    if any(word in mood for word in ("stern", "firm", "serious", "angry", "cold", "dry")):
        out["rate_percent"] = _clamp(int(out["rate_percent"]) - 3, -10, 10)
        out["pitch"] = _clamp(int(out["pitch"]) - 4, -20, 20)
    return out


def _powershell() -> str:
    return shutil.which("powershell.exe") or shutil.which("powershell") or "powershell.exe"


async def _run_helper(request: dict[str, Any], timeout: float = 45.0) -> dict[str, Any]:
    if not _IS_WINDOWS:
        return {"ok": False, "error": "Local Windows speech is only available on Windows."}
    folder = Path(tempfile.gettempdir()) / "aura-local-speech"
    folder.mkdir(parents=True, exist_ok=True)
    req_path = folder / f"req-{uuid.uuid4().hex}.json"
    req_path.write_text(json.dumps(request, ensure_ascii=False), encoding="utf-8")
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = None
    try:
        proc = await asyncio.create_subprocess_exec(
            _powershell(),
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(_HELPER),
            "-RequestFile",
            str(req_path),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            creationflags=flags,
        )
        try:
            stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        except asyncio.TimeoutError:
            try:
                proc.kill()
            except Exception:
                pass
            return {"ok": False, "error": "Local speech helper timed out."}
        except asyncio.CancelledError:
            try:
                proc.kill()
            except Exception:
                pass
            raise
        text = (stdout or b"").decode("utf-8", errors="replace").strip()
        if not text:
            detail = (stderr or b"").decode("utf-8", errors="replace").strip()
            return {"ok": False, "error": detail[:300] or "Local speech helper returned no output."}
        for line in reversed(text.splitlines()):
            line = line.strip()
            if line.startswith("{"):
                try:
                    parsed = json.loads(line)
                    if isinstance(parsed, dict):
                        return parsed
                except json.JSONDecodeError:
                    continue
        return {"ok": False, "error": text[:300]}
    except FileNotFoundError:
        return {"ok": False, "error": "Windows PowerShell was not found."}
    finally:
        try:
            req_path.unlink()
        except OSError:
            pass


class LocalSpeech:
    """Speaker compatible with GeminiDirectedTTSService, backed by SAPI TTS."""

    def __init__(
        self,
        *,
        character_id: str = "",
        gender: str = "female",
        style_hint: str = "",
        character_name: str = "",
    ):
        self._preset = local_preset(character_id, "female" if gender == "female" else "male", style_hint)
        self._character_id = character_id
        self._character_name = character_name
        self._closed = False
        self._lock = asyncio.Lock()

    async def check(self) -> None:
        if not _IS_WINDOWS:
            raise SpeechUnavailable("local_voice_unavailable", "Local character voice needs Windows SAPI.")
        if not _HELPER.exists():
            raise SpeechUnavailable("local_voice_unavailable", "Local speech helper file is missing.")

    async def new_reply(self) -> None:
        return None

    async def speak(self, text: str, style: str) -> AsyncGenerator[bytes, None]:
        spoken = clean_for_speech(text)
        if not spoken:
            return
        preset = _apply_style(self._preset, style)
        folder = Path(tempfile.gettempdir()) / "aura-local-speech"
        folder.mkdir(parents=True, exist_ok=True)
        out_path = folder / f"tts-{uuid.uuid4().hex}.wav"
        request = {
            "mode": "synthesize",
            "text": spoken,
            "out": str(out_path),
            "voiceCandidates": list(preset["candidates"]),
            "gender": preset["gender"],
            "rate": int(preset["rate"]),
            "ratePercent": f"{int(preset['rate_percent'])}%",
            "pitch": f"{int(preset['pitch'])}%",
            "lang": preset.get("lang") or "en-US",
        }
        try:
            async with self._lock:
                result = await _run_helper(request)
            if not result.get("ok"):
                raise SpeechUnavailable(
                    "local_voice_failed",
                    str(result.get("error") or "Local Windows voice failed.")[:200],
                )
            try:
                audio = out_path.read_bytes()
            except OSError as error:
                raise SpeechUnavailable("local_voice_failed", f"Local voice produced no audio: {error}") from error
            if len(audio) <= 44:
                raise SpeechUnavailable("local_voice_failed", "Local voice returned empty audio.")
            logger.debug(
                f"LocalSpeech: {result.get('voice')} spoke {len(spoken)} chars for {self._character_id or self._character_name or 'AURA'}"
            )
            # Strip the 44-byte RIFF header: Pipecat wants raw 24 kHz mono PCM16.
            pcm = audio[44:]
            for offset in range(0, len(pcm), 4096):
                piece = pcm[offset : offset + 4096]
                if len(piece) % 2:
                    piece = piece[:-1]
                if piece:
                    yield piece
        finally:
            try:
                out_path.unlink()
            except OSError:
                pass

    async def close(self) -> None:
        self._closed = True


class LocalSTTService(SegmentedSTTService):
    """VAD-segmented speech-to-text using the Windows desktop recognizer."""

    def __init__(
        self,
        *,
        languages: list[str] | None = None,
        trailing_silence_secs: float = 0.4,
        **kwargs: Any,
    ):
        super().__init__(trailing_silence_secs=trailing_silence_secs, **kwargs)
        self._languages = list(languages or _STT_LANGUAGES)

    async def run_stt(self, audio: bytes) -> AsyncGenerator[Frame | None, None]:
        if not audio:
            return
        folder = Path(tempfile.gettempdir()) / "aura-local-speech"
        folder.mkdir(parents=True, exist_ok=True)
        wav_path = folder / f"stt-{uuid.uuid4().hex}.wav"
        try:
            wav_path.write_bytes(audio)
            result = await _run_helper(
                {"mode": "recognize", "wav": str(wav_path), "languages": self._languages},
                timeout=35.0,
            )
            if not result.get("ok"):
                logger.warning(f"LocalSTT: {result.get('error') or 'recognition failed'}")
                return
            text = " ".join(str(result.get("text") or "").split())
            if not text:
                logger.debug("LocalSTT: no words recognised in this utterance")
                return
            logger.debug(f"LocalSTT ({result.get('lang')}): {text}")
            yield TranscriptionFrame(text, "", time_now_iso8601(), None)
        except Exception as error:  # noqa: BLE001 - local STT must never kill the call
            logger.warning(f"LocalSTT error: {type(error).__name__}: {error}")
            return
        finally:
            try:
                wav_path.unlink()
            except OSError:
                pass
