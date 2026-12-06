'use strict';

const api = window.inbox;
const $ = (id) => document.getElementById(id);

const els = {
  list: $('list'),
  search: $('search'),
  spaces: $('spaces'),
  unreadCount: $('unreadCount'),
  notices: $('notices'),
  status: $('status'),
  refreshBtn: $('refreshBtn'),
  settingsBtn: $('settingsBtn'),
  empty: $('empty'),
  thread: $('thread'),
  threadAvatar: $('threadAvatar'),
  threadTitle: $('threadTitle'),
  threadSub: $('threadSub'),
  threadActions: $('threadActions'),
  threadBody: $('threadBody'),
  composer: $('composer'),
  draft: $('draft'),
  hint: $('hint'),
  sendBtn: $('sendBtn'),
  toast: $('toast'),
  palette: $('palette'),
  paletteInput: $('paletteInput'),
  paletteList: $('paletteList'),
  sheet: $('sheet'),
  form: $('settingsForm'),
};

const state = {
  items: [],
  status: {},
  filter: 'all',
  query: '',
  selected: null,
  threadTime: null,
  sending: false,
  paletteResults: [],
  paletteIndex: 0,
};
const drafts = new Map();
let loadSeq = 0;

// ------------------------------------------------------------------ helpers

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style') for (const [p, val] of Object.entries(v)) el.style.setProperty(p, val);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function errText(err) {
  const m = String((err && err.message) || err || 'Something went wrong.');
  return m.replace(/^Error invoking remote method '[^']+':\s*(?:\w*Error:\s*)?/, '');
}

function initial(title) {
  const t = String(title || '').replace(/^[^\p{L}\p{N}]+/u, '');
  return t ? Array.from(t)[0].toUpperCase() : '?';
}

function avatar(item, size) {
  return h(
    'div',
    { class: `avatar${size ? ` ${size}` : ''}`, style: { '--c': item.color || '#8E8E93' }, title: item.networkLabel },
    initial(item.title),
    h('span', { class: 'net-dot' })
  );
}

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (sameDay(d, now)) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return 'Yesterday';
  if (now - d < 6 * 864e5) return d.toLocaleDateString([], { weekday: 'short' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatFull(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

function dayLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (sameDay(d, now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

const URL_RE = /\bhttps?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]}]/gi;
function linkified(text) {
  const s = String(text || '');
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of s.matchAll(URL_RE)) {
    if (m.index > last) frag.append(s.slice(last, m.index));
    const url = m[0];
    frag.append(
      h('a', {
        href: '#',
        title: url,
        onclick: (e) => {
          e.preventDefault();
          api.openLink(url);
        },
        text: url,
      })
    );
    last = m.index + url.length;
  }
  if (last < s.length) frag.append(s.slice(last));
  return frag;
}

let toastTimer = null;
function toast(text, isError = false) {
  els.toast.textContent = text;
  els.toast.className = `toast${isError ? ' error' : ''}`;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, isError ? 6000 : 2400);
}

const current = () => state.items.find((it) => it.key === state.selected) || null;

// ------------------------------------------------------------------ list

function matches(it, q) {
  return [it.title, it.preview, it.subject, it.networkLabel, it.address].some((v) => v && String(v).toLowerCase().includes(q));
}

function visibleItems() {
  const q = state.query.trim().toLowerCase();
  return state.items.filter((it) => {
    if (state.filter === 'unread' && !it.unread) return false;
    if (state.filter === 'chats' && it.source !== 'beeper') return false;
    if (state.filter === 'mail' && it.source !== 'mail') return false;
    return !q || matches(it, q);
  });
}

function listEmptyText() {
  if (state.query) return 'No conversations match your search.';
  if (state.filter === 'unread') return 'You’re all caught up.';
  if (state.filter === 'mail') return 'No email to show yet.';
  if (state.filter === 'chats') return 'No chats to show yet.';
  return 'Nothing here yet. Connect your accounts in Settings.';
}

function row(it) {
  const second =
    it.source === 'mail'
      ? [it.subject, it.preview].filter(Boolean).join(' — ')
      : `${it.previewSender ? `${it.previewSender}: ` : ''}${it.preview || ''}`;
  let marker = null;
  if (it.unread) {
    marker = it.unread > 1 && it.source !== 'mail' ? h('span', { class: 'badge', text: it.unread > 99 ? '99+' : String(it.unread) }) : h('span', { class: 'dot' });
  }
  const classes = ['tab'];
  if (it.key === state.selected) classes.push('selected');
  if (it.unread) classes.push('unread');
  if (it.muted || it.lowPriority) classes.push('quiet');
  return h(
    'div',
    {
      class: classes.join(' '),
      role: 'option',
      'aria-selected': String(it.key === state.selected),
      'data-key': it.key,
      style: { '--c': it.color || '#8E8E93' },
      onclick: () => select(it.key, { focus: true }),
    },
    avatar(it),
    h(
      'div',
      { class: 'tab-main' },
      h('div', { class: 'tab-top' }, h('span', { class: 'tab-title', text: it.title }), h('span', { class: 'tab-time', text: formatTime(it.time) })),
      h('div', { class: 'tab-bottom' }, h('span', { class: 'tab-net', text: it.networkLabel }), h('span', { class: 'tab-preview', text: second || ' ' }), marker)
    )
  );
}

function renderList() {
  const items = visibleItems();
  const frag = document.createDocumentFragment();
  if (!items.length) frag.append(h('div', { class: 'list-empty', text: listEmptyText() }));
  for (const it of items) frag.append(row(it));
  els.list.replaceChildren(frag);
  const unreadConvos = state.items.filter((it) => it.unread && !it.muted && !it.lowPriority).length;
  els.unreadCount.textContent = unreadConvos ? String(unreadConvos) : '';
}

function scrollSelectedIntoView() {
  const el = els.list.querySelector('.tab.selected');
  if (el) el.scrollIntoView({ block: 'nearest' });
}

// ------------------------------------------------------------------ notices + status

function notice(title, text, actions) {
  return h('div', { class: 'notice' }, h('b', { text: title }), h('p', { text }), h('div', { class: 'row' }, actions));
}

function renderNotices() {
  const s = state.status || {};
  const out = [];
  const b = s.beeper || {};
  const m = s.mail || {};
  if (b.status === 'setup') {
    out.push(
      notice('Connect your chats', 'Add your Beeper token to bring in iMessage, Instagram, WhatsApp, X and more.', [
        h('button', { class: 'btn primary', text: 'Set up', onclick: openSettings }),
      ])
    );
  } else if (b.status === 'error') {
    out.push(notice('Chats aren’t updating', b.message || 'Beeper isn’t responding.', [h('button', { class: 'btn', text: 'Settings', onclick: openSettings })]));
  }
  if (m.status === 'setup') {
    out.push(
      notice('Allow access to Mail', m.message || 'Inbox needs permission to read Apple Mail.', [
        h('button', { class: 'btn primary', text: 'Open Full Disk Access', onclick: () => api.openSystemSettings('fda') }),
        h('button', { class: 'btn', text: 'Help', onclick: openSettings }),
      ])
    );
  } else if (m.status === 'error') {
    out.push(notice('Email isn’t updating', m.message || 'Mail isn’t responding.', [h('button', { class: 'btn', text: 'Settings', onclick: openSettings })]));
  }
  els.notices.replaceChildren(...out);
}

function renderStatus() {
  const s = state.status || {};
  const part = (label, info) => {
    if (!info || info.status === 'off' || !info.status) return null;
    let cls = info.status;
    let text = label;
    if (info.status === 'ok' && info.mode === 'basic') {
      cls = 'basic';
      text = `${label} (basic)`;
    }
    if (info.status === 'idle') {
      cls = '';
      text = `${label}…`;
    }
    return h('span', { class: `s ${cls}`, title: info.message || '' }, h('i'), text);
  };
  const parts = [part('Chats', s.beeper), part('Mail', s.mail)].filter(Boolean);
  els.status.replaceChildren(...(parts.length ? parts : [h('span', { text: 'All sources off' })]));
  const tips = [s.beeper && s.beeper.message, s.mail && s.mail.message].filter(Boolean);
  els.status.title = tips.join('\n') || 'Connection status';
}

// ------------------------------------------------------------------ thread

function showThreadShell(it) {
  els.empty.hidden = true;
  els.thread.hidden = false;
  const freshAvatar = avatar(it, 'lg');
  freshAvatar.id = 'threadAvatar';
  els.threadAvatar.replaceWith(freshAvatar);
  els.threadAvatar = freshAvatar;
  els.threadTitle.textContent = it.title;
  const sub = [it.networkLabel];
  if (it.isGroup) sub.push('Group');
  if (it.source === 'mail' && it.address) sub.push(it.address);
  if (it.muted) sub.push('Muted');
  els.threadSub.textContent = sub.join(' · ');

  const actions = [];
  if (it.source === 'mail') {
    actions.push(h('button', { class: 'btn', text: 'Open in Mail', onclick: () => api.openInMail(it.key).catch((e) => toast(errText(e), true)) }));
  }
  els.threadActions.replaceChildren(...actions);

  els.composer.hidden = !it.canReply;
  els.draft.placeholder = it.source === 'mail' ? `Reply to ${it.title}` : `Message ${it.title}`;
  els.hint.textContent = it.source === 'mail' ? '⌘↵ to send through Mail' : '↵ to send · ⇧↵ for a new line';
  updateSendBtn();
}

function renderChat(it, data, keepScroll) {
  const body = els.threadBody;
  const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 60;
  const chat = h('div', { class: 'chat' });
  let lastDay = '';
  let lastSender = null;
  if (!data.messages.length) chat.append(h('div', { class: 'thread-note', text: 'No messages to show yet.' }));
  for (const m of data.messages) {
    const day = dayLabel(m.time);
    if (day && day !== lastDay) {
      chat.append(h('div', { class: 'day', text: day }));
      lastDay = day;
      lastSender = null;
    }
    const showName = it.isGroup && !m.mine && m.sender && m.sender !== lastSender;
    chat.append(
      h(
        'div',
        { class: `msg ${m.mine ? 'mine' : 'theirs'}${m.deleted ? ' deleted' : ''}` },
        showName ? h('div', { class: 'msg-sender', text: m.sender }) : null,
        h('div', { class: 'bubble', title: formatFull(m.time) }, linkified(m.text)),
        m.status && String(m.status).startsWith('FAIL') ? h('div', { class: 'msg-fail', text: 'Not delivered' }) : null
      )
    );
    lastSender = m.mine ? null : m.sender;
  }
  body.replaceChildren(chat);
  if (!keepScroll || atBottom) body.scrollTop = body.scrollHeight;
}

function renderEmail(it, data) {
  const to = (data.to || []).map((r) => r.name || r.address).filter(Boolean).join(', ');
  els.threadBody.replaceChildren(
    h(
      'article',
      { class: 'email' },
      h('h2', { class: 'email-subject', text: data.subject || it.subject || '(no subject)' }),
      h(
        'div',
        { class: 'email-meta' },
        avatar(it),
        h('div', { class: 'email-who' }, h('div', { class: 'email-from', text: data.sender || it.title }), to ? h('div', { class: 'email-to', text: `To ${to}` }) : null),
        h('div', { class: 'email-date', text: formatFull(data.date || it.time) })
      ),
      h('div', { class: 'email-body' }, linkified(data.content || '(This email has no text.)'))
    )
  );
  els.threadBody.scrollTop = 0;
}

async function select(key, { focus = false, quiet = false } = {}) {
  const it = state.items.find((x) => x.key === key);
  if (!it) return;
  const changed = state.selected !== key;
  if (changed && state.selected) drafts.set(state.selected, els.draft.value);
  state.selected = key;
  renderList();
  scrollSelectedIntoView();
  if (!quiet || changed) showThreadShell(it);
  if (changed) {
    els.draft.value = drafts.get(key) || '';
    autosize();
  }
  if (changed) els.threadBody.replaceChildren(h('div', { class: 'loading', text: 'Loading…' }));
  if (focus && it.canReply) els.draft.focus();

  const seq = ++loadSeq;
  try {
    const data = await api.loadThread(key);
    if (seq !== loadSeq || state.selected !== key) return;
    state.threadTime = it.time;
    if (data.kind === 'chat') renderChat(it, data, !changed);
    else renderEmail(it, data);
  } catch (err) {
    if (seq !== loadSeq) return;
    if (quiet && !changed) return; // keep what's on screen during background refreshes
    els.threadBody.replaceChildren(
      h('div', { class: 'thread-error' }, h('p', { text: errText(err) }), h('button', { class: 'btn', text: 'Try again', onclick: () => select(key) }))
    );
  }
}

// ------------------------------------------------------------------ composer

function autosize() {
  els.draft.style.height = 'auto';
  const needed = els.draft.scrollHeight;
  els.draft.style.height = needed ? `${Math.min(180, needed)}px` : '';
  updateSendBtn();
}

function updateSendBtn() {
  els.sendBtn.disabled = state.sending || !els.draft.value.trim() || !state.selected;
}

async function sendDraft() {
  const it = current();
  const text = els.draft.value.trim();
  if (!it || !text || state.sending) return;
  state.sending = true;
  updateSendBtn();

  let pending = null;
  if (it.source === 'beeper') {
    const chat = els.threadBody.querySelector('.chat');
    if (chat) {
      pending = h('div', { class: 'msg mine pending' }, h('div', { class: 'bubble' }, linkified(text)));
      chat.append(pending);
      els.threadBody.scrollTop = els.threadBody.scrollHeight;
    }
  }

  try {
    await api.send(it.key, text);
    els.draft.value = '';
    drafts.delete(it.key);
    autosize();
    if (it.source === 'mail') toast('Reply sent through Mail');
    else {
      setTimeout(() => {
        if (state.selected === it.key) select(it.key, { quiet: true });
      }, 1200);
    }
  } catch (err) {
    if (pending) pending.remove();
    toast(errText(err), true);
  } finally {
    state.sending = false;
    updateSendBtn();
  }
}

// ------------------------------------------------------------------ command bar

function openPalette() {
  if (!els.sheet.hidden) return;
  els.palette.hidden = false;
  els.paletteInput.value = '';
  state.paletteIndex = 0;
  renderPalette();
  els.paletteInput.focus();
}

function closePalette() {
  els.palette.hidden = true;
}

function renderPalette() {
  const q = els.paletteInput.value.trim().toLowerCase();
  const rank = (it) => {
    const t = String(it.title || '').toLowerCase();
    if (t.startsWith(q)) return 0;
    if (t.split(/\s+/).some((w) => w.startsWith(q))) return 1;
    if (t.includes(q)) return 2;
    return 3;
  };
  const results = q
    ? state.items
        .filter((it) => matches(it, q))
        .map((it, i) => ({ it, i, r: rank(it) }))
        .sort((a, b) => a.r - b.r || a.i - b.i)
        .map((x) => x.it)
        .slice(0, 9)
    : state.items.slice(0, 9);
  state.paletteResults = results;
  state.paletteIndex = Math.max(0, Math.min(state.paletteIndex, results.length - 1));
  if (!results.length) {
    els.paletteList.replaceChildren(h('div', { class: 'pal-empty', text: 'No matches' }));
    return;
  }
  els.paletteList.replaceChildren(
    ...results.map((it, i) =>
      h(
        'div',
        {
          class: `pal-item${i === state.paletteIndex ? ' active' : ''}`,
          onmousemove: () => {
            if (state.paletteIndex !== i) {
              state.paletteIndex = i;
              renderPalette();
            }
          },
          onclick: () => choosePalette(i),
        },
        avatar(it, 'sm'),
        h('span', { class: 'pal-title', text: it.title }),
        it.unread ? h('span', { class: 'dot' }) : null,
        h('span', { class: 'pal-net', text: it.networkLabel })
      )
    )
  );
}

function choosePalette(i) {
  const it = state.paletteResults[i];
  closePalette();
  if (!it) return;
  if (!visibleItems().some((x) => x.key === it.key)) {
    state.filter = 'all';
    state.query = '';
    els.search.value = '';
    syncSpaces();
  }
  select(it.key, { focus: true });
}

// ------------------------------------------------------------------ settings

async function openSettings() {
  closePalette();
  let s;
  try {
    s = await api.getSettings();
  } catch (err) {
    toast(errText(err), true);
    return;
  }
  const f = els.form;
  f.beeperToken.value = '';
  f.beeperToken.placeholder = s.hasToken ? 'Saved. Paste a new token to replace it.' : 'Paste your Beeper token';
  f.beeperUrl.value = s.beeperUrl || '';
  f.beeperEnabled.checked = !!s.beeperEnabled;
  f.showGroups.checked = !!s.showGroups;
  f.mailEnabled.checked = !!s.mailEnabled;
  f.notifications.checked = !!s.notifications;
  f.openAtLogin.checked = !!s.openAtLogin;
  $('beeperResult').textContent = '';
  $('beeperResult').className = 'result';
  const m = (state.status && state.status.mail) || {};
  let mailState = '';
  if (m.status === 'ok') mailState = m.mode === 'fast' ? 'Connected. Reading your whole inbox.' : m.message || 'Connected in basic mode.';
  else if (m.message) mailState = m.message;
  $('mailState').textContent = mailState;
  els.sheet.hidden = false;
  (s.hasToken ? f.beeperEnabled : f.beeperToken).focus();
}

function closeSettings() {
  els.sheet.hidden = true;
}

async function saveSettingsForm(event) {
  event.preventDefault();
  const f = els.form;
  const patch = {
    beeperEnabled: f.beeperEnabled.checked,
    showGroups: f.showGroups.checked,
    mailEnabled: f.mailEnabled.checked,
    notifications: f.notifications.checked,
    openAtLogin: f.openAtLogin.checked,
    beeperUrl: f.beeperUrl.value,
  };
  if (f.beeperToken.value.trim()) patch.beeperToken = f.beeperToken.value.trim();
  try {
    await api.saveSettings(patch);
    closeSettings();
    toast('Settings saved');
  } catch (err) {
    toast(errText(err), true);
  }
}

async function testBeeper() {
  const out = $('beeperResult');
  out.className = 'result';
  out.textContent = 'Checking…';
  try {
    const r = await api.testBeeper(els.form.beeperToken.value, els.form.beeperUrl.value);
    out.className = `result ${r.ok ? 'ok' : 'bad'}`;
    out.textContent = r.message;
  } catch (err) {
    out.className = 'result bad';
    out.textContent = errText(err);
  }
}

// ------------------------------------------------------------------ updates

function applySnapshot(snap) {
  if (!snap) return;
  const before = current();
  state.items = Array.isArray(snap.items) ? snap.items : [];
  state.status = snap.status || {};
  renderList();
  renderNotices();
  renderStatus();
  const now = current();
  if (now && before && now.source === 'beeper' && now.time !== state.threadTime && !els.thread.hidden) {
    select(now.key, { quiet: true });
  }
}

function syncSpaces() {
  for (const b of els.spaces.querySelectorAll('button')) b.classList.toggle('active', b.dataset.filter === state.filter);
}

async function refresh() {
  els.refreshBtn.classList.add('spin');
  try {
    applySnapshot(await api.refresh());
  } catch (err) {
    toast(errText(err), true);
  } finally {
    els.refreshBtn.classList.remove('spin');
  }
}

function moveSelection(step) {
  const items = visibleItems();
  if (!items.length) return;
  const i = items.findIndex((it) => it.key === state.selected);
  const next = items[Math.max(0, Math.min(items.length - 1, i < 0 ? 0 : i + step))];
  if (next) select(next.key);
}

// ------------------------------------------------------------------ wiring

function bind() {
  els.search.addEventListener('input', () => {
    state.query = els.search.value;
    renderList();
  });
  els.search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      els.search.value = '';
      state.query = '';
      renderList();
      els.search.blur();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      els.list.focus();
      moveSelection(1);
    }
  });
  els.spaces.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-filter]');
    if (!b) return;
    state.filter = b.dataset.filter;
    syncSpaces();
    renderList();
  });
  els.refreshBtn.addEventListener('click', refresh);
  els.settingsBtn.addEventListener('click', openSettings);
  els.status.addEventListener('click', openSettings);

  els.draft.addEventListener('input', autosize);
  els.draft.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return; // keep Korean/Japanese input working
    const it = current();
    if (!it) return;
    const wantsSend = it.source === 'mail' ? e.metaKey || e.ctrlKey : !e.shiftKey && !e.altKey;
    if (wantsSend) {
      e.preventDefault();
      sendDraft();
    }
  });
  els.sendBtn.addEventListener('click', sendDraft);

  els.paletteInput.addEventListener('input', () => {
    state.paletteIndex = 0;
    renderPalette();
  });
  els.paletteInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = state.paletteResults.length;
      if (!n) return;
      state.paletteIndex = (state.paletteIndex + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      renderPalette();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choosePalette(state.paletteIndex);
    }
  });
  els.palette.addEventListener('mousedown', (e) => {
    if (e.target === els.palette) closePalette();
  });

  els.form.addEventListener('submit', saveSettingsForm);
  $('sheetClose').addEventListener('click', closeSettings);
  $('sheetCancel').addEventListener('click', closeSettings);
  $('testBeeper').addEventListener('click', testBeeper);
  for (const b of els.form.querySelectorAll('[data-pane]')) b.addEventListener('click', () => api.openSystemSettings(b.dataset.pane));
  els.sheet.addEventListener('mousedown', (e) => {
    if (e.target === els.sheet) closeSettings();
  });

  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Escape') {
      if (!els.palette.hidden) closePalette();
      else if (!els.sheet.hidden) closeSettings();
      return;
    }
    if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openPalette();
      return;
    }
    if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      els.search.focus();
      els.search.select();
      return;
    }
    if (mod && e.key === ',') {
      e.preventDefault();
      openSettings();
      return;
    }
    const typing = /^(INPUT|TEXTAREA)$/.test((document.activeElement && document.activeElement.tagName) || '');
    if (!typing && els.palette.hidden && els.sheet.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      moveSelection(e.key === 'ArrowDown' ? 1 : -1);
    }
  });

  api.onUpdate(applySnapshot);
  api.onOpen((key) => {
    closePalette();
    closeSettings();
    if (!visibleItems().some((x) => x.key === key)) {
      state.filter = 'all';
      state.query = '';
      els.search.value = '';
      syncSpaces();
    }
    select(key, { focus: true });
  });
  api.onCommand((cmd) => {
    if (cmd === 'settings') openSettings();
    else if (cmd === 'palette') openPalette();
    else if (cmd === 'search') {
      els.search.focus();
      els.search.select();
    }
  });
}

(async function init() {
  bind();
  renderStatus();
  try {
    applySnapshot(await api.get());
  } catch (err) {
    toast(errText(err), true);
  }
})();
