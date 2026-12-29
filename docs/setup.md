# Setup

## Requirements

- Windows 10/11 x64
- Node.js 20+ and npm (tested with Node 24)
- Optional: Python 3.11 for the voice (`src/aura-voice`) and computer-use (`src/aura-computer`) sidecars
- Optional: OpenCode backend — the OpenCode Infinite Rune CLI (`opencode-cli.exe`) or the `opencode-ai` npm
  package, or any OpenCode binary via `AURA_OPENCODE_BIN`
- Optional: `cloudflared` on PATH only if you want a public quick tunnel for the remote companion

## 1. Clone and install

```powershell
git clone https://github.com/itsengineer/aura-os.git
cd aura-os
npm install
cd src
npm install
cd ..
```

The root install provides Electron 34.5.8 and electron-builder (dev tooling). `src/` holds the app's runtime
dependencies (`better-sqlite3`, `@google/genai`, `@jitsi/robotjs`, `ws`, …).

## 2. Run from source

```powershell
run.bat
```

`run.bat` calls `scripts/run.ps1`, which:

- launches Electron against `src\` directly (no compilation, no asar),
- isolates app data in `.data\userdata` (dev sandbox),
- sets `AURA_USE_LOCAL_RELAY=1` and `AURA_FREE_RELAY_PORT=8787` so the remote coordinator starts the embedded
  free-relay and its tunnel/LAN fallback,
- picks a free companion-server port (`AURA_REMOTE_PORT`) in 5174–5204,
- writes logs to `.data\logs\app.out.log` and `.data\logs\app.err.log`.

Useful forms:

```powershell
run.bat -DryRun              # boot, show window briefly, exit 0
run.bat -CloudOnly           # only the local relay on port 8787
run.bat -RelayUrl http://... # use an external relay
```

## 3. AI engine and model keys

AURA's default AI engine is **OpenCode Infinite**. Install an OpenCode backend — the OpenCode Infinite Rune
CLI is recommended (it brings the Infinite engine and automatic free-tier IP rotation); the `opencode-ai` npm
package or any binary via `AURA_OPENCODE_BIN` also works. **No Gemini or other provider API key is needed** for
chat, voice or sub-agents with the default engine. The Rune CLI comes with its own free model access, and voice
uses local Windows speech (`System.Speech`).

If you prefer your own keys, open **Settings → AI Engine** and choose **Use my own API keys** (or set
`"aiEngine": "provider"` in `opencode_engine_config.json`), then add a Gemini / OpenRouter / Anthropic key in
Settings or set `GEMINI_API_KEY` / `GOOGLE_API_KEY` in the environment. Keys are stored via the OS-encrypted key
store in `%APPDATA%\AURA` (or `.data\userdata` in the sandbox). In provider mode the voice companion uses
Gemini Live again. See [opencode-engine.md](opencode-engine.md).

## 4. Optional Python sidecars

```powershell
cd src\aura-voice;  pip install -r requirements.txt
cd ..\aura-computer; pip install -r requirements.txt
```

AURA detects and launches them when the related features are enabled; without Python those features are
simply unavailable and the rest of the app works normally.

## 5. Verify

```powershell
run.bat -DryRun
# in another terminal:
node src\tools\cloud-server.js --port 8799
# GET http://127.0.0.1:8799/health → {"ok":true,"mode":"free",...}
```

## Clean up

- `.data\` (dev sandbox) and `release\` (packaging output) can be deleted at any time; they are ignored by git.
- `%APPDATA%\AURA` holds packaged-app settings; remove it to reset AURA completely.
