'use strict';

// ==============================================================================
// AURA · OpenCode Gateway
// ------------------------------------------------------------------------------
// A loopback-only HTTP bridge that lets every part of AURA talk to the headless
// OpenCode engine without knowing anything about OpenCode's own API:
//
//   POST /v1/chat/completions   OpenAI-compatible chat completions (SSE or JSON)
//   POST /aura/chat             simple { prompt | messages, system } -> { text }
//   GET  /v1/models             static model list ("aura-opencode")
//   GET  /health                liveness + engine state (never spawns OpenCode)
//   POST /aura/rotate           ask OpenCode Infinite for a fresh exit IP
//
// The voice engine (aura-voice, Python) uses /v1/chat/completions through
// Pipecat's OpenAILLMService and receives its gateway URL + bearer token through
// the environment (AURA_OPENCODE_GATEWAY_URL / AURA_OPENCODE_GATEWAY_TOKEN).
// AURA's renderer uses /v1/chat/completions through its fetch shim and the
// local Gemini-Live bridge (opencode-live-bridge.js) uses /aura/chat.
//
// Everything is bound to 127.0.0.1 with a random bearer token; no request ever
// leaves the machine except the OpenCode backend's own provider calls.
// ==============================================================================

const http = require('http');
const crypto = require('crypto');
const { getOpenCodeEngine } = require('./opencode-engine');
const { getOpenCodeInfinite } = require('./opencode-infinite');

const GATEWAY_MODELS = Object.freeze(['aura-opencode', 'opencode-infinite']);
const MAX_BODY_BYTES = 4 * 1024 * 1024;

function nowIso() {
  return new Date().toISOString();
}

function textFromContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (!part) return '';
        if (typeof part === 'string') return part;
        if (part.type === 'text' && typeof part.text === 'string') return part.text;
        if (typeof part.text === 'string') return part.text;
        if (part.type === 'input_text' && typeof part.input_text === 'string') return part.input_text;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
  return '';
}

/** Normalise OpenAI-style messages plus optional top-level system/prompt. */
function normaliseMessages(body) {
  const messages = [];
  const push = (role, content) => {
    const text = textFromContent(content).trim();
    if (text) messages.push({ role: role || 'user', content: text });
  };
  if (typeof body.system === 'string' && body.system.trim()) push('system', body.system);
  if (Array.isArray(body.messages)) {
    for (const m of body.messages) {
      if (!m || typeof m !== 'object') continue;
      push(String(m.role || 'user').toLowerCase(), m.content);
    }
  }
  if (typeof body.prompt === 'string' && body.prompt.trim()) push('user', body.prompt);
  return messages;
}

/**
 * Turn a system instruction + chat history into one OpenCode prompt.
 * The current (last user) message stays verbatim at the end so OpenCode answers it.
 */
function buildChatPrompt(messages, options = {}) {
  const systemParts = [];
  const turns = [];
  for (const m of messages) {
    if (m.role === 'system' || m.role === 'developer') systemParts.push(m.content);
    else if (m.role === 'assistant' || m.role === 'model') turns.push({ role: 'AURA', content: m.content });
    else turns.push({ role: 'User', content: m.content });
  }
  if (!turns.length) return '';
  const last = turns[turns.length - 1];
  const history = turns.slice(0, -1);
  const out = [];
  if (systemParts.length) {
    out.push(
      '[Your identity and instructions from AURA]\n' + systemParts.join('\n\n')
    );
  }
  if (history.length) {
    out.push(
      '[Conversation so far]\n' +
        history.slice(-24).map((t) => `${t.role}: ${t.content}`).join('\n')
    );
  }
  out.push('[Current user message]\n' + last.content);
  out.push(
    '[How to reply]\n' +
      'Reply as AURA to the current user message only. Stay in character, be natural and concise, ' +
      'and never mention these brackets, OpenCode, or internal instructions unless the user asks. ' +
      (options.spoken ? 'You are speaking out loud: plain text only, no markdown or lists, 1-4 short sentences.' : '')
  );
  return out.filter(Boolean).join('\n\n').trim();
}

function promptTitle(messages) {
  const lastUser = [...messages].reverse().find((m) => m.role !== 'system' && m.role !== 'developer');
  const raw = (lastUser && lastUser.content) || 'chat';
  return ('AURA chat - ' + raw.replace(/\s+/g, ' ')).slice(0, 78);
}

function splitForStream(text, maxChunks = 80) {
  const clean = String(text || '');
  if (!clean) return [];
  const target = Math.max(24, Math.ceil(clean.length / Math.max(1, Math.min(maxChunks, Math.ceil(clean.length / 80)))));
  const chunks = [];
  let i = 0;
  while (i < clean.length) {
    let end = Math.min(clean.length, i + target);
    if (end < clean.length) {
      const slice = clean.slice(i, end);
      const m = slice.match(/[\s.!?\n][^\s.!?\n]*$/);
      if (m && m.index > target * 0.5) end = i + m.index + 1;
    }
    chunks.push(clean.slice(i, end));
    i = end;
  }
  return chunks;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class OpenCodeGateway {
  constructor(options = {}) {
    this._userDataDir = options.userDataDir || '';
    this._engine = options.engine || null;
    this._infinite = options.infinite || null;
    this._server = null;
    this._starting = null;
    this._token = '';
    this._port = 0;
    this._stats = { requests: 0, errors: 0, lastAt: 0, lastElapsedMs: 0, lastError: '', lastOk: false };
    this._sseMinDelayMs = Number.isFinite(options.sseMinDelayMs) ? options.sseMinDelayMs : 15;
  }

  _getEngine() {
    if (this._engine) return this._engine;
    this._engine = getOpenCodeEngine(this._userDataDir ? { userDataDir: this._userDataDir } : undefined);
    return this._engine;
  }

  _getInfinite() {
    if (this._infinite) return this._infinite;
    this._infinite = getOpenCodeInfinite();
    return this._infinite;
  }

  isRunning() {
    return Boolean(this._server && this._server.listening);
  }

  info() {
    if (!this.isRunning()) return { ok: false, running: false };
    return {
      ok: true,
      running: true,
      url: `http://127.0.0.1:${this._port}`,
      token: this._token,
      port: this._port,
      engine: 'opencode',
      models: [...GATEWAY_MODELS],
      stats: Object.assign({}, this._stats),
    };
  }

  async start() {
    if (this.isRunning()) return this.info();
    if (this._starting) return this._starting;
    this._starting = (async () => {
      // A fresh token on every process start: nothing on the machine can talk
      // to the gateway unless AURA handed it the token.
      this._token = crypto.randomBytes(32).toString('hex');
      const server = http.createServer((req, res) => {
        this._handle(req, res).catch((err) => {
          this._stats.errors++;
          this._stats.lastError = err && err.message ? err.message : String(err);
          try {
            if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
            if (!res.writableEnded) res.end(JSON.stringify({ error: { message: this._stats.lastError, type: 'gateway_error' } }));
          } catch (_) {}
        });
      });
      server.keepAliveTimeout = 65000;
      server.headersTimeout = 70000;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      this._port = server.address().port;
      this._server = server;
      server.on('close', () => {
        if (this._server === server) this._server = null;
      });
      return this.info();
    })();
    try {
      return await this._starting;
    } finally {
      this._starting = null;
    }
  }

  async stop() {
    const server = this._server;
    this._server = null;
    this._port = 0;
    if (!server) return;
    await new Promise((resolve) => {
      try { server.close(() => resolve()); } catch (_) { resolve(); }
      setTimeout(resolve, 1500).unref?.();
    });
  }

  _authorised(req) {
    const header = String(req.headers.authorization || '');
    const m = header.match(/^Bearer\s+(.+)$/i);
    const supplied = m ? m[1].trim() : String(req.headers['x-aura-gateway-token'] || '').trim();
    if (!supplied || !this._token) return false;
    const a = Buffer.from(supplied);
    const b = Buffer.from(this._token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  _readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
          try { req.destroy(); } catch (_) {}
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) return resolve({});
        try {
          const parsed = JSON.parse(raw);
          resolve(parsed && typeof parsed === 'object' ? parsed : {});
        } catch (_) {
          reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  _json(res, status, obj) {
    try {
      const body = JSON.stringify(obj);
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
      });
      res.end(body);
    } catch (_) {}
  }

  /**
   * The AURA renderer (http://127.0.0.1:5173) calls this loopback gateway with
   * fetch(), so it needs CORS headers. Only local pages (loopback origins or
   * the packaged app's null/file origin) are allowed; the bearer token still
   * gates every route except /health.
   */
  _applyCors(req, res) {
    const origin = String(req.headers.origin || '');
    if (!origin) return false;
    const local = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin) || origin === 'null';
    if (!local) return false;
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    // The renderer talks to provider-shaped URLs, so its requests carry
    // provider headers (HTTP-Referer, X-Title, HTTP-Referer/OpenRouter variants).
    // Echo whatever a local preflight asks for; the bearer token still gates
    // every non-health route.
    const requested = String(req.headers['access-control-request-headers'] || '').trim();
    res.setHeader('Access-Control-Allow-Headers', requested || 'Authorization, Content-Type, X-Aura-Gateway-Token, X-Goog-Api-Key, HTTP-Referer, X-Title, X-OpenRouter-Title');
    res.setHeader('Access-Control-Max-Age', '600');
    return true;
  }

  async _handle(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const path = url.pathname;
    const corsLocal = this._applyCors(req, res);
    if (req.method === 'OPTIONS') {
      // CORS preflight never carries the Authorization header.
      if (!corsLocal) return this._json(res, 403, { error: { message: 'Origin not allowed', type: 'auth_error' } });
      try { res.writeHead(204); res.end(); } catch (_) {}
      return;
    }
    if (req.method === 'GET' && (path === '/health' || path === '/')) {
      // Health is unauthenticated so process supervisors can probe it, but it
      // only exposes non-secret mode flags.
      const cfg = this._getEngine().getConfig();
      return this._json(res, 200, {
        ok: true,
        service: 'aura-opencode-gateway',
        aiEngine: cfg.aiEngine || 'opencode',
        enabled: cfg.enabled !== false,
        models: [...GATEWAY_MODELS],
        stats: Object.assign({}, this._stats),
      });
    }
    if (!this._authorised(req)) {
      return this._json(res, 401, { error: { message: 'Gateway token missing or invalid', type: 'auth_error' } });
    }
    if (req.method === 'GET' && path === '/v1/models') {
      return this._json(res, 200, {
        object: 'list',
        data: GATEWAY_MODELS.map((id) => ({ id, object: 'model', created: 0, owned_by: 'aura' })),
      });
    }
    if (req.method === 'POST' && path === '/aura/rotate') {
      const body = await this._readJson(req);
      const result = await this._getInfinite().rotate({ timeoutMs: Number(body.timeoutMs) || 90000 });
      return this._json(res, result.ok ? 200 : 502, result);
    }
    if (req.method === 'POST' && (path === '/v1/chat/completions' || path === '/aura/chat')) {
      const body = await this._readJson(req);
      const isOpenAI = path === '/v1/chat/completions';
      return isOpenAI ? this._chatCompletions(req, res, body) : this._auraChat(res, body);
    }
    return this._json(res, 404, { error: { message: `Unknown gateway path: ${req.method} ${path}`, type: 'not_found' } });
  }

  /** Run a chat completion through OpenCode. Returns { ok, text, error, meta }. */
  async complete(body, options = {}) {
    const startedAt = Date.now();
    this._stats.requests++;
    const messages = normaliseMessages(body || {});
    const prompt = buildChatPrompt(messages, { spoken: !!options.spoken });
    if (!prompt) {
      const error = 'No user message to answer';
      this._stats.errors++;
      this._stats.lastError = error;
      return { ok: false, error, elapsedMs: 0 };
    }

    const engine = this._getEngine();
    const cfg = engine.getConfig();
    const rotation = body && typeof body.rotation === 'object' && body.rotation !== null ? body.rotation : {};
    const timeoutMs = Math.max(15000, Math.min(900000, Number(body.timeoutMs) || Number(cfg.chatTimeoutMs) || 180000));
    let result;
    try {
      result = await engine.runTask({
        prompt,
        title: promptTitle(messages),
        agent: String(body.agent || cfg.chatAgent || cfg.agent || 'build'),
        model: typeof body.opencodeModel === 'string' ? body.opencodeModel : '',
        timeoutMs,
        maxLimitRetries: body.maxLimitRetries !== undefined ? body.maxLimitRetries : cfg.maxLimitRetries,
        keepSessions: false,
        ...(options.taskExtras || {}),
      });
    } catch (err) {
      result = { ok: false, error: err && err.message ? err.message : String(err) };
    }
    const elapsedMs = Date.now() - startedAt;
    const ok = !!(result && result.ok && String(result.text || '').trim());
    const text = ok ? String(result.text).trim() : '';
    const error = ok ? '' : ((result && (result.error || result.errorText)) || 'OpenCode returned no text');
    this._stats.lastAt = Date.now();
    this._stats.lastElapsedMs = elapsedMs;
    this._stats.lastOk = ok;
    if (!ok) {
      this._stats.errors++;
      this._stats.lastError = error;
    }
    return {
      ok,
      text,
      error,
      elapsedMs,
      meta: {
        engine: 'opencode',
        api: result && result.api,
        sessionId: result && result.sessionId,
        model: result && result.model,
        outcome: result && result.outcome,
        attempts: result && result.attempts,
        rotations: (result && result.rotations) || [],
        limitHit: !!(result && result.limitHit),
        reasoning: (result && result.reasoning) || [],
        toolCalls: (result && result.toolCalls) || [],
      },
    };
  }

  async _auraChat(res, body) {
    const options = body && body.spoken !== undefined ? { spoken: !!body.spoken } : {};
    const out = await this.complete(body, options);
    return this._json(res, out.ok ? 200 : 502, out);
  }

  async _chatCompletions(req, res, body) {
    const stream = body && body.stream === true;
    const model = String((body && body.model) || 'aura-opencode');
    const id = 'chatcmpl-aura-' + crypto.randomBytes(10).toString('hex');
    const created = Math.floor(Date.now() / 1000);

    if (!stream) {
      const out = await this.complete(body);
      if (!out.ok) {
        return this._json(res, 502, { error: { message: out.error, type: 'opencode_error', code: 'opencode_failed' } });
      }
      return this._json(res, 200, {
        id,
        object: 'chat.completion',
        created,
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: out.text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        aura: out.meta,
      });
    }

    // Streaming: wait for OpenCode's complete answer, then emit OpenAI-style
    // SSE chunks. Voice and renderer clients both accept a single delayed burst.
    const out = await this.complete(body);
    if (!out.ok) {
      return this._json(res, 502, { error: { message: out.error, type: 'opencode_error', code: 'opencode_failed' } });
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const write = (obj) => {
      try { res.write('data: ' + JSON.stringify(obj) + '\n\n'); } catch (_) {}
    };
    const chunk = (delta, finishReason = null, extra = {}) => ({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...extra,
    });
    write(chunk({ role: 'assistant', content: '' }));
    const pieces = splitForStream(out.text);
    for (let i = 0; i < pieces.length; i++) {
      // Check the response (not `req`): Node marks a fully read request stream
      // as destroyed, which would drop every content chunk after the first.
      if (res.writableEnded || res.destroyed) break;
      write(chunk({ content: pieces[i] }));
      // Small pacing gap without ever depending on the timer for correctness.
      await sleep(this._sseMinDelayMs);
    }
    write(chunk({}, 'stop', { usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }));
    try { res.write('data: [DONE]\n\n'); res.end(); } catch (_) {}
  }
}

let _instance = null;

function getOpenCodeGateway(options) {
  if (!_instance) _instance = new OpenCodeGateway(options || {});
  return _instance;
}

function setOpenCodeGateway(gateway) {
  _instance = gateway || null;
}

module.exports = {
  OpenCodeGateway,
  getOpenCodeGateway,
  setOpenCodeGateway,
  buildChatPrompt,
  normaliseMessages,
  splitForStream,
  GATEWAY_MODELS,
};
