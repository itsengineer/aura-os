# OpenCode Infinite — AURA's Default AI Engine

**OpenCode Infinite** is the default AI engine of AURA 1.0.0. It powers:

- the main assistant chat (typed messages in the assistant's **Classic** and **new** views),
- voice conversation through the `aura-voice` sidecar (the brain is OpenCode, speech is heard and spoken locally),
- sub-agents (Research, Coder, Planner, Writer, Evaluator), and
- heavy, long-running coding/research tasks.

The engine is a headless `opencode serve` process on loopback that AURA talks to over its local HTTP API.
AURA never opens or embeds the OpenCode UI. **No Gemini / OpenRouter / OpenAI / Anthropic API key is needed**
while OpenCode Infinite is the engine: the Rune CLI (or another supported OpenCode backend) supplies the models
and OpenCode Infinite handles free-tier exit-IP rotation. If you prefer your own provider keys, switch
**Settings → AI Engine → Use my own API keys** at any time.

Optionally, **OpenCode Infinite** keeps free-tier models usable: when a provider answers `provider.free-limit`,
it rotates the exit IP (WARP / Tor / public proxies, depending on the installed engine) and the task is retried.

## Components

| File | Role | License |
| --- | --- | --- |
| `src/electron/services/opencode-engine.js` | Binary discovery, server lifecycle + background warm-up, v1/v2 HTTP client, session handling, free-limit retry loop | MIT |
| `src/electron/services/opencode-infinite.js` | Detects Rune CLI / Infinite plugin / sidecar, reads `control.token`, calls `/status` and `/rotate`, optionally loads the plugin into a stock OpenCode server | MIT |
| `src/electron/services/opencode-gateway.js` | Loopback OpenAI-compatible gateway used by the renderer, the live bridge and `aura-voice` | MIT |
| `src/electron/services/opencode-live-bridge.js` | Loopback WebSocket server that speaks the Gemini Live text subset for the prebuilt renderer | MIT |
| `src/electron/preload.js` | Main-world shim (WebSocket/fetch redirect, placeholder-key probe mocks, Settings card) and the `window.auraOpenCode` bridge | MIT |
| `src/electron/services/sub-agent-manager.js` | Routes sub-agent tasks to OpenCode (`engine: opencode \| gemini`; legacy `auto` migrates to `opencode`) | MIT |
| `src/aura-voice/aura_voice/local_speech.py`, `local_sapi.ps1` | Local Windows speech: character-voice TTS and dictation STT via `System.Speech` | MIT |
| `src/integrations/opencode-infinite/` | Unmodified vendored OpenCode Infinite `plugin/` and `agents/` sources | **GPL-3.0-only** |

### License boundary

OpenCode Infinite is GPL-3.0-only. Its sources are kept in their own directory with their own `LICENSE` and
`AURA-VENDOR.md`. AURA's MIT code does not `require()` or bundle them; the integration happens through
separate processes and loopback HTTP/WebSocket. If you build a combined work that bundles or links GPL-3.0
code with AURA, that combined work must comply with GPL-3.0.

## Backend discovery

`findOpenCodeBin()` in `opencode-engine.js` picks the first existing candidate (override order with
`AURA_OPENCODE_PREFER=npm`):

1. `AURA_OPENCODE_BIN` — explicit path to any `opencode` / `opencode-cli` binary or `.js` entry point.
2. **OpenCode Infinite Rune CLI** — `%LOCALAPPDATA%\Programs\OpenCode Infinite Rune\opencode-cli.exe`
   (also checked: `OpenCode Rune`, `opencode`, `bin\` subfolders, `~/.opencode/bin/opencode(.exe)`).
3. **npm backend** — `opencode-ai` / `opencode-windows-x64` / `@opencode/opencode-windows-x64` under the
   project root, `src/`, `app.asar.unpacked` or `process.resourcesPath`, and `.bin/opencode.*`.
4. `opencode` or `opencode-cli` on `PATH`.

If `AURA_OPENCODE_SERVER_URL` is set, AURA attaches to that server instead of spawning one; supply the password
with `AURA_OPENCODE_PASSWORD` when the server requires one.

## Server lifecycle

- At app boot AURA starts the loopback **gateway** and **live bridge** (before the window is created). Neither
  spawns the OpenCode server by itself.
- About 3 s after the main window appears, if the engine is enabled and `aiEngine` is `opencode`, AURA warms the
  backend up in the background (`warmUp()`): it spawns the server and waits for the model catalogue to load.
  The log line looks like `warm-up ready in 9448ms (api=v2, models=9)`. Skipped when `enabled: false`,
  `aiEngine: "provider"` or `AURA_OPENCODE_DISABLED=1`.
- On the first task or status query (or during warm-up), AURA spawns
  `opencode serve --hostname 127.0.0.1 --port <free port>` with a random password (`OPENCODE_PASSWORD` /
  `OPENCODE_SERVER_PASSWORD`) and `OPENCODE_DISABLE_AUTOUPDATE=true`.
- It probes `GET /api/session?limit=1` (v2 API) and then `GET /session` (v1 API) to detect the dialect.
  Basic auth is `opencode:<password>`.
- `.cmd`/`.bat` shims are launched through `cmd.exe /d /s /c`; `.js` entry points through Electron's Node.
- Startup timeout is 60 s. The child's stdout/stderr go to `%APPDATA%\AURA\opencode-engine.log`.
- `stop()` (called on `before-quit` / `window-all-closed`) kills the child tree with `taskkill /T /F` on Windows.
  Attached external servers are never killed.
- When a stock (non-Rune) backend is spawned and an installed Infinite plugin folder is found, AURA passes it
  via `OPENCODE_CONFIG_CONTENT` as `{ "plugins": ["<dir>"] }` (existing `OPENCODE_CONFIG_CONTENT` is left alone).
  For the Rune CLI it sets `OPENCODE_INFINITE_AUTO_ROTATE=1` unless already set.

## Task flow (`runTask` → `_runV2` / `_runV1`)

1. On v2, wait for the model catalogue (up to 30 s, polling every 600 ms). A populated catalogue is cached for
   10 minutes, so warm calls skip the slow `GET /api/model` refresh.
2. Create a session in the workspace (`location: { directory }` on v2; `POST /session` on v1) with the chosen
   agent (`build` by default) and optional model (`provider/model` or `provider/model#variant`). On a cold Rune
   server `POST /api/session` can take 10–20 s, so AURA allows 60 s for it.
3. Send the prompt (`POST /api/session/:id/prompt` → `{ text }` on v2, 60 s timeout;
   `POST /session/:id/message` → `{ parts: [{ type: 'text', text }], model, agent }` on v1).
4. v2: poll `GET /api/session/:id` until `time.idle` advances past the prompt (or `outcome` is set), up to
   `timeoutMs`; on timeout call `POST /api/session/:id/interrupt`.
5. Read `GET /api/session/:id/message?limit=40&order=desc` and summarise assistant text, reasoning and tool
   calls. On v1 the synchronous response already contains `info` + `parts`.
6. Delete the session (`DELETE /api/session/:id`) unless `keepSessions` is true.
7. Return `{ ok, api, sessionId, model, agent, outcome, finish, text, reasoning, toolCalls, error, limitHit,
   attempts, rotations, elapsedMs }`.

**Free-limit retry:** if the attempt fails and the error/outcome matches
`free-limit | provider.free-limit | usage limit | limit reached | rate limit | too many requests | quota | 429`,
AURA calls `getOpenCodeInfinite().rotate()` and retries up to `maxLimitRetries` times. Each rotation result is
recorded in `rotations`. If rotation is unavailable the retry loop stops early (same IP would hit the same
limit) and the task fails with the provider's error.

## Default engine: gateway and live bridge

```
Renderer (prebuilt src/dist, served on http://127.0.0.1:5173 or app://)
  │  Gemini Live WebSocket ──preload shim──► ws://127.0.0.1:<port>/live?token=…  (opencode-live-bridge.js)
  │  provider chat fetch   ──preload shim──► http://127.0.0.1:<port>/v1/chat/completions (opencode-gateway.js)
  │  key probes (placeholder keys) ─shim──► mocked 200 JSON (no network request)
  ▼
Python aura-voice sidecar
  │  brain: Pipecat OpenAILLMService ──► gateway /v1/chat/completions
  │  ears/voice: local Windows SAPI ──► PowerShell helper (local_sapi.ps1)
  ▼
opencode-gateway ──► OpenCodeEngine.runTask ──► opencode-cli.exe serve --hostname 127.0.0.1 --port <random>
                                                        └─ free-limit ─► OpenCode Infinite /rotate
```

### Gateway (`opencode-gateway.js`)

Bound to `127.0.0.1` on an ephemeral port with a random 32-byte bearer token, regenerated on every app start.
The token and URL are exported to child processes as `AURA_OPENCODE_GATEWAY_URL` and
`AURA_OPENCODE_GATEWAY_TOKEN`, handed to the preload shim through IPC, and available to the main process via
`getOpenCodeGateway().info()`.

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET /health` (or `/`) | none | liveness + `{ aiEngine, enabled, models, stats }`; never spawns OpenCode |
| `GET /v1/models` | bearer | static list: `aura-opencode`, `opencode-infinite` |
| `POST /v1/chat/completions` | bearer | OpenAI-compatible chat completions. `stream: true` returns SSE chunks (the full answer is emitted as deltas after OpenCode finishes); otherwise a JSON `chat.completion`. `model` is ignored / echoed. |
| `POST /aura/chat` | bearer | `{ prompt \| messages, system?, spoken?, timeoutMs? }` → `{ ok, text, error, elapsedMs, meta }` |
| `POST /aura/rotate` | bearer | ask OpenCode Infinite for a fresh exit IP (`{ timeoutMs? }`) |

- Bearer token is read from `Authorization: Bearer <token>` or `X-Aura-Gateway-Token`. Comparison is
  constant-time. Missing/wrong tokens return `401`.
- CORS is enabled only for local origins (`http://127.0.0.1:*`, `http://localhost:*`, `http://[::1]:*`, `null`);
  preflight `OPTIONS` never requires the token.
- Messages are converted into one OpenCode prompt by `buildChatPrompt()`: `[Your identity and instructions from
  AURA]` (system/developer messages), `[Conversation so far]` (up to 24 prior turns), `[Current user message]`,
  and a `[How to reply]` instruction. With `spoken: true` it asks for plain text, 1–4 short sentences.
- `complete()` calls `engine.runTask` with `agent = chatAgent || agent || 'build'` and `timeoutMs` =
  `chatTimeoutMs` (default 180 s, 15 s – 15 min).

### Live bridge (`opencode-live-bridge.js`)

A loopback WebSocket server at `ws://127.0.0.1:<port>/live?token=<token>` (wrong path/token → HTTP 401). It
emulates the small subset of the Gemini Live `BidiGenerateContent` protocol the prebuilt renderer needs for
text chat:

| Client → bridge | Bridge → client |
| --- | --- |
| `{ setup: { model, systemInstruction, ... } }` | `{ setupComplete: {} }` |
| `{ realtimeInput: { text } }` (typed chat) | `{ serverContent: { outputTranscription: { text } } }` deltas, then `{ serverContent: { turnComplete: true } }` and `usageMetadata` |
| `{ clientContent: { turns: [{ role, parts: [{ text }] }] } }` | same answer flow (full-history messages are de-duplicated) |

- The system instruction from `setup` becomes the system message; the connection keeps the rolling chat history
  and sends it to `gateway.complete({ messages }, { spoken: false })`.
- `realtimeInput.audio` frames (microphone chunks from the renderer) are ignored. The bridge returns **no
  audio**; voice conversation is handled by `aura-voice`.
- If OpenCode fails, the bridge sends a short apology (`I couldn't reach my OpenCode engine just now. (…)`)
  followed by `turnComplete` so the UI never hangs.
- Stats (`connections`, `prompts`, `errors`, `lastAt`, `lastOk`, `lastError`) are available through
  `opencode-live-info`.

### Preload shim and placeholder keys (`preload.js`)

While the engine is `opencode`, `window.WebSocket` and `window.fetch` are wrapped in the page's main world:

- Gemini Live WebSocket URLs (`generativelanguage.googleapis.com`, `BidiGenerateContent`) are redirected to the
  live bridge URL.
- OpenAI-compatible chat-completion `fetch` calls to `openrouter.ai`, `api.openai.com`, `api.groq.com` and
  Gemini's `/v1beta/openai/chat/completions` are redirected to the gateway's `/v1/chat/completions` with the
  bearer token and `model: "aura-opencode"` (this also serves renderer features such as Visual Hub, memory
  agents and world-feed briefs).
- The prebuilt renderer refuses to start without a provider key, so `get-gemini-token` / `get-openrouter-token` /
  `get-openai-token` / `get-groq-token` return clearly-marked **placeholder** keys when no real key is saved:
  `AIzaAURA-OPENCODE-LOCAL-…`, `sk-or-aura-opencode-local-…`, `sk-aura-opencode-local-…`,
  `gsk-aura-opencode-local-…`. Real saved keys are returned untouched.
- The shim answers the Settings key probes made with those placeholders locally, so the UI shows healthy cards
  instead of “Key rejected”: Gemini `GET /v1beta/models?pageSize=1`, OpenRouter `GET /api/v1/key`, OpenAI/Groq
  `GET /models`. Real chat calls (including a Gemini/OpenRouter probe that sends a chat message) are not
  mocked — they fall through to the gateway and get a real OpenCode answer.
- Placeholder values are **never stored**: the `save-*-token` IPC handlers ignore them and the getters ignore any
  placeholder found in the key store. Switching to `provider` mode therefore returns only genuinely saved keys.
- Engine selection: `localStorage.aura_ai_engine` (`"opencode"` default, `"provider"` to opt out) and
  `opencode_engine_config.json` → `aiEngine`. Changing it via the Settings card updates both.
- `window.auraOpenCode` (exposed through `contextBridge`): `status()`, `liveInfo()`, `getEngine()`,
  `setEngine('opencode' | 'provider')`, `chat(payload)`, `rotate(options)`, `voiceConfig()`.

**Settings → AI Engine card.** The prebuilt renderer has no React source, so the preload injects a card at the
top of the AI Engine page (right below “Choose what runs AURA.”) using a `MutationObserver` that keeps a single
`#aura-opencode-card` node alive across re-renders. The card shows:

- title **OpenCode Infinite** with a `DEFAULT ENGINE` badge and a live status (`Ready · Rune CLI`,
  `Backend not found`, or `Paused · using your keys`),
- two mode buttons — **OpenCode Infinite** and **Use my own API keys** — wired to `auraOpenCode.setEngine()`,
- a note that chat, voice and sub-agents use OpenCode Infinite and that voice replies use the active character's
  voice with local Windows speech.

## Voice with OpenCode Infinite and local speech

When OpenCode is the engine, voice needs no provider key at all:

- **`voice-beta-manager.js`** defaults the provider to `'opencode'`. It starts the gateway first and passes its
  URL/token to the Python sidecar via the environment. The payload uses `voice: 'local'` and
  `brain: { provider: 'opencode', model: 'aura-opencode' }`; `getRemoteVoiceProfile()` returns
  `voiceEngine: 'local'` with an empty Gemini key.
- **Python config (`aura_voice/config.py`)** lists `"opencode"` first in `PROVIDERS`, adds `"local"` to
  `VOICE_ENGINES`, defaults `Brain` to OpenCode / `aura-opencode`, maps `Keys.for_brain('opencode')` to the local
  voice, and reports no missing keys for OpenCode. `voice_model` is `local-windows-sapi` when the voice engine is
  local.
- **Pipeline (`aura_voice/pipeline.py`)**:
  - `build_llm` routes OpenCode to Pipecat's `OpenAILLMService` with
    `base_url = "<gateway>/v1"`, `api_key = gateway token`, `model = "aura-opencode"` and the character system
    prompt. If the gateway environment is missing it raises `ConfigError("runtime_missing", …)`.
  - `build_stt` uses `LocalSTTService` (local Windows dictation) when OpenCode is the engine and no Gemini key
    exists.
  - `build_speaker` returns `LocalSpeech` when the voice engine is `local`; `build_tts` wraps it so the rest of
    the pipeline still sees a 24 kHz mono 16-bit audio stream.
- **`local_speech.py` + `local_sapi.ps1`**: a single PowerShell helper (`Add-Type System.Speech`) runs
  out-of-process with `-NoProfile` and `CREATE_NO_WINDOW`; requests travel as a UTF-8 JSON temp file (so reply
  text never touches the command line) and are deleted afterwards.
  - `synthesize`: picks an installed voice from the character's candidate list, then matching gender, then the
    first enabled voice; applies the preset rate/pitch (SSML `prosody`) plus style/mood modifiers; writes a
    24 kHz, 16-bit, mono WAV and strips the 44-byte RIFF header before returning PCM.
  - `recognize`: records one utterance with `System.Speech.Recognition` (`DictationGrammar`, installed
    recognizer culture), up to 40 `Recognize` calls, and returns text.
  - `voices`: lists enabled SAPI voices for diagnostics.
  - Presets exist for the built-in characters (`female_girlfriend`, `female_soulmate`, `female_listener`,
    `male_jarvis`, `male_boyfriend`, …). A character whose preferred voice is not installed falls back to the
    closest installed voice; male presets on a PC with only female voices still get a lower pitch and slower
    rate. Only voices actually installed in Windows can be used (English desktops typically ship
    `Microsoft Hazel Desktop` en-GB and `Microsoft Zira Desktop` en-US).
- **Runtime**: the voice engine itself runs from the bundled Python runtime (`voice-runtime`). If that runtime
  is absent from a source copy, AURA shows “AURA Voice is missing from this copy” — the text assistant still
  works.

## OpenCode Infinite detection and control

`opencode-infinite.js` looks for:

- **Rune installation** (CLI + state dir): `%LOCALAPPDATA%\Programs\OpenCode Infinite Rune|OpenCode Rune|opencode-infinite`,
  state in `%APPDATA%\rune-opencode\infinite.json` (mode, auto-rotate).
- **Infinite plugin**: `%LOCALAPPDATA%\Programs\opencode-infinite-plugin\versions\<v>\plugin` or `plugin\`,
  sidecar binary `sidecar\bin\infinite-sidecar.exe` (override with `INFINITE_SIDECAR`), state dir
  `%APPDATA%\opencode-infinite-plugin` (override with `INFINITE_STATE_DIR`).
- **Vendored sources**: `src/integrations/opencode-infinite/` (reported as `source: 'vendored'`, never treated
  as installed unless a compiled sidecar sits beside it).

Control API: `GET http://127.0.0.1:18130/status` and `POST /rotate`, authorised with
`Authorization: Bearer <control.token>` (64 hex chars in `<state dir>/control.token`). If the sidecar binary is
present but the API is not reachable, `rotate()` starts the sidecar detached and waits up to 20 s for `/status`.

### Installing OpenCode Infinite

The vendored folder is source only (no compiled sidecar binaries are committed). To install it, follow the
upstream scripts inside `src/integrations/opencode-infinite/`:

```powershell
# Requires Rust (cargo) for the sidecar and network access to the upstream release registry
powershell -NoProfile -ExecutionPolicy Bypass -File src\integrations\opencode-infinite\plugin\install.ps1
# or, without a Rust toolchain (downloads a signed release archive):
powershell -NoProfile -ExecutionPolicy Bypass -File src\integrations\opencode-infinite\plugin\install-release.ps1
```

These scripts copy the plugin into `%LOCALAPPDATA%\Programs\opencode-infinite-plugin`, stage helper binaries
(WARP/Tor/proxy tools) and register the plugin in your global `opencode.json`. Review the scripts before
running them; they are upstream code under GPL-3.0-only.

## Configuration

`%APPDATA%\AURA\opencode_engine_config.json` (defaults in `DEFAULT_CONFIG` of `opencode-engine.js`):

```json
{
  "enabled": true,
  "aiEngine": "opencode",
  "agent": "build",
  "chatAgent": "build",
  "chatTimeoutMs": 180000,
  "model": "",
  "workspace": "",
  "timeoutMs": 240000,
  "maxLimitRetries": 3,
  "keepSessions": false
}
```

| Key | Meaning |
| --- | --- |
| `enabled` | `false` disables OpenCode entirely (`sub-agent engine: gemini` still works) |
| `aiEngine` | `"opencode"` (default) or `"provider"` — which engine runs the main assistant chat, voice and default sub-agents |
| `agent` | OpenCode agent id for tasks: `build`, `general`, `explore`, `plan`, … |
| `chatAgent` | OpenCode agent id for conversational turns (main chat + voice); empty falls back to `agent` |
| `chatTimeoutMs` | Timeout for a chat/voice reply, 15 s – 15 min (default 180 s) |
| `model` | `provider/model` or `provider/model#variant`; empty = server default |
| `workspace` | Directory for OpenCode tools; empty = `Documents` (or home) |
| `timeoutMs` | Per-attempt timeout for `runTask`, clamped to 10 s – 30 min |
| `maxLimitRetries` | 0–10 rotations after a free-tier limit |
| `keepSessions` | Keep OpenCode sessions after the task (default deletes them) |

Sub-agent config `%APPDATA%\AURA\sub_agent_config.json` adds:

```json
{
  "engine": "opencode",
  "opencode": { "agent": "build", "model": "", "workspace": "", "timeoutMs": 240000, "maxLimitRetries": 3, "keepSessions": false }
}
```

`engine`:

- `opencode` — **default**; always use OpenCode; fail the task if it cannot run. Legacy `"auto"` values are
  migrated to `"opencode"`.
- `gemini` — built-in single-shot structured call via `@google/genai` (opt-out; requires a Gemini key).

A task object may override per call: `{ "agentType": "coder", "task": "…", "engine": "opencode",
"opencodeAgent": "build", "opencodeModel": "opencode/big-pickle", "workspace": "C:\\work\\repo" }`.

## IPC API

| Channel | Payload | Returns |
| --- | --- | --- |
| `opencode-engine-status` | – | config, backend (`found`, `bin`, `source`, `kind`), server state, models count, Infinite status, `lastError` |
| `opencode-engine-config` | `{patch}` or nothing | `{ok, config}` (saves when a patch is passed) |
| `opencode-engine-run` | `{prompt, agent?, model?, workspace?, timeoutMs?, maxLimitRetries?, keepSessions?}` | `runTask` result |
| `opencode-engine-stop` | – | `{ok:true}` (kills a spawned server) |
| `opencode-infinite-status` | – | detection + control status |
| `opencode-infinite-rotate` | `{timeoutMs?}` | rotation result |
| `opencode-ai-engine` | nothing → read; `{mode: "opencode" \| "provider"}` → save | `{ok, aiEngine, config}` |
| `opencode-live-info` | – | `{ok, aiEngine, engineEnabled, enabled, bridgeRunning, bridgeEnabled, wsUrl, gatewayUrl, gatewayToken, agent, model, stats}` |
| `opencode-live-info-sync` | – (sync `sendSync`) | same shape as `opencode-live-info`, used once by the preload |
| `opencode-chat` | `{prompt \| messages, system?, spoken?, timeoutMs?}` | `gateway.complete()` result (`ok, text, error, elapsedMs, meta`) |
| `opencode-voice-config` | – | `{ok, aiEngine, gatewayReady, model: "aura-opencode", tts: "local-character-voice", character}` |

All channels are allow-listed in `src/electron/preload.js`. The main-process gateway also exports
`AURA_OPENCODE_GATEWAY_URL` / `AURA_OPENCODE_GATEWAY_TOKEN` for child processes.

## Environment variables

| Variable | Effect |
| --- | --- |
| `AURA_OPENCODE_BIN` | explicit OpenCode binary / `.js` entry |
| `AURA_OPENCODE_PREFER=npm` | prefer the npm backend over the Rune CLI |
| `AURA_OPENCODE_DISABLED=1` | disable OpenCode for this run (chat/live bridge/gateway tasks fail, sub-agents need `gemini`) |
| `AURA_OPENCODE_SERVER_URL` / `AURA_OPENCODE_PASSWORD` | attach to an already-running OpenCode server |
| `AURA_OPENCODE_GATEWAY_URL` / `AURA_OPENCODE_GATEWAY_TOKEN` | set by AURA at boot for child processes (e.g. `aura-voice`) |
| `OPENCODE_CONFIG_CONTENT` | passed through to a spawned stock OpenCode server |

## Troubleshooting

- **First reply is slow or timed out once** — the Rune server was still cold. AURA warms it up ~3 s after the
  window opens; the log line `warm-up ready in …ms` in `%APPDATA%\AURA\opencode-engine.log` shows progress.
  Session creation and the first prompt allow 60 s, and later turns reuse the cached model catalogue.
- **“OpenCode backend not found”** — install the Rune CLI or the `opencode-ai` npm package, or set
  `AURA_OPENCODE_BIN` to the full path of `opencode.exe` / `opencode-cli.exe`.
- **Server failed to start** — read `%APPDATA%\AURA\opencode-engine.log`; check that the port range is not
  blocked and that the binary runs (`opencode-cli.exe --version`).
- **No models listed right after start** — free-tier models can take 10–30 s to appear while models.dev
  refreshes; the engine waits up to 30 s and then uses the server default.
- **Free-limit not recovered** — rotation requires a running or installable OpenCode Infinite sidecar and its
  `control.token`; check `opencode-infinite-status` and the sidecar logs. Without it, use a paid/own-key model
  or wait for the limit window to reset.
- **Rune CLI vs stock OpenCode** — the Rune CLI already embeds the Infinite engine (state in
  `%APPDATA%\rune-opencode\infinite.json`); the external sidecar/plugin path is for stock OpenCode servers.
- **Settings shows “Key rejected”** — only expected in `provider` mode with a mistyped/revoked key. In OpenCode
  mode placeholder probes are answered locally and the cards read “Connected”.
- **Voice is silent or uses an unexpected voice** — AURA Voice needs its bundled Python runtime; only Windows
  SAPI voices installed on the PC can be used (male presets fall back to the closest voice when no male voice is
  installed). Check `opencode-voice-config` and the `aura-voice` logs.
