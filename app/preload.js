'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const names = ['state', 'connect', 'disconnect', 'test', 'openLogin', 'openInstall', 'openSite', 'chooseFolder',
  'setWorkspace', 'finishOnboarding', 'reopenOnboarding', 'openPath', 'history', 'output', 'stop', 'saveConfig','templates', 'setPrefs', 'autoSetup', 'startChat'];

const api = {};
for (const n of names) {
  api[n] = async (...args) => {
    const r = await ipcRenderer.invoke('api:' + n, ...args);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };
}
api.onSetup = cb => ipcRenderer.on('setup', (_e, m) => cb(m));

contextBridge.exposeInMainWorld('relay', api);
