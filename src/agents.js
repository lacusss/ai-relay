'use strict';
// Finding each AI's official command-line program and running one task on it.
// The relay only starts the unmodified official programs the user installed and
// signed in to. It never reads, stores or forwards anyone's login.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const isWin = process.platform === 'win32';
const home = os.homedir();
const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');

// ---------------------------------------------------------------- locating

function onPath(names) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = isWin ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').map(e => e.toLowerCase()) : [''];
  for (const name of names) {
    for (const dir of dirs) {
      for (const ext of isWin ? ['.exe', ...exts.filter(e => e !== '.exe')] : ['']) {
        const f = path.join(dir, name + ext);
        try { if (fs.statSync(f).isFile()) return f; } catch {
          // Store apps (Windows Terminal, some AI CLIs) put app-alias links in WindowsApps that stat() cannot read.
          try { if (isWin && fs.lstatSync(f).isSymbolicLink()) return f; } catch {}
        }
      }
    }
  }
  return null;
}

function firstFile(files) {
  for (const f of files) { try { if (fs.statSync(f).isFile()) return f; } catch {} }
  return null;
}

// Codex desktop keeps codex.exe in versioned folders: pick the newest one.
function newestCodexInApp() {
  const root = path.join(localAppData, 'OpenAI', 'Codex', 'bin');
  let best = null;
  try {
    for (const d of fs.readdirSync(root)) {
      const f = path.join(root, d, 'codex.exe');
      try {
        const st = fs.statSync(f);
        if (!best || st.mtimeMs > best.t) best = { f, t: st.mtimeMs };
      } catch {}
    }
  } catch {}
  return best && best.f;
}

const AGENTS = {
  claude: {
    label: 'Claude Code',
    vendor: 'Anthropic',
    strengths: 'hard or critical code, architecture, tricky bugs, careful review, planning',
    install: isWin ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash',
    login: 'claude',
    find: () => onPath(['claude']) || firstFile([
      path.join(home, '.local', 'bin', isWin ? 'claude.exe' : 'claude'),
      path.join(appData, 'npm', 'claude.cmd'),
    ]),
  },
  codex: {
    label: 'Codex',
    vendor: 'OpenAI',
    strengths: 'everyday coding, many routine or bulk edits, simple bugs, code review, generating images',
    install: 'npm install -g @openai/codex',
    login: 'codex login',
    find: () => onPath(['codex']) || newestCodexInApp() || firstFile([path.join(appData, 'npm', 'codex.cmd')]),
  },
  gemini: {
    label: 'Gemini (Antigravity CLI)',
    vendor: 'Google',
    strengths: 'web research with Google Search, reading long documents or PDFs, first drafts and copywriting, second opinions',
    install: isWin ? 'irm https://antigravity.google/cli/install.ps1 | iex' : 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    login: 'agy',
    find: () => onPath(['agy']) || firstFile([
      path.join(home, '.agy', 'bin', isWin ? 'agy.exe' : 'agy'),
      path.join(localAppData, 'agy', 'bin', 'agy.exe'),
    ]),
  },
};

function locate(id, cfg) {
  const a = cfg && cfg.agents && cfg.agents[id];
  if (a && a.path) { try { if (fs.statSync(a.path).isFile()) return a.path; } catch {} }
  return AGENTS[id].find();
}

// ---------------------------------------------------------------- commands

// Build the command for one turn. `mode` is 'write' (may edit files and run
// commands in the folder) or 'read' (look and answer only).
// Returns { args, stdin } — the prompt goes through stdin where the program
// allows it, which avoids Windows command-line quoting and length limits.
function buildCommand(id, { prompt, mode, resumeId, extraArgs = [], promptFile }) {
  if (id === 'claude') {
    const args = ['-p', '--output-format', 'json',
      '--permission-mode', mode === 'write' ? 'acceptEdits' : 'dontAsk'];
    // Read mode: take away the tools that change things, even ones the user pre-approved.
    if (mode === 'read') args.push('--disallowedTools', 'Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell');
    if (resumeId) args.push('--resume', resumeId);
    return { args: [...args, ...extraArgs], stdin: prompt };
  }
  if (id === 'codex') {
    const sandbox = mode === 'write' ? 'workspace-write' : 'read-only';
    const common = ['--json', '--skip-git-repo-check', '-c', `sandbox_mode="${sandbox}"`, ...extraArgs];
    const args = resumeId ? ['exec', 'resume', ...common, resumeId, '-'] : ['exec', ...common, '-'];
    return { args, stdin: prompt };
  }
  if (id === 'gemini') {
    // agy takes the prompt only as an argument. Very long tasks go through a file.
    const text = promptFile ? `Read the task in this file and do it: ${promptFile}` : prompt;
    const args = ['-p=' + text, '--output-format', 'json'];
    if (mode === 'write') args.push('--mode', 'accept-edits');
    if (resumeId) args.push('--conversation', resumeId);
    return { args: [...args, ...extraArgs], stdin: null };
  }
  throw new Error('unknown agent ' + id);
}

// Pull the final reply, conversation id and token use out of each program's output.
function parseOutput(id, stdout) {
  const out = { text: '', sessionId: null, usage: null, error: null };
  if (id === 'claude') {
    const j = lastJson(stdout);
    if (!j) { out.error = 'no JSON output'; return out; }
    out.text = j.result || '';
    out.sessionId = j.session_id || null;
    out.usage = j.usage ? { input: (j.usage.input_tokens || 0) + (j.usage.cache_read_input_tokens || 0) + (j.usage.cache_creation_input_tokens || 0), cached: j.usage.cache_read_input_tokens || 0, output: j.usage.output_tokens || 0 } : null;
    if (j.is_error) out.error = j.result || j.subtype || 'error';
    return out;
  }
  if (id === 'codex') {
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.startsWith('{')) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.type === 'thread.started') out.sessionId = e.thread_id;
      else if (e.type === 'item.completed' && e.item && e.item.type === 'agent_message') out.text = e.item.text || '';
      else if (e.type === 'turn.completed' && e.usage) out.usage = { input: e.usage.input_tokens || 0, cached: e.usage.cached_input_tokens || 0, output: e.usage.output_tokens || 0 };
      else if (e.type === 'turn.failed') out.error = (e.error && e.error.message) || 'turn failed';
      else if (e.type === 'error') out.error = e.message || 'error';
    }
    // Codex may print passing 'error' events (e.g. reconnects) and still finish.
    if (out.text && !/turn failed/.test(out.error || '')) out.error = null;
    return out;
  }
  if (id === 'gemini') {
    const j = lastJson(stdout);
    if (!j) { out.error = 'no JSON output'; return out; }
    out.text = j.response || '';
    out.sessionId = j.conversation_id || null;
    out.usage = j.usage ? { input: j.usage.input_tokens || 0, cached: j.usage.cache_read_tokens || 0, output: j.usage.output_tokens || 0 } : null;
    if (j.status && j.status !== 'SUCCESS') out.error = j.error || j.status;
    // Headless agy skips actions that need approval; say so instead of an empty reply.
    if (Array.isArray(j.denied_actions) && j.denied_actions.length) {
      out.denied = j.denied_actions.map(d => [d.action, d.display || d.target || ''].filter(Boolean).join(': ')).slice(0, 5);
    }
    return out;
  }
  return out;
}

function lastJson(s) {
  const t = s.trim();
  try { return JSON.parse(t); } catch {}
  // Fall back to the last line that parses.
  const lines = t.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue;
    try { return JSON.parse(lines[i]); } catch {}
  }
  return null;
}

// ---------------------------------------------------------------- running

function spawnProgram(exe, args, opts) {
  // npm installs give .cmd shims, which Windows can only start through cmd.exe.
  if (isWin && /\.(cmd|bat)$/i.test(exe)) {
    const q = a => /[\s"&|<>^%]/.test(a) ? '"' + a.replace(/"/g, '""') + '"' : a;
    const line = [exe, ...args].map(q).join(' ');
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], { ...opts, windowsVerbatimArguments: true });
  }
  return spawn(exe, args, opts);
}

function killTree(pid) {
  if (!pid) return;
  try {
    if (isWin) execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-pid, 'SIGKILL');
  } catch {}
}

// Run one turn. Resolves { code, stdout, stderr, timedOut }.
function runTurn(exe, { args, stdin }, { cwd, env, timeoutMs, onSpawn, signal }) {
  return new Promise(resolve => {
    const child = spawnProgram(exe, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: !isWin });
    let stdout = '', stderr = '', timedOut = false, done = false;
    if (onSpawn) onSpawn(child.pid);
    // Decode as UTF-8 streams so characters split across chunks stay whole.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { if (stdout.length < 20e6) stdout += d; });
    child.stderr.on('data', d => { if (stderr.length < 200000) stderr += d; });
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeoutMs);
    const onAbort = () => killTree(child.pid);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const finish = code => {
      if (done) return; done = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ code, stdout, stderr, timedOut });
    };
    child.on('error', err => { stderr += String(err); finish(-1); });
    child.on('close', finish);
    child.stdin.on('error', () => {});
    if (stdin != null) child.stdin.end(stdin); else child.stdin.end();
  });
}

module.exports = { AGENTS, locate, onPath, buildCommand, parseOutput, runTurn, killTree, isWin };
