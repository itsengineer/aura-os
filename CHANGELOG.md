# Changelog

All notable changes to AURA are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/)
and the project uses [Semantic Versioning](https://semver.org/).

## [1.0.0] — 2026-12-29

First public release of AURA, a community continuation of ARIAL OS Gen 1 (MIT, Alfaaz Khan).

### Added

- **OpenCode agent engine** (`src/electron/services/opencode-engine.js`): headless OpenCode backend for
  sub-agents. Discovers the OpenCode Infinite Rune CLI, an npm `opencode-ai` backend, `opencode` on PATH or
  `AURA_OPENCODE_BIN`; spawns `opencode serve` on loopback with a random per-launch password or attaches to
  `AURA_OPENCODE_SERVER_URL`; speaks both the v2 (`/api/...`) and v1 (`/session/...`) APIs; deletes temporary
  sessions; logs to `%APPDATA%\AURA\opencode-engine.log`.
- **OpenCode Infinite integration** (`src/electron/services/opencode-infinite.js`): detects an installed
  Infinite plugin/sidecar, starts the sidecar when needed, reads `control.token`, and calls the local control
  API (`/status`, `/rotate`) to rotate the exit IP after a free-tier limit failure.
- **Vendored OpenCode Infinite sources** under `src/integrations/opencode-infinite/` (GPL-3.0-only, unmodified,
  own license and provenance note).
- **Sub-agent engine selection**: `engine` = `auto` | `opencode` | `gemini` in `sub_agent_config.json`, plus
  `opencode` options (`agent`, `model`, `workspace`, `timeoutMs`, `maxLimitRetries`, `keepSessions`).
  `auto` falls back to the built-in Gemini call when OpenCode is unavailable.
- IPC channels: `opencode-engine-status`, `opencode-engine-config`, `opencode-engine-run`,
  `opencode-engine-stop`, `opencode-infinite-status`, `opencode-infinite-rotate` (preload allowlist updated).
- New AURA brand: logo, icon, SVG marks, `.github/assets/banner.png`, rewritten docs, issue/PR templates,
  security and contribution guides.

### Changed

- Rebranded the application to **AURA** (v1.0.0): product name, appId `com.cyberbuddy.aura`, installer
  `AURA-Setup-<version>.exe`, user data under `%APPDATA%\AURA`, service and module names.
- Sub-agent results now report `engine` and `opencode` metadata; `updateConfig` persists partial config
  updates including the nested `opencode` block.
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
