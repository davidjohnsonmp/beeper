'use strict';

// Runs inside each signed-in website tab (Instagram, WhatsApp, …).
// It replaces the page's notification feature so that "new message" notifications are
// handed to Inbox (which adds them to the combined list) instead of going straight to macOS.
// Clicking the entry in Inbox later triggers the site's own click handler, which opens
// that conversation.

const { contextBridge, ipcRenderer, webFrame } = require('electron');

let sent = 0;
let windowStart = Date.now();

function clean(v, max) {
  return String(v === undefined || v === null ? '' : v).slice(0, max);
}

contextBridge.exposeInMainWorld('__inboxBridge', {
  notify(payload) {
    // A page can't flood Inbox: at most 30 notifications a minute.
    const now = Date.now();
    if (now - windowStart > 60000) {
      windowStart = now;
      sent = 0;
    }
    if (++sent > 30) return;
    const p = payload && typeof payload === 'object' ? payload : {};
    ipcRenderer.sendToHost('svc:notify', {
      id: Number(p.id) || 0,
      title: clean(p.title, 200),
      body: clean(p.body, 1000),
      tag: clean(p.tag, 200),
    });
  },
});

function install() {
  if (window.__inboxInstalled) return;
  window.__inboxInstalled = true;
  var bridge = window.__inboxBridge;
  if (!bridge) return;
  var handlers = new Map();
  var seq = 0;

  function InboxNotification(title, options) {
    options = options || {};
    var n = Object.create(InboxNotification.prototype);
    var id = ++seq;
    n.title = String(title || '');
    n.body = String(options.body || '');
    n.tag = options.tag || '';
    n.icon = options.icon || '';
    n.data = options.data;
    n.onclick = null;
    n.onclose = null;
    n.onshow = null;
    n.onerror = null;
    n._listeners = [];
    n.close = function () {};
    n.addEventListener = function (type, fn) { if (type === 'click' && typeof fn === 'function') n._listeners.push(fn); };
    n.removeEventListener = function () {};
    n.dispatchEvent = function () { return true; };
    handlers.set(id, n);
    if (handlers.size > 300) handlers.delete(handlers.keys().next().value);
    try { bridge.notify({ id: id, title: n.title, body: n.body, tag: String(n.tag) }); } catch (e) {}
    setTimeout(function () { try { if (n.onshow) n.onshow(new Event('show')); } catch (e) {} }, 0);
    return n;
  }
  InboxNotification.permission = 'granted';
  InboxNotification.requestPermission = function (cb) {
    if (typeof cb === 'function') cb('granted');
    return Promise.resolve('granted');
  };
  Object.defineProperty(InboxNotification, 'maxActions', { value: 2 });
  try { window.Notification = InboxNotification; } catch (e) {}

  window.__inboxOpen = function (id) {
    var n = handlers.get(id);
    if (!n) return false;
    var ev = new Event('click');
    try { if (n.onclick) n.onclick.call(n, ev); } catch (e) {}
    n._listeners.forEach(function (fn) { try { fn.call(n, ev); } catch (e) {} });
    try { window.focus(); } catch (e) {}
    return true;
  };

  if (window.ServiceWorkerRegistration && ServiceWorkerRegistration.prototype.showNotification) {
    ServiceWorkerRegistration.prototype.showNotification = function (title, options) {
      InboxNotification(title, options);
      return Promise.resolve();
    };
  }
  if (navigator.permissions && navigator.permissions.query) {
    var query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = function (desc) {
      if (desc && desc.name === 'notifications') {
        return Promise.resolve({ state: 'granted', status: 'granted', onchange: null, addEventListener: function () {}, removeEventListener: function () {} });
      }
      return query(desc);
    };
  }
}

const code = `(${install.toString()})();`;
webFrame.executeJavaScript(code).catch(() => {});
window.addEventListener('DOMContentLoaded', () => {
  webFrame.executeJavaScript(code).catch(() => {});
});
