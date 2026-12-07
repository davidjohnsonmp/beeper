'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function listen(channel) {
  return (callback) => {
    const handler = (_event, ...args) => callback(...args);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  };
}

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('inbox', {
  get: call('inbox:get'),
  refresh: call('inbox:refresh'),
  loadThread: call('thread:load'),
  send: call('thread:send'),
  markRead: call('item:markRead'),
  openInMail: call('mail:openInMail'),
  viewing: call('ui:viewing'),

  webNotify: call('web:notify'),
  webUnread: call('web:unread'),
  webOpened: call('web:opened'),

  togglePriority: call('priority:toggle'),
  planDraft: call('plan:draft'),
  listCalendars: call('calendar:list'),
  addEvent: call('calendar:add'),
  dismissSuggestion: call('suggestion:dismiss'),
  listTodos: call('todos:list'),
  addTodo: call('todos:add'),
  completeTodo: call('todos:complete'),

  getSettings: call('settings:get'),
  saveSettings: call('settings:save'),
  openSystemSettings: call('system:openSettings'),
  openLink: call('link:open'),
  copy: call('clipboard:write'),
  openKakao: call('kakao:openApp'),

  onUpdate: listen('inbox:update'),
  onOpen: listen('inbox:open'),
  onCommand: listen('ui:command'),
  onFocus: listen('ui:focus'),
});
