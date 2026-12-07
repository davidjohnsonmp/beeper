'use strict';

const api = window.inbox;
const $ = (id) => document.getElementById(id);

const els = {
  list: $('list'),
  search: $('search'),
  spaces: $('spaces'),
  unreadCount: $('unreadCount'),
  tiles: $('tiles'),
  suggestionsBtn: $('suggestionsBtn'),
  suggestionsCount: $('suggestionsCount'),
  todosBtn: $('todosBtn'),
  todosCount: $('todosCount'),
  notices: $('notices'),
  status: $('status'),
  refreshBtn: $('refreshBtn'),
  settingsBtn: $('settingsBtn'),
  card: $('card'),
  empty: $('empty'),
  thread: $('thread'),
  threadAvatar: $('threadAvatar'),
  threadTitle: $('threadTitle'),
  threadSub: $('threadSub'),
  threadActions: $('threadActions'),
  threadBody: $('threadBody'),
  chips: $('chips'),
  composer: $('composer'),
  draft: $('draft'),
  hint: $('hint'),
  sendBtn: $('sendBtn'),
  todosPanel: $('todosPanel'),
  todoList: $('todoList'),
  todoQuickAdd: $('todoQuickAdd'),
  todoQuickInput: $('todoQuickInput'),
  suggestionsPanel: $('suggestionsPanel'),
  suggestionList: $('suggestionList'),
  webpane: $('webpane'),
  webviews: $('webviews'),
  webTitle: $('webTitle'),
  webAvatar: $('webAvatar'),
  toast: $('toast'),
  palette: $('palette'),
  paletteInput: $('paletteInput'),
  paletteList: $('paletteList'),
  planSheet: $('planSheet'),
  planForm: $('planForm'),
  sheet: $('sheet'),
  form: $('settingsForm'),
  ctx: $('ctxmenu'),
};

const state = {
  items: [],
  status: {},
  accounts: [],
  webUnread: {},
  suggestions: [],
  filter: 'all',
  query: '',
  mode: 'empty', // empty | thread | web | todos | suggestions
  selected: null,
  activeAccount: null,
  threadTime: null,
  thread: null,
  sending: false,
  paletteResults: [],
  paletteIndex: 0,
  todos: null,
  calendars: null,
  plan: null,
  settings: null,
  editAccounts: [],
};
const drafts = new Map();
const webviews = new Map(); // accountId -> { el, ready, pending }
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
    { class: `avatar${size ? ` ${size}` : ''}`, style: { '--c': item.color || '#8E8E93' }, title: item.networkLabel || item.display || '' },
    initial(item.title || item.label),
    h('span', { class: 'net-dot' })
  );
}

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const validDate = (d) => d instanceof Date && !Number.isNaN(d.getTime());

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (!validDate(d)) return '';
  const now = new Date();
  if (sameDay(d, now)) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return 'Yesterday';
  if (now - d < 6 * 864e5 && now - d > 0) return d.toLocaleDateString([], { weekday: 'short' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatFull(iso) {
  const d = new Date(iso);
  return validDate(d) ? d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

function formatWhen(start, end, allDay) {
  const s = new Date(start);
  if (!validDate(s)) return '';
  const day = s.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  if (allDay) return `${day} · all day`;
  const e = new Date(end);
  const t = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return validDate(e) ? `${day}, ${t(s)} – ${t(e)}` : `${day}, ${t(s)}`;
}

function dayLabel(iso) {
  const d = new Date(iso);
  if (!validDate(d)) return '';
  const now = new Date();
  if (sameDay(d, now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

const pad = (n) => String(n).padStart(2, '0');
const toDateInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const toTimeInput = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const fromInputs = (date, timeValue) => new Date(`${date}T${timeValue || '00:00'}`);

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
        text: url,
        onclick: (e) => {
          e.preventDefault();
          api.openLink(url);
        },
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

const itemByKey = (key) => state.items.find((it) => it.key === key) || null;
const current = () => itemByKey(state.selected);
const accountById = (id) => state.accounts.find((a) => a.id === id) || null;

function icon(path, size = 15) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  for (const d of [].concat(path)) {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}
const ICONS = {
  star: 'M8 2.2l1.75 3.6 3.95.55-2.87 2.77.7 3.93L8 11.2l-3.53 1.85.7-3.93L2.3 6.35l3.95-.55z',
  plan: ['M3 3.5h10v10H3z', 'M3 6.5h10', 'M6 2v3', 'M10 2v3', 'M8 8.5v3', 'M6.5 10h3'],
};

// ------------------------------------------------------------------ modes

function setMode(mode) {
  state.mode = mode;
  els.empty.hidden = mode !== 'empty';
  els.thread.hidden = mode !== 'thread';
  els.todosPanel.hidden = mode !== 'todos';
  els.suggestionsPanel.hidden = mode !== 'suggestions';
  els.webpane.classList.toggle('off', mode !== 'web');
  els.todosBtn.classList.toggle('active', mode === 'todos');
  els.suggestionsBtn.classList.toggle('active', mode === 'suggestions');
  if (mode !== 'thread' && mode !== 'web') state.selected = mode === 'web' ? state.selected : null;
  if (mode !== 'web') state.activeAccount = null;
  renderTiles();
  renderList();
  reportViewing();
}

function reportViewing() {
  api.viewing({
    key: state.mode === 'thread' || state.mode === 'web' ? state.selected : null,
    accountId: state.mode === 'web' ? state.activeAccount : null,
  });
}

// ------------------------------------------------------------------ list

function matches(it, q) {
  return [it.title, it.preview, it.subject, it.networkLabel, it.address].some((v) => v && String(v).toLowerCase().includes(q));
}

function visibleItems() {
  const q = state.query.trim().toLowerCase();
  return state.items.filter((it) => {
    if (state.filter === 'unread' && !it.unread) return false;
    if (state.filter === 'priority' && !it.priority) return false;
    if (state.filter === 'mail' && it.source !== 'mail') return false;
    return !q || matches(it, q);
  });
}

function listEmptyText() {
  if (state.query) return 'No conversations match your search.';
  if (state.filter === 'unread') return 'You’re all caught up.';
  if (state.filter === 'priority') return 'No priority people yet. Open a conversation and click ☆ to add someone.';
  if (state.filter === 'mail') return 'No email to show yet.';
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
  if (it.key === state.selected && (state.mode === 'thread' || state.mode === 'web')) classes.push('selected');
  if (it.unread) classes.push('unread');
  if ((it.muted || it.lowPriority) && !it.priority) classes.push('quiet');
  return h(
    'div',
    {
      class: classes.join(' '),
      role: 'option',
      'data-key': it.key,
      style: { '--c': it.color || '#8E8E93' },
      onclick: () => select(it.key, { focus: true }),
    },
    avatar(it),
    h(
      'div',
      { class: 'tab-main' },
      h(
        'div',
        { class: 'tab-top' },
        h('span', { class: 'tab-title', text: it.title }),
        it.priority ? h('span', { class: 'star', text: '★' }) : null,
        h('span', { class: 'tab-time', text: formatTime(it.time) })
      ),
      h('div', { class: 'tab-bottom' }, h('span', { class: 'tab-net', text: it.networkLabel }), h('span', { class: 'tab-preview', text: second || ' ' }), marker)
    )
  );
}

function renderList() {
  const items = visibleItems();
  const frag = document.createDocumentFragment();
  if (!items.length) frag.append(h('div', { class: 'list-empty', text: listEmptyText() }));
  if (state.filter === 'all' && !state.query && items.some((it) => it.priority)) {
    frag.append(h('div', { class: 'list-section', text: 'Priority' }));
    for (const it of items.filter((x) => x.priority)) frag.append(row(it));
    frag.append(h('div', { class: 'list-section', text: 'Everything' }));
    for (const it of items.filter((x) => !x.priority)) frag.append(row(it));
  } else {
    for (const it of items) frag.append(row(it));
  }
  els.list.replaceChildren(frag);
  const unreadConvos = state.items.filter((it) => it.unread && (!(it.muted || it.lowPriority) || it.priority)).length;
  els.unreadCount.textContent = unreadConvos ? ` ${unreadConvos}` : '';
}

function accountUnread(a) {
  const fromItems = state.items.filter((it) => it.accountId === a.id).reduce((s, it) => s + (it.unread || 0), 0);
  return Math.max(fromItems, Number(state.webUnread[a.id]) || 0);
}

function renderTiles() {
  const tiles = state.accounts.map((a) => {
    const n = accountUnread(a);
    return h(
      'button',
      {
        class: `tile${state.mode === 'web' && state.activeAccount === a.id ? ' active' : ''}`,
        style: { '--c': a.color },
        title: a.display,
        onclick: () => showAccount(a.id),
      },
      h('span', { class: 'tile-face', text: initial(a.label) }),
      h('span', { class: 'tile-name', text: a.nickname || a.label }),
      n ? h('span', { class: 'tile-badge', text: n > 99 ? '99+' : String(n) }) : null
    );
  });
  tiles.push(
    h(
      'button',
      { class: 'tile add', title: 'Add an account', onclick: () => openSettings('accountsSection') },
      h('span', { class: 'tile-face', text: '+' }),
      h('span', { class: 'tile-name', text: 'Add' })
    )
  );
  els.tiles.replaceChildren(...tiles);
}

function renderTools() {
  const pending = state.suggestions.length;
  els.suggestionsCount.textContent = pending ? String(pending) : '';
  els.todosCount.textContent = state.todos && state.todos.length ? String(state.todos.length) : '';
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
  const im = s.imessage || {};
  const m = s.mail || {};
  const k = s.kakao || {};
  const out = [];
  if (im.status === 'setup' || m.status === 'setup') {
    out.push(
      notice('Give Inbox Full Disk Access', 'So it can read Messages and Mail on this Mac. Turn it on, then quit and reopen Inbox.', [
        h('button', { class: 'btn primary', text: 'Open settings', onclick: () => api.openSystemSettings('fda') }),
      ])
    );
  }
  if (k.status === 'setup') {
    out.push(notice('Connect KakaoTalk', k.message || 'Install kakaocli to connect KakaoTalk.', [h('button', { class: 'btn', text: 'Show me how', onclick: () => openSettings() })]));
  }
  for (const [label, info] of [['Messages', im], ['Email', m], ['KakaoTalk', k]]) {
    if (info.status === 'error') {
      out.push(notice(`${label} isn’t updating`, info.message || 'Something went wrong.', [h('button', { class: 'btn', text: 'Settings', onclick: () => openSettings() })]));
    }
  }
  els.notices.replaceChildren(...out);
}

function renderStatus() {
  const s = state.status || {};
  const part = (label, info) => {
    if (!info || !info.status || info.status === 'off') return null;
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
  const parts = [part('Messages', s.imessage), part('Mail', s.mail), part('KakaoTalk', s.kakao)].filter(Boolean);
  els.status.replaceChildren(...(parts.length ? parts : [h('span', { text: 'Sources off' })]));
  els.status.title = [s.imessage, s.mail, s.kakao].map((x) => x && x.message).filter(Boolean).join('\n') || 'Connection status';
}

// ------------------------------------------------------------------ thread

function planContextFor(it, message) {
  if (it.source === 'mail') {
    const data = state.thread && state.thread.key === it.key ? state.thread : null;
    return {
      key: it.key,
      who: it.title,
      sourceLabel: it.networkLabel,
      subject: (data && data.subject) || it.subject,
      text: `${(data && data.subject) || it.subject || ''}\n${(data && data.content) || it.preview || ''}`,
      time: (data && data.date) || it.time,
    };
  }
  const msgs = state.thread && state.thread.key === it.key && state.thread.messages ? state.thread.messages : [];
  const m = message || [...msgs].reverse().find((x) => !x.mine) || msgs[msgs.length - 1];
  return {
    key: it.key,
    who: it.title,
    sourceLabel: it.networkLabel,
    text: m ? m.text : it.preview || '',
    time: m ? m.time : it.time,
  };
}

function showThreadShell(it) {
  const fresh = avatar(it, 'lg');
  fresh.id = 'threadAvatar';
  els.threadAvatar.replaceWith(fresh);
  els.threadAvatar = fresh;
  els.threadTitle.textContent = it.title;
  const sub = [it.networkLabel];
  if (it.isGroup) sub.push('Group');
  if (it.source === 'mail' && it.address) sub.push(it.address);
  if (it.muted) sub.push('Muted');
  els.threadSub.textContent = sub.join(' · ');

  const star = h(
    'button',
    {
      class: `icon-btn${it.priority ? ' on' : ''}`,
      title: it.priority ? 'Remove from priority people' : 'Make this person a priority',
      onclick: async () => {
        try {
          const r = await api.togglePriority(it.key);
          toast(r.priority ? `${it.title} is now a priority` : `${it.title} is no longer a priority`);
        } catch (err) {
          toast(errText(err), true);
        }
      },
    },
    icon(ICONS.star)
  );
  if (it.priority) star.querySelector('path').setAttribute('fill', 'currentColor');
  const actions = [
    star,
    h('button', { class: 'icon-btn', title: 'Add to Calendar or To-dos', onclick: () => openPlan(planContextFor(it)) }, icon(ICONS.plan)),
  ];
  if (it.source === 'mail') {
    actions.push(h('button', { class: 'btn', text: 'Open in Mail', onclick: () => api.openInMail(it.key).catch((e) => toast(errText(e), true)) }));
  }
  if (it.source === 'kakao') {
    actions.push(h('button', { class: 'btn', text: 'Open KakaoTalk', onclick: () => api.openKakao() }));
  }
  els.threadActions.replaceChildren(...actions);

  els.composer.hidden = !it.canReply;
  els.draft.placeholder = it.source === 'mail' ? `Reply to ${it.title}` : `Message ${it.title}`;
  const via = { imessage: 'through Messages', kakao: 'through KakaoTalk', mail: 'through Mail' }[it.source] || '';
  els.hint.textContent = it.source === 'mail' ? `⌘↵ to send ${via}` : `↵ to send ${via} · ⇧↵ new line`;
  renderChips();
  updateSendBtn();
}

function bubbleMenu(it, m) {
  return (e) => {
    e.preventDefault();
    const sel = String(window.getSelection() || '').trim();
    const ctx = planContextFor(it, m);
    if (sel) ctx.text = sel;
    openCtx(e.clientX, e.clientY, ctx, sel || m.text);
  };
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
        { class: `msg ${m.mine ? 'mine' : 'theirs'}${m.deleted ? ' deleted' : ''}`, oncontextmenu: bubbleMenu(it, m) },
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
  const article = h(
    'article',
    {
      class: 'email',
      oncontextmenu: (e) => {
        e.preventDefault();
        const sel = String(window.getSelection() || '').trim();
        const ctx = planContextFor(it);
        if (sel) ctx.text = sel;
        openCtx(e.clientX, e.clientY, ctx, sel || data.content);
      },
    },
    h('h2', { class: 'email-subject', text: data.subject || it.subject || '(no subject)' }),
    h(
      'div',
      { class: 'email-meta' },
      avatar(it),
      h('div', { class: 'email-who' }, h('div', { class: 'email-from', text: data.sender || it.title }), to ? h('div', { class: 'email-to', text: `To ${to}` }) : null),
      h('div', { class: 'email-date', text: formatFull(data.date || it.time) })
    ),
    h('div', { class: 'email-body' }, linkified(data.content || '(This email has no text.)'))
  );
  els.threadBody.replaceChildren(article);
  els.threadBody.scrollTop = 0;
}

function renderChips() {
  const it = current();
  if (!it || state.mode !== 'thread') {
    els.chips.replaceChildren();
    return;
  }
  const mine = state.suggestions.filter((s) => s.key === it.key).slice(0, 3);
  els.chips.replaceChildren(
    ...mine.map((s) =>
      h(
        'div',
        { class: 'chip' },
        icon(ICONS.plan, 13),
        h('span', { class: 'chip-text', text: `${s.title} · ${formatWhen(s.start, s.end, s.allDay)}` }),
        h('button', { class: 'btn primary', text: 'Add', onclick: () => quickAddSuggestion(s) }),
        h('button', { class: 'btn', text: 'Edit', onclick: () => openPlanFromSuggestion(s) }),
        h('button', { class: 'btn ghost x', title: 'Dismiss', text: '×', onclick: () => api.dismissSuggestion(s.id) })
      )
    )
  );
}

async function select(key, { focus = false, quiet = false } = {}) {
  const it = itemByKey(key);
  if (!it) return;
  if (it.source === 'web') {
    openWebItem(it);
    return;
  }
  const changed = state.selected !== key || state.mode !== 'thread';
  if (changed && state.selected) drafts.set(state.selected, els.draft.value);
  state.selected = key;
  if (state.mode !== 'thread') setMode('thread');
  else {
    renderList();
    reportViewing();
  }
  scrollSelectedIntoView();
  if (!quiet || changed) showThreadShell(it);
  if (changed) {
    els.draft.value = drafts.get(key) || '';
    autosize();
    els.threadBody.replaceChildren(h('div', { class: 'loading', text: 'Loading…' }));
  }
  if (focus && it.canReply) els.draft.focus();

  const seq = ++loadSeq;
  try {
    const data = await api.loadThread(key);
    if (seq !== loadSeq || state.selected !== key) return;
    state.threadTime = it.time;
    state.thread = data;
    if (data.kind === 'chat') renderChat(it, data, !changed);
    else renderEmail(it, data);
  } catch (err) {
    if (seq !== loadSeq) return;
    if (quiet && !changed) return;
    els.threadBody.replaceChildren(
      h('div', { class: 'thread-error' }, h('p', { text: errText(err) }), h('button', { class: 'btn', text: 'Try again', onclick: () => select(key) }))
    );
  }
}

// ------------------------------------------------------------------ website tabs

function titleCount(title) {
  const t = String(title || '');
  let m = /\((\d{1,4})\+?\)/.exec(t);
  if (m) return Number(m[1]);
  m = /(\d{1,4})\s+(?:unread|new)\b/i.exec(t);
  return m ? Number(m[1]) : 0;
}

function syncWebviews() {
  const wanted = new Map(state.accounts.map((a) => [a.id, a]));
  for (const [id, rec] of webviews) {
    if (!wanted.has(id)) {
      rec.el.remove();
      webviews.delete(id);
    }
  }
  for (const a of state.accounts) {
    if (webviews.has(a.id)) continue;
    const el = document.createElement('webview');
    el.className = 'wv';
    el.setAttribute('partition', a.partition);
    el.setAttribute('allowpopups', '');
    el.setAttribute('src', a.url);
    el.dataset.account = a.id;
    const rec = { el, ready: false, pending: null };
    el.addEventListener('dom-ready', () => {
      rec.ready = true;
      if (rec.pending) {
        const id = rec.pending;
        rec.pending = null;
        triggerWebOpen(rec, id);
      }
    });
    el.addEventListener('ipc-message', (e) => {
      if (e.channel === 'svc:notify') api.webNotify(a.id, e.args && e.args[0]);
    });
    el.addEventListener('page-title-updated', (e) => api.webUnread(a.id, titleCount(e.title)));
    els.webviews.append(el);
    webviews.set(a.id, rec);
  }
}

function triggerWebOpen(rec, notifId) {
  if (!notifId || typeof rec.el.executeJavaScript !== 'function') return;
  rec.el.executeJavaScript(`window.__inboxOpen && window.__inboxOpen(${Number(notifId) | 0})`).catch(() => {});
}

function showAccount(accountId, { notifId = 0, key = null } = {}) {
  const a = accountById(accountId);
  if (!a) return;
  syncWebviews();
  state.activeAccount = accountId;
  state.selected = key;
  for (const [id, rec] of webviews) rec.el.classList.toggle('active', id === accountId);
  els.webTitle.textContent = a.display;
  const face = avatar({ title: a.label, color: a.color, networkLabel: a.display }, 'sm');
  face.id = 'webAvatar';
  els.webAvatar.replaceWith(face);
  els.webAvatar = face;
  setMode('web');
  api.webOpened(accountId);
  const rec = webviews.get(accountId);
  if (rec && notifId) {
    if (rec.ready) triggerWebOpen(rec, notifId);
    else rec.pending = notifId;
  }
  if (rec && typeof rec.el.focus === 'function') rec.el.focus();
}

function openWebItem(it) {
  api.markRead(it.key);
  showAccount(it.accountId, { notifId: it.notifId, key: it.key });
}

function activeWebview() {
  const rec = webviews.get(state.activeAccount);
  return rec ? rec.el : null;
}

async function planFromWeb() {
  const a = accountById(state.activeAccount);
  const wv = activeWebview();
  let text = '';
  if (wv && typeof wv.executeJavaScript === 'function') {
    text = String((await wv.executeJavaScript('String(window.getSelection() || "")').catch(() => '')) || '').trim();
  }
  const latest = state.items.find((it) => it.accountId === state.activeAccount);
  if (!text && latest) text = latest.preview || '';
  openPlan({
    key: latest ? latest.key : '',
    who: latest ? latest.title : a ? a.display : '',
    sourceLabel: a ? a.display : '',
    text,
    time: latest ? latest.time : new Date().toISOString(),
  });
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
  if (it.source !== 'mail') {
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
    else
      setTimeout(() => {
        if (state.selected === it.key && state.mode === 'thread') select(it.key, { quiet: true });
      }, 1500);
  } catch (err) {
    if (pending) pending.remove();
    toast(errText(err), true);
  } finally {
    state.sending = false;
    updateSendBtn();
  }
}

// ------------------------------------------------------------------ right-click menu

function openCtx(x, y, ctx, copyText) {
  const close = () => {
    els.ctx.hidden = true;
  };
  els.ctx.replaceChildren(
    h('button', { text: 'Add to Calendar…', onclick: () => { close(); openPlan(ctx, 'event'); } }),
    h('button', { text: 'Add as To-do…', onclick: () => { close(); openPlan(ctx, 'todo'); } }),
    h('button', { text: 'Copy', onclick: () => { close(); api.copy(copyText || ctx.text); } })
  );
  els.ctx.hidden = false;
  const r = els.ctx.getBoundingClientRect();
  els.ctx.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`;
  els.ctx.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`;
}

// ------------------------------------------------------------------ plans (Calendar + To-dos)

function setPlanMode(mode) {
  state.plan.mode = mode;
  for (const b of $('planSeg').querySelectorAll('button')) b.classList.toggle('active', b.dataset.mode === mode);
  $('eventFields').hidden = mode !== 'event';
  $('todoFields').hidden = mode !== 'todo';
  $('planSubmit').textContent = mode === 'event' ? 'Add to Calendar' : 'Add to To-dos';
  setTimeout(() => (mode === 'event' ? $('evTitle') : $('tdTitle')).focus(), 0);
}

function fillEvent(ev) {
  const s = new Date(ev.start);
  const e = new Date(ev.end);
  $('evTitle').value = ev.title || '';
  $('evDate').value = validDate(s) ? toDateInput(s) : '';
  $('evStart').value = validDate(s) ? toTimeInput(s) : '';
  $('evEnd').value = validDate(e) ? toTimeInput(e) : '';
  $('evAllDay').checked = !!ev.allDay;
  $('evNotes').value = ev.notes || '';
  syncAllDay();
}

function syncAllDay() {
  const all = $('evAllDay').checked;
  $('evStart').disabled = all;
  $('evEnd').disabled = all;
}

async function loadCalendars(select, chosen) {
  if (!state.calendars) {
    try {
      state.calendars = ((await api.listCalendars()) || []).filter((c) => c.writable !== false).map((c) => c.name);
    } catch (_) {
      state.calendars = [];
    }
  }
  const keep = chosen !== undefined ? chosen : select.value;
  select.replaceChildren(h('option', { value: '', text: 'Default calendar' }), ...state.calendars.map((n) => h('option', { value: n, text: n })));
  select.value = state.calendars.includes(keep) ? keep : '';
}

async function openPlan(ctx, mode = 'event', suggestion = null) {
  closePalette();
  let draft;
  try {
    draft = await api.planDraft(ctx || {});
  } catch (err) {
    toast(errText(err), true);
    return;
  }
  state.plan = { mode, ctx: ctx || {}, suggestion, draft };
  const ev = suggestion ? { ...draft.event, title: suggestion.title, start: suggestion.start, end: suggestion.end, allDay: suggestion.allDay } : draft.event;
  fillEvent(ev);
  $('tdTitle').value = draft.todo.title || '';
  const due = draft.todo.due ? new Date(draft.todo.due) : null;
  $('tdDate').value = due ? toDateInput(due) : '';
  $('tdTime').value = due && !draft.todo.allDay ? toTimeInput(due) : '';
  $('tdNotes').value = draft.todo.notes || '';
  const from = [ctx && ctx.who, ctx && ctx.sourceLabel].filter(Boolean).join(' · ');
  $('planFrom').textContent = from ? `From ${from}` : '';
  els.planSheet.hidden = false;
  setPlanMode(mode);
  loadCalendars($('evCalendar'), state.settings ? state.settings.calendarName : '');
}

function openPlanFromSuggestion(s) {
  openPlan({ key: s.key, who: s.who, sourceLabel: s.sourceLabel, text: s.text, time: s.createdAt }, 'event', s);
}

async function quickAddSuggestion(s) {
  try {
    await api.addEvent({ title: s.title, start: s.start, end: s.end, allDay: s.allDay, notes: `${s.text}\n\n— ${[s.who, s.sourceLabel].filter(Boolean).join(' · ')}, via Inbox`, suggestionId: s.id });
    toast(`Added “${s.title}” to Calendar`);
  } catch (err) {
    toast(errText(err), true);
  }
}

async function submitPlan(e) {
  e.preventDefault();
  const p = state.plan;
  if (!p) return;
  try {
    if (p.mode === 'event') {
      const date = $('evDate').value;
      if (!date) throw new Error('Pick a date.');
      const allDay = $('evAllDay').checked;
      let start = fromInputs(date, allDay ? '00:00' : $('evStart').value || '09:00');
      let end = allDay ? new Date(start.getTime() + 864e5) : fromInputs(date, $('evEnd').value || $('evStart').value || '10:00');
      if (!allDay && end <= start) end = new Date(start.getTime() + 3600e3);
      await api.addEvent({
        title: $('evTitle').value,
        start: start.toISOString(),
        end: end.toISOString(),
        allDay,
        notes: $('evNotes').value,
        calendar: $('evCalendar').value,
        suggestionId: p.suggestion ? p.suggestion.id : undefined,
      });
      toast('Added to Calendar');
    } else {
      const date = $('tdDate').value;
      const t = $('tdTime').value;
      await api.addTodo({
        title: $('tdTitle').value,
        notes: $('tdNotes').value,
        due: date ? fromInputs(date, t || '09:00').toISOString() : null,
        allDay: !t,
        key: p.ctx.key || '',
      });
      toast('Added to To-dos');
      if (state.mode === 'todos') loadTodos();
      else state.todos = null;
    }
    els.planSheet.hidden = true;
  } catch (err) {
    toast(errText(err), true);
  }
}

// ------------------------------------------------------------------ to-dos panel

function openTodos() {
  closePalette();
  setMode('todos');
  loadTodos();
}

async function loadTodos() {
  if (!state.todos) els.todoList.replaceChildren(h('div', { class: 'panel-note', text: 'Loading your to-dos…' }));
  try {
    state.todos = (await api.listTodos()) || [];
    renderTodos();
  } catch (err) {
    els.todoList.replaceChildren(
      h(
        'div',
        { class: 'thread-error' },
        h('p', { text: errText(err) }),
        h('div', { class: 'row', style: { 'justify-content': 'center' } },
          h('button', { class: 'btn', text: 'Open Automation settings', onclick: () => api.openSystemSettings('automation') }),
          h('button', { class: 'btn', text: 'Try again', onclick: loadTodos }))
      )
    );
  }
  renderTools();
}

function renderTodos() {
  const list = [...(state.todos || [])].sort((a, b) => {
    if (!a.due && !b.due) return 0;
    if (!a.due) return 1;
    if (!b.due) return -1;
    return Date.parse(a.due) - Date.parse(b.due);
  });
  if (!list.length) {
    els.todoList.replaceChildren(h('div', { class: 'panel-note', text: 'Nothing to do. Right-click any message to turn it into a to-do.' }));
    return;
  }
  const now = Date.now();
  els.todoList.replaceChildren(
    ...list.map((t) => {
      const rowEl = h('div', { class: 'todo' });
      const due = t.due ? new Date(t.due) : null;
      const late = due && (t.allDay ? due.getTime() + 864e5 : due.getTime()) < now;
      const dueText = due ? (t.allDay ? due.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) : formatFull(t.due)) : '';
      const check = h('button', {
        class: 'todo-check',
        title: 'Mark as done',
        text: '✓',
        onclick: async () => {
          rowEl.classList.add('done');
          try {
            await api.completeTodo(t.id, true);
            setTimeout(() => {
              state.todos = state.todos.filter((x) => x.id !== t.id);
              renderTodos();
              renderTools();
            }, 500);
          } catch (err) {
            rowEl.classList.remove('done');
            toast(errText(err), true);
          }
        },
      });
      rowEl.append(
        check,
        h(
          'div',
          { class: 'todo-main' },
          h('div', { class: 'todo-title', text: t.title }),
          h(
            'div',
            { class: 'todo-meta' },
            dueText ? h('span', { class: late ? 'late' : '', text: late ? `Overdue · ${dueText}` : dueText }) : null,
            t.link && t.link.key
              ? h('a', { text: `From ${[t.link.who, t.link.label].filter(Boolean).join(' · ')}`, onclick: () => select(t.link.key, { focus: true }) })
              : null
          )
        )
      );
      return rowEl;
    })
  );
}

async function quickAddTodo(e) {
  e.preventDefault();
  const text = els.todoQuickInput.value.trim();
  if (!text) return;
  els.todoQuickInput.disabled = true;
  try {
    const draft = await api.planDraft({ text });
    await api.addTodo({ title: text, due: draft.todo.due, allDay: draft.todo.allDay, notes: '' });
    els.todoQuickInput.value = '';
    await loadTodos();
  } catch (err) {
    toast(errText(err), true);
  } finally {
    els.todoQuickInput.disabled = false;
    els.todoQuickInput.focus();
  }
}

// ------------------------------------------------------------------ suggestions panel

function openSuggestions() {
  closePalette();
  setMode('suggestions');
  renderSuggestions();
}

function renderSuggestions() {
  if (!state.suggestions.length) {
    els.suggestionList.replaceChildren(
      h('div', { class: 'panel-note', text: 'No plans waiting. When a message mentions something like “Friday 7pm” or “내일 오후 3시”, it appears here.' })
    );
    return;
  }
  els.suggestionList.replaceChildren(
    ...state.suggestions.map((s) =>
      h(
        'div',
        { class: 'sugg' },
        h('div', { class: 'sugg-title', text: s.title }),
        h('div', { class: 'sugg-when', text: formatWhen(s.start, s.end, s.allDay) }),
        h('p', { class: 'sugg-quote', text: s.text.length > 220 ? `${s.text.slice(0, 220)}…` : s.text }),
        h('div', { class: 'sugg-from', text: [s.who, s.sourceLabel, formatTime(s.createdAt)].filter(Boolean).join(' · ') }),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn primary', text: 'Add to Calendar', onclick: () => quickAddSuggestion(s) }),
          h('button', { class: 'btn', text: 'Edit first', onclick: () => openPlanFromSuggestion(s) }),
          itemByKey(s.key) ? h('button', { class: 'btn ghost', text: 'Open conversation', onclick: () => select(s.key, { focus: true }) }) : null,
          h('button', { class: 'btn ghost', text: 'Dismiss', onclick: () => api.dismissSuggestion(s.id) })
        )
      )
    )
  );
}

// ------------------------------------------------------------------ command bar

function openPalette() {
  if (!els.sheet.hidden || !els.planSheet.hidden) return;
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
  const rank = (title) => {
    const t = String(title || '').toLowerCase();
    if (t.startsWith(q)) return 0;
    if (t.split(/\s+/).some((w) => w.startsWith(q))) return 1;
    if (t.includes(q)) return 2;
    return 3;
  };
  const accounts = state.accounts
    .filter((a) => !q || a.display.toLowerCase().includes(q))
    .map((a) => ({ kind: 'account', title: a.display, color: a.color, label: a.label, account: a }));
  const people = state.items.filter((it) => !q || matches(it, q)).map((it) => ({ kind: 'item', title: it.title, item: it }));
  let results = [...accounts, ...people];
  if (q) results = results.map((r, i) => ({ r, i, s: rank(r.title) })).sort((a, b) => a.s - b.s || a.i - b.i).map((x) => x.r);
  else results = [...people.slice(0, 7), ...accounts.slice(0, 3)];
  results = results.slice(0, 10);
  state.paletteResults = results;
  state.paletteIndex = Math.max(0, Math.min(state.paletteIndex, results.length - 1));
  if (!results.length) {
    els.paletteList.replaceChildren(h('div', { class: 'pal-empty', text: 'No matches' }));
    return;
  }
  els.paletteList.replaceChildren(
    ...results.map((r, i) =>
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
        r.kind === 'account' ? avatar({ title: r.label, color: r.color }, 'sm') : avatar(r.item, 'sm'),
        h('span', { class: 'pal-title', text: r.title }),
        r.kind === 'item' && r.item.priority ? h('span', { class: 'star', text: '★' }) : null,
        r.kind === 'item' && r.item.unread ? h('span', { class: 'dot' }) : null,
        h('span', { class: r.kind === 'account' ? 'pal-kind' : 'pal-net', text: r.kind === 'account' ? 'Open tab' : r.item.networkLabel })
      )
    )
  );
}

function choosePalette(i) {
  const r = state.paletteResults[i];
  closePalette();
  if (!r) return;
  if (r.kind === 'account') {
    showAccount(r.account.id);
    return;
  }
  if (!visibleItems().some((x) => x.key === r.item.key)) {
    state.filter = 'all';
    state.query = '';
    els.search.value = '';
    syncSpaces();
  }
  select(r.item.key, { focus: true });
}

// ------------------------------------------------------------------ settings

function accountRow(a, index) {
  const s = (state.settings.catalog || []).find((c) => c.id === a.service) || { label: 'Website', color: '#8E8E93' };
  return h(
    'div',
    { class: 'acct' },
    h('span', { class: 'tile-face', style: { '--c': s.color }, text: initial(s.label) }),
    h('span', { class: 'acct-name', text: s.label, title: s.label }),
    h('input', {
      type: 'text',
      value: a.nickname || '',
      placeholder: 'Nickname (e.g. School)',
      oninput: (e) => {
        state.editAccounts[index].nickname = e.target.value;
      },
    }),
    h('input', {
      type: 'text',
      value: a.url || '',
      placeholder: 'https://…',
      title: 'Web address',
      oninput: (e) => {
        state.editAccounts[index].url = e.target.value.trim();
      },
    }),
    h(
      'label',
      { title: 'Keep this account running' },
      h('input', {
        type: 'checkbox',
        checked: a.enabled !== false,
        onchange: (e) => {
          state.editAccounts[index].enabled = e.target.checked;
        },
      }),
      'On'
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'icon-btn',
        title: 'Remove this account (signs it out)',
        onclick: () => {
          state.editAccounts.splice(index, 1);
          renderAccountRows();
        },
      },
      icon(['M4 4l8 8', 'M12 4l-8 8'], 12)
    )
  );
}

function renderAccountRows() {
  $('acctList').replaceChildren(...state.editAccounts.map(accountRow));
}

async function openSettings(scrollTo) {
  closePalette();
  let s;
  try {
    s = await api.getSettings();
  } catch (err) {
    toast(errText(err), true);
    return;
  }
  state.settings = s;
  state.editAccounts = (s.accounts || []).map((a) => ({ ...a }));
  renderAccountRows();
  $('acctAdd').replaceChildren(...(s.catalog || []).map((c) => h('option', { value: c.id, text: c.label })));
  $('acctNote').textContent = '';
  const f = els.form;
  f.imessageEnabled.checked = !!s.imessageEnabled;
  f.mailEnabled.checked = !!s.mailEnabled;
  f.kakaoEnabled.checked = !!s.kakaoEnabled;
  f.kakaoSend.checked = !!s.kakaoSend;
  f.kakaoMyName.value = s.kakaoMyName || '';
  f.suggestEvents.checked = !!s.suggestEvents;
  f.remindersList.value = s.remindersList || 'Inbox';
  f.notifyMode.value = s.notifyMode || 'all';
  f.openAtLogin.checked = !!s.openAtLogin;
  $('kakaoInstall').hidden = !!s.kakaoInstalled;
  const k = (state.status && state.status.kakao) || {};
  $('kakaoState').textContent = s.kakaoInstalled
    ? k.status === 'ok'
      ? 'Connected.'
      : k.message || `Found kakaocli at ${s.kakaoPath}.`
    : '';
  const m = (state.status && state.status.mail) || {};
  $('mailState').textContent =
    m.status === 'ok' ? (m.mode === 'fast' ? 'Connected. Reading your whole inbox.' : m.message || 'Connected in basic mode.') : m.message || '';
  els.sheet.hidden = false;
  loadCalendars($('calendarName'), s.calendarName || '');
  if (scrollTo && $(scrollTo)) $(scrollTo).scrollIntoView({ block: 'start' });
}

function closeSettings() {
  els.sheet.hidden = true;
}

async function saveSettingsForm(event) {
  event.preventDefault();
  const f = els.form;
  try {
    await api.saveSettings({
      imessageEnabled: f.imessageEnabled.checked,
      mailEnabled: f.mailEnabled.checked,
      kakaoEnabled: f.kakaoEnabled.checked,
      kakaoSend: f.kakaoSend.checked,
      kakaoMyName: f.kakaoMyName.value,
      suggestEvents: f.suggestEvents.checked,
      calendarName: f.calendarName.value,
      remindersList: f.remindersList.value,
      notifyMode: f.notifyMode.value,
      openAtLogin: f.openAtLogin.checked,
      accounts: state.editAccounts,
    });
    state.settings = null;
    state.todos = null;
    closeSettings();
    toast('Settings saved');
  } catch (err) {
    toast(errText(err), true);
  }
}

function addAccountRow() {
  const id = $('acctAdd').value;
  const c = (state.settings.catalog || []).find((x) => x.id === id);
  if (!c) return;
  const same = state.editAccounts.filter((a) => a.service === id).length;
  state.editAccounts.push({ service: id, nickname: same ? `Account ${same + 1}` : '', url: c.url, enabled: true });
  if (same === 1 && !state.editAccounts.find((a) => a.service === id).nickname) {
    state.editAccounts.find((a) => a.service === id).nickname = 'Account 1';
  }
  renderAccountRows();
  $('acctNote').textContent = c.note || (id === 'custom' ? 'Type the website’s address in the new row.' : '');
}

// ------------------------------------------------------------------ updates

function applySnapshot(snap) {
  if (!snap) return;
  const before = current();
  state.items = Array.isArray(snap.items) ? snap.items : [];
  state.status = snap.status || {};
  state.accounts = Array.isArray(snap.accounts) ? snap.accounts : [];
  state.webUnread = snap.webUnread || {};
  state.suggestions = Array.isArray(snap.suggestions) ? snap.suggestions : [];
  syncWebviews();
  renderTiles();
  renderTools();
  renderList();
  renderNotices();
  renderStatus();
  if (state.mode === 'suggestions') renderSuggestions();
  if (state.mode === 'web' && !accountById(state.activeAccount)) setMode('empty');
  if (state.mode === 'thread') {
    const now = current();
    renderChips();
    if (now && before && now.source !== 'mail' && now.time !== state.threadTime) select(now.key, { quiet: true });
    if (now && before && now.priority !== before.priority) showThreadShell(now);
  }
}

function syncSpaces() {
  for (const b of els.spaces.querySelectorAll('button')) b.classList.toggle('active', b.dataset.filter === state.filter);
}

async function refresh() {
  els.refreshBtn.classList.add('spin');
  try {
    applySnapshot(await api.refresh());
    if (state.mode === 'todos') loadTodos();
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
  if (next && next.source !== 'web') select(next.key);
}

function closeOverlays() {
  els.ctx.hidden = true;
  if (!els.palette.hidden) return closePalette();
  if (!els.planSheet.hidden) {
    els.planSheet.hidden = true;
    return undefined;
  }
  if (!els.sheet.hidden) closeSettings();
  return undefined;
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
  els.settingsBtn.addEventListener('click', () => openSettings());
  els.status.addEventListener('click', () => openSettings());
  els.todosBtn.addEventListener('click', () => (state.mode === 'todos' ? setMode('empty') : openTodos()));
  els.suggestionsBtn.addEventListener('click', () => (state.mode === 'suggestions' ? setMode('empty') : openSuggestions()));
  els.todoQuickAdd.addEventListener('submit', quickAddTodo);

  $('webBack').addEventListener('click', () => {
    const wv = activeWebview();
    if (wv && typeof wv.canGoBack === 'function' && wv.canGoBack()) wv.goBack();
  });
  $('webReload').addEventListener('click', () => {
    const wv = activeWebview();
    if (wv && typeof wv.reload === 'function') wv.reload();
  });
  $('webExternal').addEventListener('click', () => {
    const wv = activeWebview();
    const url = wv && typeof wv.getURL === 'function' ? wv.getURL() : (accountById(state.activeAccount) || {}).url;
    if (url) api.openLink(url);
  });
  $('webPlan').addEventListener('click', planFromWeb);

  els.draft.addEventListener('input', autosize);
  els.draft.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return; // keeps Korean input working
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

  for (const overlay of [els.palette, els.sheet, els.planSheet]) {
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) overlay.hidden = true;
    });
  }
  for (const b of document.querySelectorAll('[data-close]')) {
    b.addEventListener('click', () => {
      $(b.dataset.close).hidden = true;
    });
  }

  $('planSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (b) setPlanMode(b.dataset.mode);
  });
  $('evAllDay').addEventListener('change', syncAllDay);
  $('evStart').addEventListener('change', () => {
    const s = $('evStart').value;
    const e = $('evEnd').value;
    if (s && (!e || e <= s)) {
      const d = fromInputs('2000-01-01', s);
      d.setHours(d.getHours() + 1);
      $('evEnd').value = toTimeInput(d);
    }
  });
  els.planForm.addEventListener('submit', submitPlan);

  els.form.addEventListener('submit', saveSettingsForm);
  $('acctAddBtn').addEventListener('click', addAccountRow);
  $('kakaoCopy').addEventListener('click', () => {
    api.copy($('kakaoCmd').textContent);
    toast('Copied. Paste it into Terminal.');
  });
  for (const b of els.form.querySelectorAll('[data-pane]')) b.addEventListener('click', () => api.openSystemSettings(b.dataset.pane));

  document.addEventListener('mousedown', (e) => {
    if (!els.ctx.hidden && !els.ctx.contains(e.target)) els.ctx.hidden = true;
  });

  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Escape') {
      closeOverlays();
      return;
    }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openPalette();
      return;
    }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'f') {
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
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement && document.activeElement.tagName) || '');
    const overlaysClosed = els.palette.hidden && els.sheet.hidden && els.planSheet.hidden;
    if (!typing && overlaysClosed && state.mode !== 'web' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      moveSelection(e.key === 'ArrowDown' ? 1 : -1);
    }
  });

  api.onUpdate(applySnapshot);
  api.onOpen((key) => {
    closeOverlays();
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
    else if (cmd === 'todos') openTodos();
    else if (cmd === 'suggestions') openSuggestions();
    else if (cmd === 'reloadTab') {
      const wv = activeWebview();
      if (state.mode === 'web' && wv && typeof wv.reload === 'function') wv.reload();
    } else if (cmd === 'search') {
      els.search.focus();
      els.search.select();
    }
  });
  if (api.onFocus) api.onFocus(reportViewing);
}

(async function init() {
  bind();
  renderStatus();
  try {
    applySnapshot(await api.get());
  } catch (err) {
    toast(errText(err), true);
  }
  // Load the to-do count quietly in the background.
  api
    .listTodos()
    .then((t) => {
      if (!state.todos) state.todos = t || [];
      renderTools();
    })
    .catch(() => {});
})();
