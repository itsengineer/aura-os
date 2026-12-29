# Troubleshooting

## The app does not start

1. Run `run.bat -DryRun` and read `.data\logs\app.err.log` and `.data\userdata\app_boot.log`.
2. Make sure `node_modules\electron\dist\electron.exe` exists — run `npm install` in the project root.
3. Make sure `src\node_modules` exists — run `npm install` inside `src\`.
4. Check `AURA_DRY_RUN` / `--dry-run` flags if the app exits immediately on its own.

## Blank window or UI errors

- The UI is the prebuilt bundle in `src\dist`. Check that `src\dist\index.html` and
  `src\dist\assets\index-aura.js` exist and were not modified partially.
- Open DevTools in a non-packaged run to see renderer errors; the preload allowlist
  (`src/electron/preload.js`) blocks IPC channels that are not listed — the console logs
  `[AURA][ipc] ... blocked by preload allowlist`.

## Sub-agent fails with “No API key configured”

You are using the opt-in built-in Gemini path (`engine: "gemini"`, or `aiEngine: "provider"` without a key).
Save a Gemini key in Settings (or set `GEMINI_API_KEY`), or switch back to the default OpenCode engine —
`engine: "opencode"` for sub-agents and **Settings → AI Engine → OpenCode Infinite** for the assistant.

## OpenCode engine problems

- **“OpenCode backend not found”** — install the OpenCode Infinite Rune CLI or `opencode-ai`, or set
  `AURA_OPENCODE_BIN` to the executable path. Check `opencode-engine-status` via the app logs or the Settings →
  AI Engine card.
- **First chat reply is slow once or times out** — the Rune server was cold, or another OpenCode/Rune server
  was still busy. AURA warms the backend in the background ~3 s after the window opens
  (`warm-up ready in …ms` in `opencode-engine.log`); session/prompt calls allow 60 s and the model catalogue is
  cached for 10 minutes.
- **“OpenCode server failed to start …”** — open `%APPDATA%\AURA\opencode-engine.log` (or
  `.data\userdata\opencode-engine.log` in the sandbox). Confirm the binary runs manually:
  `opencode-cli.exe --version` and `opencode-cli.exe serve --hostname 127.0.0.1 --port 28999` (stop with
  Ctrl+C). A spawned test server requires the password from its `OPENCODE_PASSWORD` env; authentication is
  Basic `opencode:<password>`.
- **Task times out** — increase `opencode.timeoutMs` (max 30 min) or use a faster model; the session is
  interrupted on timeout.
- **Free limit is hit repeatedly** — rotation requires the OpenCode Infinite sidecar (`opencode-infinite-status`
  shows `control.reachable`). Without it AURA stops retrying after the first failed rotation, which is expected.
- **Attaching to an existing server** — set `AURA_OPENCODE_SERVER_URL` (e.g. `http://127.0.0.1:4096`) and
  `AURA_OPENCODE_PASSWORD` if required. AURA uses Basic auth `opencode:<password>` for its v2 API.

## Local relay / remote

- Check `http://127.0.0.1:8787/health`. If port 8787 is busy, set `AURA_FREE_RELAY_PORT` or use `-CloudPort`.
- The log line `[RemoteLink] Supabase ka pata nahi mila.` is an informational note: upstream cloud pairing is
  disabled in AURA, so only local/LAN/self-hosted relay mode applies.
- Quick tunnels require `cloudflared` on PATH; without it AURA falls back to the LAN URL.

## Face lock / voice / computer sidecars

- Voice and computer features need Python 3.11 with the packages from `src\aura-voice\requirements.txt` and
  `src\aura-computer\requirements.txt`. Without them, those features are disabled but the rest of AURA works.
- A source copy without the bundled `voice-runtime` shows “AURA Voice is missing from this copy of AURA”; the
  text assistant still works. If `aura-voice` fails with `runtime_missing`, confirm the gateway environment
  (`AURA_OPENCODE_GATEWAY_URL` / `AURA_OPENCODE_GATEWAY_TOKEN`) reached the sidecar.
- OpenCode voice uses local Windows SAPI speech: only voices installed under Windows Speech are available.
  Male character presets fall back to the closest installed voice with a lower pitch/slower rate when no male
  voice is installed. Add voices in Windows Settings → Time & language → Speech if needed.
- Face lock assets are in `src\dist\facelock`; if the camera is unavailable, use the PIN fallback.

## Resetting data

- Dev sandbox: delete `.data\`.
- Packaged app: delete `%APPDATA%\AURA` (this removes settings, keys and memory — back up first).

## Reporting a bug

Open an issue at <https://github.com/itsengineer/aura-os/issues> with version, Windows version, steps to
reproduce and relevant log excerpts (remove API keys and personal data first).
