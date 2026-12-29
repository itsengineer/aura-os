# Building & Releasing

AURA is packaged with [electron-builder](https://www.electron.build/) (devDependency in the project root).

> Maintainers: build output is **never** committed. `release/`, `node_modules/`, `.data/`, EXE/DLL/bytecode
> files are ignored by `.gitignore`.

## Requirements

- Windows 10/11 x64, Node.js 20+, npm
- `npm install` in the project root (electron + electron-builder)
- `npm install` in `src/` (production dependencies; `npmRebuild: false` is set in `electron-builder.yml`)

## Commands

```powershell
build.bat               # → scripts\build.ps1 → release\AURA-Setup-1.0.0.exe + release\win-unpacked\
build.bat -Dir          # unpacked app only (release\win-unpacked), skip NSIS
build.bat -Clean        # remove release\ first
```

## What `electron-builder.yml` does

- `appId: com.cyberbuddy.aura`, `productName: AURA`, `executableName: AURA`
- packs `package.json`, `electron/`, `desktop/`, `services/`, `packages/`, `dist/` into `app.asar`
  (native modules unpacked)
- copies `aura-voice/`, `aura-computer/`, `public/`, `videos/` to `resources/`
- NSIS installer: per-user, selectable install dir, desktop + start-menu shortcuts named **AURA**,
  artifact `AURA-Setup-${version}.exe`, display name `AURA ${version}`
- generic update feed: `https://github.com/itsengineer/aura-os/releases/latest/download`

## Dev sandbox is never shipped

`scripts/build.ps1` and the packaged app never use `.data\`. An installed AURA stores data in
`%APPDATA%\AURA`. Verify before releasing that `release\win-unpacked\resources\` contains no `.data` folder.

## Releasing

1. Update `version` in `src/package.json`, root `package.json` and `CHANGELOG.md`.
2. Commit, tag `v<version>` and push.
3. Build locally (`build.bat`).
4. Create a GitHub Release on `itsengineer/aura-os` and upload the NSIS installer (plus `latest.yml` and
   blockmap if produced) as release assets. The in-app updater reads the generic feed from the latest release.
5. Keep `release/` out of git.

## Notes

- `src/dist` is a prebuilt frontend bundle; building AURA does not rebuild the UI.
- `src/integrations/opencode-infinite` is vendored source; its sidecar binary is not built by AURA's packaging
  and not shipped in the installer. Users install OpenCode / OpenCode Infinite separately.
- Code signing is not configured; Windows SmartScreen may warn on unsigned local builds.
