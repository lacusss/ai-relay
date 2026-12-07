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

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const zh = /^zh/i.test(Intl.DateTimeFormat().resolvedOptions().locale || '') || /^zh/i.test(process.env.LANG || '');

// ------------------------------------------------------------ JSON-RPC over stdio

function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }
function reply(id, result) { send({ jsonrpc: '2.0', id, result }); }
function fail(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }); }

let sessionCaller = null;   // which AI is talking to us (claude / codex / gemini)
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
  const anc = ancestors();
  if (!anc) return true; // cannot tell: play safe, and ask again next time
  nestedCache = anc.some(a => helperPids.has(a.pid));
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
  } catch { return null; }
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
  for (const a of ancestors() || []) {
    const n = a.name.toLowerCase();
    if (/^claude(\.exe)?$/.test(n)) return 'claude';
    if (/^codex(\.exe)?$/.test(n)) return 'codex';
    if (/^agy(\.exe)?$/.test(n) || n.startsWith('antigravity')) return 'gemini';
  }
  return null;
}

// ------------------------------------------------------------ tool definition

function availableAgents(cfg) {
  return Object.keys(AGENTS).filter(id => id !== sessionCaller && cfg.agents[id] && cfg.agents[id].enabled !== false && locate(id, cfg));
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

function callerLabel(c) { return AGENTS[c] ? AGENTS[c].label : c === 'app' ? 'the AI Relay app (the user)' : 'another AI'; }

function wrapTask(task, mode, caller) {
  const from = callerLabel(caller);
  const modeLine = mode === 'read'
    ? 'Read-only: look and answer; do not change any files.'
    : 'You may edit files and run commands in this folder.';
  return `[Task from ${from} via AI Relay. Do it yourself here; do not hand it to other AIs. ${modeLine} ` +
    'When finished, reply with only a short summary (under 150 words): what you did, which files you changed, ' +
    'and anything the caller should check. Back each fact you found on the web or in documents with its source link, ' +
    'so the caller can check it without searching again.]\n\n' + task;
}

async function delegate(args, { progress = () => {}, signal, caller: asCaller } = {}) {
  const caller = asCaller !== undefined ? asCaller : sessionCaller;
  const cfg = store.loadConfig();
  if (isNested()) return text('AI Relay: helpers cannot hand work on. Do this task yourself.', true);
  const id = args.agent;
  if (!AGENTS[id]) return text(`AI Relay: unknown agent "${id}".`, true);
  if (id === caller) return text('AI Relay: that is you. Do this task yourself.', true);
  if (cfg.agents[id] && cfg.agents[id].enabled === false) return text(`AI Relay: ${AGENTS[id].label} is turned off in settings.`, true);
  const exe = locate(id, cfg);
  if (!exe) return text(`AI Relay: ${AGENTS[id].label} is not installed on this PC (run "ai-relay setup").`, true);
  const task = typeof args.task === 'string' ? args.task.trim() : '';
  if (!task) return text('AI Relay: task is empty.', true);
  const mode = args.mode === 'read' ? 'read' : 'write';
  let cwd;
  try {
    cwd = fs.realpathSync(args.cwd ? path.resolve(String(args.cwd)) : process.cwd());
    if (!fs.statSync(cwd).isDirectory()) throw 0;
  } catch { return text(`AI Relay: folder not found: ${args.cwd || process.cwd()}`, true); }

  // Check the limits and book the job in one step, so two AIs asking at the
  // same moment cannot both slip past them.
  const jobId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const started = Date.now();
  const myKey = store.sessionKey(id, cwd, caller);
  let refusal = null, sharedSession = false;
  store.withLock(() => {
    const running = store.liveJobs();
    if (running.length >= cfg.maxConcurrent) {
      refusal = `AI Relay: ${running.length} tasks are already running (limit ${cfg.maxConcurrent}). Wait for one to finish, or do it yourself.`;
      return;
    }
    if (store.callsInLastHour() >= cfg.maxCallsPerHour) {
      refusal = `AI Relay: hourly limit reached (${cfg.maxCallsPerHour} tasks). Do it yourself or try later.`;
      return;
    }
    // Two tasks must not continue the same conversation at once.
    sharedSession = running.some(j => j.key === myKey);
    store.writeJson(store.P.jobs, [...running, { id: jobId, key: myKey, agent: id, caller, cwd, relayPid: process.pid, workerPid: null, started: new Date(started).toISOString() }]);
    store.appendLog({ event: 'start', time: new Date(started).toISOString(), job: jobId, caller, client: clientName, agent: id, mode, cwd, task: task.slice(0, 500) });
  });
  if (refusal) return text(refusal, true);

  const tick = setInterval(() => progress(`${AGENTS[id].label} is working… ${Math.round((Date.now() - started) / 1000)}s`), 15000);
  const deadline = started + cfg.timeoutMinutes * 60e3;
  let result = { code: -1, stdout: '', stderr: '', timedOut: false }, parsed = { text: '' }, resumed = false, promptFile = null;
  try {
    const env = { ...process.env, AI_RELAY_DEPTH: String(Number(process.env.AI_RELAY_DEPTH || 0) + 1) };
    const extraArgs = (cfg.agents[id] && cfg.agents[id].extraArgs) || [];
    const prompt = wrapTask(task, mode, caller);
    if (id === 'gemini' && prompt.length > 24000) {
      store.ensureDir(store.P.outputs);
      promptFile = path.join(store.P.outputs, jobId + '-task.md');
      fs.writeFileSync(promptFile, prompt);
    }
    const attempt = async resumeId => {
      const cmd = buildCommand(id, { prompt, mode, resumeId, extraArgs, promptFile });
      const r = await runTurn(exe, cmd, {
        cwd, env, signal, timeoutMs: Math.max(1000, deadline - Date.now()),
        onSpawn: pid => { try { store.updateJobs(jobs => jobs.map(j => j.id === jobId ? { ...j, workerPid: pid } : j)); } catch {} },
      });
      return { r, p: parseOutput(id, r.stdout) };
    };
    const prev = args.new_conversation || sharedSession ? null : store.getSession(id, cwd, caller);
    const t0 = Date.now();
    ({ r: result, p: parsed } = await attempt(prev));
    resumed = !!prev;
    // The old conversation may have expired. Start fresh once, but only if it
    // failed straight away (so the task cannot have been half done).
    if (prev && !parsed.text && !result.timedOut && !(signal && signal.aborted) && Date.now() - t0 < 30000) {
      store.setSession(id, cwd, caller, null);
      ({ r: result, p: parsed } = await attempt(null));
      resumed = false;
    }
    if (parsed.sessionId && !sharedSession && parsed.text) store.setSession(id, cwd, caller, parsed.sessionId);
  } finally {
    clearInterval(tick);
    if (promptFile) { try { fs.unlinkSync(promptFile); } catch {} }
    try { store.updateJobs(jobs => jobs.filter(j => j.id !== jobId)); } catch {}
  }

  const secs = Math.round((Date.now() - started) / 1000);
  let status = 'done';
  let body = (parsed.text || '').trim();
  if (signal && signal.aborted) status = 'cancelled';
  else if (result.timedOut) status = 'timeout';
  else if (!body || parsed.error) {
    status = 'failed';
    const why = parsed.error || lastLines(result.stderr) || lastLines(result.stdout) || `exit code ${result.code}`;
    body = body ? body + '\n\n[error] ' + why : why;
  }
  if (parsed.denied && parsed.denied.length) {
    body += `\n\n[Skipped because they need approval: ${parsed.denied.join('; ')}]`;
  }

  // Save the full reply; hand back only what fits.
  store.ensureDir(store.P.outputs);
  const full = path.join(store.P.outputs, jobId + '.txt');
  fs.writeFileSync(full, (parsed.text || '') + (result.stderr ? '\n\n--- stderr ---\n' + result.stderr : ''));
  let shown = body;
  if (shown.length > cfg.maxReplyChars) shown = shown.slice(0, cfg.maxReplyChars) + `\n…[cut; full reply: ${full}]`;

  store.appendLog({ event: 'end', time: new Date().toISOString(), job: jobId, caller, agent: id, status, secs, usage: parsed.usage, resumed });
  // Read-only tasks leave no trace in the project folder.
  if (cfg.writeHandoff && mode === 'write') writeHandoff(cwd, { id, mode, task, status, secs, body, caller });

  const u = parsed.usage;
  const usageLine = u ? ` · tokens in ${u.input}${u.cached ? ` (${u.cached} cached)` : ''}, out ${u.output}` : '';
  const where = args.cwd ? '' : ` in ${cwd}`;
  const head = {
    done: `${AGENTS[id].label} finished (${mode}${where}, ${secs}s${resumed ? ', continued conversation' : ''}${usageLine}).`,
    failed: `${AGENTS[id].label} failed after ${secs}s.`,
    timeout: `${AGENTS[id].label} timed out after ${secs}s (limit ${cfg.timeoutMinutes} min) and was stopped.`,
    cancelled: `Cancelled; ${AGENTS[id].label} was stopped.`,
  }[status];
  return text(head + '\n\n' + shown, status !== 'done');
}

function lastLines(s, n = 6) {
  return String(s || '').trim().split(/\r?\n/).filter(Boolean).slice(-n).join('\n').slice(-1500);
}

function writeHandoff(cwd, { id, mode, task, status, secs, body, caller }) {
  const file = path.join(cwd, 'handoff.md');
  if (!fs.existsSync(file)) return;
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const from = AGENTS[caller] ? AGENTS[caller].label : caller === 'app' ? 'AI Relay' : '?';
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
    sessionCaller = callerFrom(clientName) || callerFromParents();
    const asked = params && params.protocolVersion;
    return reply(id, {
      protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'ai-relay', version: VERSION },
    });
  }
  if (method === 'ping') return id === undefined ? undefined : reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: toolList() });
  if (method === 'tools/call') {
    const name = params && params.name;
    if (name !== 'delegate') return fail(id, -32602, 'Unknown tool: ' + name);
    const token = params._meta && params._meta.progressToken;
    const ac = new AbortController();
    aborts.set(id, ac);
    let n = 0;
    const progress = message => { if (token !== undefined && !ac.signal.aborted) send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++n, message } }); };
    let res;
    try { res = await delegate(params.arguments || {}, { progress, signal: ac.signal }); }
    catch (e) { res = text('AI Relay error: ' + (e && e.message || e), true); }
    finally { aborts.delete(id); }
    if (!ac.signal.aborted) reply(id, res); // a cancelled request gets no answer
    return;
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
  // The AI program closed: stop our helpers and wait for them to be cleaned up.
  process.stdin.on('end', () => {
    for (const ac of aborts.values()) ac.abort();
    const t0 = Date.now();
    const wait = () => (aborts.size && Date.now() - t0 < 10000 ? setTimeout(wait, 100) : process.exit(0));
    wait();
  });
}

module.exports = { serve, delegate };
