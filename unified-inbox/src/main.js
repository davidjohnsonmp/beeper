'use strict';

const { app, BrowserWindow, ipcMain, Notification, shell, safeStorage, Menu, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const { BeeperClient } = require('./beeper');
const mail = require('./mail');
const util = require('./util');

const BEEPER_EVERY_MS = 10 * 1000;
const MAIL_FAST_EVERY_MS = 30 * 1000;
const MAIL_BASIC_EVERY_MS = 90 * 1000;

const DEFAULTS = {
  beeperEnabled: true,
  beeperUrl: 'http://localhost:23373',
  beeperToken: '', // base64 of the Keychain-encrypted token
  beeperTokenPlain: false,
  mailEnabled: true,
  showGroups: true,
  notifications: true,
  openAtLogin: false,
};

let settings = { ...DEFAULTS };
let tokenCache = null;
let win = null;
let quitting = false;
let combined = [];

const state = {
  beeper: { items: [], status: 'idle', message: '' },
  mail: { items: [], status: 'idle', message: '', mode: null },
};
const seen = { beeper: null, mail: null };
const itemsByKey = new Map();
const emailCache = new Map();

const beeper = new BeeperClient(() => ({ url: settings.beeperUrl, token: readToken() }));
const mailSource = new mail.MailSource();

// ------------------------------------------------------------------ settings

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch (_) {
    settings = { ...DEFAULTS };
  }
}

function saveSettings() {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2), { mode: 0o600 });
}

function readToken() {
  if (tokenCache !== null) return tokenCache;
  if (!settings.beeperToken) return (tokenCache = '');
  try {
    const buf = Buffer.from(settings.beeperToken, 'base64');
    tokenCache = settings.beeperTokenPlain ? buf.toString('utf8') : safeStorage.decryptString(buf);
  } catch (_) {
    tokenCache = '';
  }
  return tokenCache;
}

function writeToken(token) {
  const t = String(token || '').trim();
  tokenCache = t;
  if (!t) {
    settings.beeperToken = '';
    settings.beeperTokenPlain = false;
  } else if (safeStorage.isEncryptionAvailable()) {
    settings.beeperToken = safeStorage.encryptString(t).toString('base64');
    settings.beeperTokenPlain = false;
  } else {
    settings.beeperToken = Buffer.from(t, 'utf8').toString('base64');
    settings.beeperTokenPlain = true;
  }
}

function publicSettings() {
  return {
    beeperEnabled: settings.beeperEnabled,
    beeperUrl: settings.beeperUrl,
    hasToken: !!readToken(),
    mailEnabled: settings.mailEnabled,
    showGroups: settings.showGroups,
    notifications: settings.notifications,
    openAtLogin: settings.openAtLogin,
  };
}

function applyLoginItem() {
  try {
    app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin });
  } catch (_) {
    /* not fatal */
  }
}

// ------------------------------------------------------------------ polling

async function pollBeeper() {
  if (!settings.beeperEnabled) {
    state.beeper = { items: [], status: 'off', message: '' };
    seen.beeper = null;
    return;
  }
  try {
    const items = await beeper.listChats(150);
    state.beeper = { items, status: 'ok', message: '' };
    trackNew('beeper', items);
  } catch (err) {
    const status = err.code === 'NO_TOKEN' ? 'setup' : 'error';
    state.beeper = { items: status === 'setup' ? [] : state.beeper.items, status, message: err.message };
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
    trackNew('mail', items);
  } catch (err) {
    state.mail = {
      items: state.mail.items,
      status: err.code === 'NO_ACCESS' ? 'setup' : 'error',
      message: err.message,
      mode: null,
    };
  }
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

const beeperTick = makeLoop(pollBeeper, () => BEEPER_EVERY_MS);
const mailTick = makeLoop(pollMail, () => (mailSource.mode === 'basic' ? MAIL_BASIC_EVERY_MS : MAIL_FAST_EVERY_MS));

function refreshAll() {
  return Promise.all([beeperTick(), mailTick()]);
}

// ------------------------------------------------------------------ publishing

function snapshot() {
  return {
    items: combined,
    status: {
      beeper: { status: state.beeper.status, message: state.beeper.message },
      mail: { status: state.mail.status, message: state.mail.message, mode: state.mail.mode },
    },
  };
}

function publish() {
  combined = util.mergeItems([state.beeper.items, state.mail.items], { showGroups: settings.showGroups });
  itemsByKey.clear();
  for (const it of combined) itemsByKey.set(it.key, it);
  const count = util.unreadCount(combined);
  if (app.dock) app.dock.setBadge(count ? String(count > 999 ? '999+' : count) : '');
  if (win && !win.isDestroyed()) win.webContents.send('inbox:update', snapshot());
}

function trackNew(source, items) {
  const { fresh, map } = util.findNew(seen[source], items);
  seen[source] = map;
  if (!settings.notifications || !Notification.isSupported()) return;
  const wanted = fresh.filter((it) => settings.showGroups || !it.isGroup);
  wanted.slice(0, 3).forEach(notify);
  if (wanted.length > 3) {
    new Notification({ title: 'Inbox', body: `${wanted.length - 3} more new messages` }).show();
  }
}

function notify(it) {
  const parts = [];
  if (it.subject) parts.push(it.subject);
  if (it.preview) parts.push((it.isGroup && it.previewSender ? `${it.previewSender}: ` : '') + it.preview);
  const n = new Notification({ title: it.title, subtitle: it.networkLabel, body: parts.join(' — ') });
  n.on('click', () => {
    showWindow();
    if (win) win.webContents.send('inbox:open', it.key);
  });
  n.show();
}

// ------------------------------------------------------------------ threads

function markLocallyRead(it) {
  it.unread = 0;
  publish();
}

async function loadThread(key) {
  const it = itemsByKey.get(key);
  if (!it) throw new Error('That conversation isn’t in the list any more.');
  if (it.source === 'beeper') {
    const messages = await beeper.listMessages(it.id);
    if (it.unread > 0) {
      markLocallyRead(it);
      beeper.markRead(it.id).catch(() => {});
    }
    return { kind: 'chat', key, messages };
  }
  const wasUnread = it.unread > 0;
  const data = await mail.openMessage(it, { markRead: wasUnread });
  emailCache.set(key, data);
  if (wasUnread) markLocallyRead(it);
  return { kind: 'email', key, ...data };
}

async function sendReply(key, text) {
  const body = String(text || '').trim();
  if (!body) return { ok: false };
  const it = itemsByKey.get(key);
  if (!it) throw new Error('That conversation isn’t in the list any more.');
  if (it.source === 'beeper') {
    await beeper.send(it.id, body);
    setTimeout(() => beeperTick(), 800);
    return { ok: true };
  }
  const data = emailCache.get(key) || (await mail.openMessage(it));
  await mail.reply(it, data, body, { send: true });
  return { ok: true };
}

async function openInMail(key) {
  const it = itemsByKey.get(key);
  if (!it || it.source !== 'mail') return;
  const data = emailCache.get(key) || (await mail.openMessage(it).catch(() => null));
  const url = data && util.messageUrl(data.messageId);
  if (url) await shell.openExternal(url);
  else await shell.openPath('/System/Applications/Mail.app');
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

function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 740,
    minWidth: 780,
    minHeight: 480,
    title: 'Inbox',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#161617' : '#EFEEEB',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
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
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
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
        { label: 'Jump to Conversation…', accelerator: 'Cmd+K', click: () => sendCommand('palette') },
        { label: 'Search', accelerator: 'Cmd+F', click: () => sendCommand('search') },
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

function registerIpc() {
  ipcMain.handle('inbox:get', () => snapshot());
  ipcMain.handle('inbox:refresh', async () => {
    await refreshAll();
    return snapshot();
  });
  ipcMain.handle('thread:load', (_e, key) => loadThread(String(key)));
  ipcMain.handle('thread:send', (_e, key, text) => sendReply(String(key), String(text || '')));
  ipcMain.handle('mail:openInMail', (_e, key) => openInMail(String(key)));
  ipcMain.handle('settings:get', () => publicSettings());
  ipcMain.handle('settings:save', async (_e, patch) => {
    const p = patch && typeof patch === 'object' ? patch : {};
    for (const k of ['beeperEnabled', 'mailEnabled', 'showGroups', 'notifications', 'openAtLogin']) {
      if (k in p) settings[k] = !!p[k];
    }
    if (typeof p.beeperUrl === 'string' && /^https?:\/\//i.test(p.beeperUrl.trim())) {
      settings.beeperUrl = p.beeperUrl.trim();
    }
    if (typeof p.beeperToken === 'string') {
      writeToken(p.beeperToken);
      seen.beeper = null; // new account: don't notify about the whole backlog
    }
    saveSettings();
    applyLoginItem();
    refreshAll();
    return publicSettings();
  });
  ipcMain.handle('beeper:test', async (_e, token, url) => {
    const client = new BeeperClient(() => ({
      url: typeof url === 'string' && url.trim() ? url.trim() : settings.beeperUrl,
      token: typeof token === 'string' && token.trim() ? token.trim() : readToken(),
    }));
    try {
      await client.listChats(1);
      return { ok: true, message: 'Connected to Beeper.' };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  });
  ipcMain.handle('system:openSettings', (_e, pane) => {
    const panes = {
      fda: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
      automation: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
      notifications: 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
    };
    if (panes[pane]) shell.openExternal(panes[pane]);
  });
  ipcMain.handle('link:open', (_e, url) => openSafe(String(url)));
}

// ------------------------------------------------------------------ start

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.on('activate', () => showWindow());
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('window-all-closed', () => {
    /* stay running in the Dock so notifications keep coming */
  });
  app.whenReady().then(() => {
    app.setName('Inbox');
    loadSettings();
    applyLoginItem();
    buildMenu();
    registerIpc();
    createWindow();
    refreshAll();
  });
}
