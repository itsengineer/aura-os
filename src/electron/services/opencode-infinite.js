'use strict';

// ==============================================================================
// OpenCode Infinite integration for AURA
// ------------------------------------------------------------------------------
// OpenCode Infinite (https://gitlab.com/jekooo/opencode-infinite) keeps an
// OpenCode session alive when a free-tier model answers `provider.free-limit`:
// it rotates the exit IP (WARP / Tor / public proxies) and retries the request.
//
// AURA uses it in two ways:
//   1. The Infinite-capable OpenCode CLI ("OpenCode Infinite Rune") is preferred
//      when AURA starts its OpenCode agent backend (see opencode-engine.js).
//   2. The OpenCode Infinite plugin / sidecar control API (127.0.0.1:18130) is
//      queried for status and asked to rotate the exit IP before AURA retries a
//      free-limit-failed task.
//
// The upstream plugin sources are vendored, unmodified, under
// src/integrations/opencode-infinite/ (GPL-3.0-only). This file is original MIT
// code and only talks to the sidecar over its local HTTP control API.
// ==============================================================================

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');

const CONTROL_HOST = '127.0.0.1';
const CONTROL_PORT = 18130;
const CONTROL_BASE = `http://${CONTROL_HOST}:${CONTROL_PORT}`;

function exists(p) {
  try { return !!p && fs.existsSync(p); } catch (_) { return false; }
}

function firstExisting(paths) {
  for (const p of paths) {
    if (exists(p)) return p;
  }
  return '';
}

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

function localAppData() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
}

function appData() {
  return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
}

/** Resolve the vendored OpenCode Infinite sources (works inside app.asar too). */
function vendoredSourceDir() {
  const base = path.resolve(__dirname, '..', '..', 'integrations', 'opencode-infinite');
  if (exists(base)) return base;
  const unpacked = base.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  if (unpacked !== base && exists(unpacked)) return unpacked;
  return base;
}

function runeInstallDirs() {
  const local = localAppData();
  return [
    path.join(local, 'Programs', 'OpenCode Infinite Rune'),
    path.join(local, 'Programs', 'OpenCode Rune'),
    path.join(local, 'Programs', 'opencode-infinite'),
  ];
}

function runeStateDirs() {
  const roaming = appData();
  return [
    path.join(roaming, 'rune-opencode'),
    path.join(roaming, 'rune-opencode.stable'),
    path.join(roaming, 'opencode-infinite'),
  ];
}

function pluginStateDir() {
  if (process.env.INFINITE_STATE_DIR) return process.env.INFINITE_STATE_DIR;
  return path.join(appData(), 'opencode-infinite-plugin');
}

function pluginInstallDir() {
  return path.join(localAppData(), 'Programs', 'opencode-infinite-plugin');
}

/** Candidate directories of an installed OpenCode Infinite plugin (newest version first). */
function pluginDirs() {
  const root = pluginInstallDir();
  const dirs = [];
  const versionsDir = path.join(root, 'versions');
  try {
    if (exists(versionsDir)) {
      const vers = fs.readdirSync(versionsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const v of vers) dirs.push({ version: v, dir: path.join(versionsDir, v, 'plugin'), root: path.join(versionsDir, v) });
    }
  } catch (_) {}
  if (exists(path.join(root, 'plugin'))) dirs.push({ version: 'installed', dir: path.join(root, 'plugin'), root });
  dirs.push({ version: 'source', dir: path.join(vendoredSourceDir(), 'plugin'), root: vendoredSourceDir() });
  return dirs;
}

function findSidecarExe() {
  const candidates = [];
  if (process.env.INFINITE_SIDECAR) candidates.push(process.env.INFINITE_SIDECAR);
  for (const entry of pluginDirs()) {
    candidates.push(path.join(entry.dir, 'sidecar', 'bin', 'infinite-sidecar.exe'));
  }
  for (const dir of runeInstallDirs()) {
    candidates.push(path.join(dir, 'resources', 'bin', 'infinite-sidecar.exe'));
  }
  return firstExisting(candidates);
}

/** Find a plugin directory that can be registered in OpenCode's `plugins` list. */
function findRegisterablePluginDir() {
  const root = pluginInstallDir();
  const versionsDir = path.join(root, 'versions');
  try {
    if (exists(versionsDir)) {
      const vers = fs.readdirSync(versionsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const v of vers) {
        const dir = path.join(versionsDir, v, 'plugin');
        if (exists(path.join(dir, 'package.json'))) return dir;
      }
    }
  } catch (_) {}
  const installed = path.join(root, 'plugin');
  if (exists(path.join(installed, 'package.json'))) return installed;
  // A compiled sidecar next to the vendored sources means the user ran
  // `src/integrations/opencode-infinite/plugin/install.ps1` locally.
  const vendored = path.join(vendoredSourceDir(), 'plugin');
  if (exists(path.join(vendored, 'package.json')) && exists(path.join(vendored, 'sidecar', 'bin', 'infinite-sidecar.exe'))) {
    return vendored;
  }
  return '';
}

function readControlToken() {
  const candidates = [
    path.join(pluginStateDir(), 'control.token'),
    path.join(appData(), 'opencode-infinite-plugin', 'control.token'),
  ];
  for (const file of candidates) {
    try {
      const token = fs.readFileSync(file, 'utf8').trim();
      if (/^[0-9a-f]{64}$/.test(token)) return token;
    } catch (_) {}
  }
  return '';
}

/** Minimal JSON HTTP helper against the loopback control API. */
function controlRequest(method, urlPath, body, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const token = readControlToken();
    if (!token) return resolve({ ok: false, code: 'no_control_token', error: 'OpenCode Infinite control.token not found' });
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      host: CONTROL_HOST,
      port: CONTROL_PORT,
      path: urlPath,
      method,
      timeout: timeoutMs,
      headers: Object.assign(
        { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}
      ),
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, httpStatus: res.statusCode, data });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (err) => resolve({ ok: false, code: 'control_unreachable', error: err.message }));
    if (payload) req.write(payload);
    req.end();
  });
}

class OpenCodeInfinite {
  constructor() {
    this._sidecarChild = null;
    this._starting = null;
    this._statusCache = null;
    this._statusCacheAt = 0;
  }

  detectRune() {
    for (const dir of runeInstallDirs()) {
      const cli = firstExisting([
        path.join(dir, 'opencode-cli.exe'),
        path.join(dir, 'bin', 'opencode-cli.exe'),
        path.join(dir, 'bin', 'opencode.exe'),
      ]);
      if (!cli) continue;
      let stateDir = '';
      let state = null;
      for (const sd of runeStateDirs()) {
        if (exists(path.join(sd, 'infinite.json')) || exists(path.join(sd, 'opencode.sqlite'))) {
          stateDir = sd;
          state = readJsonSafe(path.join(sd, 'infinite.json'));
          break;
        }
      }
      if (!stateDir) {
        stateDir = runeStateDirs()[0];
        state = readJsonSafe(path.join(stateDir, 'infinite.json'));
      }
      return {
        installed: true,
        cli,
        dir,
        stateDir,
        engine: 'builtin',
        mode: state && typeof state.mode === 'string' ? state.mode : '',
        autoRotate: !!(state && state.auto),
      };
    }
    return { installed: false, cli: '', dir: '', stateDir: '', engine: '', mode: '', autoRotate: false };
  }

  detectPlugin() {
    const installedRoot = pluginInstallDir();
    const vendored = vendoredSourceDir();
    let installEntry = null;
    for (const entry of pluginDirs()) {
      if (exists(path.join(entry.dir, 'package.json'))) {
        const pkg = readJsonSafe(path.join(entry.dir, 'package.json'));
        installEntry = {
          dir: entry.dir,
          version: (pkg && pkg.version) || entry.version,
          source: entry.dir.startsWith(installedRoot) ? 'installed' : 'vendored',
        };
        break;
      }
    }
    const sidecar = findSidecarExe();
    const stateDir = pluginStateDir();
    const state = readJsonSafe(path.join(stateDir, 'infinite.json'));
    const tokenPresent = !!readControlToken();
    return {
      installed: !!(installEntry && installEntry.source === 'installed') || (!!sidecar && installEntry && installEntry.source !== 'vendored'),
      pluginDir: (installEntry && installEntry.source === 'installed' ? installEntry.dir : findRegisterablePluginDir()) || '',
      detectedDir: installEntry ? installEntry.dir : '',
      version: installEntry ? installEntry.version : '',
      source: installEntry ? installEntry.source : '',
      sidecar,
      stateDir,
      tokenPresent,
      mode: state && typeof state.mode === 'string' ? state.mode : '',
      autoRotate: state ? state.auto !== false : true,
    };
  }

  detectVendored() {
    const dir = vendoredSourceDir();
    const pkg = readJsonSafe(path.join(dir, 'plugin', 'package.json'));
    return {
      present: exists(path.join(dir, 'LICENSE')) && exists(path.join(dir, 'plugin', 'package.json')),
      dir,
      version: (pkg && pkg.version) || '',
      license: (pkg && pkg.license) || 'GPL-3.0-only',
      upstream: 'https://gitlab.com/jekooo/opencode-infinite',
    };
  }

  async controlStatus(force = false) {
    const now = Date.now();
    if (!force && this._statusCache && now - this._statusCacheAt < 3000) return this._statusCache;
    const res = await controlRequest('GET', '/status', undefined, 2500);
    const out = res.ok && res.data && typeof res.data === 'object'
      ? { reachable: true, control: 'http', status: res.data }
      : { reachable: false, control: res.code || 'unreachable', error: res.error || '' };
    this._statusCache = out;
    this._statusCacheAt = now;
    return out;
  }

  async getStatus() {
    const rune = this.detectRune();
    const plugin = this.detectPlugin();
    const vendored = this.detectVendored();
    const control = await this.controlStatus(true);
    return {
      available: !!(rune.installed || control.reachable || plugin.sidecar),
      rune,
      plugin,
      vendored,
      control,
      state: control.reachable && control.status ? {
        mode: control.status.mode,
        route: control.status.route,
        exitIp: control.status.exitIp || control.status.ip || '',
        rotating: !!control.status.rotating,
        recovering: !!control.status.recovering,
        burned: control.status.burned,
      } : null,
    };
  }

  /** Start the OpenCode Infinite sidecar (if a binary is available) and wait for /status. */
  async ensureSidecar() {
    const existing = await this.controlStatus(true);
    if (existing.reachable) return { ok: true, alreadyRunning: true, control: existing };
    if (this._starting) return this._starting;
    const exe = findSidecarExe();
    if (!exe) {
      return { ok: false, code: 'sidecar_missing', error: 'OpenCode Infinite sidecar binary not found' };
    }
    this._starting = (async () => {
      try {
        const env = Object.assign({}, process.env);
        if (!env.INFINITE_STATE_DIR) env.INFINITE_STATE_DIR = path.join(appData(), 'opencode-infinite-plugin');
        try { fs.mkdirSync(env.INFINITE_STATE_DIR, { recursive: true }); } catch (_) {}
        const child = spawn(exe, [], {
          cwd: path.dirname(exe),
          env,
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.unref();
        this._sidecarChild = child;
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 500));
          const st = await this.controlStatus(true);
          if (st.reachable) return { ok: true, started: true, control: st };
        }
        return { ok: false, code: 'sidecar_timeout', error: 'OpenCode Infinite sidecar did not answer on 127.0.0.1:18130' };
      } catch (err) {
        return { ok: false, code: 'sidecar_spawn_failed', error: err && err.message ? err.message : String(err) };
      } finally {
        this._starting = null;
      }
    })();
    return this._starting;
  }

  /**
   * Ask OpenCode Infinite for a fresh exit IP. Used by the OpenCode engine after a
   * `provider.free-limit` failure (the plugin/Rune engine may also rotate by itself).
   */
  async rotate(options = {}) {
    const timeoutMs = Number(options.timeoutMs) || 90000;
    const before = await this.controlStatus(true);
    if (!before.reachable) {
      const started = await this.ensureSidecar();
      if (!started.ok) {
        return {
          ok: false,
          rotated: false,
          code: started.code || 'infinite_unavailable',
          error: started.error || 'OpenCode Infinite control API is not reachable',
        };
      }
    }
    const res = await controlRequest('POST', '/rotate', {}, timeoutMs);
    this._statusCacheAt = 0;
    if (!res.ok) {
      return {
        ok: false,
        rotated: false,
        code: res.code || 'rotate_failed',
        httpStatus: res.httpStatus,
        error: (res.data && (res.data.error || res.data.message)) || res.error || 'OpenCode Infinite rotate failed',
      };
    }
    const data = res.data && typeof res.data === 'object' ? res.data : {};
    return {
      ok: data.ok !== false,
      rotated: data.rotated !== false && data.ok !== false,
      data,
      exitIp: data.exitIp || data.ip || '',
      route: data.route || '',
    };
  }

  /**
   * JSON to pass via OPENCODE_CONFIG_CONTENT when AURA starts a stock OpenCode
   * server and an installed Infinite plugin folder should be loaded. Returns
   * null when no registerable plugin exists.
   */
  buildServerPluginConfig(existingConfig) {
    const dir = findRegisterablePluginDir();
    if (!dir) return null;
    const base = existingConfig && typeof existingConfig === 'object' ? Object.assign({}, existingConfig) : {};
    const list = Array.isArray(base.plugins) ? base.plugins.slice() : [];
    const normalized = dir.replace(/\\/g, '/');
    const has = list.some((p) => typeof p === 'string' && p.replace(/\\/g, '/').toLowerCase() === normalized.toLowerCase());
    if (!has) list.push(normalized);
    base.plugins = list;
    return base;
  }
}

let _instance = null;
function getOpenCodeInfinite() {
  if (!_instance) _instance = new OpenCodeInfinite();
  return _instance;
}

module.exports = {
  OpenCodeInfinite,
  getOpenCodeInfinite,
  findSidecarExe,
  findRegisterablePluginDir,
  vendoredSourceDir,
  pluginDirs,
};
