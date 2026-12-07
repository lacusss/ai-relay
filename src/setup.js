'use strict';
// `ai-relay setup`: find the AI programs, plug the relay into each, check that
// each one is signed in, and create the shared workspace. Safe to run again.

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const store = require('./store');
const { AGENTS, locate, buildCommand, parseOutput, runTurn, isWin } = require('./agents');
const templates = require('./templates');

const zh = /^zh/i.test(Intl.DateTimeFormat().resolvedOptions().locale || '') || /^zh/i.test(process.env.LANG || '');
const T = (a, b) => (zh ? a : b);
const ok = s => console.log('  \x1b[32m✓\x1b[0m ' + s);
const bad = s => console.log('  \x1b[31m✗\x1b[0m ' + s);
const info = s => console.log('    ' + s);
const title = s => console.log('\n\x1b[1m' + s + '\x1b[0m');

// ------------------------------------------------------------------ helpers

function run(exe, args, { input, timeoutMs = 60000 } = {}) {
  return new Promise(resolve => {
    let child;
    if (isWin && /\.(cmd|bat)$/i.test(exe)) {
      const q = a => /[\s"&|<>^%]/.test(a) ? '"' + a.replace(/"/g, '""') + '"' : a;
      child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + [exe, ...args].map(q).join(' ') + '"'], { windowsHide: true, windowsVerbatimArguments: true });
    } else {
      child = spawn(exe, args, { windowsHide: true });
    }
    let out = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('error', e => { clearTimeout(timer); resolve({ code: -1, out: String(e) }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, out }); });
    child.stdin.on('error', () => {});
    child.stdin.end(input || '');
  });
}

function ask(question, def) {
  if (!process.stdin.isTTY) return Promise.resolve(def);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(res => rl.question(question, a => { rl.close(); res(a.trim() || def); }));
}

function isSea() {
  try { return require('node:sea').isSea(); } catch { return false; }
}

// The command each AI program will start to reach the relay. The program is
// first copied to a fixed place (%USERPROFILE%\.ai-relay), so it keeps working
// after the download or the npx cache is deleted.
function relayCommand() {
  const ext = isWin ? '.exe' : '';
  if (isSea()) {
    store.ensureDir(store.P.bin);
    const self = path.resolve(process.execPath);
    if (self.toLowerCase().startsWith(path.resolve(store.P.bin).toLowerCase() + path.sep)) return [self, 'serve'];
    let target = path.join(store.P.bin, 'ai-relay' + ext);
    try { fs.unlinkSync(target); } catch {}
    // Still in use by an AI program that is open: install beside it under a new name.
    if (fs.existsSync(target)) target = path.join(store.P.bin, `ai-relay-${Date.now()}${ext}`);
    fs.copyFileSync(process.execPath, target);
    if (!isWin) fs.chmodSync(target, 0o755);
    return withEnv([target, 'serve'], {});
  }
  // Running from source (node / npx) or inside the desktop app: copy the
  // scripts out (the app keeps them in an archive other programs can't read).
  const app = copyScripts();
  if (process.versions.electron) {
    // The desktop app's own program doubles as Node.js for the relay.
    return withEnv([process.execPath, path.join(app, 'bin', 'ai-relay.js'), 'serve'], { ELECTRON_RUN_AS_NODE: '1' });
  }
  return withEnv([process.execPath, path.join(app, 'bin', 'ai-relay.js'), 'serve'], {});
}

function withEnv(cmd, env) { cmd.env = env; return cmd; }

function copyScripts() {
  const app = path.join(store.P.home, 'app');
  const src = path.resolve(__dirname, '..');
  if (src.toLowerCase() === path.resolve(app).toLowerCase()) return app;
  for (const dir of ['bin', 'src']) {
    store.ensureDir(path.join(app, dir));
    for (const f of fs.readdirSync(path.join(src, dir))) {
      if (f.endsWith('.js')) fs.writeFileSync(path.join(app, dir, f), fs.readFileSync(path.join(src, dir, f)));
    }
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: pkg.name, version: pkg.version }));
  return app;
}

// After every AI points at the new copy, remove older copies nobody uses.
function cleanOldCopies(keep) {
  let files = [];
  try { files = fs.readdirSync(store.P.bin); } catch { return; }
  for (const f of files) {
    const full = path.join(store.P.bin, f);
    if (/^ai-relay(-\d+)?(\.exe)?$/i.test(f) && full.toLowerCase() !== String(keep).toLowerCase()) { try { fs.unlinkSync(full); } catch {} }
  }
}

// ------------------------------------------------------------------ plugging in

async function register(id, exe, cmd) {
  const envPairs = Object.entries(cmd.env || {}).map(([k, v]) => k + '=' + v);
  if (id === 'claude') {
    await run(exe, ['mcp', 'remove', 'ai-relay', '-s', 'user']);
    return run(exe, ['mcp', 'add', '-s', 'user', 'ai-relay', ...envPairs.flatMap(e => ['-e', e]), '--', ...cmd]);
  }
  if (id === 'codex') {
    await run(exe, ['mcp', 'remove', 'ai-relay']);
    const r = await run(exe, ['mcp', 'add', 'ai-relay', ...envPairs.flatMap(e => ['--env', e]), '--', ...cmd]);
    if (r.code === 0) codexTimeout();
    return r;
  }
  if (id === 'gemini') {
    await run(exe, ['mcp', 'remove', 'ai-relay']);
    return run(exe, ['mcp', 'add', ...envPairs.flatMap(e => ['--env', e]), 'ai-relay', '--', ...cmd]);
  }
}

// Is the relay plugged into this AI program? Read its own settings file.
async function isRegistered(id, exe) {
  try {
    if (id === 'claude') {
      const j = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8'));
      return !!(j.mcpServers && j.mcpServers['ai-relay']);
    }
    if (id === 'codex') {
      const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml');
      return /^\[mcp_servers\.(?:ai-relay|"ai-relay")\]\s*$/m.test(fs.readFileSync(file, 'utf8'));
    }
    if (id === 'gemini') {
      const r = await run(exe, ['mcp', 'list'], { timeoutMs: 20000 });
      return /^ai-relay\s/m.test(r.out);
    }
  } catch {}
  return false;
}

async function unregister(id, exe) {
  if (id === 'claude') return run(exe, ['mcp', 'remove', 'ai-relay', '-s', 'user']);
  return run(exe, ['mcp', 'remove', 'ai-relay']);
}

// Codex stops waiting for a tool after 60 s by default; a hand-off can take
// many minutes, so give the relay a longer limit in Codex's own config.
function codexTimeout() {
  const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml');
  let s; try { s = fs.readFileSync(file, 'utf8'); } catch { return; }
  const header = /^\[mcp_servers\.(?:ai-relay|"ai-relay")\]\s*$/m;
  const m = header.exec(s);
  if (!m) return;
  const start = m.index + m[0].length;
  const nextSection = s.slice(start).search(/^\[/m);
  const end = nextSection < 0 ? s.length : start + nextSection;
  const section = s.slice(start, end);
  const secs = store.loadConfig().timeoutMinutes * 60 + 60;
  let next = section;
  const put = (key, value) => {
    const re = new RegExp('^' + key + '\\s*=.*$', 'm');
    next = re.test(next) ? next.replace(re, key + ' = ' + value) : '\n' + key + ' = ' + value + next;
  };
  put('tool_timeout_sec', String(secs));
  // Codex passes only some environment variables on to tools. Let ours through,
  // so a Codex the relay started knows it is a helper.
  put('env_vars', '["AI_RELAY_DEPTH"]');
  const tmp = file + '.ai-relay.tmp';
  fs.writeFileSync(tmp, s.slice(0, start) + next + s.slice(end));
  fs.renameSync(tmp, file);
}

async function signedIn(id, exe) {
  const cmd = buildCommand(id, { prompt: 'Reply with just the word PONG.', mode: 'read', extraArgs: [] });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-relay-'));
  const r = await runTurn(exe, cmd, { cwd: tmp, env: { ...process.env, AI_RELAY_DEPTH: '1' }, timeoutMs: 180000 });
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  const p = parseOutput(id, r.stdout);
  return { ok: /pong/i.test(p.text || ''), why: p.error || (r.timedOut ? 'timeout' : (r.stderr || r.stdout).trim().split(/\r?\n/).slice(-2).join(' ')) };
}

// ------------------------------------------------------------------ workspace

function createWorkspace(dir) {
  const created = [];
  for (const [rel, content] of Object.entries(templates.files(zh))) {
    const f = path.join(dir, rel);
    if (fs.existsSync(f)) continue; // never overwrite the user's files
    store.ensureDir(path.dirname(f));
    fs.writeFileSync(f, content);
    created.push(rel);
  }
  return created;
}

// ------------------------------------------------------------------ commands

async function setup(argv) {
  const quick = argv.includes('--yes') || argv.includes('-y');
  const skipTest = argv.includes('--no-test');
  console.log('\x1b[1m' + T('AI Relay 设置（多 AI 协作）', 'AI Relay setup') + '\x1b[0m');
  console.log(T('让你电脑上的几个 AI 互相派活、一起干活。只使用你自己安装和登录的官方程序，不碰你的账号密码。',
    'Lets the AI programs on this PC hand work to each other. It only starts the official programs you installed and signed in to; it never touches your logins.'));

  const cfg = store.loadConfig();
  store.saveConfig(cfg);

  title(T('1. 查找电脑上的 AI', '1. Finding AI programs'));
  const found = {};
  for (const id of Object.keys(AGENTS)) {
    const a = AGENTS[id];
    const exe = locate(id, cfg);
    if (exe) { found[id] = exe; ok(`${a.label}  ${exe}`); }
    else {
      bad(`${a.label}  ${T('没找到', 'not found')}`);
      info(T('想用它的话，在 PowerShell 里运行：', 'To add it, run in PowerShell:') + ` ${a.install}`);
      info(T('装好后运行一次 ', 'Then run ') + `${a.login}` + T(' 登录，再重新运行本设置。', ' once to sign in, and run this setup again.'));
    }
  }
  if (!Object.keys(found).length) {
    console.log('\n' + T('没有找到任何 AI 程序，先装一个再来。', 'No AI programs found. Install one first.'));
    return finish();
  }

  title(T('2. 把 AI Relay 接到每个 AI 上', '2. Plugging AI Relay into each AI'));
  const cmd = relayCommand();
  for (const [id, exe] of Object.entries(found)) {
    const r = await register(id, exe, cmd);
    if (r && r.code === 0) ok(AGENTS[id].label);
    else { bad(AGENTS[id].label + T(' 接入失败：', ' failed: ') + (r ? r.out.trim().split(/\r?\n/).slice(-2).join(' ') : '')); }
  }

  cleanOldCopies(cmd[0]);

  if (!skipTest) {
    title(T('3. 检查每个 AI 是否已登录（每个发一句很短的话，几乎不耗额度）', '3. Checking each AI is signed in (one tiny message each)'));
    await Promise.all(Object.entries(found).map(async ([id, exe]) => {
      const r = await signedIn(id, exe);
      if (r.ok) ok(AGENTS[id].label + T(' 可以用', ' works'));
      else {
        bad(AGENTS[id].label + T(' 没有回应：', ' did not answer: ') + (r.why || '').slice(0, 200));
        info(T('多半是还没登录。打开 PowerShell 运行 ', 'Probably not signed in. Open PowerShell, run ') + AGENTS[id].login + T('，按提示登录后再运行本设置。', ', sign in, then run this setup again.'));
      }
    }));
  }

  title(T(`${skipTest ? 3 : 4}. 共享工作文件夹`, `${skipTest ? 3 : 4}. Shared workspace`));
  const def = path.join(os.homedir(), 'AI-Workspace');
  const dir = quick ? def : await ask(T(`放在哪里？直接按回车用 ${def}：`, `Where? Press Enter for ${def}: `), def);
  store.ensureDir(dir);
  const created = createWorkspace(dir);
  ok(dir + (created.length ? T('  新建了：', '  created: ') + created.join('、') : T('  （已存在，没有改动你的文件）', '  (already there; your files were left as they are)')));

  title(T('完成！', 'Done!'));
  console.log(T(
    `以后在这个文件夹里打开任何一个 AI（比如 Claude Code），直接跟它说就行，例如：\n` +
    `  “让 Codex 帮我把这些文件的错别字都改掉”\n  “让 Gemini 查一下……，把要点告诉我”\n` +
    `它会自己用 AI Relay 派活，并把结果拿回来。已经打开的 AI 程序要重启一下才能用上。\n` +
    `查看状态和记录：ai-relay status    设置上限：编辑 ${store.P.config}`,
    `Open any AI in that folder (for example Claude Code) and just ask, e.g.\n` +
    `  "Have Codex fix the typos in these files"\n  "Ask Gemini to research … and give me the key points"\n` +
    `It hands the work over with AI Relay and brings the result back. Restart AI programs that were already open.\n` +
    `Status and history: ai-relay status    Limits: edit ${store.P.config}`));
  return finish();
}

async function finish() {
  // When started by double-click, keep the window open so the user can read it.
  if (process.stdin.isTTY && !process.env.AI_RELAY_NO_PAUSE && isSea()) await ask(T('\n按回车键关闭。', '\nPress Enter to close.'), '');
}

async function uninstall() {
  const cfg = store.loadConfig();
  for (const id of Object.keys(AGENTS)) {
    const exe = locate(id, cfg);
    if (!exe) continue;
    const r = await unregister(id, exe);
    (r.code === 0 ? ok : bad)(AGENTS[id].label);
  }
  console.log(T(`已从各个 AI 上拔掉。设置和记录还在 ${store.P.home}，不需要可以手动删除。`,
    `Unplugged from each AI. Settings and history remain in ${store.P.home}; delete it if you like.`));
  return finish();
}

function status() {
  const cfg = store.loadConfig();
  title('AI Relay');
  for (const id of Object.keys(AGENTS)) {
    const exe = locate(id, cfg);
    const on = cfg.agents[id] && cfg.agents[id].enabled !== false;
    (exe && on ? ok : bad)(`${AGENTS[id].label}  ${exe ? (on ? exe : T('已关闭', 'turned off')) : T('没安装', 'not installed')}`);
  }
  console.log(T(`\n上限：每小时 ${cfg.maxCallsPerHour} 次，同时 ${cfg.maxConcurrent} 个，每个最多 ${cfg.timeoutMinutes} 分钟。本小时已用 ${store.callsInLastHour()} 次。`,
    `\nLimits: ${cfg.maxCallsPerHour}/hour, ${cfg.maxConcurrent} at once, ${cfg.timeoutMinutes} min each. Used this hour: ${store.callsInLastHour()}.`));
  const jobs = store.liveJobs();
  if (jobs.length) {
    title(T('正在进行', 'Running'));
    for (const j of jobs) info(`${j.caller || '?'} → ${j.agent}  ${j.cwd}  ${T('开始于', 'since')} ${j.started}`);
  }
  let lines = [];
  try { lines = fs.readFileSync(store.P.log, 'utf8').trim().split('\n').slice(-20); } catch {}
  const ends = lines.map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(e => e && e.event === 'end').slice(-10);
  if (ends.length) {
    title(T('最近的派活', 'Recent hand-offs'));
    for (const e of ends) {
      const u = e.usage ? ` · in ${e.usage.input}${e.usage.cached ? `/${e.usage.cached} cached` : ''} out ${e.usage.output}` : '';
      info(`${localTime(e.time)}  ${e.caller || '?'} → ${e.agent}  ${e.status}  ${e.secs}s${u}`);
    }
  }
}

function localTime(iso) {
  const d = new Date(iso), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

module.exports = { setup, uninstall, status, relayCommand, register, unregister, isRegistered, signedIn, createWorkspace, cleanOldCopies, run };
