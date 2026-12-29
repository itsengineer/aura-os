# Features

## Voice companion (`src/aura-voice`)

Real-time voice conversation built on Gemini Live, with wake word, push-to-talk, onboarding voices and a light
WebGL avatar in the desktop window. The Python sidecar (`server.py`, `agent_prompt.md`, `settings.toml`) is
optional at runtime; AURA works without it (text-only). Cloud voice-beta features of the upstream project are
disabled in AURA (`VoiceBetaManager` defaults to signed out; cloud handlers return `cloud_unavailable`).

## Desktop companion & automation (`src/aura-computer`)

An optional Python sidecar (`runner.py`, `aura_overlay.py`, `overlay_hud.py`, `esc_guard.py`) plus Node-side
managers (`computer-manager.js`, `robotjs`) provide screen awareness, mouse/keyboard actions and an emergency
stop guard. Actions can be gated by FaceLock and remote approvals.

## Face lock & privacy

Local face-landmark verification using MediaPipe/ONNX assets in `src/dist/facelock` (`face_landmarker.task`,
`sface.onnx`, ORT WASM). PIN fallback is available. All processing is local.

## Memory & file memory

- **Memory service** (`src/electron/services/memory/`): SQLite-backed conversation memory, Markdown vault.
- **File memory** (`src/electron/services/file-memory/`): local file indexing and tools (`file-memory:*` IPC).

## Sub-agents (Agent Hub)

`SubAgentManager` in `src/electron/services/sub-agent-manager.js` provides five roles — Research, Coder,
Planner, Writer, Evaluator — each with a structured JSON schema. Tasks can run individually or in parallel
(`run-sub-agent` with an array, `sub-agent-manager` action `run`). History is kept per session.

Engines:

- **OpenCode** (preferred when available) — heavy agent tasks with tools/workspace; see
  [opencode-engine.md](opencode-engine.md).
- **Gemini** (built-in fallback) — single structured call via `@google/genai`; requires a Gemini API key.

## Awareness, gestures, presence

- **Awareness** (`awareness-manager.js`): proactive desktop context and activity timeline.
- **Gesture control** (`gesture-control.js`): MediaPipe hand-gesture desktop control (toggleable).
- **Desktop presence** (`desktop-presence.js`): overlay/auxiliary window for the companion.

## Remote companion

See [remote.md](remote.md).

## Updates

`src/electron/services/aura-updater.js` checks the generic feed at
`https://github.com/itsengineer/aura-os/releases/latest/download` (override with `AURA_UPDATE_FEED_URL`).

## Branding & identity

- Identity metadata: `src/electron/main/shared/aura-identity.json`, `src/electron/services/aura-identity.js`
- Brand assets: `src/dist/assets/brand/aura-*`, `src/public/logo.png`, `build/icon.{ico,png}`,
  `.github/assets/banner.png`
- Support: GitHub Issues only (`support-contact` IPC returns the repo/issues URLs, no email).
