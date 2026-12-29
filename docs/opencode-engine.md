# OpenCode Agent Engine & OpenCode Infinite

AURA's built-in sub-agent engine makes a single structured Gemini call. That is fine for short tasks, but it
has no tools, no workspace and no multi-step reasoning. For heavier work AURA delegates to the **OpenCode
agent backend**: a headless `opencode serve` process that AURA talks to over its local HTTP API. AURA never
opens or embeds the OpenCode UI.

Optionally, **OpenCode Infinite** keeps free-tier models usable: when a provider answers `provider.free-limit`,
it rotates the exit IP (WARP / Tor / public proxies, depending on the installed engine) and the task is retried.

## Components

| File | Role | License |
| --- | --- | --- |
| `src/electron/services/opencode-engine.js` | Binary discovery, server lifecycle, v1/v2 HTTP client, session handling, free-limit retry loop | MIT |
| `src/electron/services/opencode-infinite.js` | Detects Rune CLI / Infinite plugin / sidecar, reads `control.token`, calls `/status` and `/rotate`, optionally loads the plugin into a stock OpenCode server | MIT |
| `src/electron/services/sub-agent-manager.js` | Routes sub-agent tasks to OpenCode or built-in Gemini (`engine: auto \| opencode \| gemini`) | MIT |
| `src/integrations/opencode-infinite/` | Unmodified vendored OpenCode Infinite `plugin/` and `agents/` sources | **GPL-3.0-only** |

### License boundary

OpenCode Infinite is GPL-3.0-only. Its sources are kept in their own directory with their own `LICENSE` and
`AURA-VENDOR.md`. AURA's MIT code does not `require()` or bundle them; the integration happens through
separate processes and loopback HTTP. If you build a combined work that bundles or links GPL-3.0 code with
AURA, that combined work must comply with GPL-3.0.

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

- On the first task or status query, AURA spawns `opencode serve --hostname 127.0.0.1 --port <free port>` with
  a random password (`OPENCODE_PASSWORD` / `OPENCODE_SERVER_PASSWORD`) and `OPENCODE_DISABLE_AUTOUPDATE=true`.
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

1. Create a session in the workspace (`location: { directory }` on v2; `POST /session` on v1) with the chosen
   agent (`build` by default) and optional model (`provider/model` or `provider/model#variant`).
2. Send the prompt (`POST /api/session/:id/prompt` → `{ text }` on v2;
   `POST /session/:id/message` → `{ parts: [{ type: 'text', text }], model, agent }` on v1).
3. v2: poll `GET /api/session/:id` until `time.idle` advances past the prompt (or `outcome` is set), up to
   `timeoutMs`; on timeout call `POST /api/session/:id/interrupt`.
4. Read `GET /api/session/:id/message?limit=40&order=desc` and summarise assistant text, reasoning and tool
   calls. On v1 the synchronous response already contains `info` + `parts`.
5. Delete the session (`DELETE /api/session/:id`) unless `keepSessions` is true.
6. Return `{ ok, api, sessionId, model, agent, outcome, finish, text, reasoning, toolCalls, error, limitHit,
   attempts, rotations, elapsedMs }`.

**Free-limit retry:** if the attempt fails and the error/outcome matches
`free-limit | provider.free-limit | usage limit | limit reached | rate limit | too many requests | quota | 429`,
AURA calls `getOpenCodeInfinite().rotate()` and retries up to `maxLimitRetries` times. Each rotation result is
recorded in `rotations`. If rotation is unavailable the retry loop stops early (same IP would hit the same
limit) and the task fails with the provider's error.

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
  "agent": "build",
  "model": "",
  "workspace": "",
  "timeoutMs": 240000,
  "maxLimitRetries": 3,
  "keepSessions": false
}
```

| Key | Meaning |
| --- | --- |
| `enabled` | `false` disables OpenCode entirely (`auto` then always uses Gemini) |
| `agent` | OpenCode agent id: `build`, `general`, `explore`, `plan`, … |
| `model` | `provider/model` or `provider/model#variant`; empty = server default |
| `workspace` | Directory for OpenCode tools; empty = `Documents` (or home) |
| `timeoutMs` | Per-attempt timeout, clamped to 10 s – 30 min |
| `maxLimitRetries` | 0–10 rotations after a free-tier limit |
| `keepSessions` | Keep OpenCode sessions after the task (default deletes them) |

Sub-agent config `%APPDATA%\AURA\sub_agent_config.json` adds:

```json
{
  "engine": "auto",
  "opencode": { "agent": "build", "model": "", "workspace": "", "timeoutMs": 240000, "maxLimitRetries": 3, "keepSessions": false }
}
```

`engine`:

- `auto` — try OpenCode; on unavailable/failed OpenCode fall back to the built-in Gemini call and set
  `fallbackReason` on the result.
- `opencode` — always use OpenCode; fail the task if it cannot run.
- `gemini` — built-in single-shot structured call only.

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

All channels are allow-listed in `src/electron/preload.js`.

## Troubleshooting

- **“OpenCode backend not found”** — install the Rune CLI or the `opencode-ai` npm package, or set
  `AURA_OPENCODE_BIN` to the full path of `opencode.exe` / `opencode-cli.exe`.
- **Server failed to start** — read `%APPDATA%\AURA\opencode-engine.log`; check that the port range is not
  blocked and that the binary runs (`opencode-cli.exe --version`).
- **No models listed right after start** — free-tier models can take a few seconds to load; the engine waits up
  to 20 s before using the server default.
- **Free-limit not recovered** — rotation requires a running or installable OpenCode Infinite sidecar and its
  `control.token`; check `opencode-infinite-status` and the sidecar logs. Without it, use a paid/own-key model
  or wait for the limit window to reset.
- **Rune CLI vs stock OpenCode** — the Rune CLI already embeds the Infinite engine (state in
  `%APPDATA%\rune-opencode\infinite.json`); the external sidecar/plugin path is for stock OpenCode servers.
