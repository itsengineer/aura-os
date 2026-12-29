# Changelog

All notable changes to AURA are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/)
and the project uses [Semantic Versioning](https://semver.org/).

## [1.0.0] — 2026-12-29

First public release of AURA, a community continuation of ARIAL OS Gen 1 (MIT, Alfaaz Khan).

### Added

- **OpenCode Infinite as the default AI engine**: the main assistant chat, voice conversations and sub-agents
  now run on the headless OpenCode backend by default (`aiEngine: "opencode"` in
  `opencode_engine_config.json`). No Gemini / OpenRouter / OpenAI / Anthropic key is required; users can switch
  to their own provider keys from the new Settings → AI Engine card.
- **Loopback OpenCode gateway** (`src/electron/services/opencode-gateway.js`): bearer-token-protected HTTP
  bridge on `127.0.0.1` exposing OpenAI-compatible `POST /v1/chat/completions` (SSE or JSON), `POST /aura/chat`,
  `GET /v1/models`, `GET /health` and `POST /aura/rotate`. Exports `AURA_OPENCODE_GATEWAY_URL` /
  `AURA_OPENCODE_GATEWAY_TOKEN` to child processes and allows CORS for local origins only.
- **Gemini Live text bridge** (`src/electron/services/opencode-live-bridge.js`): loopback WebSocket emulating
  the `BidiGenerateContent` text subset for the prebuilt renderer (`setup` → `setupComplete`, `realtimeInput.text`
  / `clientContent` turns → `outputTranscription` deltas, `turnComplete`, `usageMetadata`). No audio is returned.
- **Preload main-world shim** (`src/electron/preload.js`): redirects the renderer's Gemini Live socket to the
  live bridge and OpenAI-style provider chat calls to the gateway while OpenCode is the engine; answers key
  probes made with placeholder keys locally (no more “Key rejected” in Settings); keeps placeholder keys out of
  the key store; injects the OpenCode Infinite card into Settings → AI Engine; exposes `window.auraOpenCode`
  (`status`, `liveInfo`, `getEngine`, `setEngine`, `chat`, `rotate`, `voiceConfig`).
- **Local voice for OpenCode** (`src/aura-voice/aura_voice/local_speech.py`, `local_sapi.ps1`): Windows
  `System.Speech` text-to-speech with per-character voice presets (voice candidates, gender, rate, pitch, mood
  modifiers; 24 kHz mono 16-bit PCM output) and dictation speech-to-text. `aura-voice` now defaults to provider
  `opencode` with `voice: "local"` and brain model `aura-opencode`; the pipeline uses the gateway as an
  OpenAI-compatible LLM endpoint and needs no Gemini key.
- **Background warm-up** of the OpenCode backend ~3 s after the window opens when OpenCode is the engine.
- **OpenCode agent engine** (`src/electron/services/opencode-engine.js`): headless OpenCode backend.
  Discovers the OpenCode Infinite Rune CLI, an npm `opencode-ai` backend, `opencode` on PATH or
  `AURA_OPENCODE_BIN`; spawns `opencode serve` on loopback with a random per-launch password or attaches to
  `AURA_OPENCODE_SERVER_URL`; speaks both the v2 (`/api/...`) and v1 (`/session/...`) APIs; deletes temporary
  sessions; logs to `%APPDATA%\AURA\opencode-engine.log`.
- **OpenCode Infinite integration** (`src/electron/services/opencode-infinite.js`): detects an installed
  Infinite plugin/sidecar, starts the sidecar when needed, reads `control.token`, and calls the local control
  API (`/status`, `/rotate`) to rotate the exit IP after a free-tier limit failure.
- **Vendored OpenCode Infinite sources** under `src/integrations/opencode-infinite/` (GPL-3.0-only, unmodified,
  own license and provenance note).
- **Sub-agent engine selection**: `engine` = `opencode` (default) | `gemini` in `sub_agent_config.json`, plus
  `opencode` options (`agent`, `model`, `workspace`, `timeoutMs`, `maxLimitRetries`, `keepSessions`). Legacy
  `auto` values are migrated to `opencode`; `gemini` opts into the built-in single-shot Gemini call.
- IPC channels: `opencode-engine-status`, `opencode-engine-config`, `opencode-engine-run`,
  `opencode-engine-stop`, `opencode-infinite-status`, `opencode-infinite-rotate`, `opencode-ai-engine`,
  `opencode-chat`, `opencode-live-info`, `opencode-live-info-sync`, `opencode-voice-config` (preload allowlist
  updated).
- New AURA brand: logo, icon, SVG marks, `.github/assets/banner.png`, rewritten docs, issue/PR templates,
  security and contribution guides.

### Changed

- Rebranded the application to **AURA** (v1.0.0): product name, appId `com.cyberbuddy.aura`, installer
  `AURA-Setup-<version>.exe`, user data under `%APPDATA%\AURA`, service and module names.
- Sub-agent results now report `engine` and `opencode` metadata; `updateConfig` persists partial config
  updates including the nested `opencode` block. New sub-agent configs default to `engine: "opencode"`.
- `opencode_engine_config.json` gains `aiEngine` (`"opencode"` default, `"provider"` opt-out), `chatAgent`
  (`"build"`) and `chatTimeoutMs` (180000).
- OpenCode engine hardening: session create / prompt timeouts raised to 60 s, model catalogue cached for
  10 minutes once populated, model wait up to 30 s and polled every 600 ms, session poll timeout 25 s.
- Provider key getters return clearly-marked placeholder values while OpenCode is the engine and no real key
  is saved; save/get handlers ignore placeholder values so they are never stored as real keys.
- Support flows point to GitHub Issues only; cloud/subscription/voice-beta cloud defaults are disabled and
  stubbed handlers return `cloud_unavailable`/`success:false`.
- Telemetry is a privacy-first no-op keeping its exported API.
- Updater and relay honor `AURA_*` environment variables (legacy `ARIAL_*` names accepted as aliases).
- Rewrote `src/videos/README.md`, root README, and added `docs/`.

### Removed

- Personal identifiers, hard-coded API keys, upstream support email/WhatsApp/payment links, and cloud
  endpoints from shipped code.
- Development-only dry-run switches tied to the old codename.

[1.0.0]: https://github.com/itsengineer/aura-os/releases/tag/v1.0.0
