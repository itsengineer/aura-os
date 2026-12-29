# FAQ

### Is AURA free and open source?

Yes. AURA 1.0.0 is MIT-licensed (see `LICENSE`) and developed at
<https://github.com/itsengineer/aura-os>. Some optional third-party components have their own licenses
(notably OpenCode Infinite, GPL-3.0-only — see `NOTICE.md`). You pay only for whatever model providers you
choose to use.

### How is AURA related to ARIAL?

AURA is a community continuation of ARIAL OS Gen 1 by Alfaaz Khan (MIT). AURA keeps the required attribution
in `LICENSE`, `NOTICE.md` and `CREDITS.md`, but all branding, cloud services, subscriptions and support
channels of the upstream product are removed or disabled.

### Do I need an OpenCode installation?

No. Without OpenCode, sub-agents use AURA's built-in Gemini call (you need a Gemini API key). With an OpenCode
backend installed (Rune CLI or `opencode-ai`), heavy sub-agent tasks are routed through OpenCode — with
OpenCode Infinite's IP rotation helping when free-tier limits are hit.

### Does AURA use the OpenCode UI?

No. AURA runs OpenCode headless (`opencode serve`) and talks to its HTTP API. The OpenCode UI is never opened
or embedded.

### Why is OpenCode Infinite GPL-3.0 and AURA MIT?

OpenCode Infinite is a separate GPL-3.0-only program. Its sources are vendored unmodified in
`src/integrations/opencode-infinite/` with their own license, and AURA interacts with it only across a
process/HTTP boundary, so AURA's own MIT code is not derived from it. See `NOTICE.md`.

### Does OpenCode Infinite really bypass free-tier limits?

It does not hack providers. When a model returns `provider.free-limit`, OpenCode Infinite rotates the exit IP
(WARP/Tor/proxies) and retries, which can let a free-tier quota window apply to a new address. This depends on
the provider and the installed engine, may be rate-limited itself, and is third-party functionality. Use it
respectfully and follow the provider's terms.

### Where does AURA store my data and keys?

In `%APPDATA%\AURA` (packaged) or `.data\userdata` (dev sandbox). Keys use the OS-encrypted key store when
available. Nothing is sent to AURA servers — there are none.

### Where do I get support?

Open an issue at <https://github.com/itsengineer/aura-os/issues>. There is no email or WhatsApp support.

### Can I build an installer?

Yes — `build.bat` (see [building.md](building.md)). Build output stays in `release/` and is never committed.
