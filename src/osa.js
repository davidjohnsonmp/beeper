'use strict';

// Small helpers for talking to macOS: JavaScript for Automation (osascript) and the
// built-in sqlite3 tool for reading local databases.

const { execFile } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

const OSASCRIPT = '/usr/bin/osascript';
const SQLITE = process.env.INBOX_SQLITE_BIN || '/usr/bin/sqlite3';

class ScriptError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function run(file, args, { timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 64 * 1024 * 1024, timeout }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = String(stderr || '');
        err.stdout = String(stdout || '');
        reject(err);
      } else {
        resolve(String(stdout));
      }
    });
  });
}

// Arguments travel as one URI-encoded JSON blob prefixed with "a", so nothing a
// user types can be mistaken for an osascript option.
function packArgs(payload) {
  return `a${encodeURIComponent(JSON.stringify(payload || {}))}`;
}

// Shared JXA helpers, prepended to every script.
const JXA_PRELUDE = `
function input(argv) { return JSON.parse(decodeURIComponent(argv[0].slice(1))); }
function safe(f, d) { try { var v = f(); return v === undefined || v === null ? d : v; } catch (e) { return d; } }
`;

function cleanScriptError(text) {
  const s = String(text || '').trim();
  const m = /Error:\s*(.+?)(?:\s*\(-?\d+\))?\s*$/s.exec(s);
  return (m ? m[1] : s).trim();
}

async function jxa(script, payload, { timeout = 60000, app = 'that app' } = {}) {
  let out;
  try {
    out = await run(OSASCRIPT, ['-l', 'JavaScript', '-e', JXA_PRELUDE + script, packArgs(payload)], { timeout });
  } catch (err) {
    const msg = `${err.stderr || ''} ${err.message || ''}`;
    if (/-1743|not allowed|not authori[sz]ed/i.test(msg)) {
      throw new ScriptError(
        'NO_AUTOMATION',
        `Inbox isn’t allowed to control ${app}. Turn it on in System Settings → Privacy & Security → Automation → Inbox.`
      );
    }
    if (err.killed) throw new ScriptError('TIMEOUT', `${app} took too long to answer. Try again in a moment.`);
    if (err.code === 'ENOENT') throw new ScriptError('NO_OSASCRIPT', 'This needs macOS.');
    throw new ScriptError('SCRIPT', cleanScriptError(err.stderr) || `${app} didn’t respond.`);
  }
  const text = out.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new ScriptError('SCRIPT', `${app} sent back something unexpected.`);
  }
}

async function sqlJson(db, sql, timeout = 30000) {
  const out = await run(SQLITE, ['-readonly', '-json', db, sql], { timeout });
  const text = out.trim();
  return text ? JSON.parse(text) : [];
}

// Apps keep their databases open. If a direct read fails (busy/locked), read a private copy.
async function copyDatabase(db, name) {
  const dir = path.join(os.tmpdir(), `inbox-${name}`);
  await fsp.mkdir(dir, { recursive: true });
  const target = path.join(dir, path.basename(db));
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      await fsp.copyFile(db + suffix, target + suffix);
    } catch (err) {
      if (suffix === '') throw err;
      await fsp.rm(target + suffix, { force: true });
    }
  }
  return target;
}

async function queryDb(db, sql, copyName = 'db') {
  try {
    return await sqlJson(db, sql);
  } catch (_) {
    const copy = await copyDatabase(db, copyName);
    return sqlJson(copy, sql);
  }
}

// Is this a "you haven't given me permission" error from the file system?
function isPermissionError(err) {
  return !!err && (err.code === 'EPERM' || err.code === 'EACCES');
}

module.exports = { run, jxa, sqlJson, queryDb, packArgs, cleanScriptError, isPermissionError, ScriptError, JXA_PRELUDE };
