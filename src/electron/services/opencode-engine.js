'use strict';

// ==============================================================================
// AURA · OpenCode Agent Engine
// ------------------------------------------------------------------------------
// Heavy agent tasks in AURA (sub-agents, delegation, long-running coding/research
// jobs) can be executed by the OpenCode backend instead of AURA's built-in
// single-shot model call.
//
// This is a headless integration only — AURA never opens or embeds the OpenCode
// UI. The engine spawns (or attaches to) the OpenCode HTTP backend and talks to
// it over its local API:
//
//   v2 API  (OpenCode Infinite Rune / opencode v2): /api/session, /api/session/:id/prompt, ...
//   v1 API  (stock OpenCode npm backend):           /session,  /session/:id/message, ...
//
// Backend lookup order (first existing wins):
//   1. AURA_OPENCODE_BIN           explicit path to an opencode / opencode-cli binary
//   2. OpenCode Infinite Rune CLI  %LOCALAPPDATA%\Programs\OpenCode Infinite Rune\opencode-cli.exe
//   3. npm backend                 opencode-ai / opencode-<platform> in node_modules
//   4. opencode on PATH
// Set AURA_OPENCODE_PREFER=npm to prefer the npm backend over the Rune CLI, or
// AURA_OPENCODE_SERVER_URL (+ AURA_OPENCODE_PASSWORD) to attach to a server
// that is already running instead of spawning one.
//
// When the backend is the Infinite-capable Rune CLI, free-tier limit recovery
// (exit IP rotation) is built in. When a stock OpenCode server is used and the
// OpenCode Infinite plugin is installed, this engine loads the plugin and, after
// a `provider.free-limit` failure, asks the Infinite sidecar to rotate the exit
// IP and retries the task (see opencode-infinite.js).
// ==============================================================================

const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { getOpenCodeInfinite } = require('./opencode-infinite');

const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  // AURA's assistant engine: 'opencode' = OpenCode Infinite powers the main
  // assistant chat, voice brain and sub-agents (no provider API key needed);
  // 'provider' = use the user's own Gemini / Claude / OpenRouter keys instead.
  aiEngine: 'opencode',
  agent: 'build',
  // Agent used for conversational turns (main chat + voice) and their timeout.
  chatAgent: 'build',
  chatTimeoutMs: 180000,
  model: '',
  workspace: '',
  timeoutMs: 240000,
  maxLimitRetries: 3,
  keepSessions: false,
});

const AI_ENGINES = ['opencode', 'provider'];

const LIMIT_RX = /free[-_.\s]?limit|provider\.free-limit|usage limit|limit reached|rate.?limit|too many requests|quota|429/i;

function exists(p) {
  try { return !!p && fs.existsSync(p); } catch (_) { return false; }
}

function firstExisting(paths) {
  for (const p of paths) {
    if (p && exists(p)) return p;
  }
  return '';
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function localAppData() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
}

function defaultWorkspace() {
  const docs = path.join(os.homedir(), 'Documents');
  return exists(docs) ? docs : os.homedir();
}

/** Minimal HTTP(S) JSON request helper. */
function httpRequest(urlStr, options = {}) {
  const { method = 'GET', headers = {}, body, timeoutMs = 20000 } = options;
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (err) { return reject(err); }
    const lib = u.protocol === 'https:' ? https : http;
    const payload = body === undefined || body === null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    const req = lib.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method,
      timeout: timeoutMs,
      headers: Object.assign(
        { Accept: 'application/json' },
        payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {},
        headers
      ),
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
        resolve({ status: res.statusCode || 0, headers: res.headers, data, text });
      });
    });
    req.on('timeout', () => {
      req.destroy(Object.assign(new Error(`Request timed out after ${timeoutMs}ms`), { code: 'ETIMEDOUT' }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

/** Parse "provider/model" or "provider/model#variant" into an OpenCode model ref. */
function parseModelRef(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const [main, variant] = raw.split('#');
  const slash = main.indexOf('/');
  if (slash <= 0 || slash === main.length - 1) return null;
  const providerID = main.slice(0, slash).trim();
  const id = main.slice(slash + 1).trim();
  if (!providerID || !id) return null;
  return variant ? { id, providerID, variant: variant.trim() } : { id, providerID };
}

function npmBackendCandidates() {
  const out = [];
  const roots = [];
  try { if (process.resourcesPath) roots.push(path.join(process.resourcesPath, 'app.asar.unpacked')); } catch (_) {}
  try { if (process.resourcesPath) roots.push(process.resourcesPath); } catch (_) {}
  roots.push(path.resolve(__dirname, '..', '..', '..')); // project root
  roots.push(path.resolve(__dirname, '..', '..'));        // src/
  roots.push(process.cwd());
  const rels = [
    ['node_modules', 'opencode-ai', 'bin', 'opencode.exe'],
    ['node_modules', 'opencode-ai', 'bin', 'opencode'],
    ['node_modules', 'opencode-ai', 'bin', 'opencode.cmd'],
    ['node_modules', 'opencode-windows-x64', 'bin', 'opencode.exe'],
    ['node_modules', '@opencode', 'opencode-windows-x64', 'bin', 'opencode.exe'],
    ['node_modules', '.bin', 'opencode.exe'],
    ['node_modules', '.bin', 'opencode.cmd'],
    ['src', 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'],
    ['src', 'node_modules', 'opencode-windows-x64', 'bin', 'opencode.exe'],
    ['src', 'node_modules', '@opencode', 'opencode-windows-x64', 'bin', 'opencode.exe'],
    ['src', 'node_modules', '.bin', 'opencode.exe'],
    ['src', 'node_modules', '.bin', 'opencode.cmd'],
  ];
  for (const root of roots) {
    for (const rel of rels) out.push(path.join(root, ...rel));
  }
  return out;
}

function runeCliCandidates() {
  const local = localAppData();
  const dirs = [
    path.join(local, 'Programs', 'OpenCode Infinite Rune'),
    path.join(local, 'Programs', 'OpenCode Rune'),
    path.join(local, 'Programs', 'opencode'),
    path.join(local, 'opencode'),
  ];
  const out = [];
  for (const d of dirs) {
    out.push(path.join(d, 'opencode-cli.exe'));
    out.push(path.join(d, 'opencode.exe'));
    out.push(path.join(d, 'bin', 'opencode-cli.exe'));
    out.push(path.join(d, 'bin', 'opencode.exe'));
  }
  const home = os.homedir();
  out.push(path.join(home, '.opencode', 'bin', 'opencode.exe'));
  out.push(path.join(home, '.opencode', 'bin', 'opencode'));
  return out;
}

function pathLookup(names) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const name of names) {
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = path.join(dir, name.toLowerCase().endsWith(ext.toLowerCase()) ? name : name + ext);
        if (exists(candidate)) return candidate;
      }
    }
  }
  return '';
}

function findOpenCodeBin() {
  const envBin = process.env.AURA_OPENCODE_BIN;
  if (envBin && exists(envBin)) return { bin: envBin, source: 'env' };

  const rune = firstExisting(runeCliCandidates());
  const npm = firstExisting(npmBackendCandidates());
  const pathEnv = pathLookup(['opencode', 'opencode-cli']);
  const prefer = String(process.env.AURA_OPENCODE_PREFER || 'auto').toLowerCase();
  const order = prefer === 'npm'
    ? [[npm, 'npm'], [rune, 'rune-cli'], [pathEnv, 'path']]
    : [[rune, 'rune-cli'], [npm, 'npm'], [pathEnv, 'path']];
  for (const [bin, source] of order) {
    if (bin) return { bin, source };
  }
  return { bin: '', source: '' };
}

class OpenCodeEngine {
  constructor(options = {}) {
    this._userDataDir = options.userDataDir || '';
    this._config = null;
    this._server = null;       // { baseUrl, password, child, attached, api, bin, binSource, port, startedAt }
    this._starting = null;
    this._modelsCache = null;
    this._modelsCacheAt = 0;
    this._agentsCache = null;
    this._agentsCacheAt = 0;
    this._lastError = '';
  }

  // ── Configuration ─────────────────────────────────────────────────────────

  setUserDataDir(dir) {
    if (!dir) return;
    this._userDataDir = dir;
    this._config = null;
  }

  _resolveUserDataDir() {
    if (this._userDataDir) return this._userDataDir;
    try {
      const { app } = require('electron');
      if (app && typeof app.getPath === 'function') return app.getPath('userData');
    } catch (_) {}
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'AURA');
  }

  _configPath() {
    return path.join(this._resolveUserDataDir(), 'opencode_engine_config.json');
  }

  _logPath() {
    return path.join(this._resolveUserDataDir(), 'opencode-engine.log');
  }

  _log(line) {
    try {
      const p = this._logPath();
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.appendFileSync(p, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
    } catch (_) {}
  }

  getConfig() {
    if (!this._config) {
      let stored = {};
      try {
        if (exists(this._configPath())) stored = JSON.parse(fs.readFileSync(this._configPath(), 'utf8')) || {};
      } catch (_) {}
      this._config = Object.assign({}, DEFAULT_CONFIG, stored);
    }
    return Object.assign({}, this._config);
  }

  saveConfig(patch) {
    const next = Object.assign({}, this.getConfig(), patch && typeof patch === 'object' ? patch : {});
    next.enabled = next.enabled !== false;
    next.aiEngine = AI_ENGINES.includes(String(next.aiEngine || '').toLowerCase())
      ? String(next.aiEngine).toLowerCase()
      : DEFAULT_CONFIG.aiEngine;
    next.timeoutMs = Math.max(10000, Math.min(1800000, Number(next.timeoutMs) || DEFAULT_CONFIG.timeoutMs));
    next.chatTimeoutMs = Math.max(15000, Math.min(1800000, Number(next.chatTimeoutMs) || DEFAULT_CONFIG.chatTimeoutMs));
    next.maxLimitRetries = Math.max(0, Math.min(10, Number(next.maxLimitRetries) || 0));
    next.keepSessions = !!next.keepSessions;
    this._config = next;
    try {
      const p = this._configPath();
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify(next, null, 2), 'utf8');
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err), config: this.getConfig() };
    }
    return { ok: true, config: this.getConfig() };
  }

  // ── Server lifecycle ──────────────────────────────────────────────────────

  _authHeader(password) {
    if (!password) return {};
    return { Authorization: 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64') };
  }

  _buildSpawn(bin, port) {
    if (/\.(cmd|bat)$/i.test(bin)) {
      return {
        cmd: process.env.ComSpec || 'cmd.exe',
        args: ['/d', '/s', '/c', `"${bin}" serve --hostname 127.0.0.1 --port ${port}`],
        verbatim: true,
      };
    }
    if (/\.(m?js)$/i.test(bin)) {
      return { cmd: process.execPath, args: [bin, 'serve', '--hostname', '127.0.0.1', '--port', String(port)] };
    }
    return { cmd: bin, args: ['serve', '--hostname', '127.0.0.1', '--port', String(port)] };
  }

  async _detectApi(baseUrl, password) {
    const headers = this._authHeader(password);
    try {
      const v2 = await httpRequest(`${baseUrl}/api/session?limit=1`, { headers, timeoutMs: 4000 });
      if (v2.status >= 200 && v2.status < 300) return 'v2';
    } catch (_) {}
    try {
      const v1 = await httpRequest(`${baseUrl}/session`, { headers, timeoutMs: 4000 });
      if (v1.status >= 200 && v1.status < 300) return 'v1';
    } catch (_) {}
    return '';
  }

  _killChild() {
    const child = this._server && this._server.child;
    if (!child || child.killed) return;
    try {
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } else {
        child.kill('SIGTERM');
      }
    } catch (_) {}
    setTimeout(() => { try { if (child.exitCode === null) child.kill(); } catch (_) {} }, 2500).unref?.();
  }

  stop() {
    if (this._server && !this._server.attached) {
      this._log(`stopping OpenCode server pid=${this._server.child ? this._server.child.pid : '?'}`);
      this._killChild();
    }
    this._server = null;
    this._modelsCache = null;
    this._agentsCache = null;
    return { ok: true };
  }

  /**
   * Make sure an OpenCode backend is reachable. Attaches to
   * AURA_OPENCODE_SERVER_URL when set; otherwise spawns a private loopback
   * server with a random password (never exposed beyond 127.0.0.1).
   */
  async ensureServer() {
    if (this._server && this._server.baseUrl) {
      const child = this._server.child;
      if (this._server.attached || !child || child.exitCode === null) return this._publicServer();
      this._server = null;
    }
    if (this._starting) return this._starting;

    this._starting = (async () => {
      const envUrl = String(process.env.AURA_OPENCODE_SERVER_URL || '').trim().replace(/\/+$/, '');
      if (envUrl) {
        const password = process.env.AURA_OPENCODE_PASSWORD || '';
        const api = await this._detectApi(envUrl, password);
        if (!api) throw new Error(`OpenCode server at ${envUrl} is not reachable or requires a different password`);
        this._server = {
          baseUrl: envUrl, password, api, attached: true, child: null,
          bin: 'external', binSource: 'env-url', port: Number(new URL(envUrl).port) || 0,
          startedAt: Date.now(),
        };
        this._log(`attached to OpenCode server ${envUrl} (${api} API)`);
        return this._publicServer();
      }

      const { bin, source } = findOpenCodeBin();
      if (!bin) {
        const msg = 'OpenCode backend not found. Install the OpenCode Infinite Rune CLI or the opencode-ai npm package, or set AURA_OPENCODE_BIN.';
        this._lastError = msg;
        throw new Error(msg);
      }

      const port = await getFreePort();
      const password = 'aura-' + crypto.randomBytes(18).toString('hex');
      const baseUrl = `http://127.0.0.1:${port}`;
      const spawnSpec = this._buildSpawn(bin, port);
      const env = Object.assign({}, process.env, {
        OPENCODE_PASSWORD: password,
        OPENCODE_SERVER_PASSWORD: password,
        OPENCODE_DISABLE_AUTOUPDATE: 'true',
      });

      // When an OpenCode Infinite plugin is registered for this server (stock
      // OpenCode npm backend), pass it through OPENCODE_CONFIG_CONTENT so the
      // server retries `provider.free-limit` in-session after rotating the IP.
      if (source !== 'rune-cli' && !process.env.OPENCODE_CONFIG_CONTENT) {
        try {
          const infinite = getOpenCodeInfinite();
          const pluginCfg = infinite.buildServerPluginConfig(null);
          if (pluginCfg) env.OPENCODE_CONFIG_CONTENT = JSON.stringify(pluginCfg);
        } catch (_) {}
      }
      if (source === 'rune-cli') {
        env.OPENCODE_INFINITE_AUTO_ROTATE = env.OPENCODE_INFINITE_AUTO_ROTATE || '1';
      }

      this._log(`spawning OpenCode server: ${bin} serve --hostname 127.0.0.1 --port ${port} (source=${source})`);
      const child = spawn(spawnSpec.cmd, spawnSpec.args, {
        cwd: defaultWorkspace(),
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: !!spawnSpec.verbatim,
      });
      let exited = null;
      let stderrTail = '';
      const logStream = (() => {
        try {
          const p = this._logPath();
          fs.mkdirSync(path.dirname(p), { recursive: true });
          return fs.createWriteStream(p, { flags: 'a' });
        } catch (_) { return null; }
      })();
      child.stdout.on('data', (chunk) => { try { logStream && logStream.write(chunk); } catch (_) {} });
      child.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-600);
        try { logStream && logStream.write(chunk); } catch (_) {}
      });
      child.on('exit', (code, signal) => {
        exited = { code, signal };
        this._log(`OpenCode server exited code=${code} signal=${signal || ''}`);
        if (this._server && this._server.child === child) {
          this._server = null;
          this._modelsCache = null;
          this._agentsCache = null;
        }
      });
      child.on('error', (err) => {
        exited = { code: -1, error: err.message };
        this._log(`OpenCode server spawn error: ${err.message}`);
      });

      const deadline = Date.now() + 60000;
      let api = '';
      while (Date.now() < deadline) {
        if (exited) break;
        api = await this._detectApi(baseUrl, password);
        if (api) break;
        await sleep(600);
      }
      if (!api) {
        try { child.kill(); } catch (_) {}
        const detail = exited ? ` (exit code ${exited.code}${exited.error ? ': ' + exited.error : ''})` : ' (timed out after 60s)';
        const msg = `OpenCode server failed to start${detail}${stderrTail ? ' — ' + stderrTail.trim().split('\n').slice(-2).join(' | ') : ''}`;
        this._lastError = msg;
        throw new Error(msg);
      }

      this._server = {
        baseUrl, password, api, attached: false, child, bin, binSource: source, port, startedAt: Date.now(),
      };
      this._modelsCache = null;
      this._modelsCacheAt = 0;
      this._agentsCache = null;
      this._agentsCacheAt = 0;
      this._lastError = '';
      this._log(`OpenCode server ready at ${baseUrl} (${api} API, pid=${child.pid})`);
      return this._publicServer();
    })();

    try {
      return await this._starting;
    } finally {
      this._starting = null;
    }
  }

  _publicServer() {
    const s = this._server;
    if (!s) return null;
    return {
      baseUrl: s.baseUrl, api: s.api, attached: s.attached, pid: s.child ? s.child.pid : null,
      port: s.port, bin: s.bin, binSource: s.binSource, startedAt: s.startedAt,
    };
  }

  async _api(method, apiPath, body, timeoutMs = 30000, extraHeaders = {}) {
    const server = this._server;
    if (!server) throw new Error('OpenCode server is not running');
    const res = await httpRequest(server.baseUrl + apiPath, {
      method,
      body,
      timeoutMs,
      headers: Object.assign({}, this._authHeader(server.password), extraHeaders),
    });
    return res;
  }

  // ── Discovery ─────────────────────────────────────────────────────────────

  async listAgents() {
    await this.ensureServer();
    const now = Date.now();
    if (this._agentsCache && now - this._agentsCacheAt < 60000) return this._agentsCache;
    const server = this._server;
    let out = [];
    if (server.api === 'v2') {
      const res = await this._api('GET', '/api/agent', undefined, 10000);
      const list = res.data && Array.isArray(res.data.data) ? res.data.data : [];
      out = list.map((a) => ({ id: a.id, name: a.name || a.id, description: a.description || '' }));
    } else {
      const res = await this._api('GET', '/agent', undefined, 10000);
      const list = Array.isArray(res.data) ? res.data : [];
      out = list.map((a) => ({ id: a.name || a.id, name: a.name || a.id, description: a.description || '' }));
    }
    this._agentsCache = out;
    this._agentsCacheAt = now;
    return out;
  }

  async listModels() {
    await this.ensureServer();
    const now = Date.now();
    // The v2 model catalogue is slow to build on a cold server (several
    // seconds per call while models.dev refreshes) and rarely changes, so keep
    // a populated list for 10 minutes instead of re-fetching every minute.
    if (this._modelsCache && this._modelsCache.length && now - this._modelsCacheAt < 600000) return this._modelsCache;
    const server = this._server;
    let out = [];
    if (server.api === 'v2') {
      const res = await this._api('GET', '/api/model', undefined, 10000);
      const list = res.data && Array.isArray(res.data.data) ? res.data.data : [];
      out = list.map((m) => ({
        ref: `${m.providerID}/${m.id}`,
        id: m.id,
        providerID: m.providerID,
        name: m.name || m.id,
        free: /free/i.test(m.id) || (Array.isArray(m.cost) && m.cost.every((c) => !c.input && !c.output)),
      }));
    } else {
      const res = await this._api('GET', '/config/providers', undefined, 10000);
      const providers = res.data && Array.isArray(res.data.providers) ? res.data.providers : [];
      for (const p of providers) {
        for (const [id, m] of Object.entries(p.models || {})) {
          out.push({ ref: `${p.id}/${id}`, id, providerID: p.id, name: (m && m.name) || id, free: /free/i.test(id) });
        }
      }
    }
    this._modelsCache = out;
    this._modelsCacheAt = now;
    return out;
  }

  async _waitForModels(maxWaitMs = 30000) {
    const deadline = Date.now() + maxWaitMs;
    let models = [];
    do {
      try { models = await this.listModels(); } catch (_) { models = []; }
      if (models.length) return models;
      await sleep(600);
      this._modelsCacheAt = 0;
    } while (Date.now() < deadline);
    return models;
  }

  /**
   * Background warm-up: spawn the OpenCode server and populate the model
   * catalogue while the user is still looking at the home screen. Without this
   * the first chat pays the whole cold start (server spawn + model refresh).
   */
  async warmUp() {
    const cfg = this.getConfig();
    if (cfg.enabled === false || process.env.AURA_OPENCODE_DISABLED === '1') return { ok: false, skipped: true };
    const startedAt = Date.now();
    try {
      const server = await this.ensureServer();
      const models = server.api === 'v2' ? await this._waitForModels(30000) : [];
      this._log(`warm-up ready in ${Date.now() - startedAt}ms (api=${server.api}, models=${models.length})`);
      return { ok: true, api: server.api, models: models.length, elapsedMs: Date.now() - startedAt };
    } catch (err) {
      this._log(`warm-up failed: ${err && err.message ? err.message : err}`);
      return { ok: false, error: err && err.message ? err.message : String(err), elapsedMs: Date.now() - startedAt };
    }
  }

  // ── Status ────────────────────────────────────────────────────────────────

  async getStatus() {
    const { bin, source } = findOpenCodeBin();
    const cfg = this.getConfig();
    let infinite = null;
    try { infinite = await getOpenCodeInfinite().getStatus(); } catch (err) {
      infinite = { available: false, error: err && err.message ? err.message : String(err) };
    }
    const server = this._publicServer();
    let models = [];
    try { if (server) models = await this.listModels(); } catch (_) {}
    return {
      ok: true,
      enabled: cfg.enabled !== false && process.env.AURA_OPENCODE_DISABLED !== '1',
      config: cfg,
      backend: {
        found: !!bin,
        bin,
        source,
        kind: source === 'rune-cli' ? 'opencode-infinite-rune' : (source ? 'opencode' : ''),
      },
      server: server ? Object.assign({ running: true, models: models.length }, server) : { running: false },
      infinite,
      lastError: this._lastError,
    };
  }

  // ── Task execution ────────────────────────────────────────────────────────

  /**
   * Run one prompt through the OpenCode agent backend.
   * @param {object} payload
   * @param {string} payload.prompt      Complete prompt text.
   * @param {string} [payload.agent]     OpenCode agent id (default: config.agent || 'build').
   * @param {string} [payload.model]     "provider/model" or "provider/model#variant"; empty = server default.
   * @param {string} [payload.workspace] Working directory for OpenCode tools.
   * @param {number} [payload.timeoutMs]
   * @param {number} [payload.maxLimitRetries]
   * @param {boolean} [payload.keepSessions]
   */
  async runTask(payload = {}) {
    const cfg = this.getConfig();
    if (cfg.enabled === false || process.env.AURA_OPENCODE_DISABLED === '1') {
      return { ok: false, skipped: true, engine: 'opencode', error: 'OpenCode engine is disabled' };
    }
    const promptRaw = payload.prompt ?? payload.text ?? payload.task ?? '';
    const prompt = String(promptRaw || '').trim();
    if (!prompt) return { ok: false, engine: 'opencode', error: 'Prompt is empty' };

    const startedAt = Date.now();
    const timeoutMs = Math.max(10000, Number(payload.timeoutMs) || cfg.timeoutMs || DEFAULT_CONFIG.timeoutMs);
    const maxLimitRetries = Math.max(0, Math.min(10, payload.maxLimitRetries !== undefined ? Number(payload.maxLimitRetries) : Number(cfg.maxLimitRetries)));
    const workspaceRaw = payload.workspace || cfg.workspace || '';
    let workspace = defaultWorkspace();
    if (workspaceRaw) {
      const resolved = path.resolve(String(workspaceRaw));
      workspace = exists(resolved) ? resolved : defaultWorkspace();
    }
    const agent = String(payload.agent || cfg.agent || 'build').trim() || 'build';
    const modelRef = parseModelRef(payload.model || cfg.model || '');
    const keepSessions = payload.keepSessions !== undefined ? !!payload.keepSessions : !!cfg.keepSessions;
    const title = String(payload.title || 'AURA task').slice(0, 80);

    let server;
    try {
      server = await this.ensureServer();
    } catch (err) {
      return { ok: false, engine: 'opencode', error: err && err.message ? err.message : String(err), elapsedMs: Date.now() - startedAt };
    }

    if (server.api === 'v2') {
      // Free-tier models appear shortly after the server starts (models.dev refresh).
      // Once the catalogue is cached this returns immediately.
      const models = await this._waitForModels(30000);
      if (!modelRef && models.length && cfg.model) {
        // config.model was set but failed to parse — ignore and let OpenCode choose its default.
      }
    }

    const rotations = [];
    let last = null;
    const totalAttempts = maxLimitRetries + 1;
    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      try {
        const run = server.api === 'v2'
          ? await this._runV2({ prompt, agent, modelRef, workspace, title, timeoutMs, keepSessions })
          : await this._runV1({ prompt, agent, modelRef, workspace, title, timeoutMs });
        last = run;
      } catch (err) {
        last = { ok: false, error: err && err.message ? err.message : String(err), limitHit: false, outcome: 'failed' };
      }
      last.attempts = attempt;
      last.rotations = rotations;

      if (last.ok || !last.limitHit || attempt >= totalAttempts) break;

      // Free-tier limit → rotate exit IP through OpenCode Infinite, then retry.
      this._log(`free-limit hit on attempt ${attempt}; requesting OpenCode Infinite rotation`);
      let rotation;
      try { rotation = await getOpenCodeInfinite().rotate({ timeoutMs: 90000 }); }
      catch (err) { rotation = { ok: false, error: err && err.message ? err.message : String(err) }; }
      rotations.push(Object.assign({ attempt }, rotation));
      this._log(`rotation result: ${JSON.stringify({ ok: rotation.ok, rotated: rotation.rotated, code: rotation.code, exitIp: rotation.exitIp })}`);
      if (!rotation.ok) {
        // Nothing to rotate with — the next retry would hit the same IP limit.
        break;
      }
      await sleep(1500);
    }

    return Object.assign({
      engine: 'opencode',
      api: server.api,
      workspace,
      elapsedMs: Date.now() - startedAt,
      rotations,
    }, last || { ok: false, error: 'OpenCode task did not run' });
  }

  _summarizeMessages(list) {
    // list is newest-first from the API.
    const ordered = list.slice().reverse();
    const assistant = ordered.filter((m) => m && m.type === 'assistant');
    const lastAssistant = assistant.length ? assistant[assistant.length - 1] : null;
    const idleMsg = ordered.slice().reverse().find((m) => m && m.type === 'idle');
    const texts = [];
    const reasoning = [];
    const toolCalls = [];
    let finalText = '';
    for (const msg of assistant) {
      let msgText = '';
      for (const part of Array.isArray(msg.content) ? msg.content : []) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'text' && typeof part.text === 'string') msgText += part.text;
        else if (part.type === 'reasoning' && typeof part.text === 'string') reasoning.push(part.text);
        else if (typeof part.type === 'string' && part.type.startsWith('tool')) {
          if (part.type === 'tool' || part.name || part.tool) {
            toolCalls.push({ name: part.name || part.tool || part.type, status: part.status || '' });
          }
        }
      }
      if (msgText.trim()) texts.push(msgText.trim());
    }
    if (lastAssistant) {
      const finalParts = Array.isArray(lastAssistant.content) ? lastAssistant.content : [];
      finalText = finalParts.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('');
    }
    const err = (lastAssistant && lastAssistant.error) || (idleMsg && idleMsg.error) || null;
    const errText = err ? [err.type, err.message].filter(Boolean).join(': ') : '';
    const firstAssistantTextErr = texts.length ? '' : '';
    return {
      text: texts.join('\n\n'),
      finalText: finalText.trim() || (texts.length ? texts[texts.length - 1] : ''),
      reasoning,
      toolCalls,
      error: err || null,
      errorText: errText || firstAssistantTextErr,
      outcome: (idleMsg && idleMsg.outcome) || '',
      finish: lastAssistant ? (lastAssistant.finish || '') : '',
      hasAssistant: assistant.length > 0,
    };
  }

  async _runV2({ prompt, agent, modelRef, workspace, title, timeoutMs, keepSessions }) {
    const startedAt = Date.now();
    let created = null;
    const bodies = [];
    const withAgent = agent ? { agent } : {};
    if (modelRef) bodies.push(Object.assign({ title, location: { directory: workspace } }, withAgent, { model: modelRef }));
    bodies.push(Object.assign({ title, location: { directory: workspace } }, withAgent));
    bodies.push({ title, location: { directory: workspace } });
    let lastErr = '';
    for (const body of bodies) {
      // Session creation and the first prompt can be slow while the Rune server
      // settles (8-20s observed on a cold start), so give them plenty of room.
      const res = await this._api('POST', '/api/session', body, 60000);
      if (res.status >= 200 && res.status < 300 && res.data && res.data.data && res.data.data.id) {
        created = res.data.data;
        break;
      }
      lastErr = `session.create ${res.status}: ${(res.data && (res.data.message || res.data._tag)) || res.text || ''}`;
    }
    if (!created) throw new Error(lastErr || 'OpenCode session.create failed');
    const sid = created.id;

    try {
      const promptRes = await this._api('POST', `/api/session/${encodeURIComponent(sid)}/prompt`, { text: prompt }, 60000);
      if (promptRes.status < 200 || promptRes.status >= 300) {
        const detail = (promptRes.data && (promptRes.data.message || promptRes.data._tag)) || promptRes.text || '';
        throw new Error(`session.prompt ${promptRes.status}: ${detail}`);
      }
      const promptAt = Date.now();

      // Wait for the session to go idle (idle timestamp newer than our prompt).
      let session = null;
      let timedOut = false;
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await sleep(1500);
        const res = await this._api('GET', `/api/session/${encodeURIComponent(sid)}`, undefined, 25000);
        if (res.status >= 200 && res.status < 300 && res.data && res.data.data) {
          session = res.data.data;
          const t = session.time || {};
          const finishedNow = t.idle && t.idle >= promptAt - 1500 && (!t.busy || t.busy <= t.idle);
          const failedNow = session.outcome && session.outcome !== 'succeeded' && (!t.busy || t.idle);
          if (finishedNow || failedNow) break;
        }
      }
      if (!session || !(session.time && session.time.idle && session.time.idle >= promptAt - 1500) && !session?.outcome) {
        timedOut = true;
        try { await this._api('POST', `/api/session/${encodeURIComponent(sid)}/interrupt`, {}, 10000); } catch (_) {}
      }

      const msgRes = await this._api('GET', `/api/session/${encodeURIComponent(sid)}/message?limit=40&order=desc`, undefined, 30000);
      const list = msgRes.data && Array.isArray(msgRes.data.data) ? msgRes.data.data : [];
      const summary = this._summarizeMessages(list);
      const outcome = summary.outcome || (session && session.outcome) || '';
      const errText = summary.errorText || '';
      const limitHit = LIMIT_RX.test(errText) || (outcome === 'failed' && LIMIT_RX.test(summary.text || ''));
      const ok = !timedOut && !summary.error && outcome !== 'failed' && outcome !== 'interrupted' && summary.hasAssistant && !!summary.finalText;
      let error = '';
      if (timedOut) error = `OpenCode task timed out after ${Math.round(timeoutMs / 1000)}s`;
      else if (summary.error) error = errText || 'OpenCode agent returned an error';
      else if (outcome === 'failed' || outcome === 'interrupted') error = `OpenCode task ${outcome}`;
      else if (!summary.finalText) error = 'OpenCode agent returned no text output';

      return {
        ok,
        sessionId: sid,
        model: (session && session.model) || created.model || null,
        agent: (session && session.agent) || agent,
        outcome: outcome || (ok ? 'succeeded' : 'failed'),
        finish: summary.finish,
        text: summary.finalText || summary.text,
        allText: summary.text,
        reasoning: summary.reasoning.slice(-6),
        toolCalls: summary.toolCalls,
        error: ok ? '' : (error || 'OpenCode task failed'),
        errorText: errText,
        limitHit,
        timedOut,
        rawError: summary.error || null,
      };
    } finally {
      if (!keepSessions) {
        try { await this._api('DELETE', `/api/session/${encodeURIComponent(sid)}`, undefined, 8000); } catch (_) {}
      }
    }
  }

  async _runV1({ prompt, agent, modelRef, workspace, title, timeoutMs }) {
    const createRes = await this._api('POST', '/session', { title }, 20000);
    if (createRes.status < 200 || createRes.status >= 300) {
      throw new Error(`session.create ${createRes.status}: ${createRes.text || ''}`);
    }
    const created = createRes.data && (createRes.data.id ? createRes.data : createRes.data.data);
    const sid = created && created.id;
    if (!sid) throw new Error('OpenCode session.create returned no session id');
    try {
      const body = { parts: [{ type: 'text', text: prompt }] };
      if (modelRef) body.model = { providerID: modelRef.providerID, modelID: modelRef.id };
      if (agent) body.agent = agent;
      const res = await this._api('POST', `/session/${encodeURIComponent(sid)}/message`, body, timeoutMs + 30000);
      const data = res.data && res.data.data ? res.data.data : res.data;
      if (res.status < 200 || res.status >= 300) {
        const detail = (data && (data.error || data.message || data.info?.error?.data?.message)) || res.text || '';
        const errText = typeof detail === 'string' ? detail : JSON.stringify(detail);
        return {
          ok: false, engine: 'opencode', api: 'v1', sessionId: sid, error: errText || `message ${res.status}`,
          errorText: errText, limitHit: LIMIT_RX.test(errText), outcome: 'failed', finish: '', text: '', reasoning: [], toolCalls: [],
        };
      }
      const info = (data && data.info) || {};
      const parts = Array.isArray(data && data.parts) ? data.parts : [];
      const texts = parts.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text);
      const reasoning = parts.filter((p) => p && p.type === 'reasoning' && typeof p.text === 'string').map((p) => p.text);
      const toolCalls = parts.filter((p) => p && typeof p.type === 'string' && p.type === 'tool').map((p) => ({ name: p.tool || p.name || 'tool', status: p.state && p.state.status || '' }));
      const text = texts.join('\n').trim();
      const errObj = info.error || null;
      const errText = errObj ? [errObj.name || errObj.type, errObj.data && errObj.data.message, errObj.message].filter(Boolean).join(': ') : '';
      const limitHit = LIMIT_RX.test(errText);
      const ok = !errObj && !!text;
      return {
        ok, engine: 'opencode', api: 'v1', sessionId: sid,
        model: modelRef ? { providerID: modelRef.providerID, id: modelRef.id } : null,
        agent, outcome: ok ? 'succeeded' : 'failed', finish: info.finish || '',
        text, allText: text, reasoning, toolCalls,
        error: ok ? '' : (errText || 'OpenCode returned no text output'), errorText: errText, limitHit, rawError: errObj || null,
      };
    } finally {
      try { await this._api('DELETE', `/session/${encodeURIComponent(sid)}`, undefined, 8000); } catch (_) {}
    }
  }
}

let _instance = null;

function getOpenCodeEngine(options) {
  if (!_instance) _instance = new OpenCodeEngine(options || {});
  return _instance;
}

function setOpenCodeEngine(engine) {
  _instance = engine;
}

module.exports = {
  OpenCodeEngine,
  getOpenCodeEngine,
  setOpenCodeEngine,
  parseModelRef,
  findOpenCodeBin,
  DEFAULT_CONFIG,
  AI_ENGINES,
};
