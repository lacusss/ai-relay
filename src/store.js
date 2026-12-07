'use strict';
// Paths, config, conversation memory and logs. Everything lives under
// %USERPROFILE%\.ai-relay (not AppData: packaged apps such as the Claude
// desktop app redirect AppData writes into private storage).

const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = process.env.AI_RELAY_HOME || path.join(os.homedir(), '.ai-relay');
const P = {
  home: HOME,
  bin: path.join(HOME, 'bin'),
  config: path.join(HOME, 'config.json'),
  sessions: path.join(HOME, 'sessions.json'),
  jobs: path.join(HOME, 'jobs.json'),
  log: path.join(HOME, 'log.jsonl'),
  outputs: path.join(HOME, 'outputs'),
};

const DEFAULT_CONFIG = {
  // Safety limits. The relay refuses new work past these.
  maxCallsPerHour: 30,
  maxConcurrent: 2,
  timeoutMinutes: 20,
  // Longest reply handed back to the caller (the full reply is saved to a file).
  maxReplyChars: 4000,
  // Append a short line to handoff.md in the work folder when it exists.
  writeHandoff: true,
  agents: {
    claude: { enabled: true, path: '', extraArgs: [] },
    codex: { enabled: true, path: '', extraArgs: [] },
    gemini: { enabled: true, path: '', extraArgs: [] },
  },
};

function ensureDir(d) { fs.mkdirSync(d, { recursive: true }); }

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, data) {
  ensureDir(path.dirname(file));
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function merge(base, over) {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over)) {
    out[k] = base && typeof base[k] === 'object' && !Array.isArray(base[k]) ? merge(base[k], over[k]) : over[k];
  }
  return out;
}

function loadConfig() {
  return merge(DEFAULT_CONFIG, readJson(P.config, {}));
}

function saveConfig(cfg) { writeJson(P.config, cfg); }

// --- cross-process lock: several relay processes (one per open AI program)
// share these files, so every read-check-write happens under this lock.
const LOCK = path.join(HOME, '.lock');
function sleepMs(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function withLock(fn) {
  ensureDir(HOME);
  const deadline = Date.now() + 10000;
  for (;;) {
    try { fs.mkdirSync(LOCK); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // A crashed holder leaves the lock behind: take it over after 15 s.
      try { if (Date.now() - fs.statSync(LOCK).mtimeMs > 15000) { fs.rmdirSync(LOCK); continue; } } catch {}
      if (Date.now() > deadline) throw new Error('AI Relay: could not get the lock on ' + LOCK);
      sleepMs(25);
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(LOCK); } catch {} }
}

// --- conversation memory: one ongoing conversation per (caller, agent, folder) ---
const caseless = process.platform === 'win32' || process.platform === 'darwin';
function sessionKey(agent, cwd, caller) {
  const dir = path.resolve(cwd);
  return (caller || '?') + '>' + agent + '|' + (caseless ? dir.toLowerCase() : dir);
}

function getSession(agent, cwd, caller) {
  return readJson(P.sessions, {})[sessionKey(agent, cwd, caller)] || null;
}

function setSession(agent, cwd, caller, id) {
  withLock(() => {
    const all = readJson(P.sessions, {});
    const k = sessionKey(agent, cwd, caller);
    if (id) all[k] = id; else delete all[k];
    writeJson(P.sessions, all);
  });
}

// --- running jobs (shared by every relay process on this PC) ---
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function liveJobs() {
  const jobs = readJson(P.jobs, []).filter(j => pidAlive(j.relayPid) && (!j.workerPid || pidAlive(j.workerPid)));
  return jobs;
}

function updateJobs(fn) {
  return withLock(() => {
    const next = fn(liveJobs());
    writeJson(P.jobs, next);
    return next;
  });
}

// --- log ---
function appendLog(entry) {
  ensureDir(P.home);
  fs.appendFileSync(P.log, JSON.stringify(entry) + '\n');
}

function callsInLastHour() {
  let text = '';
  try { text = fs.readFileSync(P.log, 'utf8'); } catch { return 0; }
  const since = Date.now() - 3600e3;
  let n = 0;
  const lines = text.trimEnd().split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let e; try { e = JSON.parse(lines[i]); } catch { continue; }
    if (e.event !== 'start') continue;
    if (Date.parse(e.time) < since) break;
    n++;
  }
  return n;
}

module.exports = {
  P, DEFAULT_CONFIG, ensureDir, readJson, writeJson, withLock, sessionKey,
  loadConfig, saveConfig, getSession, setSession,
  liveJobs, updateJobs, pidAlive, appendLog, callsInLastHour,
};
