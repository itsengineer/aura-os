# Remote Companion

AURA Remote lets you pair a phone (PWA/browser) with AURA on your PC: chat, see what it is doing, and approve
actions. The code lives in `src/desktop/remote/` (relay client, pairing, free tunnel, brain bridge, TTS) with
shared message definitions in `src/packages/protocol/`.

## Components

| File | Role |
| --- | --- |
| `src/desktop/remote/index.js` | `AuraRemoteCoordinator`: wires relay, pairing, sync and brain |
| `src/desktop/remote/relay-client.js` | WebSocket client for the relay server |
| `src/desktop/remote/free-tunnel.js` | Cloudflare quick tunnel via `cloudflared` when available; LAN URL fallback otherwise |
| `src/desktop/remote/pairing.js` | device pairing, sessions, permissions |
| `src/desktop/remote/brain.js` | runs chat/tool requests on the PC |
| `src/desktop/remote/tts.js` | optional voice replies |
| `src/desktop/remote/sync-store.js`, `file-inbox.js`, `routines-store.js` | state shared with the phone |
| `src/desktop/remote/chat-bridge.js`, `bridge-window.js`, `bridge.html` | local UI bridge |
| `src/electron/services/remote-server.js` | local companion HTTP server |
| `src/services/free-relay/server.js` | self-hostable relay: HTTP + WebSocket + SQLite |

## Local relay mode (development)

`run.bat` sets:

```text
AURA_USE_LOCAL_RELAY=1
AURA_FREE_RELAY_PORT=8787
```

The coordinator starts `services/free-relay/server.js` inside the app and connects the relay client to
`http://127.0.0.1:8787`. You can also run the relay separately:

```powershell
run.bat -CloudOnly
# or
node src\tools\cloud-server.js --port 8787
```

Health check: `GET http://127.0.0.1:8787/health` returns `{"ok":true,"mode":"free",...}`.

## Public / LAN access

- **LAN:** if no public tunnel is available, AURA advertises the local network URL for pairing.
- **Quick tunnel (optional):** if `cloudflared` is installed on PATH (or at
  `C:\Program Files\cloudflared\cloudflared.exe`), AURA's source tunnel logic can open a temporary
  `*.trycloudflare.com` URL. No tunnel binary is bundled with AURA.
- **External relay:** set `AURA_RELAY_URL` to a relay you host. Building/running `src/services/free-relay/server.js`
  behind your own TLS reverse proxy is supported; secure it yourself.

## Environment reference

`AURA_USE_LOCAL_RELAY`, `AURA_FREE_RELAY_PORT`, `AURA_FREE_RELAY_HOST`, `AURA_FREE_RELAY_DB`, `AURA_RELAY_URL`,
`AURA_REMOTE_HOST`, `AURA_REMOTE_PORT` (legacy `ARIAL_*` aliases accepted). See
[configuration.md](configuration.md#remote-relay--companion).

## Security notes

- Pairing uses short-lived QR/session codes and authenticated WebSocket messages; do not share pairing codes.
- The relay stores minimal routing state in SQLite (`AURA_FREE_RELAY_DB`).
- Exposing the relay or companion server directly to the internet without TLS, auth and rate limiting is not
  supported. Cloud/public relay services from the upstream project are disabled in AURA.
- `src/apps/remote-pwa/dist` (the phone PWA bundle) is not included in this repository; pair from the remote
  UI's built-in pairing page or your own PWA against the protocol in `src/packages/protocol/`.
