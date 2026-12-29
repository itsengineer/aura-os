#!/usr/bin/env node
'use strict';
/**
 * extract-asar.js — Unpack an Electron app.asar into a plain source tree.
 *
 * Usage:
 *   node src/tools/extract-asar.js <app.asar path> [dest dir]
 *   AURA_APP_ASAR=/path/to/app.asar node src/tools/extract-asar.js
 *
 * Dest defaults to src/ (the parent of this tools folder).
 * Also overlays <asar>.unpacked/ entries next to the asar if present.
 * This is an optional migration helper; AURA itself runs from plain source.
 */
const fs = require('fs');
const path = require('path');

const SRC_ASAR = process.argv[2] || process.env.AURA_APP_ASAR || '';
if (!SRC_ASAR) {
  console.error('Usage: node src/tools/extract-asar.js <path-to-app.asar> [dest dir]');
  process.exit(1);
}
const DEST = path.resolve(process.argv[3] || path.join(__dirname, '..'));
const UNPACKED_DIR = SRC_ASAR + '.unpacked';
const CHUNK = 1024 * 1024;

function readHeader(fd) {
  const first = Buffer.alloc(16);
  fs.readSync(fd, first, 0, 16, 0);
  const headerPickleSize = first.readUInt32LE(4); // bytes: header pickle payload (from offset 8)
  const jsonLen = first.readUInt32LE(12);         // string length inside header pickle
  if (!headerPickleSize || headerPickleSize > 512 * 1024 * 1024 || !jsonLen || jsonLen > headerPickleSize) {
    throw new Error('Not a valid app.asar header');
  }
  const headerBuf = Buffer.alloc(jsonLen);
  fs.readSync(fd, headerBuf, 0, jsonLen, 16);
  const json = JSON.parse(headerBuf.toString('utf8'));
  const baseOffset = 8 + headerPickleSize;
  return { json, baseOffset };
}

function walk(node, prefix, out) {
  for (const [name, entry] of Object.entries(node.files || {})) {
    const full = prefix ? prefix + '/' + name : name;
    if (entry.files) walk(entry, full, out);
    else out.push({ path: full, size: entry.size || 0, offset: entry.offset, unpacked: !!entry.unpacked });
  }
  return out;
}

function copyRange(fd, offset, size, destFile) {
  const out = fs.openSync(destFile, 'w');
  try {
    const buf = Buffer.alloc(Math.min(CHUNK, Math.max(size, 1)));
    let left = size;
    let pos = offset;
    while (left > 0) {
      const want = Math.min(buf.length, left);
      const got = fs.readSync(fd, buf, 0, want, pos);
      if (got <= 0) break;
      fs.writeSync(out, buf, 0, got);
      pos += got;
      left -= got;
    }
  } finally {
    fs.closeSync(out);
  }
}

function main() {
  if (!fs.existsSync(SRC_ASAR)) throw new Error('asar not found: ' + SRC_ASAR);
  fs.mkdirSync(DEST, { recursive: true });
  const fd = fs.openSync(SRC_ASAR, 'r');
  const { json, baseOffset } = readHeader(fd);
  const files = walk(json, '', []);
  let packed = 0, unpacked = 0, bytes = 0;
  for (const f of files) {
    const destFile = path.join(DEST, ...f.path.split('/'));
    if (f.unpacked) {
      const src = path.join(UNPACKED_DIR, ...f.path.split('/'));
      if (!fs.existsSync(src)) { console.warn('[missing unpacked] ' + f.path); continue; }
      fs.mkdirSync(path.dirname(destFile), { recursive: true });
      fs.copyFileSync(src, destFile);
      unpacked++;
      bytes += f.size;
      continue;
    }
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    copyRange(fd, baseOffset + Number(f.offset || 0), f.size, destFile);
    packed++;
    bytes += f.size;
  }
  fs.closeSync(fd);
  console.log(`extracted ${packed} packed + ${unpacked} unpacked files (${(bytes / 1048576).toFixed(1)} MB) -> ${DEST}`);
}

main();
