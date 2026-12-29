# Privacy

AURA is local-first. It has no AURA-operated backend, no analytics pipeline and no advertising.

## What AURA does not do

- No telemetry: `src/electron/services/telemetry.js` is a no-op that only keeps the exported function names.
- No upstream cloud, subscription or payment services; upstream cloud handlers are stubbed and return
  `cloud_unavailable` / `success:false`.
- No support email, WhatsApp or upstream payment links; support is GitHub Issues only.
- No bundled tunnel binary (`cloudflared` is used only if you already have it installed).

## What stays on your machine

- Settings, memory database, conversation history, keys, pairing data and logs live in `%APPDATA%\AURA`
  (or `.data\userdata` when running from source with `run.bat`).
- Face-lock recognition runs locally with bundled ONNX/MediaPipe models.
- The local relay database is a local SQLite file.

## Network connections

AURA connects to the network only for features you use:

- The model providers configured for your engine: the OpenCode server's own providers by default, or the
  providers whose keys you add when you switch to **Use my own API keys** (for example Google Gemini).
- The GitHub Releases update feed (`AURA_UPDATE_FEED_URL`) for update checks.
- The remote companion relay and optional `cloudflared` tunnel when you enable remote pairing.
- Local Python sidecars, the headless OpenCode server, and AURA's loopback OpenCode gateway + live bridge, all
  on `127.0.0.1` with random per-launch tokens. Key probes made with placeholder keys are answered inside the
  app without a network request, and placeholders are never saved.
- If you install OpenCode Infinite, that third-party software downloads/configures its own proxy/WARP/Tor
  tooling and routes requests through it.

## Your choices

- Keep the OpenCode engine off: `AURA_OPENCODE_DISABLED=1` or `opencode_engine_config.json` → `"enabled": false`.
- Switch Settings → AI Engine to **Use my own API keys** (`"aiEngine": "provider"`): the OpenCode chat/voice
  paths are bypassed and only your configured providers are called.
- Use only the built-in Gemini call: sub-agent `engine: "gemini"`.
- Disable automatic update checks in settings or point `AURA_UPDATE_FEED_URL` at your own feed.
- Delete `%APPDATA%\AURA` at any time to erase all local AURA data.

## Third-party components

Model providers, OpenCode, OpenCode Infinite and node/Python dependencies have their own privacy practices. See
`NOTICE.md` and each project's documentation.
