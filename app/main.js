'use strict';
// AI Relay desktop app: the window people use to connect their AIs, watch
// hand-offs and change settings. The relay server itself runs separately (each
// AI program starts it); this app only manages it.

const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// Started by an AI program to serve as the relay (should not happen with
// ELECTRON_RUN_AS_NODE set, but keep it safe).
if (process.argv.includes('serve')) {
  require('../src/server').serve();
} else {
  startApp();
}

function startApp() {
  const store = require('../src/store');
  const { AGENTS, locate, killTree, isWin } = require('../src/agents');
  const setup = require('../src/setup');
  const server = require('../src/server');
  const templates = require('../src/templates');

  if (!app.requestSingleInstanceLock()) { app.quit(); return; }

  const STATE = path.join(store.P.home, 'app-state.json');
  const readState = () => store.readJson(STATE, { agents: {}, workspace: '', onboarded: false });
  const writeState = fn => { const s = readState(); fn(s); store.writeJson(STATE, s); return s; };

  let win;
  function createWindow() {
    win = new BrowserWindow({
      width: 1120, height: 760, minWidth: 820, minHeight: 560,
      title: 'AI Relay',
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1220' : '#f6f7fb',
      autoHideMenuBar: true,
      icon: path.join(__dirname, '..', 'build', 'icon.png'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.loadFile(path.join(__dirname, 'ui', 'index.html'));
    // Links open in the user's browser, never inside the app.
    win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', e => e.preventDefault());
    if (process.env.AI_RELAY_SCREENSHOTS) win.webContents.once('did-finish-load', () => screenshots(process.env.AI_RELAY_SCREENSHOTS));
  }

  // Test helper: save a picture of every page, then quit.
  async function screenshots(dir) {
    fs.mkdirSync(dir, { recursive: true });
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const js = code => win.webContents.executeJavaScript(code);
    const shot = async name => { await wait(2200); fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
    await wait(1500);
    for (let step = 1; step <= 4; step++) {
      if (await js("!document.getElementById('wizard').classList.contains('hidden')")) {
        await shot('wizard-' + step);
        if (step < 4) await js(`(document.querySelector('[data-wz=usews]') || document.querySelector('[data-wz=next]')).click()`);
      }
    }
    await js("document.querySelector('[data-wz=done]') && document.querySelector('[data-wz=done]').click()");
    for (const p of ['overview', 'history', 'try', 'settings']) {
      await js(`document.querySelector('.nav[data-page=${p}]').click()`);
      await shot(p);
    }
    await js("document.querySelector('.nav[data-page=history]').click()");
    await wait(600);
    if (await js("!!document.querySelector('tr[data-row]')")) { await js("document.querySelector('tr[data-row]').click()"); await shot('history-detail'); }
    app.quit();
  }

  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    // Keep the relay copy AI programs start up to date with this app's version.
    try { if (readState().onboarded) setup.relayCommand(); } catch {}
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());

  // ------------------------------------------------------------ helpers

  const AGENT_INFO = {
    claude: { site: 'https://claude.com/claude-code', loginArgs: ['auth', 'login'], plan: 'Claude Pro / Max' },
    codex: { site: 'https://developers.openai.com/codex/cli', loginArgs: ['login'], plan: 'ChatGPT Plus / Pro' },
    gemini: { site: 'https://antigravity.google/cli', loginArgs: [], plan: 'Google AI Pro / Ultra' },
  };

  // Open a visible terminal window the user can read and type into.
  function openTerminal(title, command) {
    if (isWin) {
      // A detached console program gets its own new console window.
      const child = spawn('powershell.exe', ['-NoExit', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
        `$Host.UI.RawUI.WindowTitle = ${psQuote(title)}; ${command}`], { detached: true, stdio: 'ignore' });
      child.unref();
    } else if (process.platform === 'darwin') {
      spawn('osascript', ['-e', `tell application "Terminal" to do script ${JSON.stringify(command)}`], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('x-terminal-emulator', ['-e', 'bash', '-lc', command + '; exec bash'], { detached: true, stdio: 'ignore' }).unref();
    }
  }
  const psQuote = s => "'" + String(s).replace(/'/g, "''") + "'";

  function jobsHistory(limit = 300) {
    let lines = [];
    try { lines = fs.readFileSync(store.P.log, 'utf8').trim().split('\n'); } catch {}
    const byJob = new Map();
    for (const l of lines.slice(-limit * 2)) {
      let e; try { e = JSON.parse(l); } catch { continue; }
      const j = byJob.get(e.job) || { job: e.job };
      if (e.event === 'start') Object.assign(j, { started: e.time, caller: e.caller, agent: e.agent, mode: e.mode, cwd: e.cwd, task: e.task, status: 'running' });
      else if (e.event === 'end') Object.assign(j, { ended: e.time, status: e.status, secs: e.secs, usage: e.usage, resumed: e.resumed, agent: j.agent || e.agent, caller: j.caller || e.caller });
      byJob.set(e.job, j);
    }
    const live = new Set(store.liveJobs().map(j => j.id));
    return [...byJob.values()]
      .map(j => (j.status === 'running' && !live.has(j.job) ? { ...j, status: 'lost' } : j))
      .filter(j => j.started)
      .reverse()
      .slice(0, limit);
  }

  // ------------------------------------------------------------ API for the window

  let lastState = null;
  const api = {
    async state(light) {
      const cfg = store.loadConfig();
      const st = readState();
      // Light refresh (the 4-second timer): skip asking each AI program again.
      if (light && lastState) {
        return { ...lastState, config: cfg, workspace: st.workspace || '', onboarded: !!st.onboarded,
          running: store.liveJobs(), lastHour: store.callsInLastHour() };
      }
      const agents = [];
      await Promise.all(Object.keys(AGENTS).map(async id => {
        const exe = locate(id, cfg);
        agents.push({
          id, label: AGENTS[id].label, vendor: AGENTS[id].vendor, strengths: AGENTS[id].strengths,
          install: AGENTS[id].install, plan: AGENT_INFO[id].plan, site: AGENT_INFO[id].site,
          path: exe || '', installed: !!exe,
          connected: exe ? await setup.isRegistered(id, exe) : false,
          enabled: cfg.agents[id] ? cfg.agents[id].enabled !== false : true,
          signedIn: st.agents[id] ? st.agents[id].signedIn : null,
          checked: st.agents[id] ? st.agents[id].checked : null,
        });
      }));
      agents.sort((a, b) => Object.keys(AGENTS).indexOf(a.id) - Object.keys(AGENTS).indexOf(b.id));
      return lastState = {
        version: app.getVersion(), locale: app.getLocale(), platform: process.platform,
        agents, config: cfg, workspace: st.workspace || '', onboarded: !!st.onboarded,
        defaultWorkspace: path.join(os.homedir(), 'AI-Workspace'),
        running: store.liveJobs(), lastHour: store.callsInLastHour(), home: store.P.home,
      };
    },
    async connect(id) {
      const exe = locate(id, store.loadConfig());
      if (!exe) return { ok: false, message: 'not installed' };
      const cmd = setup.relayCommand();
      const r = await setup.register(id, exe, cmd);
      setup.cleanOldCopies(cmd[0]);
      return { ok: r && r.code === 0, message: r ? r.out.trim().split(/\r?\n/).slice(-3).join('\n') : '' };
    },
    async disconnect(id) {
      const exe = locate(id, store.loadConfig());
      if (!exe) return { ok: true };
      const r = await setup.unregister(id, exe);
      return { ok: r.code === 0, message: r.out.trim() };
    },
    async test(id) {
      const exe = locate(id, store.loadConfig());
      if (!exe) return { ok: false, why: 'not installed' };
      const r = await setup.signedIn(id, exe);
      writeState(s => { s.agents[id] = { signedIn: r.ok, checked: new Date().toISOString() }; });
      return r;
    },
    openLogin(id) {
      const exe = locate(id, store.loadConfig());
      if (!exe) return false;
      const args = AGENT_INFO[id].loginArgs.map(psQuote).join(' ');
      openTerminal(`${AGENTS[id].label} sign in`, `& ${psQuote(exe)} ${args}`);
      return true;
    },
    openInstall(id) {
      if (!isWin) { openTerminal(`Install ${AGENTS[id].label}`, AGENTS[id].install); return true; }
      openTerminal(`Install ${AGENTS[id].label}`, AGENTS[id].install + "; Write-Host ''; Write-Host 'Done. You can close this window and go back to AI Relay.'");
      return true;
    },
    openSite(id) { shell.openExternal(AGENT_INFO[id].site); return true; },
    async chooseFolder(def) {
      const r = await dialog.showOpenDialog(win, { defaultPath: def || os.homedir(), properties: ['openDirectory', 'createDirectory'] });
      return r.canceled ? null : r.filePaths[0];
    },
    setWorkspace(dir) {
      store.ensureDir(dir);
      const created = setup.createWorkspace(dir);
      writeState(s => { s.workspace = dir; });
      return { dir, created };
    },
    finishOnboarding() { writeState(s => { s.onboarded = true; }); return true; },
    reopenOnboarding() { writeState(s => { s.onboarded = false; }); return true; },
    openPath(p) { return shell.openPath(p); },
    history() { return jobsHistory(); },
    output(job) {
      if (!/^[a-z0-9]+$/.test(job)) return '';
      try { return fs.readFileSync(path.join(store.P.outputs, job + '.txt'), 'utf8'); } catch { return ''; }
    },
    stop(job) {
      const j = store.liveJobs().find(x => x.id === job);
      if (j && j.workerPid) { killTree(j.workerPid); return true; }
      return false;
    },
    saveConfig(patch) {
      const cfg = store.loadConfig();
      for (const k of ['maxCallsPerHour', 'maxConcurrent', 'timeoutMinutes', 'maxReplyChars']) {
        if (patch[k] !== undefined) { const n = Math.round(Number(patch[k])); if (n >= 1 && n <= 100000) cfg[k] = n; }
      }
      if (patch.writeHandoff !== undefined) cfg.writeHandoff = !!patch.writeHandoff;
      if (patch.agents) for (const [id, a] of Object.entries(patch.agents)) {
        if (!cfg.agents[id]) continue;
        if (a.enabled !== undefined) cfg.agents[id].enabled = !!a.enabled;
        if (a.path !== undefined) cfg.agents[id].path = String(a.path);
      }
      store.saveConfig(cfg);
      return cfg;
    },
    async tryTask({ agent, task, mode, cwd }) {
      const sender = win && win.webContents;
      return server.delegate({ agent, task, mode, cwd, new_conversation: false }, {
        caller: 'app',
        progress: m => { if (sender && !sender.isDestroyed()) sender.send('progress', m); },
      });
    },
    templates() { return templates.files(/^zh/i.test(app.getLocale())); },
  };

  for (const [name, fn] of Object.entries(api)) {
    ipcMain.handle('api:' + name, async (_e, ...args) => {
      try { return { ok: true, value: await fn(...args) }; }
      catch (e) { return { ok: false, error: String(e && e.message || e) }; }
    });
  }
}
