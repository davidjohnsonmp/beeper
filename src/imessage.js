'use strict';

// iMessage and SMS straight from the Messages app on this Mac — no other service involved.
// Reading: the Messages database (~/Library/Messages/chat.db), which needs Full Disk Access.
// Names: the Contacts database, same permission.
// Sending: the Messages app, through JavaScript for Automation.

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const util = require('./util');
const { jxa, queryDb, isPermissionError, ScriptError } = require('./osa');

const DB = process.env.INBOX_MESSAGES_DB || path.join(os.homedir(), 'Library', 'Messages', 'chat.db');
const AB_ROOT = process.env.INBOX_CONTACTS_ROOT || path.join(os.homedir(), 'Library', 'Application Support', 'AddressBook');
const APPLE_EPOCH = 978307200;
const UNREAD_WINDOW_DAYS = 30;

// ---------------------------------------------------------------- decoding helpers

// Messages stores dates as seconds (old) or nanoseconds (current) since 2001-01-01.
function appleTime(value) {
  let n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n > 1e12) n /= 1e9;
  return new Date((n + APPLE_EPOCH) * 1000).toISOString();
}

function appleTimeFromMs(ms) {
  return Math.round((ms / 1000 - APPLE_EPOCH) * 1e9);
}

// Newer macOS versions leave `text` empty and keep the words inside `attributedBody`,
// a serialized NSAttributedString. The string follows "NSString", then a '+' marker and
// a length (one byte, or 0x81 + 2 bytes, or 0x82 + 4 bytes, little-endian).
function decodeAttributedBody(hex) {
  if (!hex) return '';
  const buf = Buffer.from(String(hex), 'hex');
  const marker = Buffer.from('NSString');
  const at = buf.indexOf(marker);
  if (at < 0) return '';
  const plus = buf.indexOf(0x2b, at + marker.length);
  if (plus < 0 || plus - (at + marker.length) > 8) return '';
  let p = plus + 1;
  let len = buf[p];
  if (len === 0x81) {
    len = buf.readUInt16LE(p + 1);
    p += 3;
  } else if (len === 0x82) {
    len = buf.readUInt32LE(p + 1);
    p += 5;
  } else {
    p += 1;
  }
  if (!len || p + len > buf.length) return '';
  return buf.slice(p, p + len).toString('utf8');
}

function messageText(row) {
  const raw = (row.text && String(row.text)) || decodeAttributedBody(row.body);
  const text = raw.replace(/￼/g, '').trim();
  if (text) return text;
  return Number(row.hasAttachments) ? 'Attachment' : '';
}

// ---------------------------------------------------------------- contacts

function phoneKey(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length < 7) return '';
  return digits.slice(-8);
}

function handleKey(handle) {
  const h = String(handle || '').trim();
  if (h.includes('@')) return h.toLowerCase();
  return phoneKey(h);
}

function formatName({ first, last, org, nick }) {
  const f = String(first || '').trim();
  const l = String(last || '').trim();
  if (f || l) {
    // Korean, Chinese and Japanese names read family-name first with no space.
    if (/[ㄱ-힝一-鿿぀-ヿ]/.test(f + l)) return `${l}${f}`;
    return [f, l].filter(Boolean).join(' ');
  }
  return String(nick || org || '').trim();
}

async function contactFiles() {
  const files = [];
  const top = path.join(AB_ROOT, 'AddressBook-v22.abcddb');
  try {
    await fsp.access(top);
    files.push(top);
  } catch (_) {
    /* none at top level */
  }
  try {
    const sources = await fsp.readdir(path.join(AB_ROOT, 'Sources'));
    for (const s of sources) {
      const f = path.join(AB_ROOT, 'Sources', s, 'AddressBook-v22.abcddb');
      try {
        await fsp.access(f);
        files.push(f);
      } catch (_) {
        /* skip */
      }
    }
  } catch (_) {
    /* no Sources folder */
  }
  return files;
}

async function loadContacts() {
  const map = new Map();
  for (const file of await contactFiles()) {
    let rows = [];
    try {
      rows = await queryDb(
        file,
        `SELECT r.ZFIRSTNAME AS first, r.ZLASTNAME AS last, r.ZORGANIZATION AS org, r.ZNICKNAME AS nick, p.ZFULLNUMBER AS phone, NULL AS email
           FROM ZABCDRECORD r JOIN ZABCDPHONENUMBER p ON p.ZOWNER = r.Z_PK
         UNION ALL
         SELECT r.ZFIRSTNAME, r.ZLASTNAME, r.ZORGANIZATION, r.ZNICKNAME, NULL, e.ZADDRESS
           FROM ZABCDRECORD r JOIN ZABCDEMAILADDRESS e ON e.ZOWNER = r.Z_PK`,
        'contacts'
      );
    } catch (_) {
      continue;
    }
    for (const r of rows) {
      const name = formatName(r);
      if (!name) continue;
      const key = r.email ? String(r.email).toLowerCase() : phoneKey(r.phone);
      if (key && !map.has(key)) map.set(key, name);
    }
  }
  return map;
}

function prettyHandle(handle) {
  const h = String(handle || '');
  if (h.includes('@')) return h;
  const d = h.replace(/\D/g, '');
  if (/^82(10\d{8})$/.test(d)) return `0${d.slice(2, 4)}-${d.slice(4, 8)}-${d.slice(8)}`;
  if (/^010\d{8}$/.test(d)) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  return h;
}

// ---------------------------------------------------------------- source

const SEND_SCRIPT = `
function run(argv) {
  var p = input(argv);
  var Messages = Application('Messages');
  var target = null;
  try { target = Messages.chats.byId(p.guid); target.id(); } catch (e) { target = null; }
  if (!target && p.handle) {
    try {
      var accounts = Messages.accounts.whose({ serviceType: p.service === 'SMS' ? 'SMS' : 'iMessage' })();
      if (accounts.length) target = accounts[0].participants.whose({ handle: p.handle })()[0] || null;
    } catch (e) { target = null; }
  }
  if (!target) throw new Error('Couldn’t find that conversation in Messages.');
  Messages.send(p.text, { to: target });
  return JSON.stringify({ ok: true });
}`;

class IMessageSource {
  constructor() {
    this.contacts = new Map();
    this.contactsAt = 0;
    this.lastRowId = null;
    this.chatsByGuid = new Map();
  }

  async checkAccess() {
    try {
      await fsp.access(DB, fs.constants.R_OK);
    } catch (err) {
      if (isPermissionError(err)) {
        throw new ScriptError('NO_ACCESS', 'Inbox needs Full Disk Access to read your messages.');
      }
      if (err.code === 'ENOENT') throw new ScriptError('NOT_FOUND', 'Messages hasn’t been set up on this Mac.');
      throw err;
    }
  }

  async refreshContacts() {
    if (Date.now() - this.contactsAt < 10 * 60 * 1000) return;
    this.contactsAt = Date.now();
    try {
      this.contacts = await loadContacts();
    } catch (_) {
      /* names are optional */
    }
  }

  nameFor(handle) {
    return this.contacts.get(handleKey(handle)) || prettyHandle(handle);
  }

  query(sql) {
    return queryDb(DB, sql, 'messages');
  }

  async listChats(limit = 120) {
    await this.checkAccess();
    await this.refreshContacts();
    const since = appleTimeFromMs(Date.now() - UNREAD_WINDOW_DAYS * 864e5);
    const rows = await this.query(`
      SELECT c.ROWID AS chatId, c.guid AS guid, c.chat_identifier AS ident, c.display_name AS displayName,
             c.service_name AS service, c.style AS style,
             m.ROWID AS msgId, m.text AS text, hex(m.attributedBody) AS body, m.date AS date,
             m.is_from_me AS fromMe, m.cache_has_attachments AS hasAttachments,
             (SELECT COUNT(*) FROM chat_message_join j2 JOIN message m2 ON m2.ROWID = j2.message_id
               WHERE j2.chat_id = c.ROWID AND m2.is_read = 0 AND m2.is_from_me = 0
                 AND m2.item_type = 0 AND m2.associated_message_type = 0 AND m2.date > ${since}) AS unread
        FROM chat c
        JOIN chat_message_join j ON j.chat_id = c.ROWID
        JOIN message m ON m.ROWID = j.message_id
       WHERE j.message_id = (SELECT j3.message_id FROM chat_message_join j3 JOIN message m3 ON m3.ROWID = j3.message_id
                              WHERE j3.chat_id = c.ROWID AND m3.associated_message_type = 0 AND m3.item_type = 0
                              ORDER BY j3.message_date DESC LIMIT 1)
       ORDER BY m.date DESC
       LIMIT ${Number(limit) | 0}`);

    const groupIds = rows.filter((r) => Number(r.style) === 43 && !r.displayName).map((r) => Number(r.chatId));
    const members = new Map();
    if (groupIds.length) {
      const memberRows = await this.query(
        `SELECT chj.chat_id AS chatId, h.id AS handle FROM chat_handle_join chj JOIN handle h ON h.ROWID = chj.handle_id
          WHERE chj.chat_id IN (${groupIds.join(',')})`
      );
      for (const r of memberRows) {
        if (!members.has(r.chatId)) members.set(r.chatId, []);
        members.get(r.chatId).push(this.nameFor(r.handle));
      }
    }

    this.chatsByGuid.clear();
    return rows.map((r) => {
      const isGroup = Number(r.style) === 43;
      const service = String(r.service || 'iMessage');
      const net = util.networkInfo(service === 'iMessage' ? 'imessage' : 'sms');
      const title =
        (r.displayName && String(r.displayName).trim()) ||
        (isGroup ? (members.get(r.chatId) || []).slice(0, 4).join(', ') : this.nameFor(r.ident)) ||
        prettyHandle(r.ident);
      const item = {
        key: `imessage:${r.guid}`,
        source: 'imessage',
        id: Number(r.chatId),
        guid: r.guid,
        handle: isGroup ? '' : r.ident,
        service,
        network: net.key,
        networkLabel: service === 'iMessage' ? 'iMessage' : service,
        color: net.color,
        title,
        preview: messageText(r).replace(/\s+/g, ' '),
        previewSender: Number(r.fromMe) ? 'You' : '',
        time: appleTime(r.date),
        unread: Number(r.unread) || 0,
        incoming: !Number(r.fromMe),
        muted: false,
        lowPriority: false,
        isGroup,
        canReply: true,
      };
      this.chatsByGuid.set(r.guid, item);
      return item;
    });
  }

  async listMessages(item, limit = 150) {
    await this.checkAccess();
    const rows = await this.query(`
      SELECT m.ROWID AS id, m.text AS text, hex(m.attributedBody) AS body, m.date AS date, m.is_from_me AS fromMe,
             h.id AS handle, m.cache_has_attachments AS hasAttachments, m.associated_message_type AS assoc,
             m.item_type AS itemType, m.error AS error
        FROM chat_message_join j JOIN message m ON m.ROWID = j.message_id
        LEFT JOIN handle h ON h.ROWID = m.handle_id
       WHERE j.chat_id = ${Number(item.id) | 0}
       ORDER BY j.message_date DESC
       LIMIT ${Number(limit) | 0}`);
    return rows
      .filter((r) => !Number(r.assoc) && !Number(r.itemType))
      .reverse()
      .map((r) => ({
        id: String(r.id),
        mine: !!Number(r.fromMe),
        sender: Number(r.fromMe) ? 'You' : this.nameFor(r.handle),
        text: messageText(r),
        deleted: false,
        time: appleTime(r.date),
        status: Number(r.error) ? 'FAILED' : null,
      }))
      .filter((m) => m.text);
  }

  // Messages that arrived since the previous call (nothing on the first call).
  async newMessages() {
    await this.checkAccess();
    if (this.lastRowId === null) {
      const r = await this.query('SELECT MAX(ROWID) AS max FROM message');
      this.lastRowId = Number((r[0] && r[0].max) || 0);
      return [];
    }
    const rows = await this.query(`
      SELECT m.ROWID AS id, m.text AS text, hex(m.attributedBody) AS body, m.date AS date, m.is_from_me AS fromMe,
             m.cache_has_attachments AS hasAttachments, h.id AS handle, c.guid AS guid
        FROM message m
        JOIN chat_message_join j ON j.message_id = m.ROWID
        JOIN chat c ON c.ROWID = j.chat_id
        LEFT JOIN handle h ON h.ROWID = m.handle_id
       WHERE m.ROWID > ${this.lastRowId} AND m.associated_message_type = 0 AND m.item_type = 0
       ORDER BY m.ROWID ASC
       LIMIT 200`);
    for (const r of rows) this.lastRowId = Math.max(this.lastRowId, Number(r.id));
    return rows.map((r) => ({
      key: `imessage:${r.guid}`,
      text: messageText(r),
      mine: !!Number(r.fromMe),
      sender: Number(r.fromMe) ? 'You' : this.nameFor(r.handle),
      time: appleTime(r.date),
    }));
  }

  send(item, text) {
    return jxa(
      SEND_SCRIPT,
      { guid: item.guid, handle: item.handle || '', service: item.service, text },
      { timeout: 30000, app: 'Messages' }
    );
  }
}

module.exports = {
  IMessageSource,
  decodeAttributedBody,
  appleTime,
  phoneKey,
  handleKey,
  formatName,
  prettyHandle,
  _scripts: { SEND_SCRIPT },
};
