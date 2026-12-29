#!/usr/bin/env node
'use strict';
/**
 * cloud-server.js — Run AURA's free-relay "cloud" locally (no hosting required).
 *
 * Wraps services/free-relay/server.js (HTTP API + WebSocket relay + SQLite).
 * Defaults:
 *   host : 127.0.0.1
 *   port : 8787
 *   db   : <project>/.data/cloud/free_relay.db
 *
 * Usage:
 *   node src/tools/cloud-server.js [--port 8787] [--host 127.0.0.1] [--db path]
 */
const path = require('path');
const fs = require('fs');

const SRC_ROOT = path.resolve(__dirname, '..');
const ROOT = path.resolve(SRC_ROOT, '..');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' && argv[i + 1]) out.port = Number(argv[++i]);
    else if (a === '--host' && argv[i + 1]) out.host = argv[++i];
    else if (a === '--db' && argv[i + 1]) out.db = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('Usage: node src/tools/cloud-server.js [--port 8787] [--host 127.0.0.1] [--db <sqlite file>]');
  process.exit(0);
}

const port = Number.isFinite(args.port) && args.port >= 0 ? args.port : Number(process.env.AURA_FREE_RELAY_PORT || 8787);
const host = args.host || process.env.AURA_FREE_RELAY_HOST || '127.0.0.1';
const dbPath = path.resolve(args.db || process.env.AURA_FREE_RELAY_DB || path.join(ROOT, '.data', 'cloud', 'free_relay.db'));

let FreeRelayServer;
try {
  ({ FreeRelayServer } = require(path.join(SRC_ROOT, 'services', 'free-relay', 'server.js')));
} catch (err) {
  console.error('[local-cloud] failed to load services/free-relay/server.js:', err && err.message ? err.message : err);
  process.exit(1);
}

const pwaDistDir = path.join(SRC_ROOT, 'apps', 'remote-pwa', 'dist');
const relay = new FreeRelayServer({
  port,
  host,
  dbPath,
  pwaDistDir: fs.existsSync(pwaDistDir) ? pwaDistDir : '',
});

relay.start().then((info) => {
  console.log(`[local-cloud] AURA local relay listening on ${info.url}`);
  console.log(`[local-cloud] health : ${info.url}/health`);
  console.log(`[local-cloud] sqlite : ${dbPath}`);
  console.log('[local-cloud] Press Ctrl+C to stop.');
}).catch((err) => {
  const code = err && err.code ? err.code : '';
  if (code === 'EADDRINUSE') {
    console.error(`[local-cloud] port ${port} is already in use on ${host}.`);
  } else {
    console.error('[local-cloud] failed to start:', err && err.stack ? err.stack : err);
  }
  process.exit(1);
});

let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`\n[local-cloud] ${signal} received, stopping relay...`);
  try { relay.stop(); } catch (_) {}
  setTimeout(() => process.exit(0), 150);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
