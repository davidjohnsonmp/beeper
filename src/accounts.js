'use strict';

// Web accounts: each one is the service's real website, signed in inside its own
// private storage, so several accounts of the same service can run side by side.

const crypto = require('crypto');

const CATALOG = [
  { id: 'instagram', label: 'Instagram', url: 'https://www.instagram.com/direct/inbox/', color: '#E1306C' },
  { id: 'whatsapp', label: 'WhatsApp', url: 'https://web.whatsapp.com/', color: '#25D366' },
  { id: 'interpals', label: 'InterPals', url: 'https://interpals.net/', color: '#F08C00' },
  { id: 'facebook', label: 'Messenger', url: 'https://www.facebook.com/messages/', color: '#0A7CFF' },
  { id: 'telegram', label: 'Telegram', url: 'https://web.telegram.org/a/', color: '#2AABEE' },
  { id: 'discord', label: 'Discord', url: 'https://discord.com/channels/@me', color: '#5865F2' },
  { id: 'x', label: 'X', url: 'https://x.com/messages', color: '#3C4043' },
  { id: 'slack', label: 'Slack', url: 'https://app.slack.com/client', color: '#7C3085' },
  { id: 'linkedin', label: 'LinkedIn', url: 'https://www.linkedin.com/messaging/', color: '#0A66C2' },
  { id: 'googlemessages', label: 'Google Messages', url: 'https://messages.google.com/web/', color: '#1A73E8' },
  { id: 'teams', label: 'Teams', url: 'https://teams.microsoft.com/', color: '#5B5FC7' },
  { id: 'snapchat', label: 'Snapchat', url: 'https://www.snapchat.com/web', color: '#D4B300' },
  { id: 'googlechat', label: 'Google Chat', url: 'https://chat.google.com/', color: '#00AC47', note: 'Google sometimes refuses sign-in inside apps.' },
  { id: 'gmail', label: 'Gmail', url: 'https://mail.google.com/', color: '#EA4335', note: 'Simpler: add Gmail to Apple Mail and it appears in the list.' },
  { id: 'outlook', label: 'Outlook', url: 'https://outlook.live.com/mail/', color: '#0F6CBD' },
  { id: 'custom', label: 'Other website', url: '', color: '#8E8E93' },
];

const byId = new Map(CATALOG.map((s) => [s.id, s]));

function newId() {
  return crypto.randomBytes(5).toString('hex');
}

function service(id) {
  return byId.get(id) || byId.get('custom');
}

function makeAccount(serviceId, nickname = '', url = '') {
  const s = service(serviceId);
  return { id: newId(), service: s.id, nickname: String(nickname || '').slice(0, 40), url: url || s.url, enabled: true };
}

function defaultAccounts() {
  return [
    makeAccount('instagram', 'Account 1'),
    makeAccount('instagram', 'Account 2'),
    makeAccount('whatsapp'),
    makeAccount('interpals'),
  ];
}

function isSafeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

// Accept an edited list from the settings screen, keeping only well-formed entries.
function sanitize(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  const seen = new Set();
  for (const raw of list.slice(0, 40)) {
    if (!raw || typeof raw !== 'object') continue;
    const s = service(raw.service);
    const id = /^[a-f0-9]{6,20}$/.test(String(raw.id || '')) && !seen.has(raw.id) ? raw.id : newId();
    const url = isSafeUrl(raw.url) ? String(raw.url) : s.url;
    if (!url) continue;
    seen.add(id);
    out.push({ id, service: s.id, nickname: String(raw.nickname || '').slice(0, 40), url, enabled: raw.enabled !== false });
  }
  return out;
}

function decorate(account) {
  const s = service(account.service);
  let label = s.label;
  if (s.id === 'custom') {
    try {
      label = new URL(account.url).hostname.replace(/^www\./, '');
    } catch (_) {
      /* keep */
    }
  }
  return {
    ...account,
    label,
    color: s.color,
    note: s.note || '',
    partition: `persist:acct-${account.id}`,
    display: account.nickname ? `${label} · ${account.nickname}` : label,
  };
}

module.exports = { CATALOG, service, makeAccount, defaultAccounts, sanitize, decorate, isSafeUrl };
