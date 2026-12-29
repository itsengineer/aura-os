# Architecture

AURA is an Electron desktop application with a Node.js main process, a prebuilt React frontend served from
`src/dist`, optional Python sidecars, and a headless OpenCode service for heavy agent tasks.

```
┌────────────────────────────────────────────────────────────────────────────┐
│ Electron renderer (src/dist — prebuilt Vite/React bundle)                  │
│  UI · onboarding · voice UI · settings · avatar · face lock wasm           │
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
│   sub-agent-manager ──► opencode-engine ──► opencode serve (127.0.0.1)     │
│                    │                └────► opencode-infinite (control API) │
│                    └──► @google/genai (built-in fallback)                  │
│   aura-updater · remote-server · telemetry (no-op) · static-server         │
└───────────────┬─────────────────────────┬──────────────────────────────────┘
                │ stdio / HTTP            │ HTTP + WebSocket
┌───────────────▼────────────┐  ┌─────────▼─────────────────────────────────┐
│ Python sidecars (optional) │  │ Remote companion                          │
│  aura-voice  (Gemini Live) │  │  desktop/remote (relay client, pairing,   │
│  aura-computer (use tools) │  │  free tunnel, brain, tts)                 │
└────────────────────────────┘  │  services/free-relay (local relay server) │
                                │  packages/protocol                        │
                                └───────────────────────────────────────────┘
```

## Process boundaries

| Area | Entry point | Notes |
| --- | --- | --- |
| App entry | `src/electron/main.js` | `app.whenReady` → bootstrap dirs, managers, IPC, window |
| Preload | `src/electron/preload.js` | `contextBridge` exposes `window.electronAPI`; `INVOKE_CHANNELS` allowlist |
| IPC | `src/electron/main/ipc/index.js` | `registerDomainHandlers()` registers each `*-handlers.js` module |
| Sub-agents | `services/sub-agent-manager.js` | Roles, history, engine routing (`auto`/`opencode`/`gemini`), parallel batches |
| OpenCode engine | `services/opencode-engine.js` | Spawns/attaches to OpenCode, v1/v2 API, retries |
| Infinite bridge | `services/opencode-infinite.js` | Detection + control API (`/status`, `/rotate`) |
| Frontend | `src/dist/` | Prebuilt bundle; `index.html` → `assets/index-aura.js` |
| Relay | `src/services/free-relay/server.js` | HTTP + WebSocket, SQLite persistence; run with `src/tools/cloud-server.js` |
| Protocol | `src/packages/protocol/` | Shared message types/helpers for desktop ↔ phone |
| Voice sidecar | `src/aura-voice/server.py` | Optional Python process, `requirements.txt` |
| Computer sidecar | `src/aura-computer/runner.py` | Optional Python desktop-control process |

## Boot sequence

1. `ensureAuraDirectories(app)` creates the data root (`%APPDATA%\AURA` or sandbox) and bootstrap folders.
2. Managers are instantiated: memory, file memory, voice beta, computer, face lock, awareness, sub-agents,
   push-to-talk, desktop presence, gesture control.
3. The OpenCode engine is configured (lazy — no server is started until needed).
4. Optional remote server (`RemoteServer`) and `AuraRemoteCoordinator` start; the auto-updater is registered.
5. `registerDomainHandlers()` installs IPC handlers; the main window loads `src/dist/index.html`.
6. On quit, managers shut down and the OpenCode child process is killed.

## Local vs product data

- **Dev sandbox** (`run.bat`): `--user-data-dir=.data\userdata`, local relay env `AURA_USE_LOCAL_RELAY=1`,
  `AURA_FREE_RELAY_PORT=8787`.
- **Product build**: standard Electron `%APPDATA%\AURA`; never references `.data`.

## Sub-agent execution flow

```
run-sub-agent IPC / sub-agent-manager action
        │
        ▼
SubAgentManager.runSubAgent → runSingle / runParallel
        │  role prompt + task + context + history
        ▼
engine preference (auto | opencode | gemini)
   ├─ opencode/auto ─► OpenCodeEngine.runTask ─► opencode serve (/api/... or /session/...)
   │                         └─ limit error ─► OpenCodeInfinite.rotate() ─► retry
   └─ fallback ──────► _callGeminiModel (@google/genai, JSON schema)
        │
        ▼
normalize { summary, content, structuredData, artifacts } → history → result
```

See [opencode-engine.md](opencode-engine.md) for the engine details.
