# Architecture

AURA is an Electron desktop application with a Node.js main process, a prebuilt React frontend served from
`src/dist`, optional Python sidecars, and a headless OpenCode Infinite service that is the default AI engine
for the main assistant chat, voice and agent tasks.

```
┌────────────────────────────────────────────────────────────────────────────┐
│ Electron renderer (src/dist — prebuilt Vite/React bundle)                  │
│  UI · onboarding · voice UI · settings · avatar · face lock wasm           │
│  preload main-world shim: WebSocket/fetch redirect + Settings engine card  │
└───────────────────────────────▲────────────────────────────────────────────┘
                                │ contextBridge (preload.js, channel allowlist)
┌───────────────────────────────┴────────────────────────────────────────────┐
│ Main process (src/electron/main.js)                                        │
│                                                                            │
│  IPC handlers (main/ipc/*)                                                 │
│   auth · system · skills · computer · awareness · memory · facelock ·      │
│   onboarding · voice-beta · file-memory · world-feed · weather · tutorial ·│
│   desktop · remote · media                                                 │
│                                                                            │
│  Services (services/*)                                                     │
│   memory (SQLite) · file-memory · key-store · voice-beta-manager ·         │
│   computer-manager · facelock-manager · awareness-manager ·                │
│   opencode-gateway  (127.0.0.1 HTTP, bearer token)                         │
│   opencode-live-bridge (127.0.0.1 WebSocket, Gemini Live text subset)      │
│   sub-agent-manager ──► opencode-engine ──► opencode serve (127.0.0.1)     │
│                    │                └────► opencode-infinite (control API) │
│                    └──► @google/genai (opt-in provider mode only)          │
│   aura-updater · remote-server · telemetry (no-op) · static-server         │
└───────────────┬─────────────────────────┬──────────────────────────────────┘
                │ HTTP (gateway) + env    │ HTTP + WebSocket
┌───────────────▼────────────┐  ┌─────────▼─────────────────────────────────┐
│ Python sidecars (optional) │  │ Remote companion                          │
│  aura-voice  (OpenCode     │  │  desktop/remote (relay client, pairing,   │
│   brain + local SAPI)      │  │  free tunnel, brain, tts)                 │
│  aura-computer (use tools) │  │  services/free-relay (local relay server) │
└────────────────────────────┘  │  packages/protocol                        │
                                └───────────────────────────────────────────┘
```

## Process boundaries

| Area | Entry point | Notes |
| --- | --- | --- |
| App entry | `src/electron/main.js` | `app.whenReady` → bootstrap dirs, managers, IPC, window |
| Preload | `src/electron/preload.js` | `contextBridge` exposes `window.electronAPI` + `window.auraOpenCode`; `INVOKE_CHANNELS` allowlist; main-world shim redirects Gemini Live / provider chat to the loopback bridges and injects the Settings card |
| IPC | `src/electron/main/ipc/index.js` | `registerDomainHandlers()` registers each `*-handlers.js` module |
| Sub-agents | `services/sub-agent-manager.js` | Roles, history, engine routing (`opencode` default / `gemini`), parallel batches |
| OpenCode engine | `services/opencode-engine.js` | Spawns/attaches to OpenCode, warm-up, v1/v2 API, model cache, retries |
| OpenCode gateway | `services/opencode-gateway.js` | Loopback OpenAI-compatible HTTP bridge (`/v1/chat/completions`, `/aura/chat`, `/v1/models`, `/health`, `/aura/rotate`) |
| Live bridge | `services/opencode-live-bridge.js` | Loopback WebSocket speaking the Gemini Live text subset for the prebuilt renderer's main chat |
| Infinite bridge | `services/opencode-infinite.js` | Detection + control API (`/status`, `/rotate`) |
| Frontend | `src/dist/` | Prebuilt bundle; `index.html` → `assets/index-aura.js` |
| Relay | `src/services/free-relay/server.js` | HTTP + WebSocket, SQLite persistence; run with `src/tools/cloud-server.js` |
| Protocol | `src/packages/protocol/` | Shared message types/helpers for desktop ↔ phone |
| Voice sidecar | `src/aura-voice/server.py` | Optional Python process; OpenCode brain via the gateway + local Windows SAPI speech (`local_speech.py`, `local_sapi.ps1`) |
| Computer sidecar | `src/aura-computer/runner.py` | Optional Python desktop-control process |

## Boot sequence

1. `ensureAuraDirectories(app)` creates the data root (`%APPDATA%\AURA` or sandbox) and bootstrap folders.
2. Managers are instantiated: memory, file memory, voice beta, computer, face lock, awareness, sub-agents,
   push-to-talk, desktop presence, gesture control.
3. The OpenCode engine is configured (lazy — the server itself is not spawned yet).
4. Optional remote server (`RemoteServer`) and `AuraRemoteCoordinator` start; the auto-updater is registered.
5. `registerDomainHandlers()` installs IPC handlers.
6. The loopback **OpenCode gateway** and **live bridge** start and export
   `AURA_OPENCODE_GATEWAY_URL` / `AURA_OPENCODE_GATEWAY_TOKEN`; then the main window loads
   `src/dist/index.html`.
7. ~3 s after the window opens, when `aiEngine` is `opencode`, the engine warms up in the background (spawns
   `opencode serve` + loads the model catalogue); the preload shim reads the bridges' URLs/tokens synchronously.
8. On quit, managers shut down, the OpenCode live bridge and gateway close, and the OpenCode child process is
   killed.

## Local vs product data

- **Dev sandbox** (`run.bat`): `--user-data-dir=.data\userdata`, local relay env `AURA_USE_LOCAL_RELAY=1`,
  `AURA_FREE_RELAY_PORT=8787`.
- **Product build**: standard Electron `%APPDATA%\AURA`; never references `.data`.

## Default assistant flow (OpenCode Infinite)

```
Renderer (prebuilt src/dist)
  ├─ Gemini Live WebSocket ─ preload shim ─► live bridge ──────────┐
  ├─ provider chat fetch   ─ preload shim ─► gateway ──────────────┤
  └─ key probes (placeholder keys) ─ preload shim ─► mocked 200 JSON

aura-voice (Python sidecar)
  ├─ brain: Pipecat OpenAILLMService ─► gateway /v1/chat/completions ─┤
  └─ local speech: SAPI TTS/STT (local_sapi.ps1)                      │
                                                                      ▼
                                                    OpenCodeGateway.complete()
                                                                      │
                                                                      ▼
                                  OpenCodeEngine.runTask ─► opencode serve (loopback)
                                                    └─ limit error ─► OpenCodeInfinite.rotate() ─► retry
```

- Engine selection: `opencode_engine_config.json` → `aiEngine` (`"opencode"` default, `"provider"` opt-out) and
  `localStorage.aura_ai_engine`; toggled from the Settings → AI Engine card (`window.auraOpenCode.setEngine`).
- Placeholder keys returned to the renderer in OpenCode mode are never stored and their probes are mocked by
  the preload shim.

## Sub-agent execution flow

```
run-sub-agent IPC / sub-agent-manager action
        │
        ▼
SubAgentManager.runSubAgent → runSingle / runParallel
        │  role prompt + task + context + history
        ▼
engine preference (opencode [default] | gemini)
   ├─ opencode ──────► OpenCodeEngine.runTask ─► opencode serve (/api/... or /session/...)
   │                         └─ limit error ─► OpenCodeInfinite.rotate() ─► retry
   └─ gemini ────────► _callGeminiModel (@google/genai, JSON schema)
        │
        ▼
normalize { summary, content, structuredData, artifacts } → history → result
```

See [opencode-engine.md](opencode-engine.md) for the engine details.
