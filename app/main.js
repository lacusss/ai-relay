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
  const { AGENTS, locate, killTree, isWin, onPath } = require('../src/agents');
  const setup = require('../src/setup');
  const server = require('../src/server');
  const templates = require('../src/templates');

  // Screenshot tests run beside the user's own copy, with their own browser data.
  if (process.env.AI_RELAY_SCREENSHOTS) app.setPath('userData', path.join(store.P.home, 'test-userdata'));
  else if (!app.requestSingleInstanceLock()) { app.quit(); return; }

  const STATE = path.join(store.P.home, 'app-state.json');
  const readState = () => ({ agents: {}, workspace: '', onboarded: false, ...store.readJson(STATE, {}) });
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
    win.webContents.on('console-message', e => console.log('[page]', e.message));
    try { await walk(); } catch (e) { console.error('screenshots:', e); }
    app.quit();
  }
  async function walk() {
    const dir = process.env.AI_RELAY_SCREENSHOTS;
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const js = code => win.webContents.executeJavaScript(code);
    const shot = async (name, ms = 1200) => { await wait(ms); fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
    // Wait for the first screen: the setup checklist or a page.
    for (let i = 0; i < 120 && !(await js("!!document.querySelector('.setup-list, #main > *')")); i++) await wait(250);
    if (await js("!!document.querySelector('.setup-list')")) {
      await shot('setup-running', 200);
      for (let i = 0; i < 160 && !(await js("!!document.getElementById('setupClose')")); i++) await wait(250);
      await shot('setup-done', 400);
      await js("document.getElementById('setupClose').click()");
    }
    for (const theme of ['light', 'dark']) {
      await js(`document.querySelector('[data-theme-set=${theme}]').click()`);
      await wait(500);
      for (const p of ['home', 'overview', 'history', 'settings']) {
        await js(`document.querySelector('.nav[data-page=${p}]').click()`);
        await shot(p + '-' + theme);
      }
    }
    await js("const s = document.querySelector('#langSel'); s.value = 'en'; s.dispatchEvent(new Event('change', { bubbles: true }))");
    await wait(500);
    await js("document.querySelector('.nav[data-page=home]').click()");
    await shot('home-en');
    if (process.env.AI_RELAY_TEST_CHAT) {
      await js(`relay.startChat({ agent: 'codex', prompt: ${JSON.stringify(process.env.AI_RELAY_TEST_CHAT)} })`);
      await wait(6000);
    }
  }

  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    // Keep the relay copy AI programs start up to date with this app's version.
    try { if (readState().onboarded) setup.relayCommand(); } catch {}
    nativeTheme.themeSource = ['light', 'dark'].includes(readState().theme) ? readState().theme : 'system';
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

  // Open an AI program for the user to talk to, in a terminal in `cwd`.
  // The script goes in base64 so quotes and Chinese text survive unchanged.
  function openInteractive(title, exe, args, cwd) {
    // Windows PowerShell 5 drops double quotes inside arguments to programs; use typographic ones.
    const safe = args.map(a => psQuote(String(a).replace(/"/g, '”')));
    const script = `$Host.UI.RawUI.WindowTitle = ${psQuote(title)}; Set-Location -LiteralPath ${psQuote(cwd)}; & ${psQuote(exe)} ${safe.join(' ')}`;
    if (!isWin) return openTerminal(title, `cd ${JSON.stringify(cwd)} && ${JSON.stringify(exe)} ${args.map(a => JSON.stringify(a)).join(' ')}`);
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const wt = onPath(['wt']);
    const ps = ['powershell.exe', '-NoExit', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded];
    // Windows Terminal looks nicer and handles Chinese better; fall back to a plain console.
    const child = wt
      ? spawn(wt, ['-w', 'new', '--title', title.replace(/;/g, ','), '-d', cwd, ...ps], { detached: true, stdio: 'ignore' })
      : spawn(ps[0], ps.slice(1), { detached: true, stdio: 'ignore', cwd });
    child.unref();
  }

  // Links the desktop apps register for "new conversation in this folder, with this text".
  // Claude: documented at support.claude.com ("Open Claude Desktop with a link"); the text is
  // filled in, not sent, and Claude asks once whether to trust the folder.
  // Codex: the app's own codex://threads/new link (path + prompt).
  const DESKTOP = {
    claude: { scheme: 'claude', url: (dir, q) => 'claude://code/new?' + new URLSearchParams({ folder: dir, ...(q ? { q } : {}) }) },
    codex: { scheme: 'codex', url: (dir, q) => 'codex://threads/new?' + new URLSearchParams({ path: dir, ...(q ? { prompt: q } : {}) }) },
  };
  const hasDesktopApp = id => !!(DESKTOP[id] && app.getApplicationNameForProtocol(DESKTOP[id].scheme + '://'));
  const desktopLink = (id, dir, q) => (hasDesktopApp(id) ? DESKTOP[id].url(dir, q) : null);

  const INTERACTIVE = {
    claude: p => (p ? [p] : []),
    codex: p => (p ? [p] : []),
    gemini: p => (p ? ['-i=' + p] : []),
  };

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
          prefs: { lang: st.lang || 'auto', theme: st.theme || 'system', dispatcher: st.dispatcher || '', openIn: st.openIn === 'terminal' ? 'terminal' : 'app' },
          running: store.liveJobs(), lastHour: store.callsInLastHour() };
      }
      const agents = [];
      await Promise.all(Object.keys(AGENTS).map(async id => {
        const exe = locate(id, cfg);
        agents.push({
          id, label: AGENTS[id].label, vendor: AGENTS[id].vendor, strengths: AGENTS[id].strengths,
          install: AGENTS[id].install, plan: AGENT_INFO[id].plan, site: AGENT_INFO[id].site,
          path: exe || '', installed: !!exe, desktop: hasDesktopApp(id),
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
        prefs: { lang: st.lang || 'auto', theme: st.theme || 'system', dispatcher: st.dispatcher || '', openIn: st.openIn === 'terminal' ? 'terminal' : 'app' },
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
    setPrefs(p) {
      writeState(s => {
        if (['auto', 'zh', 'en'].includes(p.lang)) s.lang = p.lang;
        if (['system', 'light', 'dark'].includes(p.theme)) { s.theme = p.theme; nativeTheme.themeSource = p.theme; }
        if (p.dispatcher && AGENTS[p.dispatcher]) s.dispatcher = p.dispatcher;
        if (['app', 'terminal'].includes(p.openIn)) s.openIn = p.openIn;
      });
      return true;
    },
    // First launch: do everything that needs no decision from the user.
    async autoSetup() {
      const send = (step, status, extra = {}) => { if (win && !win.isDestroyed()) win.webContents.send('setup', { step, status, ...extra }); };
      // Screenshot tests walk through the steps without touching real AI settings.
      const fake = !!process.env.AI_RELAY_SCREENSHOTS;
      const pause = ms => new Promise(r => setTimeout(r, ms));
      const cfg = store.loadConfig();
      send('find', 'working');
      const found = Object.keys(AGENTS).filter(id => locate(id, cfg));
      send('find', 'done', { found });
      for (const id of found) {
        if (cfg.agents[id] && cfg.agents[id].enabled === false) continue;
        send('connect:' + id, 'working');
        const r = fake ? (await pause(400), { ok: true }) : await api.connect(id).catch(e => ({ ok: false, message: e.message }));
        send('connect:' + id, r.ok ? 'done' : 'failed', { message: r.message });
      }
      send('workspace', 'working');
      const st = readState();
      const dir = st.workspace || path.join(os.homedir(), 'AI-Workspace');
      try { if (!fake) api.setWorkspace(dir); send('workspace', 'done', { dir }); } catch (e) { send('workspace', 'failed', { message: e.message }); }
      await Promise.all(found.map(async id => {
        send('login:' + id, 'working');
        const r = fake ? (await pause(1500), { ok: true }) : await api.test(id).catch(e => ({ ok: false, why: e.message }));
        send('login:' + id, r.ok ? 'done' : 'failed', { message: r.why });
      }));
      writeState(s => { s.onboarded = true; });
      return true;
    },
    // Open the chosen AI in the shared folder with a fresh conversation.
    // Prefers the AI's own desktop app (Claude, Codex) through its official link;
    // otherwise, or when the user chose "terminal", opens the command-line program.
    async startChat({ agent, prompt }) {
      if (!AGENTS[agent]) throw new Error('unknown AI');
      const st = readState();
      const dir = st.workspace || path.join(os.homedir(), 'AI-Workspace');
      store.ensureDir(dir);
      writeState(s => { s.dispatcher = agent; });
      const text = (prompt || '').trim();
      const link = st.openIn !== 'terminal' && desktopLink(agent, dir, text);
      if (link) { await shell.openExternal(link); return { dir, via: 'app' }; }
      const exe = locate(agent, store.loadConfig());
      if (!exe) throw new Error(AGENTS[agent].label + ' is not installed');
      openInteractive('AI Relay · ' + AGENTS[agent].label, exe, INTERACTIVE[agent](text), dir);
      return { dir, via: 'terminal' };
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
