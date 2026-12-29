# Contributing to AURA

Thanks for helping improve AURA! This is a small, local-first desktop project; focused issues and small,
reviewable pull requests are the fastest way to get changes merged.

## Before you start

- Search existing [issues](https://github.com/itsengineer/aura-os/issues) and pull requests first.
- For anything larger than a bug fix, open an issue describing the problem and the approach you have in mind.
- Security problems: **do not** open a public issue. Follow [SECURITY.md](SECURITY.md).

## Development setup

Requirements: Windows 10/11 x64, Node.js 20+ and npm.

```powershell
npm install
cd src; npm install; cd ..
run.bat -DryRun     # smoke test: boots and exits 0
```

- Never commit `release/`, `node_modules/`, `.data/`, logs, EXE/DLL/bytecode caches, or secrets.
- `src/dist` is a prebuilt frontend bundle committed as a required runtime asset. Only change it when a change
  genuinely requires a bundle patch, keep edits minimal, and explain them in the PR.
- Do not run packaging (`build.bat` / `scripts/build.ps1`) for normal contributions.
- Keep the GPL-3.0-only sources in `src/integrations/opencode-infinite/` unmodified. AURA's own code must not
  import or link against them; talk to OpenCode / OpenCode Infinite only over their process/HTTP boundaries.

## Code style

- CommonJS (`'use strict'`), 2-space indentation, single quotes in new JavaScript files.
- Keep IPC channels in sync with `src/electron/preload.js` (`INVOKE_CHANNELS`).
- Do not add telemetry or remote calls without an explicit opt-in and documentation.
- Do not reintroduce upstream branding, support channels, payments, or cloud dependencies.

## Pull requests

1. Fork the repo and create a topic branch.
2. Make focused commits with clear messages.
3. Describe what changed, how you tested it (commands, outputs), and any license impact.
4. Confirm `node --check` passes for every JavaScript file you touched and `run.bat -DryRun` succeeds.

By contributing, you agree that your contributions are licensed under the MIT License (see `LICENSE`), except
for files placed inside third-party licensed directories, which keep their directory's license.
