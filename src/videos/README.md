# Bundled videos

Short tutorial and avatar clips shipped with AURA. `electron-builder.yml` copies this folder to
`resources/videos/`; the app also serves the mirrored copies in `src/dist/videos/` from the local frontend
server (`/videos/<name>`) and via the `aura-media://` protocol (`src/electron/main.js`).

## Files

| File | Purpose |
| --- | --- |
| `aura-ai-engine-guide.mp4` | Tutorial: AI Engine guide, played from Settings → Tutorials (`electron/main/ipc/tutorial-handlers.js`). |
| `light-female-1.mp4`, `light-female-1r.mp4` | Companion avatar idle clip and its reversed loop variant. |
| `light-female-silk-1.mp4`, `light-female-silk-1r.mp4` | Same avatar with the silk hairstyle (forward/reversed). |
| `light-female-bob-1.mp4`, `light-female-bob-1r.mp4` | Same avatar with the bob hairstyle (forward/reversed). |

## Notes for contributors

- Avatar clips are short loops (1280×720, ~24 fps, silent) fetched by the renderer and played on WebGL. Both
  forward and reversed versions are provided so the loop can alternate without a visible rewind; if one clip
  fails to load it is skipped and the others continue.
- Keep video files small and avoid duplicating them in new locations. The copies in `src/dist/` root and
  `src/dist/videos/` exist because the prebuilt frontend references both flat names and `/videos/` paths.
- Legacy filenames from before the AURA rename are intentionally gone; update any new reference to the
  `aura-*` / `light-female-*` names above.
