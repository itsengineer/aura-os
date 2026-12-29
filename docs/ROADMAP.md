# Roadmap

AURA 1.0.0 focuses on a clean, open, local-first baseline with the OpenCode engine integrated. Ideas for later
releases (not commitments):

## Near term

- Settings UI panel for the OpenCode engine (backend status, models, agent, workspace, limit rotation, test
  prompt) backed by the existing `opencode-engine-*` IPC channels.
- Stream OpenCode progress (SSE `/api/event`) into the Agent Hub UI and show live tool calls.
- Map AURA sub-agent roles to dedicated OpenCode agents (`research` → `explore`, `coder` → `build`,
  `planner` → `plan`) instead of a single default agent.
- Richer OpenCode Infinite management: surface sidecar status, exit IP and rotation history in the UI.

## Mid term

- OpenCode auth/config UI (`opencode auth login` providers, model picker with free/pricing hints).
- Persistent OpenCode sessions mapped to AURA sub-agent sessions when `keepSessions` is enabled.
- Improved local relay UX: one-click LAN pairing without `cloudflared`, token rotation, relay audit logs.
- Cross-platform launcher scripts (macOS/Linux) for running from source.

## Longer term

- Reconstructible frontend sources so `src/dist` no longer needs to be committed as a binary bundle.
- Automated CI smoke tests (`run.bat -DryRun` equivalent on Windows runners) and release workflow.
- Plugin API for community sub-agent roles and local tools.

Have an idea? Open an issue at <https://github.com/itsengineer/aura-os/issues>.
