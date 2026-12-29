'use strict';

// ==============================================================================
// AURA · OpenCode Live Bridge
// ------------------------------------------------------------------------------
// AURA's renderer (prebuilt React bundle) talks to its "main assistant" through
// the Gemini Live WebSocket protocol (BidiGenerateContent). Without a Gemini
// key that socket cannot open, so typed chat stopped working.
//
// This file runs a loopback WebSocket server that speaks the small subset of
// BidiGenerateContent the renderer uses for text chat:
//
//   client -> { setup: {...systemInstruction, model...} }   -> { setupComplete: {} }
//   client -> { clientContent: { turns: [...] } }           -> { serverContent: { outputTranscription: {text}, ... } }
//                                                           -> { serverContent: { turnComplete: true }, usageMetadata }
//
// The actual answer is produced by the OpenCode engine through opencode-gateway
// (POST /aura/chat). The preload script rewrites the renderer's Gemini Live
// WebSocket to this local server while the assistant engine is 'opencode'
// (the default). Switching the assistant engine to 'provider' restores the
// direct Gemini Live connection.
//
// Notes:
//   - No audio is returned here. Voice conversations use the AURA Voice engine
//     (aura-voice) which talks to the same gateway and synthesises replies with
//     the active character's voice.
//   - Only text turns are handled; realtime audio frames are ignored.
// ==============================================================================

const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { getOpenCodeEngine } = require('./opencode-engine');
const { getOpenCodeGateway, splitForStream } = require('./opencode-gateway');

const OPENCODE_BIN_MARK = 'AURA live bridge';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function instructionText(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(instructionText).filter(Boolean).join('\n');
  if (typeof value === 'object') {
    if (Array.isArray(value.parts)) return value.parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
    if (typeof value.text === 'string') return value.text;
  }
  return '';
}

function turnsToMessages(turns) {
  const out = [];
  for (const turn of Array.isArray(turns) ? turns : []) {
    if (!turn || typeof turn !== 'object') continue;
    const parts = Array.isArray(turn.parts) ? turn.parts : [];
    const text = parts
      .map((p) => (p && typeof p === 'object' && typeof p.text === 'string' ? p.text : ''))
      .filter(Boolean)
      .join('\n')
      .trim();
    if (!text) continue;
    const role = String(turn.role || 'user').toLowerCase() === 'model' ? 'assistant' : String(turn.role || 'user').toLowerCase();
    out.push({ role, content: text });
  }
  return out;
}

class OpenCodeLiveBridge {
  constructor(options = {}) {
    this._userDataDir = options.userDataDir || '';
    this._engine = options.engine || null;
    this._gateway = options.gateway || null;
    this._server = null;
    this._wss = null;
    this._starting = null;
    this._token = '';
    this._port = 0;
    this._connections = new Set();
    this._stats = { connections: 0, prompts: 0, errors: 0, lastAt: 0, lastOk: false, lastError: '' };
  }

  _getEngine() {
    if (this._engine) return this._engine;
    this._engine = getOpenCodeEngine(this._userDataDir ? { userDataDir: this._userDataDir } : undefined);
    return this._engine;
  }

  _getGateway() {
    if (this._gateway) return this._gateway;
    this._gateway = getOpenCodeGateway(this._userDataDir ? { userDataDir: this._userDataDir } : undefined);
    return this._gateway;
  }

  _log(line) {
    try {
      const engine = this._getEngine();
      if (engine && typeof engine._log === 'function') engine._log('[' + OPENCODE_BIN_MARK + '] ' + line);
    } catch (_) {}
  }

  /** True when the main assistant chat should be routed to OpenCode. */
  enabled() {
    if (process.env.AURA_OPENCODE_DISABLED === '1') return false;
    try {
      const cfg = this._getEngine().getConfig();
      return cfg.enabled !== false && String(cfg.aiEngine || 'opencode') === 'opencode';
    } catch (_) {
      return true;
    }
  }

  isRunning() {
    return Boolean(this._server && this._server.listening);
  }

  info() {
    if (!this.isRunning()) return { ok: false, running: false, enabled: this.enabled(), wsUrl: '' };
    return {
      ok: true,
      running: true,
      enabled: this.enabled(),
      port: this._port,
      token: this._token,
      wsUrl: `ws://127.0.0.1:${this._port}/live?token=${this._token}`,
      stats: Object.assign({}, this._stats),
    };
  }

  async start() {
    if (this.isRunning()) return this.info();
    if (this._starting) return this._starting;
    this._starting = (async () => {
      this._token = crypto.randomBytes(24).toString('hex');
      const server = http.createServer((req, res) => {
        try {
          res.writeHead(426, { 'Content-Type': 'text/plain' });
          res.end('AURA OpenCode live bridge (WebSocket only)');
        } catch (_) {}
      });
      const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
      server.on('upgrade', (req, socket, head) => {
        let ok = false;
        try {
          const url = new URL(req.url || '/', 'http://127.0.0.1');
          const token = url.searchParams.get('token') || '';
          ok = url.pathname === '/live' && !!token && token === this._token;
        } catch (_) {}
        if (!ok) {
          try { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); socket.destroy(); } catch (_) {}
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => this._onConnection(ws));
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      this._port = server.address().port;
      this._server = server;
      this._wss = wss;
      server.on('close', () => {
        if (this._server === server) this._server = null;
      });
      this._log(`live bridge listening on 127.0.0.1:${this._port}`);
      return this.info();
    })();
    try {
      return await this._starting;
    } finally {
      this._starting = null;
    }
  }

  async stop() {
    for (const conn of Array.from(this._connections)) {
      try { conn.ws.close(); } catch (_) {}
    }
    this._connections.clear();
    const wss = this._wss;
    this._wss = null;
    if (wss) { try { wss.close(); } catch (_) {} }
    const server = this._server;
    this._server = null;
    this._port = 0;
    if (!server) return;
    await new Promise((resolve) => {
      try { server.close(() => resolve()); } catch (_) { resolve(); }
      setTimeout(resolve, 1200).unref?.();
    });
  }

  _onConnection(ws) {
    const conn = {
      ws,
      systemInstruction: '',
      model: '',
      // Turns already exchanged on this connection (used when the renderer only
      // sends the newest turn in clientContent).
      history: [],
      queue: Promise.resolve(),
      closed: false,
    };
    this._connections.add(conn);
    this._stats.connections++;
    ws.on('close', () => {
      conn.closed = true;
      this._connections.delete(conn);
    });
    ws.on('error', () => {
      conn.closed = true;
      this._connections.delete(conn);
    });
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(Buffer.isBuffer(data) ? data.toString('utf8') : String(data)); } catch (_) { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.setup) {
        const setup = msg.setup || {};
        conn.systemInstruction = instructionText(setup.systemInstruction);
        conn.model = (setup.model && (setup.model.model || setup.model)) || '';
        this._send(ws, { setupComplete: {} });
        return;
      }
      if (msg.clientContent) {
        const turns = turnsToMessages(msg.clientContent.turns);
        if (!turns.length) return;
        // A clientContent message may carry just the new turn or the whole
        // history; avoid duplicating turns we have already seen.
        const first = conn.history[0];
        const looksLikeFullHistory = turns.length > 1 && first
          && turns[0].role === first.role && turns[0].content === first.content;
        if (looksLikeFullHistory) {
          conn.history = turns.slice();
        } else {
          for (const turn of turns) {
            const prev = conn.history[conn.history.length - 1];
            if (prev && prev.role === turn.role && prev.content === turn.content) continue;
            conn.history.push(turn);
          }
        }
        conn.queue = conn.queue
          .then(() => this._answer(conn))
          .catch((err) => this._log('answer failed: ' + (err && err.message ? err.message : err)));
        return;
      }
      // Typed chat in AURA's classic assistant is sent as realtimeInput.text
      // (the same channel the Gemini Live SDK uses for live text input).
      // realtimeInput.audio/base64 chunks are the microphone stream and are
      // ignored here; voice conversations use AURA Voice instead.
      const liveText = msg.realtimeInput && typeof msg.realtimeInput.text === 'string'
        ? msg.realtimeInput.text.trim()
        : '';
      if (liveText) {
        conn.history.push({ role: 'user', content: liveText });
        conn.queue = conn.queue
          .then(() => this._answer(conn))
          .catch((err) => {
            // Do not leave a failed turn in history for the next prompt.
            if (conn.history[conn.history.length - 1] && conn.history[conn.history.length - 1].content === liveText) conn.history.pop();
            this._log('answer failed: ' + (err && err.message ? err.message : err));
          });
      }
      // toolResponse / other client frames are ignored.
    });
  }

  _send(ws, obj) {
    try {
      if (ws.readyState === 1) ws.send(JSON.stringify(obj));
    } catch (_) {}
  }

  async _answer(conn) {
    if (conn.closed) return;
    const startedAt = Date.now();
    this._stats.prompts++;
    const gateway = this._getGateway();
    // Make sure the gateway is listening (it is started at app boot; this is a
    // safety net for tests that construct the bridge directly).
    if (!gateway.isRunning()) {
      try { await gateway.start(); } catch (_) {}
    }
    // Use the connection history as the chat transcript. The renderer's system
    // instruction carries AURA's persona, memories and tool notes.
    const messages = [{ role: 'system', content: conn.systemInstruction || 'You are AURA, a warm and helpful AI companion.' }]
      .concat(conn.history);
    const out = await gateway.complete({ messages }, { spoken: false });
    if (conn.closed) return;
    if (!out.ok) {
      this._stats.errors++;
      this._stats.lastError = out.error || 'OpenCode failed';
      this._stats.lastAt = Date.now();
      this._stats.lastOk = false;
      this._log('live chat failed: ' + this._stats.lastError);
      const sorry = "I couldn't reach my OpenCode engine just now. " + (out.error ? '(' + String(out.error).slice(0, 180) + ')' : '');
      this._send(conn.ws, { serverContent: { outputTranscription: { text: sorry } } });
      this._send(conn.ws, { serverContent: { turnComplete: true } });
      return;
    }
    const text = out.text;
    // Record AURA's reply so a following "clientContent" that carries history
    // does not get confused with duplicate assistant text.
    conn.history.push({ role: 'assistant', content: text });
    const pieces = splitForStream(text, 24);
    for (const piece of pieces) {
      if (conn.closed) return;
      this._send(conn.ws, { serverContent: { outputTranscription: { text: piece } } });
      if (pieces.length > 1) await sleep(12);
    }
    if (conn.closed) return;
    this._send(conn.ws, { serverContent: { turnComplete: true } });
    this._send(conn.ws, {
      usageMetadata: {
        promptTokenCount: 0,
        candidatesTokenCount: Math.ceil(text.length / 4),
        totalTokenCount: Math.ceil(text.length / 4),
      },
    });
    this._stats.lastAt = Date.now();
    this._stats.lastOk = true;
    this._log(`live chat ok in ${Date.now() - startedAt}ms (${text.length} chars, ${out.meta && out.meta.attempts || 1} attempt(s))`);
  }
}

let _instance = null;

function getOpenCodeLiveBridge(options) {
  if (!_instance) _instance = new OpenCodeLiveBridge(options || {});
  return _instance;
}

function setOpenCodeLiveBridge(bridge) {
  _instance = bridge || null;
}

module.exports = {
  OpenCodeLiveBridge,
  getOpenCodeLiveBridge,
  setOpenCodeLiveBridge,
  instructionText,
  turnsToMessages,
};
