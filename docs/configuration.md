# Configuration

AURA keeps user data in `%APPDATA%\AURA` when installed. The development launcher (`run.bat`) uses
`.data\userdata` instead. Nothing here is shared with an ARIAL installation.

## Data locations

| Path | Contents |
| --- | --- |
| `%APPDATA%\AURA\app_boot.log` | main-process boot log |
| `%APPDATA%\AURA\sub_agent_config.json` | sub-agent engine settings (`engine`, `opencode`, roles, concurrency) |
| `%APPDATA%\AURA\sub_agent_history.json` | sub-agent conversation history |
| `%APPDATA%\AURA\opencode_engine_config.json` | OpenCode engine options |
| `%APPDATA%\AURA\opencode-engine.log` | OpenCode server stdout/stderr + engine events |
| `%APPDATA%\AURA\memory\` | SQLite memory database and Markdown vault |
| `%APPDATA%\AURA\` key-store files | API keys (OS-encrypted through Electron `safeStorage` when available) |

Additional per-feature files (face lock, onboarding, remote pairing, sync) live in subfolders of the same
data directory.

## Environment variables

### General

| Variable | Effect |
| --- | --- |
| `GEMINI_API_KEY` / `GOOGLE_API_KEY` | Gemini key fallback when none is saved in the key store |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `NVIDIA_API_KEY` | optional provider keys read by the respective integrations |
| `AURA_DRY_RUN=1` | same as `--dry-run` (boot, exit 0) |
| `AURA_VOICE_PYTHON`, `AURA_COMPUTER_PYTHON` | explicit Python interpreter for the optional sidecars |

### Remote relay / companion

| Variable | Effect |
| --- | --- |
| `AURA_USE_LOCAL_RELAY=1` | run the embedded free-relay (`src/services/free-relay/server.js`) instead of a remote relay |
| `AURA_FREE_RELAY_PORT` | local relay port (default `8787`) |
| `AURA_FREE_RELAY_HOST` | local relay bind host |
| `AURA_FREE_RELAY_DB` | SQLite file for the local relay |
| `AURA_RELAY_URL` | external relay URL (disables local relay) |
| `AURA_REMOTE_HOST` | public host to advertise for the companion server |
| `AURA_REMOTE_PORT` | companion server port (default range chosen by `run.ps1`: 5174–5204) |

Legacy `ARIAL_USE_LOCAL_RELAY`, `ARIAL_FREE_RELAY_PORT`, `ARIAL_RELAY_URL`, `ARIAL_REMOTE_HOST` are accepted as
fallbacks when the matching `AURA_*` variable is not set.

### Updates

| Variable | Effect |
| --- | --- |
| `AURA_UPDATE_FEED_URL` (legacy alias `ARIAL_UPDATE_FEED_URL`) | override the generic update feed (default: GitHub Releases of `itsengineer/aura-os`) |

### OpenCode engine

| Variable | Effect |
| --- | --- |
| `AURA_OPENCODE_BIN` | explicit path to an `opencode` / `opencode-cli` binary or `.js` entry |
| `AURA_OPENCODE_PREFER=npm` | prefer the npm backend over the Rune CLI |
| `AURA_OPENCODE_DISABLED=1` | disable OpenCode for this run (chat/voice fail over to nothing; sub-agents need `engine: gemini`) |
| `AURA_OPENCODE_SERVER_URL` | attach to an already-running OpenCode server instead of spawning one |
| `AURA_OPENCODE_PASSWORD` | password for the attached server |
| `AURA_OPENCODE_GATEWAY_URL` / `AURA_OPENCODE_GATEWAY_TOKEN` | set by AURA at boot for child processes (e.g. `aura-voice`); loopback OpenAI-compatible gateway |
| `OPENCODE_CONFIG_CONTENT` | passed through to a spawned stock OpenCode server if you set it yourself |
| `INFINITE_SIDECAR` / `INFINITE_STATE_DIR` | override OpenCode Infinite sidecar binary / state directory |

## Config files

### `sub_agent_config.json`

```json
{
  "enabled": true,
  "engine": "opencode",
  "modelId": "gemini-3.5-flash-lite",
  "model": "gemini-3.5-flash-lite",
  "autoDelegate": true,
  "maxIterations": 10,
  "temperature": 0.7,
  "subAgents": ["research", "coder", "planner", "writer", "evaluator"],
  "concurrency": 5,
  "maxHistoryPerSession": 50,
  "opencode": {
    "agent": "build",
    "model": "",
    "workspace": "",
    "timeoutMs": 240000,
    "maxLimitRetries": 3,
    "keepSessions": false
  }
}
```

- `engine`: `opencode` (default; always OpenCode), or `gemini` (built-in single-shot call only). Legacy `auto`
  values are migrated to `opencode`.
- `model` / `modelId`: Gemini model used by the built-in call (only when `engine` is `gemini`).
- `opencode.model`: OpenCode model ref `provider/model` or `provider/model#variant`; empty uses the server default.

### `opencode_engine_config.json`

See [opencode-engine.md](opencode-engine.md#configuration). Keys: `enabled`, `aiEngine` (`opencode` default |
`provider`), `agent`, `chatAgent`, `chatTimeoutMs`, `model`, `workspace`, `timeoutMs`, `maxLimitRetries`,
`keepSessions`.

## Secrets

Never commit keys, tokens or `control.token` files. The repository `.gitignore` excludes common secret file
names, `.env*` and service state; still double-check `git status` before pushing.
