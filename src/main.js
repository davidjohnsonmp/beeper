'use strict';

const { app, BrowserWindow, ipcMain, Notification, shell, Menu, nativeTheme, clipboard, session } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const util = require('./util');
const mail = require('./mail');
const { IMessageSource } = require('./imessage');
const { KakaoSource } = require('./kakao');
const accountsLib = require('./accounts');
const dates = require('./dates');
const apple = require('./apple');

const EVERY = { imessage: 5000, mailFast: 30000, mailBasic: 90000, kakao: 30000 };

const DEFAULTS = {
  imessageEnabled: true,
  mailEnabled: true,
  kakaoEnabled: true,
  kakaoSend: true,
  kakaoMyName: '',
  kakaoPath: '',
  accounts: null,
  notifyMode: 'all', // all | priority | off
  suggestEvents: true,
  calendarName: '',
  remindersList: 'Inbox',
  openAtLogin: false,
  priority: { names: [], keys: [] },
};

let settings = { ...DEFAULTS };
let win = null;
let quitting = false;
let combined = [];

const state = {
  imessage: { items: [], status: 'idle', message: '' },
  mail: { items: [], status: 'idle', message: '', mode: null },
  kakao: { items: [], status: 'idle', message: '' },
};
// Kept between launches: web notification entries, calendar suggestions, read marks, to-do links.
let store = { webItems: [], suggestions: [], readMarks: {}, todoLinks: {} };
const seen = { imessage: null, mail: null, kakao: null };
const kakaoLive = new Map(); // key -> { count, text, time, sender }
const webUnread = {}; // accountId -> unread count shown in the site's title
const itemsByKey = new Map();
const emailCache = new Map();
const liveNotifications = new Set();
let viewing = { key: null, accountId: null };

const imessage = new IMessageSource();
const mailSource = new mail.MailSource();
const kakao = new KakaoSource({
  onMessage: (msg) => onKakaoMessage(msg),
  onStatus: (status, message) => {
    if (status === 'error' && state.kakao.status === 'ok') state.kakao.message = message;
  },
});

const newId = () => crypto.randomBytes(6).toString('hex');
const time = (v) => Date.parse(v) || 0;

// ------------------------------------------------------------------ persistence

const file = (name) => path.join(app.getPath('userData'), name);

function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file(name), 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function writeJson(name, data) {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  const tmp = file(`${name}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file(name));
}

function loadSettings() {
  settings = { ...DEFAULTS, ...readJson('settings.json', {}) };
  if (!Array.isArray(settings.accounts)) settings.accounts = accountsLib.defaultAccounts();
  settings.accounts = accountsLib.sanitize(settings.accounts) || [];
  if (!settings.priority || typeof settings.priority !== 'object') settings.priority = { names: [], keys: [] };
  settings.priority.names = Array.isArray(settings.priority.names) ? settings.priority.names : [];
  settings.priority.keys = Array.isArray(settings.priority.keys) ? settings.priority.keys : [];
  kakao.myName = settings.kakaoMyName || '';
  kakao.findBinary(settings.kakaoPath || '');
}

function saveSettings() {
  writeJson('settings.json', settings);
}

function loadStore() {
  const s = readJson('state.json', {});
  store = {
    webItems: Array.isArray(s.webItems) ? s.webItems.slice(0, 300) : [],
    suggestions: Array.isArray(s.suggestions) ? s.suggestions.slice(0, 100) : [],
    readMarks: s.readMarks && typeof s.readMarks === 'object' ? s.readMarks : {},
    todoLinks: s.todoLinks && typeof s.todoLinks === 'object' ? s.todoLinks : {},
  };
}

let storeTimer = null;
function saveStore() {
  clearTimeout(storeTimer);
  storeTimer = setTimeout(() => {
    try {
      writeJson('state.json', store);
    } catch (err) {
      console.error(err);
    }
  }, 500);
}

function applyLoginItem() {
  try {
    app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin });
  } catch (_) {
    /* not fatal */
  }
}

const accounts = () => settings.accounts || [];

// ------------------------------------------------------------------ polling

function trackNew(source, items) {
  const { fresh, map } = util.findNew(seen[source], items);
  seen[source] = map;
  return fresh;
}

async function pollIMessage() {
  if (!settings.imessageEnabled) {
    state.imessage = { items: [], status: 'off', message: '' };
    seen.imessage = null;
    return;
  }
  try {
    const items = await imessage.listChats(120);
    state.imessage = { items, status: 'ok', message: '' };
    applyReadMarks(items);
    trackNew('imessage', items).forEach((it) => maybeNotify(withPriority(it)));
    const fresh = await imessage.newMessages();
    for (const m of fresh) {
      const chat = items.find((i) => i.key === m.key);
      scanForEvent({ key: m.key, who: chat ? chat.title : m.sender, sourceLabel: 'iMessage', text: m.text, time: m.time });
    }
  } catch (err) {
    state.imessage = {
      items: state.imessage.items,
      status: err.code === 'NO_ACCESS' ? 'setup' : 'error',
      message: err.message,
    };
  }
}

async function pollMail() {
  if (!settings.mailEnabled) {
    state.mail = { items: [], status: 'off', message: '', mode: null };
    seen.mail = null;
    return;
  }
  try {
    const { items, mode, note } = await mailSource.list();
    state.mail = { items, status: 'ok', message: note || '', mode };
    for (const it of trackNew('mail', items)) {
      maybeNotify(withPriority(it));
      scanForEvent({ key: it.key, who: it.title, sourceLabel: it.networkLabel, text: `${it.subject}. ${it.preview}`, time: it.time, subject: it.subject });
    }
  } catch (err) {
    state.mail = {
      items: state.mail.items,
      status: err.code === 'NO_ACCESS' ? 'setup' : 'error',
      message: err.message,
      mode: null,
    };
  }
}

async function pollKakao() {
  if (!settings.kakaoEnabled) {
    state.kakao = { items: [], status: 'off', message: '' };
    seen.kakao = null;
    kakao.stopFollow();
    return;
  }
  if (!kakao.findBinary(settings.kakaoPath || '')) {
    state.kakao = { items: [], status: 'setup', message: 'Install kakaocli to connect KakaoTalk (see Settings).' };
    kakao.stopFollow();
    return;
  }
  try {
    const items = await kakao.listChats(80);
    applyReadMarks(items);
    state.kakao = { items, status: 'ok', message: '' };
    trackNew('kakao', items); // notifications come from the live stream instead
    kakao.startFollow();
  } catch (err) {
    state.kakao = {
      items: state.kakao.items,
      status: err.code === 'NO_ACCESS' || err.code === 'NOT_INSTALLED' ? 'setup' : 'error',
      message: err.message,
    };
  }
}

function onKakaoMessage(msg) {
  if (!settings.kakaoEnabled) return;
  const chat = state.kakao.items.find((i) => i.key === msg.key);
  const who = chat ? chat.title : msg.sender || 'KakaoTalk';
  if (!msg.mine) {
    const live = kakaoLive.get(msg.key) || { count: 0 };
    const looking = viewing.key === msg.key && win && win.isFocused();
    kakaoLive.set(msg.key, {
      count: looking ? 0 : live.count + 1,
      text: msg.text,
      time: msg.time || new Date().toISOString(),
      sender: msg.sender,
    });
  }
  scanForEvent({ key: msg.key, who, sourceLabel: 'KakaoTalk', text: msg.text, time: msg.time });
  publish();
  if (!msg.mine) {
    const it = itemsByKey.get(msg.key) || { key: msg.key, title: who, networkLabel: 'KakaoTalk', preview: msg.text, isGroup: false };
    maybeNotify(it);
  }
  if (!chat) setTimeout(() => kakaoTick(), 1500);
}

function makeLoop(fn, delay) {
  let timer = null;
  let running = null;
  async function tick() {
    if (running) return running;
    clearTimeout(timer);
    running = (async () => {
      try {
        await fn();
      } catch (err) {
        console.error(err);
      }
      publish();
    })();
    try {
      await running;
    } finally {
      running = null;
      timer = setTimeout(tick, delay());
    }
  }
  return tick;
}

const imessageTick = makeLoop(pollIMessage, () => EVERY.imessage);
const mailTick = makeLoop(pollMail, () => (mailSource.mode === 'basic' ? EVERY.mailBasic : EVERY.mailFast));
const kakaoTick = makeLoop(pollKakao, () => EVERY.kakao);

function refreshAll() {
  return Promise.all([imessageTick(), mailTick(), kakaoTick()]);
}

// ------------------------------------------------------------------ list building

function applyReadMarks(items) {
  for (const it of items) {
    const mark = store.readMarks[it.key];
    if (mark && time(it.time) <= time(mark)) it.unread = 0;
  }
}

function withPriority(it) {
  const names = new Set(settings.priority.names);
  const keys = new Set(settings.priority.keys);
  it.priority = keys.has(it.key) || names.has(util.personKey(it.title));
  return it;
}

function kakaoItems() {
  const items = state.kakao.items.map((it) => {
    const live = kakaoLive.get(it.key);
    if (!live) return it;
    const copy = { ...it, unread: Math.max(it.unread, live.count) };
    if (time(live.time) >= time(it.time)) {
      copy.preview = live.text;
      copy.time = live.time;
      copy.previewSender = it.isGroup ? live.sender : '';
      copy.incoming = true;
    }
    return copy;
  });
  return items;
}

function webItems() {
  const enabled = new Map(accounts().filter((a) => a.enabled).map((a) => [a.id, accountsLib.decorate(a)]));
  return store.webItems
    .filter((it) => enabled.has(it.accountId))
    .map((it) => {
      const d = enabled.get(it.accountId);
      return { ...it, networkLabel: d.display, color: d.color };
    });
}

function badgeCount() {
  let total = util.unreadCount(combined.filter((it) => it.source !== 'web'));
  for (const a of accounts().filter((x) => x.enabled)) {
    const fromItems = combined.filter((it) => it.accountId === a.id).reduce((s, it) => s + (it.unread || 0), 0);
    total += Math.max(fromItems, Number(webUnread[a.id]) || 0);
  }
  return total;
}

function snapshot() {
  return {
    items: combined,
    status: {
      imessage: { status: state.imessage.status, message: state.imessage.message },
      mail: { status: state.mail.status, message: state.mail.message, mode: state.mail.mode },
      kakao: { status: state.kakao.status, message: state.kakao.message },
    },
    accounts: accounts().filter((a) => a.enabled).map(accountsLib.decorate),
    webUnread,
    suggestions: store.suggestions.filter((s) => s.status === 'pending').slice(0, 50),
    notifyMode: settings.notifyMode,
  };
}

let publishTimer = null;
function publish() {
  clearTimeout(publishTimer);
  combined = util.mergeItems([state.imessage.items, state.mail.items, kakaoItems(), webItems()]).map(withPriority);
  itemsByKey.clear();
  for (const it of combined) itemsByKey.set(it.key, it);
  const count = badgeCount();
  if (app.dock) app.dock.setBadge(count ? String(count > 999 ? '999+' : count) : '');
  if (win && !win.isDestroyed()) win.webContents.send('inbox:update', snapshot());
}
function publishSoon() {
  clearTimeout(publishTimer);
  publishTimer = setTimeout(publish, 50);
}

// ------------------------------------------------------------------ notifications

function maybeNotify(it) {
  if (!it || !Notification.isSupported()) return;
  const mode = settings.notifyMode;
  if (mode === 'off') return;
  if (mode === 'priority' && !it.priority) return;
  if (!it.priority && (it.muted || it.lowPriority)) return;
  if (win && win.isFocused() && (viewing.key === it.key || (it.accountId && viewing.accountId === it.accountId))) return;
  const parts = [];
  if (it.subject) parts.push(it.subject);
  if (it.preview) parts.push((it.isGroup && it.previewSender ? `${it.previewSender}: ` : '') + it.preview);
  const n = new Notification({
    title: `${it.priority ? '★ ' : ''}${it.title}`,
    subtitle: it.networkLabel,
    body: parts.join(' — '),
  });
  liveNotifications.add(n);
  const forget = () => liveNotifications.delete(n);
  n.on('click', () => {
    forget();
    showWindow();
    if (win) win.webContents.send('inbox:open', it.key);
  });
  n.on('close', forget);
  n.show();
  if (liveNotifications.size > 30) liveNotifications.delete(liveNotifications.values().next().value);
}

// ------------------------------------------------------------------ calendar suggestions

const SOCIAL = new Set(['Dinner', 'Lunch', 'Breakfast', 'Coffee', 'Call', 'Movie', 'Get-together', 'Show']);

function buildTitle(label, who, subject) {
  if (subject) return subject;
  const name = who || 'someone';
  if (!label) return `Plan with ${name}`;
  if (label === 'Meet') return `Meet ${name}`;
  if (SOCIAL.has(label)) return `${label} with ${name}`;
  return `${label} · ${name}`;
}

function scanForEvent({ key, who, sourceLabel, text, time: when, subject }) {
  if (!settings.suggestEvents || !text) return;
  const found = dates.detectEvent(text, when);
  if (!found) return;
  if (store.suggestions.some((s) => s.key === key && s.start === found.start)) return;
  store.suggestions.unshift({
    id: newId(),
    key,
    who: who || '',
    sourceLabel: sourceLabel || '',
    text: String(text).slice(0, 400),
    snippet: found.snippet,
    title: buildTitle(found.label, who, subject),
    start: found.start,
    end: found.end,
    allDay: found.allDay,
    createdAt: new Date().toISOString(),
    status: 'pending',
  });
  store.suggestions = store.suggestions.slice(0, 100);
  saveStore();
  publishSoon();
}

function nextHour() {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return d;
}

function planDraft({ text, time: when, who, subject, key, sourceLabel }) {
  const body = String(text || '').trim();
  const found = dates.detectEvent(body, when || undefined);
  const due = dates.detectDue(body, when || undefined);
  const source = [who, sourceLabel].filter(Boolean).join(' · ');
  const notes = `${body.slice(0, 600)}${source ? `\n\n— ${source}, via Inbox` : ''}`;
  const start = found ? new Date(found.start) : nextHour();
  const end = found ? new Date(found.end) : new Date(start.getTime() + 3600e3);
  const firstLine = (subject || body.split('\n')[0] || '').slice(0, 80);
  return {
    key: key || '',
    event: {
      title: found ? buildTitle(found.label, who, subject) : subject || (who ? `Plan with ${who}` : 'New event'),
      start: start.toISOString(),
      end: end.toISOString(),
      allDay: found ? found.allDay : false,
      notes,
      detected: !!found,
    },
    todo: {
      title: firstLine || 'New to-do',
      due: due ? due.due : null,
      allDay: due ? due.allDay : true,
      notes,
    },
  };
}

// ------------------------------------------------------------------ threads

function markRead(it) {
  if (!it) return;
  if (it.source === 'imessage' || it.source === 'kakao') {
    store.readMarks[it.key] = it.time || new Date().toISOString();
    kakaoLive.delete(it.key);
    for (const src of [state.imessage.items, state.kakao.items]) {
      const found = src.find((x) => x.key === it.key);
      if (found) found.unread = 0;
    }
  } else if (it.source === 'web') {
    const w = store.webItems.find((x) => x.key === it.key);
    if (w) w.unread = 0;
  } else if (it.source === 'mail') {
    const m = state.mail.items.find((x) => x.key === it.key);
    if (m) m.unread = 0;
  }
  saveStore();
  publish();
}

async function loadThread(key) {
  const it = itemsByKey.get(key);
  if (!it) throw new Error('That conversation isn’t in the list any more.');
  if (it.source === 'imessage') {
    const messages = await imessage.listMessages(it);
    if (it.unread) markRead(it);
    return { kind: 'chat', key, messages };
  }
  if (it.source === 'kakao') {
    const messages = await kakao.listMessages(it);
    if (it.unread) markRead(it);
    return { kind: 'chat', key, messages };
  }
  if (it.source === 'web') {
    if (it.unread) markRead(it);
    return { kind: 'web', key, accountId: it.accountId, notifId: it.notifId || 0 };
  }
  const wasUnread = it.unread > 0;
  const data = await mail.openMessage(it, { markRead: wasUnread });
  emailCache.set(key, data);
  if (wasUnread) markRead(it);
  return { kind: 'email', key, ...data };
}

async function sendReply(key, text) {
  const body = String(text || '').trim();
  if (!body) return { ok: false };
  const it = itemsByKey.get(key);
  if (!it) throw new Error('That conversation isn’t in the list any more.');
  if (it.source === 'imessage') {
    await imessage.send(it, body);
    setTimeout(() => imessageTick(), 700);
    return { ok: true };
  }
  if (it.source === 'kakao') {
    if (!settings.kakaoSend) throw new Error('Sending KakaoTalk messages from Inbox is turned off in Settings.');
    await kakao.send(it, body);
    setTimeout(() => kakaoTick(), 1500);
    return { ok: true };
  }
  if (it.source === 'mail') {
    const data = emailCache.get(key) || (await mail.openMessage(it));
    await mail.reply(it, data, body, { send: true });
    return { ok: true };
  }
  throw new Error('Reply to this one in its own tab.');
}

async function openInMail(key) {
  const it = itemsByKey.get(key);
  if (!it || it.source !== 'mail') return;
  const data = emailCache.get(key) || (await mail.openMessage(it).catch(() => null));
  const url = data && util.messageUrl(data.messageId);
  if (url) await shell.openExternal(url);
  else await shell.openPath('/System/Applications/Mail.app');
}

// ------------------------------------------------------------------ web accounts

function onWebNotify(accountId, payload) {
  const acct = accounts().find((a) => a.id === accountId && a.enabled);
  if (!acct || !payload) return;
  const d = accountsLib.decorate(acct);
  const title = String(payload.title || '').trim() || d.label;
  const body = String(payload.body || '').trim();
  const key = `web:${acct.id}:${util.personKey(title).slice(0, 60) || 'general'}`;
  const now = new Date().toISOString();
  let it = store.webItems.find((x) => x.key === key);
  if (it && it.preview === body && Date.now() - time(it.time) < 10000) return; // same alert twice
  if (!it) {
    it = {
      key,
      source: 'web',
      accountId: acct.id,
      network: d.service,
      networkLabel: d.display,
      color: d.color,
      title,
      preview: body,
      previewSender: '',
      time: now,
      unread: 0,
      incoming: true,
      muted: false,
      lowPriority: false,
      isGroup: false,
      canReply: false,
      notifId: 0,
    };
  }
  Object.assign(it, { title, preview: body, time: now, notifId: Number(payload.id) || 0 });
  const looking = win && win.isFocused() && (viewing.key === key || viewing.accountId === acct.id);
  if (!looking) it.unread = (it.unread || 0) + 1;
  store.webItems = [it, ...store.webItems.filter((x) => x.key !== key)].slice(0, 300);
  saveStore();
  publish();
  maybeNotify(itemsByKey.get(key));
  scanForEvent({ key, who: title, sourceLabel: d.display, text: body, time: now });
}

function forgetAccountData(id) {
  try {
    session.fromPartition(`persist:acct-${id}`).clearStorageData();
  } catch (_) {
    /* nothing stored */
  }
  store.webItems = store.webItems.filter((x) => x.accountId !== id);
  delete webUnread[id];
}

// ------------------------------------------------------------------ window

function openSafe(url) {
  try {
    const u = new URL(url);
    if (['http:', 'https:', 'mailto:'].includes(u.protocol)) shell.openExternal(u.toString());
  } catch (_) {
    /* ignore bad links */
  }
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  win.show();
  win.focus();
}

function sendCommand(cmd) {
  showWindow();
  win.webContents.send('ui:command', cmd);
}

const AUTH_HOSTS = [
  'accounts.google.com', 'facebook.com', 'instagram.com', 'login.microsoftonline.com', 'login.live.com',
  'microsoft.com', 'appleid.apple.com', 'discord.com', 'slack.com', 'x.com', 'twitter.com', 'linkedin.com',
  'telegram.org', 'snapchat.com', 'whatsapp.com', 'interpals.net',
];
const ALLOWED_PERMISSIONS = new Set(['notifications', 'media', 'clipboard-sanitized-write', 'fullscreen', 'pointerLock']);

function editMenu(params, wc) {
  const items = [];
  if (params.linkURL && /^https?:/i.test(params.linkURL)) {
    items.push({ label: 'Open Link in Browser', click: () => openSafe(params.linkURL) });
    items.push({ label: 'Copy Link', click: () => clipboard.writeText(params.linkURL) });
    items.push({ type: 'separator' });
  }
  if (params.isEditable) items.push({ role: 'cut' });
  items.push({ role: 'copy', enabled: !!params.selectionText || params.isEditable });
  if (params.isEditable) items.push({ role: 'paste' });
  items.push({ type: 'separator' }, { role: 'selectAll' });
  if (wc.getType() === 'webview') items.push({ type: 'separator' }, { label: 'Reload Page', click: () => wc.reload() });
  return Menu.buildFromTemplate(items);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 860,
    minHeight: 520,
    title: 'Inbox',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#151516' : '#EFEEEB',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      webviewTag: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    openSafe(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) {
      event.preventDefault();
      openSafe(url);
    }
  });
  // Every website tab gets our small preload and nothing else.
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    const partitionOk = /^persist:acct-[a-f0-9]{6,20}$/.test(params.partition || '');
    if (!partitionOk || !accountsLib.isSafeUrl(params.src)) {
      event.preventDefault();
      return;
    }
    delete webPreferences.preloadURL;
    webPreferences.preload = path.join(__dirname, 'service-preload.js');
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.backgroundThrottling = false;
  });
  win.webContents.on('context-menu', (_e, params) => {
    if (params.isEditable || params.selectionText || params.linkURL) editMenu(params, win.webContents).popup({ window: win });
  });
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('focus', () => win.webContents.send('ui:focus'));
}

function setupWebContents() {
  app.on('web-contents-created', (_e, wc) => {
    if (wc.getType() !== 'webview') return;
    wc.setWindowOpenHandler(({ url }) => {
      try {
        const host = new URL(url).hostname;
        if (AUTH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
          return {
            action: 'allow',
            overrideBrowserWindowOptions: { width: 520, height: 720, autoHideMenuBar: true, webPreferences: { session: wc.session } },
          };
        }
      } catch (_) {
        /* fall through */
      }
      openSafe(url);
      return { action: 'deny' };
    });
    wc.session.setPermissionRequestHandler((_wc, permission, done) => done(ALLOWED_PERMISSIONS.has(permission)));
    wc.session.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
    wc.on('context-menu', (_ev, params) => editMenu(params, wc).popup());
  });
}

function buildMenu() {
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'Cmd+,', click: () => sendCommand('settings') },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Refresh', accelerator: 'Cmd+R', click: () => refreshAll() },
        { label: 'Reload Website Tab', accelerator: 'Cmd+Shift+R', click: () => sendCommand('reloadTab') },
        { label: 'Jump to…', accelerator: 'Cmd+K', click: () => sendCommand('palette') },
        { label: 'Search', accelerator: 'Cmd+F', click: () => sendCommand('search') },
        { type: 'separator' },
        { label: 'To-dos', accelerator: 'Cmd+T', click: () => sendCommand('todos') },
        { label: 'Calendar Suggestions', accelerator: 'Cmd+Shift+E', click: () => sendCommand('suggestions') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------------ IPC

function publicSettings() {
  return {
    imessageEnabled: settings.imessageEnabled,
    mailEnabled: settings.mailEnabled,
    kakaoEnabled: settings.kakaoEnabled,
    kakaoSend: settings.kakaoSend,
    kakaoMyName: settings.kakaoMyName,
    kakaoInstalled: !!kakao.findBinary(settings.kakaoPath || ''),
    kakaoPath: kakao.bin || '',
    accounts: accounts(),
    catalog: accountsLib.CATALOG,
    notifyMode: settings.notifyMode,
    suggestEvents: settings.suggestEvents,
    calendarName: settings.calendarName,
    remindersList: settings.remindersList,
    openAtLogin: settings.openAtLogin,
  };
}

function registerIpc() {
  ipcMain.handle('inbox:get', () => snapshot());
  ipcMain.handle('inbox:refresh', async () => {
    await refreshAll();
    return snapshot();
  });
  ipcMain.handle('thread:load', (_e, key) => loadThread(String(key)));
  ipcMain.handle('thread:send', (_e, key, text) => sendReply(String(key), String(text || '')));
  ipcMain.handle('item:markRead', (_e, key) => markRead(itemsByKey.get(String(key))));
  ipcMain.handle('mail:openInMail', (_e, key) => openInMail(String(key)));
  ipcMain.handle('ui:viewing', (_e, v) => {
    viewing = { key: v && v.key ? String(v.key) : null, accountId: v && v.accountId ? String(v.accountId) : null };
  });

  ipcMain.handle('web:notify', (_e, accountId, payload) => onWebNotify(String(accountId), payload));
  ipcMain.handle('web:unread', (_e, accountId, count) => {
    const n = Math.max(0, Math.min(9999, Number(count) || 0));
    if (webUnread[accountId] !== n) {
      webUnread[accountId] = n;
      publishSoon();
    }
  });
  ipcMain.handle('web:opened', (_e, accountId) => {
    let changed = false;
    for (const w of store.webItems) {
      if (w.accountId === accountId && w.unread) {
        w.unread = 0;
        changed = true;
      }
    }
    if (changed) {
      saveStore();
      publish();
    }
  });

  ipcMain.handle('priority:toggle', (_e, key) => {
    const it = itemsByKey.get(String(key));
    if (!it) return { priority: false };
    const name = util.personKey(it.title);
    const on = !it.priority;
    const names = new Set(settings.priority.names);
    const keys = new Set(settings.priority.keys);
    if (on) {
      if (name) names.add(name);
      keys.add(it.key);
    } else {
      names.delete(name);
      keys.delete(it.key);
    }
    settings.priority = { names: [...names].slice(-300), keys: [...keys].slice(-300) };
    saveSettings();
    publish();
    return { priority: on };
  });

  ipcMain.handle('plan:draft', (_e, p) => planDraft(p && typeof p === 'object' ? p : {}));
  ipcMain.handle('calendar:list', () => apple.calendar.list());
  ipcMain.handle('calendar:add', async (_e, ev) => {
    const e = ev && typeof ev === 'object' ? ev : {};
    const start = new Date(e.start);
    const end = new Date(e.end);
    if (!String(e.title || '').trim() || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw new Error('The event needs a title, a start and an end.');
    }
    const res = await apple.calendar.add({
      title: String(e.title).trim().slice(0, 200),
      start: start.toISOString(),
      end: (end > start ? end : new Date(start.getTime() + 3600e3)).toISOString(),
      allDay: !!e.allDay,
      notes: String(e.notes || '').slice(0, 4000),
      calendar: String(e.calendar || settings.calendarName || ''),
    });
    if (e.suggestionId) {
      const s = store.suggestions.find((x) => x.id === e.suggestionId);
      if (s) s.status = 'added';
      saveStore();
      publish();
    }
    return res;
  });
  ipcMain.handle('suggestion:dismiss', (_e, id) => {
    const s = store.suggestions.find((x) => x.id === id);
    if (s) {
      s.status = 'dismissed';
      saveStore();
      publish();
    }
  });

  ipcMain.handle('todos:list', async () => {
    const list = (await apple.reminders.list(settings.remindersList || 'Inbox')) || [];
    return list.map((t) => ({ ...t, link: store.todoLinks[t.id] || null }));
  });
  ipcMain.handle('todos:add', async (_e, t) => {
    const todo = t && typeof t === 'object' ? t : {};
    const title = String(todo.title || '').trim().slice(0, 200);
    if (!title) throw new Error('A to-do needs a title.');
    const due = todo.due && !Number.isNaN(new Date(todo.due).getTime()) ? new Date(todo.due).toISOString() : null;
    const res = await apple.reminders.add(settings.remindersList || 'Inbox', {
      title,
      notes: String(todo.notes || '').slice(0, 4000),
      due,
      allDay: !!todo.allDay,
    });
    if (res && res.id && todo.key) {
      const it = itemsByKey.get(String(todo.key));
      store.todoLinks[res.id] = { key: String(todo.key), who: it ? it.title : '', label: it ? it.networkLabel : '' };
      saveStore();
    }
    return res;
  });
  ipcMain.handle('todos:complete', async (_e, id, completed) => {
    await apple.reminders.complete(settings.remindersList || 'Inbox', String(id), completed !== false);
    if (completed !== false) {
      delete store.todoLinks[id];
      saveStore();
    }
    return { ok: true };
  });

  ipcMain.handle('settings:get', () => publicSettings());
  ipcMain.handle('settings:save', async (_e, patch) => {
    const p = patch && typeof patch === 'object' ? patch : {};
    for (const k of ['imessageEnabled', 'mailEnabled', 'kakaoEnabled', 'kakaoSend', 'suggestEvents', 'openAtLogin']) {
      if (k in p) settings[k] = !!p[k];
    }
    if (['all', 'priority', 'off'].includes(p.notifyMode)) settings.notifyMode = p.notifyMode;
    if (typeof p.kakaoMyName === 'string') settings.kakaoMyName = p.kakaoMyName.trim().slice(0, 60);
    if (typeof p.calendarName === 'string') settings.calendarName = p.calendarName.slice(0, 120);
    if (typeof p.remindersList === 'string') settings.remindersList = p.remindersList.trim().slice(0, 60) || 'Inbox';
    if ('accounts' in p) {
      const next = accountsLib.sanitize(p.accounts);
      if (next) {
        const keep = new Set(next.map((a) => a.id));
        for (const a of accounts()) if (!keep.has(a.id)) forgetAccountData(a.id);
        settings.accounts = next;
        saveStore();
      }
    }
    kakao.myName = settings.kakaoMyName;
    if (!settings.kakaoEnabled) kakao.stopFollow();
    saveSettings();
    applyLoginItem();
    publish();
    refreshAll();
    return publicSettings();
  });

  ipcMain.handle('system:openSettings', (_e, pane) => {
    const panes = {
      fda: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
      automation: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
      accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
      notifications: 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
    };
    if (panes[pane]) shell.openExternal(panes[pane]);
  });
  ipcMain.handle('link:open', (_e, url) => openSafe(String(url)));
  ipcMain.handle('clipboard:write', (_e, text) => clipboard.writeText(String(text || '').slice(0, 10000)));
  ipcMain.handle('kakao:openApp', () => shell.openPath('/Applications/KakaoTalk.app'));
}

// ------------------------------------------------------------------ start

function cleanUserAgent() {
  // Sites such as WhatsApp Web refuse browsers they don't recognise, so present as plain Chrome.
  const ua = app.userAgentFallback || '';
  app.userAgentFallback = ua
    .replace(/\s?Electron\/\S+/i, '')
    .replace(new RegExp(`\\s?${app.getName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\/\\S+`, 'i'), '')
    .replace(/\s?unified-inbox\/\S+/i, '');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.on('activate', () => showWindow());
  app.on('before-quit', () => {
    quitting = true;
    kakao.stopFollow();
    try {
      writeJson('state.json', store);
    } catch (_) {
      /* best effort */
    }
  });
  app.on('window-all-closed', () => {
    /* stay running in the Dock so notifications keep coming */
  });
  app.whenReady().then(() => {
    app.setName('Inbox');
    cleanUserAgent();
    loadSettings();
    loadStore();
    applyLoginItem();
    buildMenu();
    setupWebContents();
    registerIpc();
    createWindow();
    refreshAll();
  });
}

module.exports = { buildTitle, planDraft };
