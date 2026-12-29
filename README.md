<p align="center">
  <img src=".github/assets/banner.png" alt="AURA — local-first desktop AI companion" width="100%">
</p>

<h1 align="center">AURA</h1>

<p align="center">
  <strong>A local-first, open-source desktop AI companion powered by OpenCode Infinite.</strong><br>
  Version 1.0.0 · Windows 10/11 x64 · Electron 34 · MIT (original code)
</p>

<p align="center">
  <a href="https://github.com/itsengineer/aura-os/releases"><img alt="Release" src="https://img.shields.io/badge/release-v1.0.0-6c5ce7"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-00b4d8"></a>
  <a href="NOTICE.md"><img alt="Third-party" src="https://img.shields.io/badge/third--party-GPL--3.0%20notices-555"></a>
  <a href="https://github.com/itsengineer/aura-os/issues"><img alt="Issues" src="https://img.shields.io/badge/support-GitHub%20Issues-2ea44f"></a>
</p>

---

## What is AURA?

AURA is a desktop AI companion that runs on your own machine. It combines a voice-first assistant, a
desktop companion with a face-lock privacy layer, remote control from your phone, local file memory, and a
multi-agent sub-agent system. Its default AI engine is **OpenCode Infinite**: a headless `opencode serve`
backend on loopback that powers the main assistant chat, voice conversations, sub-agents and heavy agent work
— **no Gemini or other provider API key is required** in the default setup. Voice replies are synthesized
locally in the active character's voice using Windows speech, and OpenCode Infinite handles free-tier exit-IP
rotation automatically. If you prefer, you can switch Settings → AI Engine to your own provider keys.

AURA 1.0.0 is a community continuation of **ARIAL OS Gen 1** by Alfaaz Khan (MIT). All upstream cloud,
payment, and subscription paths are disabled in this release; AURA runs fully on your machine.

> **Support:** please use [GitHub Issues](https://github.com/itsengineer/aura-os/issues) for bugs and help.
> There is no email or WhatsApp support channel for this project.

## Features

- **OpenCode Infinite as the default AI engine (new in 1.0.0)** — the main assistant chat, voice, and
  sub-agents run on a headless `opencode serve` backend over loopback. No provider API key is needed; a
  Settings → AI Engine card lets you switch to your own keys at any time. AURA never opens or embeds the
  OpenCode UI.
- **Voice companion** — real-time voice conversation (`aura-voice`), wake word, push-to-talk, onboarding, and a
  light WebGL avatar. With OpenCode Infinite the brain is OpenCode and speech is heard/spoken locally through
  Windows SAPI in the active character's voice; your own Gemini Live key still works in provider mode.
- **Desktop companion & remote control** — pair your phone with the desktop companion server
  (`src/desktop/remote`, `src/packages/protocol`); watch it work and approve actions on the desktop.
- **Face lock & privacy** — local face-landmark verification (`src/dist/facelock`) with PIN fallback.
- **File & memory** — local SQLite memory service, file-memory tools, and configurable bootstrap/soul files
  under `%APPDATA%\AURA` (dev sandbox: `.data\userdata`).
- **Sub-agents** — Research, Coder, Planner, Writer and Evaluator roles (`SubAgentManager`), powered by
  OpenCode by default.
- **OpenCode Infinite integration (new in 1.0.0)** — when a free-tier model answers `provider.free-limit`,
  AURA can ask OpenCode Infinite to rotate the exit IP and retry the task. The GPL-3.0-only OpenCode Infinite
  plugin sources are vendored under `src/integrations/opencode-infinite/` and used across a local
  process/HTTP boundary.
- **Local remote relay** — `src/services/free-relay` provides an HTTP + WebSocket relay for development and
  LAN/self-hosted use (`run.bat` sets `AURA_USE_LOCAL_RELAY=1`).
- **Privacy-first telemetry** — the telemetry module is a no-op that keeps its public exports; nothing is
  sent anywhere.

## Quick start (run from source, Windows)

Requirements: **Windows 10/11 x64**, **Node.js 20+** (tested on Node 24), npm.

```powershell
git clone https://github.com/itsengineer/aura-os.git
cd aura-os
npm install                 # root dev tooling: electron 34.5.8 + electron-builder
cd src; npm install; cd ..  # production dependencies (electron runtime, sqlite, etc.)
run.bat                     # runs the source tree directly (no build step)
```

`run.bat -DryRun` boots the app, shows the window briefly and exits 0 — a quick smoke test.
`run.bat -CloudOnly` starts just the local relay (`src/tools/cloud-server.js`) on port 8787.

> **Dev sandbox:** `run.bat` / `scripts/run.ps1` are development tools. They isolate app data in
> `.data\userdata` and set `AURA_USE_LOCAL_RELAY=1` / `AURA_FREE_RELAY_PORT=8787`. The product build never
> uses this sandbox; an installed AURA uses `%APPDATA%\AURA`.

See [docs/setup.md](docs/setup.md) for details, [docs/building.md](docs/building.md) for packaging, and
[docs/troubleshooting.md](docs/troubleshooting.md) if something does not start.

## OpenCode Infinite (default AI engine)

**OpenCode Infinite is the default engine for the whole assistant** — main chat, voice, sub-agents and heavy
agent tasks. Built-in Gemini stays available as an opt-in provider.

| Setting | Value |
| --- | --- |
| Assistant engine | `aiEngine: "opencode"` (default) or `"provider"` (your own keys) — `opencode_engine_config.json`; switchable in Settings → AI Engine |
| Sub-agent engine mode | `opencode` (default), `gemini`; legacy `auto` migrates to `opencode` — `sub_agent_config.json` → `engine` |
| OpenCode options | `agent`, `chatAgent`, `chatTimeoutMs`, `model`, `workspace`, `timeoutMs`, `maxLimitRetries`, `keepSessions` |
| Backend lookup | `AURA_OPENCODE_BIN` → OpenCode Infinite Rune CLI → npm `opencode-ai` backend → `opencode` on PATH |
| Attach to an existing server | `AURA_OPENCODE_SERVER_URL` (+ `AURA_OPENCODE_PASSWORD`) |
| Disable the engine | `AURA_OPENCODE_DISABLED=1` (or `enabled: false` in `opencode_engine_config.json`) |
| Prefer npm over Rune CLI | `AURA_OPENCODE_PREFER=npm` |
| Config file | `%APPDATA%\AURA\opencode_engine_config.json` |
| Log file | `%APPDATA%\AURA\opencode-engine.log` |

How it works:

1. At boot AURA starts two loopback helpers with random per-launch tokens: the **OpenCode gateway**
   (OpenAI-compatible `/v1/chat/completions`, `/aura/chat`, `/v1/models`, `/health`, `/aura/rotate`) and the
   **live bridge** (a WebSocket that speaks the Gemini Live text subset for the prebuilt renderer). About 3 s
   after the window appears it warms up the OpenCode backend in the background.
2. The prebuilt renderer needs no source changes: the preload shim points its Gemini Live socket at the live
   bridge and reroutes provider chat calls to the gateway. Placeholder keys keep the Settings UI happy and are
   never saved; the probes are answered locally.
3. AURA locates an OpenCode binary and spawns `opencode serve --hostname 127.0.0.1 --port <free>` with a
   random per-launch password. The server is only reachable on loopback and is stopped when AURA exits.
4. AURA detects whether the backend speaks the OpenCode v2 API (`/api/session/...`) or the stock v1 API
   (`/session/...`), creates a session in the workspace (`Documents` by default), sends the prompt (system
   instruction + history + current message) and waits for the session to become idle.
5. For sub-agents the final assistant text is parsed as the structured JSON (`summary`, `content`,
   `structuredData`, `artifacts`); plain text replies are wrapped in that schema.
6. If a task fails with a free-tier limit (`provider.free-limit`, quota, 429, …) and the OpenCode Infinite
   control API (`127.0.0.1:18130`) is available, AURA requests an exit-IP rotation and retries up to
   `maxLimitRetries` times (default 3).
7. Temporary OpenCode sessions are deleted afterwards unless `keepSessions` is true.
8. **Voice:** `aura-voice` talks to the gateway's `/v1/chat/completions` for the brain and uses local Windows
   speech (`System.Speech` via `local_sapi.ps1`) to recognize speech and to synthesize replies in the active
   character's voice — no Gemini key needed.

IPC channels: `opencode-engine-status`, `opencode-engine-config`, `opencode-engine-run`,
`opencode-engine-stop`, `opencode-infinite-status`, `opencode-infinite-rotate`, `opencode-ai-engine`,
`opencode-chat`, `opencode-live-info` (+ sync variant), `opencode-voice-config`. The preload also exposes
`window.auraOpenCode` (`status`, `liveInfo`, `getEngine`, `setEngine`, `chat`, `rotate`, `voiceConfig`).

**Install the OpenCode backend:** either install the OpenCode Infinite Rune CLI (provides the Infinite engine
and automatic IP rotation), or install the `opencode-ai` npm package, or point `AURA_OPENCODE_BIN` at any
OpenCode binary. To enable free-limit rotation with a stock OpenCode server, install the vendored plugin from
`src/integrations/opencode-infinite/plugin` (`install-release.ps1` or `install.ps1`).

**License boundary:** OpenCode Infinite is **GPL-3.0-only**. Its sources are vendored unmodified in
`src/integrations/opencode-infinite/` with their own `LICENSE`; AURA's MIT code never links against them — it
only starts binaries and calls their local HTTP control API. Details, provenance and install steps:
[docs/opencode-engine.md](docs/opencode-engine.md) and `src/integrations/opencode-infinite/AURA-VENDOR.md`.

## Repository layout

```
aura-os/
├─ run.bat / build.bat          dev run and packaging entry points
├─ scripts/                     run.ps1 (source run, local relay) · build.ps1 (electron-builder)
├─ electron-builder.yml         Windows x64 NSIS packaging config (appId com.cyberbuddy.aura)
├─ build/                       installer/app icons (generated)
├─ docs/                        architecture, setup, engine, configuration, remote, FAQ, privacy, roadmap
├─ .github/                     banner + issue/PR templates
└─ src/                         application source
   ├─ electron/                 main process: main.js, preload.js, main/ipc/*, services/*
   │  └─ services/              opencode-engine.js, opencode-infinite.js, opencode-gateway.js,
   │                            opencode-live-bridge.js, sub-agent-manager.js, …
   ├─ desktop/remote/           remote companion: relay client, pairing, tunnel, brain, tts
   ├─ services/free-relay/      local relay server (HTTP + WebSocket)
   ├─ packages/protocol/        remote protocol helpers
   ├─ integrations/opencode-infinite/   vendored GPL-3.0-only OpenCode Infinite plugin (unmodified)
   ├─ dist/                     prebuilt frontend bundle + media (required runtime assets; see below)
   ├─ videos/                   bundled tutorial/avatar clips
   ├─ public/                   public assets (logo)
   ├─ aura-voice/               Python voice sidecar source: OpenCode brain + local Windows speech (optional runtime)
   ├─ aura-computer/            Python computer-use sidecar source (optional runtime)
   ├─ tools/                    dev tools: cloud-server.js, extract-asar.js
   └─ package.json              app manifest (entry: electron/main.js)
```

**Why is `src/dist` committed?** AURA's UI is shipped as a prebuilt Vite bundle (`src/dist/assets/index-aura.js`
and friends). Rebuilding it requires the original frontend sources, which are not part of this repository, so
the bundle and its media are committed as required runtime assets. Everything else that is generated
(`node_modules/`, `release/`, `.data/`, logs, EXE/DLL/bytecode caches) is ignored.

## Configuration

AURA stores its data in `%APPDATA%\AURA` (packaged) or `.data\userdata` (dev sandbox). The default engine
(OpenCode Infinite) needs no model keys. If you switch to your own provider keys, they are stored through the
OS-encrypted key store and can also come from environment variables (`GEMINI_API_KEY`, `OPENROUTER_API_KEY`,
…). See [docs/configuration.md](docs/configuration.md) for every path, environment variable and config file.

## Security & privacy

- No telemetry. No phone-home. No upstream cloud or payment endpoints.
- Support requests go to GitHub Issues only.
- The OpenCode server is spawned on `127.0.0.1` with a random per-launch password.
- The OpenCode gateway and live bridge listen on `127.0.0.1` only, with random per-launch bearer tokens; CORS
  on the gateway allows local loopback origins only. Placeholder keys used by the shim are never saved.
- The local relay is for development/self-hosting; review [docs/remote.md](docs/remote.md) before exposing it
  beyond your LAN.

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Credits & license

- **AURA 1.0.0** — © 2026 CYBER-BUDDY · MIT License.
- Based on **ARIAL OS Gen 1** — © 2025 Alfaaz Khan · MIT License
  (upstream: <https://github.com/alfaazkhanofficial/Arial>).
- Built-in agent backend: **OpenCode** (<https://opencode.ai>) via its local HTTP server API.
- Optional free-limit IP rotation: **OpenCode Infinite** by jekooo
  (<https://gitlab.com/jekooo/opencode-infinite>) · GPL-3.0-only, vendored separately.
- Local voice: Windows **System.Speech** (SAPI) synthesis and recognition through PowerShell.

See [LICENSE](LICENSE), [NOTICE.md](NOTICE.md) and [CREDITS.md](CREDITS.md) for the full texts and
third-party notices.
