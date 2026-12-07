'use strict';
// The relay's MCP server (stdio). Every AI program on the PC registers it, and
// gets one tool, `delegate`, that hands a task straight to another AI and returns
// that AI's short reply. Messages go program to program: nothing is written to a
// file for the other side to read back, and the bookkeeping is done here, not by
// the AIs, so it costs no AI quota.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const store = require('./store');
const { AGENTS, locate, buildCommand, parseOutput, runTurn, isWin } = require('./agents');
const VERSION = require('../package.json').version;

const zh = /^zh/i.test(Intl.DateTimeFormat().resolvedOptions().locale || '') || /^zh/i.test(process.env.LANG || '');

// ------------------------------------------------------------ JSON-RPC over stdio

function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }
function reply(id, result) { send({ jsonrpc: '2.0', id, result }); }
function fail(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }); }

let caller = null;          // which AI is talking to us (claude / codex / gemini)
let clientName = '';        // what it called itself in initialize
let nestedCache = null;     // are we running inside a job the relay started?
const aborts = new Map();   // request id -> AbortController

function callerFrom(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('claude')) return 'claude';
  if (n.includes('codex')) return 'codex';
  if (n.includes('antigravity') || n.includes('agy') || n.includes('gemini')) return 'gemini';
  return null;
}

// A helper the relay started must not hand work on (no chains, no loops).
// Fast check: an environment variable we set on helpers. Codex does not pass
// every variable through to its tools, so also check whether any parent process
// is a helper the relay is running right now.
function isNested() {
  if (Number(process.env.AI_RELAY_DEPTH || 0) >= 1) return true;
  if (nestedCache !== null) return nestedCache;
  const jobs = store.liveJobs();
  const helperPids = new Set(jobs.map(j => j.workerPid).filter(Boolean));
  if (!helperPids.size) return false; // nothing running: cannot be nested (don't cache)
  nestedCache = ancestors().some(a => helperPids.has(a.pid));
  return nestedCache;
}

// Parent processes of this server, nearest first: [{ pid, name }].
let ancestorsCache = null;
function ancestors() {
  if (ancestorsCache) return ancestorsCache;
  const info = new Map();
  try {
    if (isWin) {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }'],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 });
      for (const line of out.split(/\r?\n/)) {
        const m = /^(\d+)\s+(\d+)\s+(.*)$/.exec(line.trim());
        if (m) info.set(Number(m[1]), { ppid: Number(m[2]), name: m[3] });
      }
    } else {
      const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8' });
      for (const line of out.split('\n')) {
        const m = /^(\d+)\s+(\d+)\s+(.*)$/.exec(line.trim());
        if (m) info.set(Number(m[1]), { ppid: Number(m[2]), name: path.basename(m[3]) });
      }
    }
  } catch { return []; }
  const chain = [];
  let pid = process.ppid;
  for (let i = 0; pid && i < 64 && !chain.some(a => a.pid === pid); i++) {
    const p = info.get(pid);
    chain.push({ pid, name: p ? p.name : '' });
    pid = p && p.ppid;
  }
  ancestorsCache = chain;
  return chain;
}

// When the AI program does not say who it is, look at which program started us.
function callerFromParents() {
  for (const a of ancestors()) {
    const n = a.name.toLowerCase();
    if (/^claude(\.exe)?$/.test(n)) return 'claude';
    if (/^codex(\.exe)?$/.test(n)) return 'codex';
    if (/^agy(\.exe)?$/.test(n) || n.startsWith('antigravity')) return 'gemini';
  }
  return null;
}

// ------------------------------------------------------------ tool definition

function availableAgents(cfg) {
  return Object.keys(AGENTS).filter(id => id !== caller && cfg.agents[id] && cfg.agents[id].enabled !== false && locate(id, cfg));
}

function toolList() {
  if (isNested()) return [];
  const cfg = store.loadConfig();
  const ids = availableAgents(cfg);
  if (!ids.length) return [];
  const who = ids.map(id => `- ${id}: ${AGENTS[id].label} (${AGENTS[id].vendor}). Good at ${AGENTS[id].strengths}.`).join('\n');
  return [{
    name: 'delegate',
    description:
      'Hand a task to another AI on this PC and get its short reply back. It works in the same folder with its own ' +
      'subscription, so this saves your quota: give it routine, bulk, research or second-opinion work and keep the hard parts. ' +
      'It remembers earlier tasks you gave it in this folder. Write a self-contained brief (it cannot see your conversation): ' +
      'goal, files, how to check, what not to do. Check its work before telling the user.\n' + who,
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: ids, description: 'Who does it.' },
        task: { type: 'string', description: 'The brief.' },
        mode: { type: 'string', enum: ['write', 'read'], description: 'write: may edit files and run commands in the folder (default). read: only look and answer.' },
        new_conversation: { type: 'boolean', description: 'Start fresh instead of continuing the earlier conversation with this AI in this folder.' },
        cwd: { type: 'string', description: 'Folder to work in (absolute). Default: your current folder.' },
      },
      required: ['agent', 'task'],
    },
  }];
}

// ------------------------------------------------------------ delegate

function text(t, isError) { return { content: [{ type: 'text', text: t }], isError: !!isError }; }

function wrapTask(task, mode) {
  const from = caller ? AGENTS[caller].label : 'another AI';
  const modeLine = mode === 'read'
    ? 'Read-only: look and answer; do not change any files.'
    : 'You may edit files and run commands in this folder.';
  return `[Task from ${from} via AI Relay. Do it yourself here; do not hand it to other AIs. ${modeLine} ` +
    'When finished, reply with only a short summary (under 150 words): what you did, which files you changed, ' +
    'and anything the caller should check.]\n\n' + task;
}

async function delegate(args, { progress, signal }) {
  const cfg = store.loadConfig();
  if (isNested()) return text('AI Relay: helpers cannot hand work on. Do this task yourself.', true);
  const id = args.agent;
  if (!AGENTS[id]) return text(`AI Relay: unknown agent "${id}".`, true);
  if (id === caller) return text('AI Relay: that is you. Do this task yourself.', true);
  if (cfg.agents[id] && cfg.agents[id].enabled === false) return text(`AI Relay: ${AGENTS[id].label} is turned off in settings.`, true);
  const exe = locate(id, cfg);
  if (!exe) return text(`AI Relay: ${AGENTS[id].label} is not installed on this PC (run "ai-relay setup").`, true);
  const task = String(args.task || '').trim();
  if (!task) return text('AI Relay: task is empty.', true);
  const mode = args.mode === 'read' ? 'read' : 'write';
  const cwd = args.cwd ? path.resolve(args.cwd) : process.cwd();
  try { if (!fs.statSync(cwd).isDirectory()) throw 0; } catch { return text(`AI Relay: folder not found: ${cwd}`, true); }

  // Limits.
  const running = store.liveJobs();
  if (running.length >= cfg.maxConcurrent) {
    return text(`AI Relay: ${running.length} tasks are already running (limit ${cfg.maxConcurrent}). Wait for one to finish, or do it yourself.`, true);
  }
  const lastHour = store.callsInLastHour();
  if (lastHour >= cfg.maxCallsPerHour) {
    return text(`AI Relay: hourly limit reached (${cfg.maxCallsPerHour} tasks). Do it yourself or try later.`, true);
  }

  const jobId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const started = Date.now();
  store.updateJobs(jobs => [...jobs, { id: jobId, agent: id, caller, cwd, relayPid: process.pid, workerPid: null, started: new Date(started).toISOString() }]);
  store.appendLog({ event: 'start', time: new Date(started).toISOString(), job: jobId, caller, client: clientName, agent: id, mode, cwd, task: task.slice(0, 500) });

  const tick = setInterval(() => progress(`${AGENTS[id].label} is working… ${Math.round((Date.now() - started) / 1000)}s`), 15000);
  let result, parsed, resumed = false;
  try {
    const env = { ...process.env, AI_RELAY_DEPTH: String(Number(process.env.AI_RELAY_DEPTH || 0) + 1) };
    const extraArgs = (cfg.agents[id] && cfg.agents[id].extraArgs) || [];
    const prompt = wrapTask(task, mode);
    let promptFile = null;
    if (id === 'gemini' && prompt.length > 24000) {
      store.ensureDir(store.P.outputs);
      promptFile = path.join(store.P.outputs, jobId + '-task.md');
      fs.writeFileSync(promptFile, prompt);
    }
    const attempt = async resumeId => {
      const cmd = buildCommand(id, { prompt, mode, resumeId, extraArgs, promptFile });
      const r = await runTurn(exe, cmd, {
        cwd, env, signal, timeoutMs: cfg.timeoutMinutes * 60e3,
        onSpawn: pid => store.updateJobs(jobs => jobs.map(j => j.id === jobId ? { ...j, workerPid: pid } : j)),
      });
      return { r, p: parseOutput(id, r.stdout) };
    };
    const prev = args.new_conversation ? null : store.getSession(id, cwd);
    ({ r: result, p: parsed } = await attempt(prev));
    resumed = !!prev;
    // An old conversation may have expired: start a fresh one once.
    if (prev && !parsed.text && !result.timedOut && !(signal && signal.aborted)) {
      store.setSession(id, cwd, null);
      ({ r: result, p: parsed } = await attempt(null));
      resumed = false;
    }
    if (parsed.sessionId) store.setSession(id, cwd, parsed.sessionId);
  } finally {
    clearInterval(tick);
    store.updateJobs(jobs => jobs.filter(j => j.id !== jobId));
  }

  const secs = Math.round((Date.now() - started) / 1000);
  let status = 'done';
  let body = (parsed.text || '').trim();
  if (signal && signal.aborted) status = 'cancelled';
  else if (result.timedOut) status = 'timeout';
  else if (!body) {
    status = 'failed';
    const why = parsed.error || lastLines(result.stderr) || lastLines(result.stdout) || `exit code ${result.code}`;
    body = why;
  }

  // Save the full reply; hand back only what fits.
  store.ensureDir(store.P.outputs);
  const full = path.join(store.P.outputs, jobId + '.txt');
  fs.writeFileSync(full, (parsed.text || '') + (result.stderr ? '\n\n--- stderr ---\n' + result.stderr : ''));
  let shown = body;
  if (shown.length > cfg.maxReplyChars) shown = shown.slice(0, cfg.maxReplyChars) + `\n…[cut; full reply: ${full}]`;

  store.appendLog({ event: 'end', time: new Date().toISOString(), job: jobId, caller, agent: id, status, secs, usage: parsed.usage, resumed });
  if (cfg.writeHandoff) writeHandoff(cwd, { id, mode, task, status, secs, body });

  const u = parsed.usage;
  const usageLine = u ? ` · tokens in ${u.input}${u.cached ? ` (${u.cached} cached)` : ''}, out ${u.output}` : '';
  const head = {
    done: `${AGENTS[id].label} finished (${mode}, ${secs}s${resumed ? ', continued conversation' : ''}${usageLine}).`,
    failed: `${AGENTS[id].label} failed after ${secs}s.`,
    timeout: `${AGENTS[id].label} timed out after ${secs}s (limit ${cfg.timeoutMinutes} min) and was stopped.`,
    cancelled: `Cancelled; ${AGENTS[id].label} was stopped.`,
  }[status];
  return text(head + '\n\n' + shown, status !== 'done');
}

function lastLines(s, n = 6) {
  return String(s || '').trim().split(/\r?\n/).filter(Boolean).slice(-n).join('\n').slice(-1500);
}

function writeHandoff(cwd, { id, mode, task, status, secs, body }) {
  const file = path.join(cwd, 'handoff.md');
  if (!fs.existsSync(file)) return;
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const from = caller ? AGENTS[caller].label : '?';
  const one = s => s.replace(/\s+/g, ' ').trim();
  const cut = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
  const entry = zh
    ? `\n## ${stamp} — AI Relay\n- ${from} → ${AGENTS[id].label}（${mode === 'write' ? '可改文件' : '只读'}）：${cut(one(task), 120)}\n- 结果：${{ done: '完成', failed: '失败', timeout: '超时', cancelled: '已取消' }[status]}，${secs} 秒。${cut(one(body), 200)}\n`
    : `\n## ${stamp} — AI Relay\n- ${from} → ${AGENTS[id].label} (${mode}): ${cut(one(task), 120)}\n- Result: ${status}, ${secs}s. ${cut(one(body), 200)}\n`;
  try { fs.appendFileSync(file, entry); } catch {}
}

// ------------------------------------------------------------ main loop

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    clientName = (params && params.clientInfo && params.clientInfo.name) || '';
    caller = callerFrom(clientName) || callerFromParents();
    return reply(id, {
      protocolVersion: (params && params.protocolVersion) || '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'ai-relay', version: VERSION },
    });
  }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: toolList() });
  if (method === 'tools/call') {
    const name = params && params.name;
    if (name !== 'delegate') return fail(id, -32602, 'Unknown tool: ' + name);
    const token = params._meta && params._meta.progressToken;
    let n = 0;
    const progress = message => { if (token !== undefined) send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++n, message } }); };
    const ac = new AbortController();
    aborts.set(id, ac);
    try {
      reply(id, await delegate(params.arguments || {}, { progress, signal: ac.signal }));
    } catch (e) {
      reply(id, text('AI Relay error: ' + (e && e.stack || e), true));
    } finally { aborts.delete(id); }
    return;
  }
  if (method === 'notifications/cancelled') {
    const ac = params && aborts.get(params.requestId);
    if (ac) ac.abort();
    return;
  }
  if (id !== undefined && method) return fail(id, -32601, 'Method not found: ' + method);
}

function serve() {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      handle(msg).catch(e => process.stderr.write(String(e && e.stack || e) + '\n'));
    }
  });
  process.stdin.on('end', () => {
    for (const ac of aborts.values()) ac.abort();
    setTimeout(() => process.exit(0), 500);
  });
}

module.exports = { serve };
