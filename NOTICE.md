# NOTICE

AURA 1.0.0 is distributed under the MIT License (see `LICENSE`). It is a community continuation of
**ARIAL OS Gen 1** by Alfaaz Khan, used under the MIT License.

This file lists third-party components and license boundaries. Full texts for dependencies installed via
npm are found in their respective packages under `node_modules/`.

## Upstream attribution

| Component | Author | License | Link |
| --- | --- | --- | --- |
| ARIAL OS Gen 1 (upstream base) | Alfaaz Khan | MIT | https://github.com/alfaazkhanofficial/Arial |
| AURA 1.0.0 | CYBER-BUDDY | MIT | https://github.com/itsengineer/aura-os |

ARIAL branding, cloud services, payment/subscription flows and support channels are not part of AURA.
Attribution is retained in `LICENSE`, this file, `CREDITS.md` and the identity metadata
(`src/electron/main/shared/aura-identity.json`, `src/electron/services/aura-identity.js`).

## OpenCode (agent backend)

- **OpenCode** — https://opencode.ai — used as an external, separately installed headless backend
  (`opencode serve`). AURA talks to it over its local HTTP API and does not bundle or modify OpenCode source.
  The npm package `opencode-ai` (if installed by the user) and the OpenCode Infinite Rune CLI keep their own
  licenses.

## OpenCode Infinite (vendored, GPL-3.0-only)

- **OpenCode Infinite** by jekooo — https://gitlab.com/jekooo/opencode-infinite
- License: **GPL-3.0-only** (`src/integrations/opencode-infinite/LICENSE`)
- Vendored at: `src/integrations/opencode-infinite/` — unmodified copy of the `plugin/` and `agents/`
  directories, `LICENSE` and `README.md` from upstream commit
  `3117aeab23040595055844ef9467ced8e290ec9c` (2026-12-28). See
  `src/integrations/opencode-infinite/AURA-VENDOR.md` for provenance and the list of files.
- **License boundary:** the vendored sources are a separate program under GPL-3.0-only. AURA's MIT code
  (`src/electron/services/opencode-infinite.js`, `src/electron/services/opencode-engine.js`) does not link
  against, import, or bundle them at build time. It only invokes separately installed binaries and
  communicates with the OpenCode Infinite sidecar over its loopback HTTP control API (`127.0.0.1:18130`).
  If you redistribute a build that bundles or links the GPL-3.0 sources with AURA, the combined work must
  comply with GPL-3.0.

## Runtime dependencies

AURA uses open-source npm packages (Electron, better-sqlite3, @google/genai, ws, axios, robotjs, etc.) and
optional Python packages for the voice and computer-use sidecars (`src/aura-voice/requirements.txt`,
`src/aura-computer/requirements.txt`). Each is licensed by its respective authors; see the package metadata.

## Assets

Logo, icon, banner and brand mark were generated for AURA 1.0.0 (CYBER-BUDDY) and are distributed under the
same MIT license as AURA. Avatar/tutorial media and third-party fonts bundled in the prebuilt frontend keep
their original terms.
