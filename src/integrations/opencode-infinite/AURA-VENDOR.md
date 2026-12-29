# Vendored third-party notice — OpenCode Infinite

This directory contains an **unmodified** copy of the OpenCode Infinite plugin sources, vendored so AURA's
OpenCode integration has a reproducible reference and users can install the plugin locally without cloning
upstream.

- **Project:** OpenCode Infinite
- **Author:** jekooo
- **Upstream:** https://gitlab.com/jekooo/opencode-infinite
- **License:** GPL-3.0-only (see `LICENSE` in this directory)
- **Vendored commit:** `3117aeab23040595055844ef9467ced8e290ec9c` (2026-12-28 15:38:36 +0100)
- **Plugin version:** 0.8.0 (`plugin/package.json`)

## What was copied

- `LICENSE` — upstream license text (GPL-3.0)
- `README.md` — upstream readme
- `plugin/` — upstream plugin sources (TypeScript source, Rust sidecar source, helper scripts, tests, GUI)
- `agents/` — upstream example agent presets (`example.md`)

Excluded: dependency directories (`node_modules/`), build outputs (`sidecar/target/`, `sidecar/bin/`), compiled
or downloaded binaries (`.exe`, `.dll`, `.node`, `.so`, `.dylib`, `.zip`). Install scripts are kept as-is for
reference; they build or download those binaries on the user's machine.

## License boundary

AURA is MIT-licensed. OpenCode Infinite is a separate program licensed **GPL-3.0-only**. AURA's own code
(`src/electron/services/opencode-infinite.js`, `src/electron/services/opencode-engine.js`) does not import,
link, bundle or modify these sources. It interacts with OpenCode Infinite only through:

- starting separately installed binaries (`opencode-cli`, `infinite-sidecar`) as child processes, and
- its loopback HTTP control API (`127.0.0.1:18130/status`, `/rotate`) authenticated by `control.token`.

Do not import files from this directory into MIT-licensed AURA code. If you redistribute a combined work that
bundles or links these sources, that combined work must comply with GPL-3.0.

## Installing

See `docs/opencode-engine.md` and the upstream `plugin/README.md`. In short (from this directory):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\plugin\install-release.ps1   # downloads signed release
# or, with Rust installed:
powershell -NoProfile -ExecutionPolicy Bypass -File .\plugin\install.ps1
```

Review the scripts before running them. They modify your global OpenCode configuration to register the plugin.
