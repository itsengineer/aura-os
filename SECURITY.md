# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 1.x (latest release) | ✅ |
| older / modified builds | ❌ |

## Reporting a vulnerability

**Please do not report security vulnerabilities in public issues.**

Use GitHub's private vulnerability reporting on the repository:
<https://github.com/itsengineer/aura-os/security/advisories/new>

If that is unavailable, contact the maintainer privately via GitHub
(<https://github.com/itsengineer>) and keep details minimal until a private channel is established.

Please include:

- affected version/commit and Windows version,
- a description of the issue and its impact,
- steps to reproduce (proof-of-concept if possible),
- whether the issue is in AURA code, a bundled asset, or a third-party component (OpenCode, OpenCode Infinite,
  Electron, npm/Python dependencies).

We aim to acknowledge reports within a few days and will credit reporters unless you prefer otherwise.

## Design notes relevant to security

- **No bundled cloud backend.** Telemetry is a no-op, update checks use the configured GitHub Release feed,
  and cloud/subscription handlers are disabled.
- **Local secrets** live in `%APPDATA%\AURA` (packaged) or `.data\userdata` (dev sandbox) and are read through
  the OS-encrypted key store where available. Never commit or paste keys into issues.
- **OpenCode engine** spawns `opencode serve` on `127.0.0.1` with a random per-launch password and stops it on
  exit. The OpenCode agent can read/write files and run tools in its workspace (default `Documents`); set
  `opencode.workspace` to a dedicated folder if you want to limit its reach.
- **OpenCode Infinite** is optional, third-party software (GPL-3.0-only) that changes your exit IP via its own
  proxy/WARP/Tor engine. Review its upstream documentation before installing it. Its control API listens on
  `127.0.0.1:18130` and requires a token from `control.token`.
- **Local relay** (`src/services/free-relay`) is intended for development/self-hosting. Do not expose it to the
  public internet without your own TLS, authentication and rate limiting.
