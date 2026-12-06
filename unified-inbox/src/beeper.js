'use strict';

// Talks to the Beeper Desktop API that runs locally inside Beeper Desktop.
// Docs: https://developers.beeper.com/desktop-api/

const { networkInfo } = require('./util');

class BeeperError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const TYPE_LABELS = {
  IMAGE: 'Photo',
  VIDEO: 'Video',
  VOICE: 'Voice message',
  AUDIO: 'Audio',
  FILE: 'File',
  STICKER: 'Sticker',
  LOCATION: 'Location',
};

function attachmentLabel(a) {
  if (!a) return '';
  if (a.isVoiceNote) return 'Voice message';
  if (a.isSticker) return 'Sticker';
  if (a.isGif) return 'GIF';
  if (a.type === 'img') return 'Photo';
  if (a.type === 'video') return 'Video';
  if (a.type === 'audio') return 'Audio';
  return a.fileName || 'Attachment';
}

function describeMessage(m) {
  if (!m) return '';
  if (m.isDeleted) return 'Message deleted';
  const text = typeof m.text === 'string' ? m.text.trim() : '';
  const attachments = Array.isArray(m.attachments) ? m.attachments : [];
  if (text) {
    return attachments.length ? `${text}\n[${attachments.map(attachmentLabel).join(', ')}]` : text;
  }
  if (attachments.length) return attachments.map(attachmentLabel).join(', ');
  return TYPE_LABELS[m.type] || '';
}

function participantsTitle(chat) {
  const people = (chat.participants && chat.participants.items) || [];
  return people
    .filter((p) => !p.isSelf)
    .map((p) => p.fullName || p.username || p.phoneNumber || p.email)
    .filter(Boolean)
    .slice(0, 3)
    .join(', ');
}

function chatToItem(chat) {
  const net = networkInfo(chat.network);
  const p = chat.preview || null;
  const isGroup = chat.type === 'group';
  let previewSender = '';
  if (p) previewSender = p.isSender ? 'You' : isGroup ? p.senderName || '' : '';
  const unread = Math.max(Number(chat.unreadCount) || 0, chat.isMarkedUnread ? 1 : 0);
  return {
    key: `beeper:${chat.id}`,
    source: 'beeper',
    id: chat.id,
    network: net.key,
    networkLabel: net.label,
    color: net.color,
    title: chat.title || participantsTitle(chat) || 'Untitled chat',
    preview: p ? describeMessage(p).replace(/\s+/g, ' ') : '',
    previewSender,
    time: chat.lastActivity || (p && p.timestamp) || null,
    unread,
    incoming: p ? !p.isSender : unread > 0,
    muted: !!chat.isMuted,
    lowPriority: !!chat.isLowPriority,
    pinned: !!chat.isPinned,
    isGroup,
    canReply: !chat.isReadOnly,
  };
}

function messageToView(m) {
  return {
    id: m.id,
    mine: !!m.isSender,
    sender: m.isSender ? 'You' : m.senderName || '',
    text: describeMessage(m),
    deleted: !!m.isDeleted,
    time: m.timestamp || null,
    sortKey: String(m.sortKey || ''),
    status: (m.sendStatus && m.sendStatus.status) || null,
  };
}

function compareMessages(a, b) {
  const ta = Date.parse(a.time) || 0;
  const tb = Date.parse(b.time) || 0;
  if (ta !== tb) return ta - tb;
  if (a.sortKey === b.sortKey) return 0;
  return a.sortKey < b.sortKey ? -1 : 1;
}

class BeeperClient {
  constructor(getConfig) {
    this.getConfig = getConfig;
  }

  async request(method, apiPath, body) {
    const { url, token } = this.getConfig();
    if (!token) throw new BeeperError('NO_TOKEN', 'Add your Beeper access token in Settings.');
    const base = String(url || 'http://localhost:23373').replace(/\/+$/, '');
    let res;
    try {
      res = await fetch(base + apiPath, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      throw new BeeperError(
        'UNREACHABLE',
        'Can’t reach Beeper Desktop. Make sure it’s open and its Desktop API is turned on.'
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw new BeeperError(
        'UNAUTHORIZED',
        'Beeper didn’t accept the token. Make a new one in Beeper (Settings → Developers) and paste it here.'
      );
    }
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.text()).slice(0, 200);
      } catch (_) {
        /* ignore */
      }
      throw new BeeperError('HTTP', `Beeper returned an error (${res.status})${detail ? `: ${detail}` : ''}`);
    }
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  }

  async listChats(limit = 100) {
    const n = Math.min(200, Math.max(1, limit | 0));
    const data = await this.request('GET', `/v1/chats?limit=${n}`);
    const chats = data && Array.isArray(data.items) ? data.items : [];
    return chats.filter((c) => c && c.id && !c.isArchived && !c.mergedIntoChatID).map(chatToItem);
  }

  async listMessages(chatID) {
    const data = await this.request('GET', `/v1/chats/${encodeURIComponent(chatID)}/messages`);
    const items = data && Array.isArray(data.items) ? data.items : [];
    return items
      .filter((m) => m && !m.isHidden && m.type !== 'REACTION')
      .map(messageToView)
      .sort(compareMessages);
  }

  send(chatID, text) {
    return this.request('POST', `/v1/chats/${encodeURIComponent(chatID)}/messages`, { text });
  }

  markRead(chatID) {
    return this.request('POST', `/v1/chats/${encodeURIComponent(chatID)}/read`, {});
  }
}

module.exports = { BeeperClient, BeeperError, chatToItem, messageToView, describeMessage };
