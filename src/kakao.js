'use strict';

// KakaoTalk through the open-source `kakaocli` tool (MIT licence, by Silver Flight Group).
// The Apple Silicon build of Inbox carries its own copy (built on GitHub, see the workflow),
// so no Xcode or Homebrew is needed. A Homebrew-installed copy is used as a fallback:
//   brew install silver-flight-group/tap/kakaocli   (this needs the full Xcode app)
// Reading uses KakaoTalk for Mac's own local database (no contact with Kakao's servers).
// Sending drives the KakaoTalk window through macOS Accessibility.
//
// kakaocli's JSON field names aren't formally documented, so every field is read
// through a list of likely names.

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { run, ScriptError } = require('./osa');
const util = require('./util');

const KAKAO_COLOR = '#E5B800';

function candidates() {
  if (process.env.INBOX_KAKAOCLI) return process.env.INBOX_KAKAOCLI.split(':');
  const list = [];
  // The bundled copy is built for Apple Silicon only.
  if (process.resourcesPath && process.arch === 'arm64') list.push(path.join(process.resourcesPath, 'kakaocli', 'kakaocli'));
  list.push('/opt/homebrew/bin/kakaocli', '/usr/local/bin/kakaocli');
  return list;
}

function pick(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

function asArray(data, keys) {
  if (Array.isArray(data)) return data;
  for (const k of keys) if (data && Array.isArray(data[k])) return data[k];
  return [];
}

function asText(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') return asText(pick(v, ['text', 'message', 'body', 'content']));
  return String(v);
}

function asBool(v) {
  if (typeof v === 'string') return /^(true|1|yes)$/i.test(v);
  return !!v;
}

function parseJsonOutput(out) {
  const text = String(out || '').trim();
  if (!text) return [];
  try {
    return JSON.parse(text);
  } catch (_) {
    // Some tools print one JSON object per line.
    return text
      .split('\n')
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch (__) {
          return null;
        }
      })
      .filter(Boolean);
  }
}

const CHAT_ID = ['chatId', 'chat_id', 'chatID', 'id'];
const CHAT_NAME = ['displayName', 'display_name', 'name', 'title', 'chatName', 'chat_name', 'roomName'];
const CHAT_LAST = ['lastMessage', 'last_message', 'lastMessageText', 'preview', 'message', 'text'];
const CHAT_TIME = ['lastActivity', 'last_activity', 'lastMessageAt', 'last_message_at', 'lastLogAt', 'last_log_at', 'updatedAt', 'sentAt', 'timestamp', 'time'];
const CHAT_UNREAD = ['unread', 'unreadCount', 'unread_count'];
const CHAT_MEMBERS = ['memberCount', 'member_count', 'members', 'participantCount'];
const CHAT_TYPE = ['type', 'chatType', 'chat_type'];
const MSG_ID = ['logId', 'log_id', 'id', 'messageId'];
const MSG_AUTHOR = ['author', 'sender', 'senderName', 'sender_name', 'from', 'nickname', 'name'];
const MSG_TEXT = ['message', 'text', 'body', 'content'];
const MSG_TIME = ['sentAt', 'sent_at', 'timestamp', 'time', 'createdAt', 'created_at', 'date'];
const MSG_MINE = ['isFromMe', 'is_from_me', 'fromMe', 'isMine', 'is_mine', 'mine', 'isMe', 'me'];

function chatToItem(raw) {
  const id = pick(raw, CHAT_ID);
  const name = asText(pick(raw, CHAT_NAME)).trim();
  const last = pick(raw, CHAT_LAST);
  const membersRaw = pick(raw, CHAT_MEMBERS);
  const members = Array.isArray(membersRaw) ? membersRaw.length : Number(membersRaw) || 0;
  const type = String(pick(raw, CHAT_TYPE) || '').toLowerCase();
  const lastTime = (last && typeof last === 'object' && pick(last, MSG_TIME)) || pick(raw, CHAT_TIME);
  const lastAuthor = last && typeof last === 'object' ? asText(pick(last, MSG_AUTHOR)) : '';
  const lastMine = last && typeof last === 'object' ? asBool(pick(last, MSG_MINE)) : false;
  const isGroup = members > 2 || /group|multi|open/.test(type);
  return {
    key: `kakao:${id}`,
    source: 'kakao',
    id: String(id),
    name,
    network: 'kakaotalk',
    networkLabel: 'KakaoTalk',
    color: KAKAO_COLOR,
    title: name || 'KakaoTalk chat',
    preview: asText(last).replace(/\s+/g, ' ').trim(),
    previewSender: lastMine ? 'You' : isGroup ? lastAuthor : '',
    time: util.anyTime(lastTime),
    unread: Number(pick(raw, CHAT_UNREAD)) || 0,
    incoming: !lastMine,
    muted: false,
    lowPriority: false,
    isGroup,
    canReply: true,
  };
}

function messageToView(raw, myName) {
  const author = asText(pick(raw, MSG_AUTHOR));
  const mine = asBool(pick(raw, MSG_MINE)) || (!!myName && author === myName);
  return {
    id: String(pick(raw, MSG_ID) || ''),
    chatId: String(pick(raw, CHAT_ID.slice(0, 3)) || ''),
    mine,
    sender: mine ? 'You' : author,
    text: asText(pick(raw, MSG_TEXT)),
    deleted: false,
    time: util.anyTime(pick(raw, MSG_TIME)),
    status: null,
  };
}

class KakaoSource {
  constructor({ onMessage, onStatus } = {}) {
    this.onMessage = onMessage || (() => {});
    this.onStatus = onStatus || (() => {});
    this.bin = null;
    this.child = null;
    this.stopped = true;
    this.restartTimer = null;
    this.seenIds = new Set();
    this.myName = '';
  }

  findBinary(custom) {
    const list = custom ? [custom, ...candidates()] : candidates();
    this.bin = list.find((p) => {
      try {
        fs.accessSync(p, fs.constants.X_OK);
        return true;
      } catch (_) {
        return false;
      }
    }) || null;
    return this.bin;
  }

  requireBinary() {
    if (!this.bin && !this.findBinary()) {
      throw new ScriptError('NOT_INSTALLED', 'Install kakaocli to connect KakaoTalk (see Settings).');
    }
    return this.bin;
  }

  async cli(args, timeout = 30000) {
    const bin = this.requireBinary();
    try {
      return await run(bin, args, { timeout });
    } catch (err) {
      const msg = `${err.stderr || ''}\n${err.stdout || ''}`.trim();
      if (/full disk access|operation not permitted|permission/i.test(msg)) {
        throw new ScriptError('NO_ACCESS', 'KakaoTalk needs Full Disk Access for Inbox (and Accessibility to send).');
      }
      if (/accessibility/i.test(msg)) {
        throw new ScriptError('NO_ACCESSIBILITY', 'Turn on Accessibility for Inbox in System Settings → Privacy & Security.');
      }
      if (/not running|not logged|login/i.test(msg)) {
        throw new ScriptError('NOT_RUNNING', 'Open KakaoTalk for Mac and sign in.');
      }
      throw new ScriptError('KAKAO', (msg.split('\n').filter(Boolean).pop() || 'kakaocli failed.').slice(0, 300));
    }
  }

  async listChats(limit = 80) {
    const out = await this.cli(['chats', '--limit', String(limit), '--json']);
    const rows = asArray(parseJsonOutput(out), ['chats', 'items', 'results', 'data']);
    return rows.map(chatToItem).filter((it) => it.id && it.id !== 'undefined');
  }

  async listMessages(item, limit = 150) {
    const out = await this.cli(['messages', '--chat', item.name || item.title, '--since', '30d', '--json'], 45000);
    const rows = asArray(parseJsonOutput(out), ['messages', 'items', 'results', 'data']);
    let msgs = rows.map((r) => messageToView(r, this.myName));
    if (msgs.some((m) => m.chatId)) msgs = msgs.filter((m) => !m.chatId || m.chatId === String(item.id));
    msgs.sort((a, b) => (Date.parse(a.time) || 0) - (Date.parse(b.time) || 0));
    return msgs.slice(-limit).filter((m) => m.text);
  }

  async send(item, text) {
    await this.cli(['send', item.name || item.title, text], 45000);
    return { ok: true };
  }

  // Live stream of new messages (`kakaocli sync --follow` prints one JSON object per line).
  startFollow() {
    if (!this.stopped && this.child) return;
    this.stopped = false;
    let bin;
    try {
      bin = this.requireBinary();
    } catch (err) {
      this.onStatus('error', err.message);
      return;
    }
    const child = spawn(bin, ['sync', '--follow', '--interval', '2'], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    let errText = '';
    child.stderr.on('data', (d) => {
      errText = (errText + d).slice(-500);
    });
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let raw;
      try {
        raw = JSON.parse(line);
      } catch (_) {
        return;
      }
      const msg = messageToView(raw, this.myName);
      if (!msg.chatId || !msg.text) return;
      const dedupe = msg.id ? `${msg.chatId}:${msg.id}` : `${msg.chatId}:${msg.time}:${msg.text}`;
      if (this.seenIds.has(dedupe)) return;
      this.seenIds.add(dedupe);
      if (this.seenIds.size > 5000) this.seenIds = new Set([...this.seenIds].slice(-2500));
      this.onMessage({ ...msg, key: `kakao:${msg.chatId}` });
    });
    child.on('error', (err) => this.onStatus('error', err.message));
    child.on('exit', () => {
      this.child = null;
      if (this.stopped) return;
      if (errText.trim()) this.onStatus('error', errText.trim().split('\n').pop());
      clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => this.startFollow(), 15000);
    });
  }

  stopFollow() {
    this.stopped = true;
    clearTimeout(this.restartTimer);
    if (this.child) {
      try {
        this.child.kill();
      } catch (_) {
        /* already gone */
      }
      this.child = null;
    }
  }
}

module.exports = { KakaoSource, chatToItem, messageToView, parseJsonOutput, KAKAO_COLOR };
