const { contextBridge, ipcRenderer, webFrame } = require('electron');

// Pre-seed completed onboarding, session & active character in renderer localStorage
try {
    let activeChar = null;
    try {
        activeChar = ipcRenderer.sendSync('get-active-character-sync');
    } catch (_) {}
    const charId = (activeChar && activeChar.characterId) || 'female_girlfriend';
    const charVoice = (activeChar && activeChar.voiceName) || (charId.startsWith('male') ? 'Charon' : 'Aoede');

    webFrame.executeJavaScript(`
        try {
            localStorage.setItem('aura_onboarding_seen', 'true');
            if (!localStorage.getItem('aura_onboarding_name')) {
                localStorage.setItem('aura_onboarding_name', 'User');
            }
            localStorage.setItem('AURA_ACTIVE_CHARACTER_ID', ${JSON.stringify(charId)});
            localStorage.setItem('GEMINI_VOICE_NAME', ${JSON.stringify(charVoice)});
            let ob = null;
            try {
                ob = JSON.parse(localStorage.getItem('aura_onboarding_progress_v2'));
            } catch (_) {}
            if (!ob || typeof ob !== 'object') {
                ob = {
                    name: localStorage.getItem('aura_onboarding_name') || 'User',
                    characterId: ${JSON.stringify(charId)},
                    answers: { moment: 'wrong', mask: 'daily', need: 'honest' },
                    status: 'awakened',
                    step: 'awakened',
                    completed: true
                };
            } else {
                ob.characterId = ${JSON.stringify(charId)};
                ob.completed = true;
            }
            localStorage.setItem('aura_onboarding_progress_v2', JSON.stringify(ob));
        } catch (_) {}
    `);
} catch (_) {}

// ── AURA default engine: OpenCode Infinite ──────────────────────────────────
// The renderer bundle is prebuilt; it opens its main assistant session as a
// Gemini Live WebSocket and calls AI providers over fetch(). While the
// assistant engine is 'opencode' (the default), the main-world shim below
// points the Gemini Live socket at AURA's loopback OpenCode live bridge and
// reroutes OpenAI-compatible chat-completions calls to the loopback OpenCode
// gateway. Both bridges are started by the main process before the window.
let _ocBridge = {};
try {
    _ocBridge = ipcRenderer.sendSync('opencode-live-info-sync') || {};
} catch (_) {}
const _ocConfig = {
    enabled: _ocBridge.enabled !== false,
    liveWsUrl: _ocBridge.wsUrl || '',
    gatewayUrl: _ocBridge.gatewayUrl || '',
    gatewayToken: _ocBridge.gatewayToken || '',
    defaultEngine: _ocBridge.aiEngine || 'opencode',
};
try {
    webFrame.executeJavaScript(`(function (cfg) {
        if (window.__AURA_OPENCODE_SHIM__) return;
        window.__AURA_OPENCODE_SHIM__ = true;
        try {
            if (!localStorage.getItem('aura_ai_engine')) localStorage.setItem('aura_ai_engine', 'opencode');
        } catch (_) {}
        function currentEngine() {
            try { return localStorage.getItem('aura_ai_engine') || 'opencode'; } catch (_) { return 'opencode'; }
        }
        function usingOpenCode() {
            return cfg.enabled && currentEngine() === 'opencode';
        }
        window.__AURA_OPENCODE__ = { cfg: cfg, usingOpenCode: usingOpenCode };

        var NativeWS = window.WebSocket;
        if (NativeWS && !window.__AURA_NATIVE_WEBSOCKET__) {
            window.__AURA_NATIVE_WEBSOCKET__ = NativeWS;
            function AuraOpenCodeWebSocket(url, protocols) {
                var target = url;
                try {
                    var raw = String(url && url.url ? url.url : url);
                    if (usingOpenCode() && cfg.liveWsUrl && /generativelanguage\\.googleapis\\.com|BidiGenerateContent/i.test(raw)) {
                        target = cfg.liveWsUrl;
                    }
                } catch (_) {}
                return protocols === undefined ? new NativeWS(target) : new NativeWS(target, protocols);
            }
            AuraOpenCodeWebSocket.prototype = NativeWS.prototype;
            ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k, i) {
                try { Object.defineProperty(AuraOpenCodeWebSocket, k, { value: i, enumerable: true }); } catch (_) {}
            });
            window.WebSocket = AuraOpenCodeWebSocket;
        }

        // Placeholder keys handed to the renderer while OpenCode is the engine
        // must never reach real provider endpoints: the Settings key probes
        // would answer "Key rejected" (401/400) even though no key is needed.
        // Answer them locally with healthy-looking JSON instead.
        function isPlaceholderKey(value) {
            var k = String(value || '').trim();
            return /^(AIzaAURA-OPENCODE-LOCAL-|sk-or-aura-opencode-local-|sk-aura-opencode-local-|gsk-aura-opencode-local-)/i.test(k);
        }
        function auraJsonResponse(obj, status) {
            var code = status || 200;
            try {
                return new Response(JSON.stringify(obj), { status: code, headers: { 'Content-Type': 'application/json' } });
            } catch (_) {
                var body = JSON.stringify(obj);
                return Promise.resolve({
                    ok: code >= 200 && code < 300, status: code,
                    json: function () { return Promise.resolve(obj); },
                    text: function () { return Promise.resolve(body); }
                });
            }
        }
        function placeholderProbe(raw, init, input) {
            if (!usingOpenCode()) return null;
            var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
            var headers = new Headers((init && init.headers) || (input && input.headers) || {});
            var bearer = String(headers.get('authorization') || '').replace(/^Bearer\\s+/i, '');
            var goog = String(headers.get('x-goog-api-key') || '');
            var url;
            try { url = new URL(raw, location.href); } catch (_) { return null; }
            var host = String(url.hostname || '').toLowerCase();
            if (method === 'GET' && host === 'generativelanguage.googleapis.com' && /\\/v1beta\\/models\\/?$/i.test(url.pathname) && isPlaceholderKey(goog || url.searchParams.get('key') || '')) {
                return auraJsonResponse({ models: [{ name: 'models/aura-opencode', displayName: 'AURA OpenCode Infinite', supportedGenerationMethods: ['generateContent'] }] });
            }
            if (host === 'openrouter.ai') {
                // Only the key-health probe is answered locally. Real chat calls
                // (Visual Hub, memory agents, …) fall through to the gateway
                // below so they get a genuine OpenCode answer.
                if (method === 'GET' && /\\/api\\/v1\\/key\\/?$/i.test(url.pathname) && isPlaceholderKey(bearer)) {
                    return auraJsonResponse({ data: { label: 'AURA OpenCode Infinite (local)', limit: null, limit_remaining: null, usage: 0, is_free_tier: true } });
                }
            }
            if (method === 'GET' && (host === 'api.openai.com' || host === 'api.groq.com') && /\\/(v1|openai\\/v1)\\/models\\/?$/i.test(url.pathname) && isPlaceholderKey(bearer)) {
                return auraJsonResponse({ object: 'list', data: [{ id: 'aura-opencode', object: 'model' }] });
            }
            return null;
        }

        var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
        if (nativeFetch && !window.__AURA_NATIVE_FETCH__) {
            window.__AURA_NATIVE_FETCH__ = nativeFetch;
            window.fetch = function (input, init) {
                try {
                    var raw = typeof input === 'string' ? input : (input && input.url) || '';
                    var mocked = placeholderProbe(raw, init, input);
                    if (mocked) return mocked;
                    var isProviderChat = /chat\\/completions(\\?|$)/i.test(raw) && (/^https:\\/\\/(openrouter\\.ai|api\\.openai\\.com|api\\.groq\\.com)\\//i.test(raw) || /^https:\\/\\/generativelanguage\\.googleapis\\.com\\/v1beta\\/openai\\//i.test(raw));
                    if (usingOpenCode() && cfg.gatewayUrl && isProviderChat) {
                        var headers = new Headers((init && init.headers) || (input && input.headers) || {});
                        headers.set('Authorization', 'Bearer ' + cfg.gatewayToken);
                        var body = init && init.body;
                        if (typeof body === 'string' && body.charAt(0) === '{') {
                            try { var parsed = JSON.parse(body); parsed.model = 'aura-opencode'; body = JSON.stringify(parsed); } catch (_) {}
                        }
                        return nativeFetch(cfg.gatewayUrl + '/v1/chat/completions', Object.assign({}, init || {}, { headers: headers, body: body }));
                    }
                } catch (_) {}
                return nativeFetch(input, init);
            };
        }
    })(${JSON.stringify(_ocConfig)});`);
} catch (_) {}

// ── Settings → AI Engine: OpenCode Infinite card ────────────────────────────
// The renderer bundle is prebuilt, so the default-engine card is injected into
// the AI Engine settings page from here. It survives React re-renders through a
// MutationObserver and follows the engine selected via window.auraOpenCode.
try {
    webFrame.executeJavaScript(`(function () {
        if (window.__AURA_OPENCODE_CARD__) return;
        window.__AURA_OPENCODE_CARD__ = true;
        var STYLE_ID = 'aura-oc-card-style';
        var CARD_ID = 'aura-oc-card';

        function injectStyle() {
            if (document.getElementById(STYLE_ID)) return;
            var target = document.head || document.documentElement;
            if (!target) return;
            var style = document.createElement('style');
            style.id = STYLE_ID;
            style.textContent = [
                '#' + CARD_ID + '{margin-top:4px;border-radius:16px;border:1px solid rgba(255,255,255,0.10);background:linear-gradient(140deg,rgba(245,199,107,0.10) 0%,rgba(255,255,255,0.035) 38%,rgba(255,255,255,0.02) 100%);padding:16px 18px 15px;color:rgba(255,255,255,0.92);box-shadow:0 12px 34px rgba(0,0,0,0.28),inset 0 1px 0 rgba(255,255,255,0.05);font-family:inherit;}',
                '#' + CARD_ID + ' .aoc-top{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;}',
                '#' + CARD_ID + ' .aoc-id{display:flex;gap:12px;align-items:flex-start;min-width:0;}',
                '#' + CARD_ID + ' .aoc-icon{width:36px;height:36px;flex:0 0 36px;border-radius:11px;display:flex;align-items:center;justify-content:center;background:rgba(245,199,107,0.14);border:1px solid rgba(245,199,107,0.32);color:#f5c76b;}',
                '#' + CARD_ID + ' .aoc-name{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:14px;font-weight:650;letter-spacing:0.01em;line-height:1.25;}',
                '#' + CARD_ID + ' .aoc-badge{font-size:9.5px;font-weight:700;letter-spacing:0.10em;padding:2px 7px;border-radius:999px;color:#f5c76b;background:rgba(245,199,107,0.13);border:1px solid rgba(245,199,107,0.30);}',
                '#' + CARD_ID + ' .aoc-sub{margin-top:3px;font-size:12.5px;line-height:1.5;color:rgba(255,255,255,0.58);max-width:520px;}',
                '#' + CARD_ID + ' .aoc-state{display:flex;align-items:center;gap:6px;white-space:nowrap;font-size:11.5px;font-weight:600;color:rgba(255,255,255,0.72);padding-top:7px;}',
                '#' + CARD_ID + ' .aoc-dot{width:7px;height:7px;border-radius:999px;background:#34d399;box-shadow:0 0 0 3px rgba(52,211,153,0.16);}',
                '#' + CARD_ID + '[data-state="off"] .aoc-dot{background:rgba(255,255,255,0.32);box-shadow:none;}',
                '#' + CARD_ID + '[data-state="warn"] .aoc-dot{background:#f5c76b;box-shadow:0 0 0 3px rgba(245,199,107,0.16);}',
                '#' + CARD_ID + ' .aoc-modes{display:flex;gap:8px;margin-top:14px;flex-wrap:wrap;}',
                '#' + CARD_ID + ' .aoc-mode{display:inline-flex;align-items:center;gap:8px;height:34px;padding:0 13px;border-radius:10px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.03);color:rgba(255,255,255,0.72);font-size:12.5px;font-weight:600;cursor:pointer;transition:background .15s,border-color .15s,color .15s;font-family:inherit;}',
                '#' + CARD_ID + ' .aoc-mode:hover{background:rgba(255,255,255,0.07);color:rgba(255,255,255,0.92);}',
                '#' + CARD_ID + ' .aoc-mode .aoc-radio{width:12px;height:12px;border-radius:999px;border:1.5px solid rgba(255,255,255,0.35);display:inline-flex;align-items:center;justify-content:center;}',
                '#' + CARD_ID + ' .aoc-mode.is-active{color:#fff;background:rgba(245,199,107,0.15);border-color:rgba(245,199,107,0.5);}',
                '#' + CARD_ID + ' .aoc-mode.is-active .aoc-radio{border-color:#f5c76b;}',
                '#' + CARD_ID + ' .aoc-mode.is-active .aoc-radio::after{content:"";width:6px;height:6px;border-radius:999px;background:#f5c76b;}',
                '#' + CARD_ID + ' .aoc-foot{margin-top:11px;font-size:11.5px;line-height:1.55;color:rgba(255,255,255,0.48);}'
            ].join('\\n');
            target.appendChild(style);
        }

        function currentMode() {
            try { return localStorage.getItem('aura_ai_engine') === 'provider' ? 'provider' : 'opencode'; } catch (_) { return 'opencode'; }
        }

        function paint(root) {
            if (!root) return;
            var mode = currentMode();
            root.setAttribute('data-engine', mode);
            var modes = root.querySelectorAll('.aoc-mode');
            for (var i = 0; i < modes.length; i++) {
                var active = modes[i].getAttribute('data-mode') === mode;
                modes[i].classList.toggle('is-active', active);
                modes[i].setAttribute('aria-pressed', active ? 'true' : 'false');
            }
            var foot = root.querySelector('[data-aoc-foot]');
            if (foot) {
                var text = mode === 'opencode'
                    ? "Chat, voice and sub-agents use OpenCode Infinite. Voice replies are spoken in your active character's voice with local Windows speech."
                    : 'OpenCode Infinite is paused — AURA uses the provider keys saved below for chat and voice.';
                if (foot.textContent !== text) foot.textContent = text;
            }
        }

        function refreshStatus(root) {
            if (!root) return;
            var api = window.auraOpenCode;
            var label = root.querySelector('[data-aoc-state-text]');
            if (!api || typeof api.status !== 'function') {
                root.setAttribute('data-state', 'warn');
                if (label) label.textContent = 'Status unavailable';
                return;
            }
            if (currentMode() === 'provider') {
                root.setAttribute('data-state', 'off');
                if (label) label.textContent = 'Paused · using your keys';
                return;
            }
            Promise.resolve(api.status()).then(function (st) {
                if (!root.isConnected || currentMode() !== 'opencode') return;
                var backend = (st && st.backend) || {};
                var found = !!(backend.found || (st && st.server && st.server.running));
                var kind = backend.kind === 'opencode-infinite-rune' ? 'Rune CLI' : (backend.kind === 'opencode' ? 'OpenCode' : 'local backend');
                if (found) {
                    root.setAttribute('data-state', 'on');
                    if (label) label.textContent = 'Ready · ' + kind;
                } else {
                    root.setAttribute('data-state', 'warn');
                    if (label) label.textContent = 'Backend not found';
                }
            }).catch(function () {
                root.setAttribute('data-state', 'warn');
                if (label) label.textContent = 'Status unavailable';
            });
        }

        function setMode(root, mode) {
            var next = mode === 'provider' ? 'provider' : 'opencode';
            try { localStorage.setItem('aura_ai_engine', next); } catch (_) {}
            paint(root);
            var api = window.auraOpenCode;
            try {
                if (api && typeof api.setEngine === 'function') {
                    Promise.resolve(api.setEngine(next)).then(function () { paint(root); refreshStatus(root); }).catch(function () {});
                }
            } catch (_) {}
            refreshStatus(root);
        }

        function build() {
            var card = document.createElement('div');
            card.id = CARD_ID;
            card.setAttribute('role', 'region');
            card.setAttribute('aria-label', 'OpenCode Infinite AI engine');
            card.innerHTML =
                '<div class="aoc-top">' +
                    '<div class="aoc-id">' +
                        '<div class="aoc-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"></path></svg></div>' +
                        '<div>' +
                            '<div class="aoc-name"><span>OpenCode Infinite</span><span class="aoc-badge">DEFAULT ENGINE</span></div>' +
                            '<div class="aoc-sub">The built-in AI engine for AURA — no API key needed. Chat, voice and sub-agents run on OpenCode Infinite right on this PC.</div>' +
                        '</div>' +
                    '</div>' +
                    '<div class="aoc-state"><span class="aoc-dot"></span><span data-aoc-state-text>Checking…</span></div>' +
                '</div>' +
                '<div class="aoc-modes" role="group" aria-label="AI engine">' +
                    '<button type="button" class="aoc-mode" data-mode="opencode" aria-pressed="false"><span class="aoc-radio"></span>OpenCode Infinite</button>' +
                    '<button type="button" class="aoc-mode" data-mode="provider" aria-pressed="false"><span class="aoc-radio"></span>Use my own API keys</button>' +
                '</div>' +
                '<div class="aoc-foot" data-aoc-foot></div>';
            var modes = card.querySelectorAll('.aoc-mode');
            for (var i = 0; i < modes.length; i++) {
                (function (btn) {
                    btn.addEventListener('click', function (ev) {
                        ev.preventDefault();
                        ev.stopPropagation();
                        setMode(card, btn.getAttribute('data-mode'));
                    });
                })(modes[i]);
            }
            paint(card);
            return card;
        }

        // The AI Engine page starts with a header row whose subtitle is
        // "Choose what runs AURA." — the card goes right below that row.
        function findHeaderBlock() {
            var ps = document.querySelectorAll('p');
            for (var i = 0; i < ps.length; i++) {
                if ((ps[i].textContent || '').trim() !== 'Choose what runs AURA.') continue;
                var node = ps[i];
                while (node && node.parentElement && node.parentElement.tagName !== 'SECTION') node = node.parentElement;
                if (node && node.parentElement && node.parentElement.tagName === 'SECTION') return node;
            }
            return null;
        }

        function ensure(light) {
            try {
                var existing = document.getElementById(CARD_ID);
                if (light && existing && existing.isConnected) return;
                var anchor = findHeaderBlock();
                if (!anchor) { if (existing && existing.parentElement) existing.remove(); return; }
                var section = anchor.parentElement;
                if (existing && existing.parentElement === section && existing.previousElementSibling === anchor) return;
                if (existing) existing.remove();
                injectStyle();
                var card = build();
                section.insertBefore(card, anchor.nextSibling);
                refreshStatus(card);
            } catch (_) {}
        }

        var scheduled = false;
        function schedule() {
            if (scheduled) return;
            scheduled = true;
            setTimeout(function () { scheduled = false; ensure(true); }, 80);
        }

        var started = false;
        function start() {
            if (started || !document.documentElement) return;
            started = true;
            injectStyle();
            try {
                var mo = new MutationObserver(function () { schedule(); });
                mo.observe(document.documentElement, { childList: true, subtree: true });
            } catch (_) {}
            ensure();
            setInterval(function () { if (document.getElementById(CARD_ID)) ensure(); }, 2500);
        }
        if (document.readyState === 'loading' || !document.documentElement) {
            document.addEventListener('DOMContentLoaded', start, { once: true });
        } else {
            start();
        }
    })();`);
} catch (_) {}

// ── SECURITY: renderer -> main ka darwaza ab allowlisted hai ────────────────
//
// Pehle `invoke(channel)` har channel ko seedha main process tak pohncha deta
// tha. Renderer mein Node integration bhi ON tha. Yani page ke JS mein ek bug
// (koi injected HTML, koi ghalat link) = user ke PC par poora control.
//
// Ab:
//   1. Renderer mein Node nahi (main.js: nodeIntegration false, sandbox default).
//   2. Sirf neeche wale channels invoke/send ho sakte hain — wohi jo main
//      process asal mein handle karta hai. Anjaan channel par saaf error
//      (wohi shakl jo Electron "No handler registered" par deta hai), taake
//      purane call-sites ka catch waise hi chale.
//
// Ye list HAATH SE MAT LIKHO. `npm run ipc:allowlist` electron/ ko scan kar ke
// (ipcMain.handle / ipcMain.on / refuseKeyWrite) block dobara banata hai, aur
// `npm run ipc:check` batata hai ke renderer koi aisa channel to nahi bula
// raha jo list mein nahi. Build (build-production.js) check khud chalata hai.
//
// Renderer -> main ke `on()` (main -> renderer events) par pehra nahi hai:
// sunna koi ikhtiyar nahi deta.

// @generated-ipc-allowlist:start
const INVOKE_CHANNELS = new Set([
    'access-check',
    'access-get-envelope',
    'agent-list',
    'auth-delete',
    'auth-get-profile',
    'auth-get-stored',
    'auth-logout-device',
    'auth-save',
    'auth-start-callback-server',
    'auth-stop-callback-server',
    'awareness:configure',
    'awareness:log',
    'awareness:screenshot',
    'awareness:snapshot',
    'check-for-updates',
    'clear-history',
    'clear-sub-agent-history',
    'clipboard-read',
    'clipboard-write',
    'close-info-panel',
    'close-window',
    'computer:configure',
    'computer:result',
    'computer:run',
    'computer:status',
    'computer:stop',
    'delete-anthropic-token',
    'delete-gemini-token',
    'delete-gemini-token-backup',
    'delete-groq-token',
    'delete-openai-token',
    'delete-openrouter-token',
    'desktop-get-active-window',
    'desktop-get-screen-size',
    'desktop-list-windows',
    'desktop-mouse-click',
    'desktop-mouse-drag',
    'desktop-mouse-move',
    'desktop-mouse-toggle',
    'desktop-open-application',
    'desktop-screenshot',
    'desktop-scroll',
    'download-update',
    'facelock:change-pin',
    'facelock:disable',
    'facelock:enroll',
    'facelock:lock-now',
    'facelock:status',
    'facelock:verify-face',
    'facelock:verify-pin',
    'fetch-dashboard-data',
    'file-memory:agent',
    'file-memory:card',
    'file-memory:delete',
    'file-memory:grep',
    'file-memory:list',
    'file-memory:open-folder',
    'file-memory:read',
    'file-memory:save',
    'file-memory:status',
    'file-memory:tool',
    'found-us:config',
    'found-us:save',
    'generate-soul-template',
    'gesture:get-state',
    'gesture:hud',
    'gesture:hud-init',
    'gesture:set-prefs',
    'gesture:start',
    'gesture:stop',
    'get-active-character',
    'get-anthropic-token',
    'get-app-version',
    'get-auto-update-enabled',
    'get-custom-models',
    'get-default-persona',
    'get-default-soul',
    'get-detailed-system-info',
    'get-documents-path',
    'get-gemini-token',
    'get-gemini-token-backup',
    'get-groq-token',
    'get-info-panel-data',
    'get-notes-path',
    'get-openai-token',
    'get-openrouter-models',
    'get-openrouter-token',
    'get-prefer-direct-gemini',
    'get-processes',
    'get-aura-data-path',
    'get-stored-user',
    'get-sub-agent-config',
    'get-sub-agent-history',
    'get-voice-assistant-mode',
    'get-voice-provider',
    'get-wake-word-enabled',
    'http-fetch',
    'initialize-vault',
    'install-update',
    'keyboard-press',
    'keyboard-type',
    'kill-process',
    'license-passed',
    'load-chats',
    'load-contacts',
    'load-dashboard-settings',
    'load-history',
    'load-history-settings',
    'load-imported-folders',
    'load-memories',
    'load-notes',
    'load-tasks',
    'load-user-profile',
    'mcp-add',
    'mcp-list',
    'mcp-remove',
    'mcp-test',
    'media:control',
    'media:play',
    'memory:append-turns',
    'memory:backup',
    'memory:character-event',
    'memory:character-events',
    'memory:context',
    'memory:detail',
    'memory:due',
    'memory:export',
    'memory:follow-up',
    'memory:forget',
    'memory:forget-query',
    'memory:intention-add',
    'memory:intention-resolve',
    'memory:intentions',
    'memory:list',
    'memory:llm-ready',
    'memory:llm-reply',
    'memory:pin',
    'memory:recall',
    'memory:recall-finish',
    'memory:recall-pack',
    'memory:recall-usage',
    'memory:remember',
    'memory:session-ended',
    'memory:session-turns',
    'memory:sessions',
    'memory:set-busy',
    'memory:set-digest',
    'memory:set-paused',
    'memory:status',
    'memory:update',
    'minimize-window',
    'onboarding:machine-scan',
    'onboarding:step',
    'open-external-link',
    'open-info-panel',
    'open-neural-browser',
    'open-vault-folder',
    'payment-claim-status',
    'payment-claim-submit',
    'pick-and-read-files',
    'pick-folder',
    'plan-menu',
    'play-youtube-video',
    'polar-checkout',
    'presence:command',
    'presence:frame',
    'presence:get-state',
    'presence:go-desktop',
    'presence:hit',
    'presence:host-ready',
    'presence:open-main',
    'presence:overlay-ready',
    'presence:set-prefs',
    'presence:snapshot',
    'presence:wallpaper-ready',
    'ptt:get-state',
    'ptt:recording',
    'ptt:set-prefs',
    'read-bootstrap-files',
    'get-update-compatibility',
    'get-update-status',
    'read-file-content',
    'remote:cloud-create-pairing',
    'remote:cloud-get-status',
    'remote:cloud-open-inbox',
    'remote:cloud-rename-device',
    'remote:cloud-resolve-pairing',
    'remote:cloud-revoke-device',
    'remote:cloud-set-enabled',
    'remote:create-pairing',
    'remote:get-status',
    'remote:pc-delta',
    'remote:pc-response',
    'remote:revoke-all',
    'remote:revoke-device',
    'remote:set-character',
    'remote:set-mode',
    'remote:sync-pull',
    'remote:sync-push',
    'register-vertex-token',
    'report-character',
    'run-sub-agent',
    'save-active-character',
    'save-anthropic-token',
    'save-auto-update-enabled',
    'save-chats',
    'save-contacts',
    'save-custom-models',
    'save-dashboard-settings',
    'save-gemini-token',
    'save-gemini-token-backup',
    'save-groq-token',
    'save-history',
    'save-history-settings',
    'save-image',
    'save-imported-folders',
    'save-lead',
    'save-memories',
    'save-notes',
    'save-openai-token',
    'save-openrouter-token',
    'save-prefer-direct-gemini',
    'save-sub-agent-config',
    'save-tasks',
    'save-user-profile',
    'save-voice-assistant-mode',
    'save-voice-provider',
    'search-files-content',
    'send-notification',
    'set-prefer-direct-gemini',
    'set-voice-assistant-mode',
    'set-voice-provider',
    'set-wake-word-enabled',
    'set-wake-word-name',
    'skills-delete',
    'skills-get-all',
    'skills-load-content',
    'skills-open-folder',
    'skills-save',
    'skills-toggle',
    'aura-cloud-device-key-clear',
    'aura-cloud-device-key-get',
    'aura-cloud-device-key-save',
    'aura-cloud-supabase-config',
    'aura-cloud-token',
    'sub-agent-manager',
    'opencode-ai-engine',
    'opencode-chat',
    'opencode-engine-config',
    'opencode-engine-run',
    'opencode-engine-status',
    'opencode-engine-stop',
    'opencode-infinite-rotate',
    'opencode-infinite-status',
    'opencode-live-info',
    'opencode-voice-config',
    'subscription-portal',
    'support-contact',
    'system-cancel-command',
    'system-exec-command',
    'system-fs-op',
    'system-open',
    'tutorial-video:info',
    'tutorial-video:open-external',
    'visual-hub-capture',
    'visual-hub-capture-page',
    'voice-beta:check-provider',
    'voice-beta:forget-session',
    'voice-beta:get-config',
    'voice-beta:hangup',
    'voice-beta:leave',
    'voice-beta:reminders',
    'voice-beta:save-config',
    'voice-beta:stage-files',
    'voice-beta:start',
    'voice-beta:status',
    'voice-beta:visual-run',
    'voice-beta:visual-stop',
    'voice-beta:visual-warm',
    'voice-beta:web-search',
    'voice-beta:work-close',
    'voice-beta:work-idle',
    'voice-beta:work-status',
    'voice-beta:work-stop',
    'voice-beta:work-task',
    'voice-beta:work-warm',
    'voice-beta:world-run',
    'voice-beta:world-stop',
    'weather:get',
    'web-search',
    'window-control',
    'world-feed:get',
    'world-feed:open',
    'write-bootstrap-file',
]);
// @generated-ipc-allowlist:end

const isAllowed = (channel) => typeof channel === 'string' && INVOKE_CHANNELS.has(channel);
const blocked = (kind, channel) => {
    const err = new Error(`No handler registered for '${String(channel)}' (blocked by preload allowlist, ${kind})`);
    console.warn('[AURA][ipc]', err.message);
    return err;
};

contextBridge.exposeInMainWorld('electronAPI', {
    // ... existing apis ...
    onUpdateLog: (callback) => ipcRenderer.on('update-log', (_event, value) => callback(value)),
    // ... existing apis ...
    setZoomFactor: (factor) => webFrame.setZoomFactor(factor),
    getZoomFactor: () => webFrame.getZoomFactor(),
    invoke: (channel, ...args) =>
        isAllowed(channel) ? ipcRenderer.invoke(channel, ...args) : Promise.reject(blocked('invoke', channel)),
    send: (channel, ...args) => {
        if (isAllowed(channel)) ipcRenderer.send(channel, ...args);
        else blocked('send', channel);
    },
    on: (channel, callback) => {
        if (typeof channel !== 'string' || typeof callback !== 'function') return () => {};
        const subscription = (_event, ...args) => callback(...args);
        ipcRenderer.on(channel, subscription);
        return () => ipcRenderer.removeListener(channel, subscription);
    },
    // Auto-update APIs
    onUpdateStatus: (callback) => {
        const subscription = (_event, data) => callback(data);
        ipcRenderer.on('update-status', subscription);
        return () => ipcRenderer.removeListener('update-status', subscription);
    },
    installUpdate: () => ipcRenderer.invoke('install-update'),
    checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
});

// AURA default engine controls (OpenCode Infinite): status, engine switch and
// the character-voice test/status panel read these from the settings UI we
// inject into the prebuilt renderer.
contextBridge.exposeInMainWorld('auraOpenCode', {
    status: () => ipcRenderer.invoke('opencode-engine-status'),
    liveInfo: () => ipcRenderer.invoke('opencode-live-info'),
    getEngine: () => ipcRenderer.invoke('opencode-ai-engine'),
    setEngine: (mode) => {
        try { localStorage.setItem('aura_ai_engine', mode === 'provider' ? 'provider' : 'opencode'); } catch (_) {}
        return ipcRenderer.invoke('opencode-ai-engine', { mode });
    },
    chat: (payload) => ipcRenderer.invoke('opencode-chat', payload || {}),
    rotate: (options) => ipcRenderer.invoke('opencode-infinite-rotate', options || {}),
    voiceConfig: () => ipcRenderer.invoke('opencode-voice-config'),
});
