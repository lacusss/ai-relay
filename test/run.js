'use strict';
// End-to-end check: start the relay like an AI program would, pretend to be
// Claude Code, and hand tiny read-only tasks to the other AIs.
// Usage: node test/run.js [agent...]   (default: every installed agent except claude)
// Uses a throwaway AI_RELAY_HOME and work folder; spends a few tokens per agent.

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-relay-test-'));
const home = path.join(tmp, 'home');
const work = path.join(tmp, 'work');
fs.mkdirSync(work, { recursive: true });
fs.writeFileSync(path.join(work, 'handoff.md'), '# log\n');
fs.writeFileSync(path.join(work, 'secret.txt'), 'The magic word is BLUEBERRY.\n');

function startRelay(env = {}) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'ai-relay.js'), 'serve'],
    { cwd: work, env: { ...process.env, AI_RELAY_HOME: home, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  const waiting = new Map();
  child.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      const msg = JSON.parse(line);
      if (msg.method === 'notifications/progress') { console.log('   progress:', msg.params.message); continue; }
      const w = waiting.get(msg.id); if (w) { waiting.delete(msg.id); w(msg); }
    }
  });
  let n = 0;
  const call = (method, params) => new Promise(res => { const id = ++n; waiting.set(id, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { child, call };
}

(async () => {
  let failures = 0;
  const check = (cond, label) => { console.log((cond ? 'PASS ' : 'FAIL ') + label); if (!cond) failures++; };

  const r = startRelay();
  const init = await r.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: process.env.TEST_CALLER || 'claude-code', version: 'test' } });
  check(init.result && init.result.serverInfo.name === 'ai-relay', 'initialize');
  const list = await r.call('tools/list', {});
  const tool = list.result.tools[0];
  check(tool && tool.name === 'delegate', 'tools/list has delegate');
  const ids = tool ? tool.inputSchema.properties.agent.enum : [];
  check(!process.env.TEST_CALLER ? !ids.includes('claude') : true, 'caller is not offered to itself');
  console.log('   agents offered:', ids.join(', '));
  console.log('   tool description length:', JSON.stringify(tool).length, 'chars');

  const wanted = process.argv.slice(2).length ? process.argv.slice(2) : ids;
  for (const agent of wanted) {
    console.log(`\n-- ${agent}`);
    let res = await r.call('tools/call', { name: 'delegate', arguments: { agent, mode: 'read', task: 'Read secret.txt in this folder and reply with only the magic word.' }, _meta: { progressToken: 'p1' } });
    let t = res.result.content[0].text;
    console.log('   ' + t.replace(/\n/g, '\n   '));
    check(!res.result.isError && /BLUEBERRY/i.test(t), `${agent}: read task`);
    res = await r.call('tools/call', { name: 'delegate', arguments: { agent, mode: 'read', task: 'What was the magic word you told me last time? Reply with only that word. Do not read any file.' } });
    t = res.result.content[0].text;
    console.log('   ' + t.replace(/\n/g, '\n   '));
    check(!res.result.isError && /BLUEBERRY/i.test(t) && /continued conversation/.test(t), `${agent}: remembers earlier task`);
  }
  const before = fs.readFileSync(path.join(work, 'handoff.md'), 'utf8');
  check(!/AI Relay/.test(before), 'read-only tasks leave handoff.md alone');
  if (wanted.length) {
    const agent = wanted[0];
    console.log(`\n-- ${agent} (write)`);
    const res = await r.call('tools/call', { name: 'delegate', arguments: { agent, task: 'Create a file note.txt in this folder containing exactly: OK' } });
    console.log('   ' + res.result.content[0].text.replace(/\n/g, '\n   '));
    let note = ''; try { note = fs.readFileSync(path.join(work, 'note.txt'), 'utf8'); } catch {}
    check(!res.result.isError && /OK/.test(note), `${agent}: write task created note.txt`);
    check(/AI Relay/.test(fs.readFileSync(path.join(work, 'handoff.md'), 'utf8')), 'write task logged in handoff.md');
  }
  // Unsupported protocol versions are answered with ours; ping without id gets no reply.
  const v = await r.call('initialize', { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 'x' } });
  check(v.result.protocolVersion === '2025-06-18', 'protocol version negotiated');
  r.child.stdin.end();

  // A helper started by the relay must not see the tool.
  const nested = startRelay({ AI_RELAY_DEPTH: '1' });
  await nested.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: 'test' } });
  const nl = await nested.call('tools/list', {});
  check(nl.result.tools.length === 0, 'helpers get no delegate tool');
  nested.child.stdin.end();

  console.log(`\n${failures ? failures + ' FAILED' : 'ALL PASSED'}   (temp: ${tmp})`);
  process.exitCode = failures ? 1 : 0;
})();
