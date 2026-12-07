'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const names = ['state', 'connect', 'disconnect', 'test', 'openLogin', 'openInstall', 'openSite', 'chooseFolder',
  'setWorkspace', 'finishOnboarding', 'reopenOnboarding', 'openPath', 'history', 'output', 'stop', 'saveConfig', 'tryTask', 'templates'];

const api = {};
for (const n of names) {
  api[n] = async (...args) => {
    const r = await ipcRenderer.invoke('api:' + n, ...args);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };
}
api.onProgress = cb => ipcRenderer.on('progress', (_e, m) => cb(m));

contextBridge.exposeInMainWorld('relay', api);
