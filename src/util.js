'use strict';

// Seconds between 1970-01-01 and 2001-01-01 (Apple's reference date).
const MAC_EPOCH_OFFSET = 978307200;

// [key, label, colour]. Exact matches win; otherwise the first key contained in the name.
const NETWORKS = [
  ['imessage', 'iMessage', '#34C759'],
  ['whatsapp', 'WhatsApp', '#25D366'],
  ['instagram', 'Instagram', '#E1306C'],
  ['messenger', 'Messenger', '#0A7CFF'],
  ['facebook', 'Messenger', '#0A7CFF'],
  ['telegram', 'Telegram', '#2AABEE'],
  ['signal', 'Signal', '#3A76F0'],
  ['discord', 'Discord', '#5865F2'],
  ['slack', 'Slack', '#7C3085'],
  ['twitter', 'X', '#3C4043'],
  ['linkedin', 'LinkedIn', '#0A66C2'],
  ['googlemessages', 'Google Messages', '#1A73E8'],
  ['gmessages', 'Google Messages', '#1A73E8'],
  ['googlechat', 'Google Chat', '#00AC47'],
  ['googlevoice', 'Google Voice', '#34A853'],
  ['line', 'LINE', '#06C755'],
  ['wechat', 'WeChat', '#07C160'],
  ['groupme', 'GroupMe', '#00AFF0'],
  ['reddit', 'Reddit', '#FF4500'],
  ['tumblr', 'Tumblr', '#36465D'],
  ['sms', 'SMS', '#1A73E8'],
  ['interpals', 'InterPals', '#F08C00'],
  ['kakaotalk', 'KakaoTalk', '#E5B800'],
  ['kakao', 'KakaoTalk', '#E5B800'],
  ['snapchat', 'Snapchat', '#E6C300'],
  ['teams', 'Teams', '#5B5FC7'],
  ['gmail', 'Gmail', '#EA4335'],
  ['outlook', 'Outlook', '#0F6CBD'],
  ['mail', 'Mail', '#2F7CF6'],
  ['beeper', 'Beeper', '#6B5CFF'],
  ['matrix', 'Matrix', '#0DBD8B'],
];

const SPARE_COLOURS = ['#5E5CE6', '#BF5AF2', '#FF375F', '#FF9F0A', '#30B0C7', '#64D2FF', '#AC8E68'];

function hashColour(text) {
  let h = 0;
  for (const ch of String(text)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return SPARE_COLOURS[h % SPARE_COLOURS.length];
}

function networkInfo(raw) {
  const original = String(raw || '').trim();
  const key = original.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!key) return { key: 'chat', label: 'Chat', color: '#8E8E93' };
  if (key === 'x') return { key: 'twitter', label: 'X', color: '#3C4043' };
  const hit = NETWORKS.find(([k]) => k === key) || NETWORKS.find(([k]) => key.includes(k));
  if (hit) return { key: hit[0], label: hit[1], color: hit[2] };
  return { key, label: original.charAt(0).toUpperCase() + original.slice(1), color: hashColour(key) };
}

// Mail's index stores Unix seconds; older layouts used seconds since 2001. Accept both (and ms).
function mailTimestamp(value) {
  let n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n > 1e12) n /= 1000;
  else if (n < 1.2e9) n += MAC_EPOCH_OFFSET;
  return new Date(n * 1000).toISOString();
}

// ISO string, Unix seconds or Unix milliseconds -> ISO string (or null).
function anyTime(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number' || /^\d+(\.\d+)?$/.test(String(value))) {
    let n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return null;
    if (n < 1e12) n *= 1000;
    return new Date(n).toISOString();
  }
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

// Used to match the same person across apps ("Mina Park" on Instagram and in Messages).
function personKey(name) {
  return String(name || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u{1F000}-\u{1FFFF}☀-➿]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// "Name <a@b.c>", "\"Name\" <a@b.c>" or "a@b.c" -> { name, address }
function parseAddress(text) {
  const s = String(text || '').trim();
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(s);
  if (m) return { name: m[1].trim(), address: m[2].trim() };
  if (/^[^\s@]+@[^\s@]+$/.test(s)) return { name: '', address: s };
  return { name: s, address: '' };
}

function isInterPals(address) {
  const domain = String(address || '').toLowerCase().split('@')[1] || '';
  return domain === 'interpals.net' || domain.endsWith('.interpals.net');
}

function time(value) {
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : 0;
}

function mergeItems(lists, { showGroups = true } = {}) {
  const all = [].concat(...lists).filter((it) => showGroups || !it.isGroup);
  all.sort((a, b) => time(b.time) - time(a.time));
  return all;
}

// Compare a fresh poll with the previous one and return conversations worth a notification.
// The first poll (prev === null) only records a baseline.
function findNew(prev, items, { now = Date.now(), maxAgeMs = 6 * 60 * 60 * 1000 } = {}) {
  const map = new Map();
  const fresh = [];
  for (const it of items) {
    map.set(it.key, it.time || '');
    if (!prev) continue;
    if (!it.unread || !it.incoming || it.muted || it.lowPriority) continue;
    if (now - time(it.time) > maxAgeMs) continue;
    const before = prev.get(it.key);
    if (before === undefined || time(it.time) > time(before)) fresh.push(it);
  }
  return { fresh, map };
}

function unreadCount(items) {
  return items.reduce((sum, it) => (it.muted || it.lowPriority ? sum : sum + (Number(it.unread) || 0)), 0);
}

function quoteOriginal({ sender, date, content }, maxLines = 40) {
  const lines = String(content || '').replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const kept = lines.slice(0, maxLines);
  const when = date ? new Date(date).toLocaleString() : 'an earlier date';
  const head = `On ${when}, ${sender || 'the sender'} wrote:`;
  const body = kept.map((l) => `> ${l}`).join('\n');
  return `${head}\n${body}${lines.length > maxLines ? '\n> …' : ''}`;
}

// Choose which of the user's addresses should send the reply.
function pickFromAddress(accountEmails, recipientAddresses) {
  const mine = (accountEmails || []).filter(Boolean);
  const wanted = new Set((recipientAddresses || []).map((a) => String(a).toLowerCase()));
  return mine.find((a) => wanted.has(String(a).toLowerCase())) || mine[0] || '';
}

function messageUrl(messageId) {
  const id = String(messageId || '').trim().replace(/^</, '').replace(/>$/, '');
  if (!id) return '';
  return `message://%3C${encodeURIComponent(id).replace(/%40/g, '@')}%3E`;
}

module.exports = {
  networkInfo,
  anyTime,
  personKey,
  mailTimestamp,
  parseAddress,
  isInterPals,
  mergeItems,
  findNew,
  unreadCount,
  quoteOriginal,
  pickFromAddress,
  messageUrl,
};
