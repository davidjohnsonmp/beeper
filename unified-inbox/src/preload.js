'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function listen(channel) {
  return (callback) => {
    const handler = (_event, ...args) => callback(...args);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  };
}

contextBridge.exposeInMainWorld('inbox', {
  get: () => ipcRenderer.invoke('inbox:get'),
  refresh: () => ipcRenderer.invoke('inbox:refresh'),
  loadThread: (key) => ipcRenderer.invoke('thread:load', key),
  send: (key, text) => ipcRenderer.invoke('thread:send', key, text),
  openInMail: (key) => ipcRenderer.invoke('mail:openInMail', key),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  testBeeper: (token, url) => ipcRenderer.invoke('beeper:test', token, url),
  openSystemSettings: (pane) => ipcRenderer.invoke('system:openSettings', pane),
  openLink: (url) => ipcRenderer.invoke('link:open', url),
  onUpdate: listen('inbox:update'),
  onOpen: listen('inbox:open'),
  onCommand: listen('ui:command'),
});
