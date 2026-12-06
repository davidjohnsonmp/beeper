'use strict';

// Email comes from Apple Mail, so every account already set up in Mail shows up here.
//
// Listing: read Mail's own message index ("Envelope Index", a SQLite file) with macOS's
// built-in sqlite3. Fast, but macOS only allows it once Inbox has Full Disk Access.
// If that isn't granted, fall back to asking Mail directly through JavaScript for
// Automation (slower, only recent days).
//
// Opening, marking read and replying always go through Mail itself.

const { execFile } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const util = require('./util');

const SQLITE = process.env.INBOX_SQLITE_BIN || '/usr/bin/sqlite3';
const OSASCRIPT = '/usr/bin/osascript';
const MAIL_ROOT = process.env.INBOX_MAIL_ROOT || path.join(os.homedir(), 'Library', 'Mail');
const LIST_LIMIT = 80;
const FALLBACK_DAYS = 4;

class MailError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function run(file, args, timeout = 60000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 64 * 1024 * 1024, timeout }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = String(stderr || '');
        reject(err);
      } else {
        resolve(String(stdout));
      }
    });
  });
}

// ---------------------------------------------------------------- JXA scripts

// Arguments travel as one URI-encoded JSON blob prefixed with "a", so nothing a
// user types can be mistaken for an osascript option.
function packArgs(payload) {
  return `a${encodeURIComponent(JSON.stringify(payload || {}))}`;
}

const JXA_HELPERS = `
function input(argv) { return JSON.parse(decodeURIComponent(argv[0].slice(1))); }
function safe(f, d) { try { var v = f(); return v === undefined || v === null ? d : v; } catch (e) { return d; } }
function findMessage(Mail, p) {
  var attempts = [];
  var hasBox = p.accountId && p.mailboxName;
  if (hasBox) attempts.push(function () { return Mail.accounts.byId(p.accountId).mailboxes.byName(p.mailboxName).messages.byId(p.id); });
  attempts.push(function () { return Mail.inbox.messages.byId(p.id); });
  if (hasBox) attempts.push(function () { return Mail.accounts.byId(p.accountId).mailboxes.byName(p.mailboxName).messages.whose({ id: p.id })()[0]; });
  attempts.push(function () { return Mail.inbox.messages.whose({ id: p.id })()[0]; });
  for (var i = 0; i < attempts.length; i++) {
    try { var m = attempts[i](); if (m) { m.subject(); return m; } } catch (e) {}
  }
  throw new Error('Couldn’t find that email in Mail. It may have been moved or deleted.');
}
function people(list) {
  return safe(function () {
    return list.map(function (r) {
      return { name: safe(function () { return r.name(); }, ''), address: safe(function () { return r.address(); }, '') };
    });
  }, []);
}
`;

const ACCOUNTS_SCRIPT = `${JXA_HELPERS}
function run(argv) {
  var Mail = Application('Mail');
  if (!Mail.running()) return JSON.stringify(null);
  var out = [];
  var accounts = Mail.accounts();
  for (var i = 0; i < accounts.length; i++) {
    var a = accounts[i];
    out.push({
      id: safe(function () { return a.id(); }, ''),
      name: safe(function () { return a.name(); }, ''),
      emails: safe(function () { return a.emailAddresses(); }, [])
    });
  }
  return JSON.stringify(out);
}`;

const LIST_SCRIPT = `${JXA_HELPERS}
function run(argv) {
  var p = input(argv);
  var Mail = Application('Mail');
  var cutoff = new Date(Date.now() - p.days * 86400000);
  var msgs = Mail.inbox.messages.whose({ dateReceived: { _greaterThan: cutoff } });
  var ids = msgs.id(), subjects = msgs.subject(), senders = msgs.sender(), dates = msgs.dateReceived(), reads = msgs.readStatus();
  var out = [];
  for (var i = 0; i < ids.length; i++) {
    out.push({ id: ids[i], subject: subjects[i], sender: senders[i], date: dates[i] ? dates[i].toISOString() : null, read: !!reads[i] });
  }
  return JSON.stringify(out);
}`;

const OPEN_SCRIPT = `${JXA_HELPERS}
function run(argv) {
  var p = input(argv);
  var Mail = Application('Mail');
  var m = findMessage(Mail, p);
  if (p.markRead) { try { m.readStatus = true; } catch (e) {} }
  var d = safe(function () { return m.dateReceived(); }, null);
  return JSON.stringify({
    subject: safe(function () { return m.subject(); }, ''),
    sender: safe(function () { return m.sender(); }, ''),
    replyTo: safe(function () { return m.replyTo(); }, ''),
    date: d ? d.toISOString() : null,
    content: safe(function () { return m.content(); }, ''),
    to: people(m.toRecipients()),
    cc: people(m.ccRecipients()),
    account: safe(function () { var a = m.mailbox().account(); return { name: a.name(), emails: a.emailAddresses() }; }, null),
    messageId: safe(function () { return m.messageId(); }, '')
  });
}`;

const REPLY_SCRIPT = `${JXA_HELPERS}
function run(argv) {
  var p = input(argv);
  var Mail = Application('Mail');
  var msg = Mail.OutgoingMessage({ subject: p.subject, content: p.body, visible: !p.send });
  Mail.outgoingMessages.push(msg);
  try {
    msg.toRecipients.push(Mail.Recipient({ address: p.toAddress, name: p.toName || '' }));
  } catch (e) {
    msg.toRecipients.push(Mail.ToRecipient({ address: p.toAddress }));
  }
  if (p.fromAddress) { try { msg.sender = p.fromAddress; } catch (e) {} }
  if (p.send) {
    var ok = msg.send();
    if (ok === false) throw new Error('Mail couldn’t send the reply.');
  } else {
    Mail.activate();
  }
  try { findMessage(Mail, p).readStatus = true; } catch (e) {}
  return JSON.stringify({ ok: true, sent: !!p.send });
}`;

function cleanScriptError(text) {
  const s = String(text || '').trim();
  const m = /Error:\s*(.+?)(?:\s*\(-?\d+\))?\s*$/s.exec(s);
  return (m ? m[1] : s).trim();
}

async function jxa(script, payload, timeout = 60000) {
  let out;
  try {
    out = await run(OSASCRIPT, ['-l', 'JavaScript', '-e', script, packArgs(payload)], timeout);
  } catch (err) {
    const msg = `${err.stderr || ''} ${err.message || ''}`;
    if (/-1743|not allowed|not authori[sz]ed/i.test(msg)) {
      throw new MailError(
        'NO_AUTOMATION',
        'Inbox isn’t allowed to control Mail. Turn it on in System Settings → Privacy & Security → Automation → Inbox → Mail.'
      );
    }
    if (err.killed) throw new MailError('TIMEOUT', 'Mail took too long to answer. Try again in a moment.');
    throw new MailError('MAIL_SCRIPT', cleanScriptError(err.stderr) || 'Mail didn’t respond.');
  }
  const text = out.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new MailError('MAIL_SCRIPT', 'Mail sent back something unexpected.');
  }
}

// ---------------------------------------------------------------- Envelope Index

async function findEnvelopeIndex() {
  let entries;
  try {
    entries = await fsp.readdir(MAIL_ROOT);
  } catch (err) {
    if (err.code === 'EPERM' || err.code === 'EACCES') throw new MailError('NO_ACCESS', 'Full Disk Access is off for Inbox.');
    if (err.code === 'ENOENT') throw new MailError('NOT_FOUND', 'Apple Mail hasn’t been set up on this Mac yet.');
    throw err;
  }
  const versions = entries
    .filter((n) => /^V\d+$/.test(n))
    .sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
  for (const v of versions) {
    const file = path.join(MAIL_ROOT, v, 'MailData', 'Envelope Index');
    try {
      await fsp.access(file, fs.constants.R_OK);
      return file;
    } catch (err) {
      if (err.code === 'EPERM' || err.code === 'EACCES') throw new MailError('NO_ACCESS', 'Full Disk Access is off for Inbox.');
    }
  }
  throw new MailError('NOT_FOUND', 'Couldn’t find Mail’s message index.');
}

async function sqlJson(db, sql) {
  const out = await run(SQLITE, ['-readonly', '-json', db, sql], 30000);
  const text = out.trim();
  return text ? JSON.parse(text) : [];
}

// Mail keeps its index open. If a direct read fails (busy/locked), read a private copy.
async function copyDatabase(db) {
  const dir = path.join(os.tmpdir(), 'inbox-mail-index');
  await fsp.mkdir(dir, { recursive: true });
  const target = path.join(dir, 'Envelope Index');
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

async function queryIndex(db, sql) {
  try {
    return await sqlJson(db, sql);
  } catch (_) {
    const copy = await copyDatabase(db);
    return sqlJson(copy, sql);
  }
}

// Build the list query from whatever columns this macOS version's index actually has.
async function buildQuery(db, limit) {
  const tables = new Set((await queryIndex(db, "SELECT name FROM sqlite_master WHERE type='table'")).map((r) => r.name));
  if (!tables.has('messages') || !tables.has('mailboxes')) {
    throw new MailError('SCHEMA', 'Mail’s index has a layout Inbox doesn’t recognise.');
  }
  const cols = new Set((await queryIndex(db, 'PRAGMA table_info(messages)')).map((r) => r.name));
  if (!cols.has('date_received') || !cols.has('mailbox')) {
    throw new MailError('SCHEMA', 'Mail’s index has a layout Inbox doesn’t recognise.');
  }
  const select = ['m.ROWID AS id', 'm.date_received AS dateReceived', 'mb.url AS mailboxUrl'];
  const joins = ['JOIN mailboxes mb ON mb.ROWID = m.mailbox'];
  const where = ["lower(mb.url) LIKE '%/inbox'"];
  if (cols.has('subject')) {
    if (tables.has('subjects')) {
      select.push('s.subject AS subject');
      joins.push('LEFT JOIN subjects s ON s.ROWID = m.subject');
    } else {
      select.push('m.subject AS subject');
    }
  }
  if (cols.has('subject_prefix')) select.push('m.subject_prefix AS subjectPrefix');
  if (cols.has('sender')) {
    if (tables.has('addresses')) {
      select.push('a.address AS address', 'a.comment AS name');
      joins.push('LEFT JOIN addresses a ON a.ROWID = m.sender');
    } else {
      select.push('m.sender AS address');
    }
  }
  if (cols.has('summary') && tables.has('summaries')) {
    select.push('su.summary AS summary');
    joins.push('LEFT JOIN summaries su ON su.ROWID = m.summary');
  }
  if (cols.has('read')) select.push('m.read AS isRead');
  if (cols.has('deleted')) where.push('m.deleted = 0');
  return `SELECT ${select.join(', ')} FROM messages m ${joins.join(' ')} WHERE ${where.join(' AND ')} ORDER BY m.date_received DESC LIMIT ${Number(limit) | 0}`;
}

function parseMailboxUrl(url) {
  const m = /^[a-z0-9+.-]+:\/\/([^/]*)\/(.+)$/i.exec(String(url || ''));
  if (!m) return { accountId: '', mailboxName: '' };
  let name = m[2];
  try {
    name = decodeURIComponent(name);
  } catch (_) {
    /* keep raw */
  }
  return { accountId: m[1], mailboxName: name };
}

function cleanSummary(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > 300 ? `${s.slice(0, 300)}…` : s;
}

function emailItem({ id, name, address, subject, summary, time, unread, account, accountId, mailboxName }) {
  const interpals = util.isInterPals(address);
  const net = util.networkInfo(interpals ? 'interpals' : 'mail');
  return {
    key: `mail:${id}`,
    source: 'mail',
    id: Number(id),
    network: net.key,
    networkLabel: interpals ? 'InterPals' : (account && account.name) || 'Mail',
    color: net.color,
    title: (name || '').trim() || address || 'Unknown sender',
    subject: (subject || '').trim() || '(no subject)',
    preview: cleanSummary(summary),
    previewSender: '',
    time,
    unread: unread ? 1 : 0,
    incoming: true,
    muted: false,
    lowPriority: false,
    pinned: false,
    isGroup: false,
    canReply: true,
    address: address || '',
    accountId: accountId || '',
    mailboxName: mailboxName || '',
  };
}

// ---------------------------------------------------------------- public API

class MailSource {
  constructor() {
    this.accounts = new Map();
    this.accountsCheckedAt = 0;
    this.query = null;
    this.mode = null;
  }

  async refreshAccounts() {
    if (Date.now() - this.accountsCheckedAt < 5 * 60 * 1000) return;
    this.accountsCheckedAt = Date.now();
    try {
      const list = await jxa(ACCOUNTS_SCRIPT, {}, 20000);
      if (Array.isArray(list)) this.accounts = new Map(list.filter((a) => a.id).map((a) => [a.id, a]));
      else this.accountsCheckedAt = 0; // Mail wasn't running; try again next poll
    } catch (_) {
      /* labels are optional */
    }
  }

  async listFromIndex(limit = LIST_LIMIT) {
    const db = await findEnvelopeIndex();
    if (!this.query || this.query.db !== db) this.query = { db, sql: await buildQuery(db, limit) };
    const rows = await queryIndex(db, this.query.sql);
    return rows.map((r) => {
      const { accountId, mailboxName } = parseMailboxUrl(r.mailboxUrl);
      return emailItem({
        id: r.id,
        name: r.name,
        address: (r.address || '').trim(),
        subject: `${r.subjectPrefix || ''}${r.subject || ''}`,
        summary: r.summary,
        time: util.mailTimestamp(r.dateReceived),
        unread: r.isRead === undefined || r.isRead === null ? false : !Number(r.isRead),
        account: this.accounts.get(accountId),
        accountId,
        mailboxName,
      });
    });
  }

  async listFromMail(days = FALLBACK_DAYS) {
    const rows = (await jxa(LIST_SCRIPT, { days }, 90000)) || [];
    return rows
      .map((r) => {
        const who = util.parseAddress(r.sender);
        return emailItem({
          id: r.id,
          name: who.name,
          address: who.address,
          subject: r.subject,
          summary: '',
          time: r.date,
          unread: !r.read,
        });
      })
      .sort((a, b) => (Date.parse(b.time) || 0) - (Date.parse(a.time) || 0))
      .slice(0, LIST_LIMIT);
  }

  async list() {
    this.refreshAccounts().catch(() => {});
    let indexError;
    try {
      const items = await this.listFromIndex();
      this.mode = 'fast';
      return { items, mode: 'fast', note: '' };
    } catch (err) {
      indexError = err;
    }
    try {
      const items = await this.listFromMail();
      this.mode = 'basic';
      const note =
        indexError.code === 'NO_ACCESS'
          ? 'Basic mode: only the last few days. Turn on Full Disk Access for Inbox to see everything.'
          : `Basic mode: ${indexError.message}`;
      return { items, mode: 'basic', note };
    } catch (err) {
      this.mode = null;
      if (indexError.code === 'NO_ACCESS') {
        throw new MailError('NO_ACCESS', 'Inbox needs permission to read Apple Mail. Turn on Full Disk Access for Inbox.');
      }
      throw err;
    }
  }
}

async function openMessage(item, { markRead = false } = {}) {
  const data = await jxa(
    OPEN_SCRIPT,
    { id: item.id, accountId: item.accountId || '', mailboxName: item.mailboxName || '', markRead },
    60000
  );
  if (!data) throw new MailError('MAIL_SCRIPT', 'Mail didn’t return the email.');
  const content = String(data.content || '');
  return { ...data, content: content.length > 200000 ? `${content.slice(0, 200000)}\n…` : content };
}

async function reply(item, data, text, { send = true } = {}) {
  const target = util.parseAddress(data.replyTo || data.sender || item.address);
  if (!target.address) throw new MailError('NO_RECIPIENT', 'Couldn’t work out who to reply to.');
  const recipients = [...(data.to || []), ...(data.cc || [])].map((r) => r.address);
  const fromAddress = util.pickFromAddress(data.account && data.account.emails, recipients);
  const base = String(data.subject || item.subject || '').trim();
  const subject = /^re:/i.test(base) ? base : `Re: ${base}`;
  const body = `${String(text).trim()}\n\n${util.quoteOriginal({ sender: data.sender, date: data.date, content: data.content })}`;
  return jxa(
    REPLY_SCRIPT,
    {
      id: item.id,
      accountId: item.accountId || '',
      mailboxName: item.mailboxName || '',
      toAddress: target.address,
      toName: target.name,
      fromAddress,
      subject,
      body,
      send,
    },
    60000
  );
}

module.exports = {
  MailSource,
  MailError,
  openMessage,
  reply,
  parseMailboxUrl,
  buildQuery,
  _scripts: { ACCOUNTS_SCRIPT, LIST_SCRIPT, OPEN_SCRIPT, REPLY_SCRIPT },
};
