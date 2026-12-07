'use strict';
/* global relay, I18N */

let S = null;           // latest state from the app
let page = 'overview';
let L = I18N.en;
let tryBusy = false;
let tryProgress = '';
let tryOut = null;
let wizardStep = 1;
const busy = {};        // agent id -> 'check' | 'connect'

const $ = sel => document.querySelector(sel);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (s, o) => String(s).replace(/\{(\w+)\}/g, (_, k) => (o[k] !== undefined ? o[k] : ''));

function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), ms);
}

async function call(name, ...args) {
  try { return await relay[name](...args); }
  catch (e) { toast(fmt(L.tErr, { e: e.message })); throw e; }
}

function localTime(iso) {
  if (!iso) return '';
  const d = new Date(iso), p = n => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function who(id, short) {
  if (id === 'app') return L.app;
  if (short) return { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' }[id] || id || '?';
  const a = S && S.agents.find(x => x.id === id);
  return a ? a.label : (id || '?');
}

// ------------------------------------------------------------ refresh

async function refresh(light) {
  S = await call('state', !!light);
  L = /^zh/i.test(S.locale) ? I18N.zh : I18N.en;
  document.documentElement.lang = L === I18N.zh ? 'zh' : 'en';
  document.querySelectorAll('[data-t]').forEach(el => { el.textContent = L[el.dataset.t]; });
  const max = S.config.maxCallsPerHour;
  $('#hourBar').style.width = Math.min(100, (S.lastHour / max) * 100) + '%';
  $('#hourText').textContent = fmt(L.hourUsed, { n: S.lastHour, max });
  $('#versionText').textContent = fmt(L.version, { v: S.version });
}

async function render() {
  document.querySelectorAll('.nav').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  const main = $('#main');
  if (page === 'overview') main.innerHTML = overviewHtml();
  if (page === 'history') main.innerHTML = await historyHtml();
  if (page === 'try') main.innerHTML = tryHtml();
  if (page === 'settings') main.innerHTML = settingsHtml();
  if (!S.onboarded) showWizard(); else $('#wizard').classList.add('hidden');
}

// ------------------------------------------------------------ agents

function agentChips(a) {
  const c = [];
  if (!a.installed) c.push(`<span class="chip off">${L.stMissing}</span>`);
  else {
    c.push(a.connected ? `<span class="chip ok">${L.stConnected}</span>` : `<span class="chip warn">${L.stNotConnected}</span>`);
    if (a.signedIn === true) c.push(`<span class="chip ok">${L.stSignedIn}</span>`);
    else if (a.signedIn === false) c.push(`<span class="chip bad">${L.stNotSignedIn}</span>`);
    else c.push(`<span class="chip off">${L.stUnknown}</span>`);
    if (!a.enabled) c.push(`<span class="chip off">${L.stOff}</span>`);
  }
  return c.join('');
}

function agentActions(a, compact) {
  const b = [];
  if (!a.installed) {
    b.push(`<button class="btn primary sm" data-act="install" data-id="${a.id}">${L.btnInstall}</button>`);
    b.push(`<button class="btn sm" data-act="site" data-id="${a.id}">${L.btnSite}</button>`);
    return b.join('');
  }
  if (a.signedIn === false) b.push(`<button class="btn primary sm" data-act="login" data-id="${a.id}">${L.btnLogin}</button>`);
  b.push(busy[a.id] === 'check'
    ? `<button class="btn sm" disabled>${L.btnChecking}</button>`
    : `<button class="btn sm" data-act="check" data-id="${a.id}">${L.btnCheck}</button>`);
  if (!a.connected) {
    b.push(busy[a.id] === 'connect'
      ? `<button class="btn primary sm" disabled>${L.btnConnecting}</button>`
      : `<button class="btn primary sm" data-act="connect" data-id="${a.id}">${L.btnConnect}</button>`);
  } else if (!compact) {
    b.push(`<button class="btn sm ghost" data-act="toggle" data-id="${a.id}">${a.enabled ? L.btnPause : L.btnResume}</button>`);
    b.push(`<button class="btn sm ghost danger" data-act="disconnect" data-id="${a.id}">${L.btnDisconnect}</button>`);
  }
  if (a.signedIn !== false && !compact) b.push(`<button class="btn sm ghost" data-act="login" data-id="${a.id}">${L.btnLogin}</button>`);
  return b.join('');
}

function avatar(a) {
  const letter = { claude: 'C', codex: 'X', gemini: 'G' }[a.id] || '?';
  return `<div class="avatar av-${a.id}">${letter}</div>`;
}

async function agentAction(act, id) {
  const a = S.agents.find(x => x.id === id);
  if (act === 'install') { await call('openInstall', id); toast(L.tInstalling, 6000); }
  if (act === 'site') await call('openSite', id);
  if (act === 'login') { await call('openLogin', id); toast(L.tLogin, 6000); }
  if (act === 'check') {
    busy[id] = 'check'; render();
    try {
      const r = await call('test', id);
      toast(fmt(r.ok ? L.tCheckOk : L.tCheckBad, { name: a.label }));
    } finally { delete busy[id]; await refresh(); render(); }
  }
  if (act === 'connect') {
    busy[id] = 'connect'; render();
    try {
      const r = await call('connect', id);
      toast(r.ok ? fmt(L.tConnected, { name: a.label }) : fmt(L.tErr, { e: r.message }), 5000);
      // Check sign-in right away the first time.
      if (r.ok && a.signedIn == null) { delete busy[id]; await refresh(); return agentAction('check', id); }
    } finally { delete busy[id]; await refresh(); render(); }
  }
  if (act === 'disconnect') {
    await call('disconnect', id);
    toast(fmt(L.tDisconnected, { name: a.label }));
    await refresh(); render();
  }
  if (act === 'toggle') {
    await call('saveConfig', { agents: { [id]: { enabled: !a.enabled } } });
    await refresh(); render();
  }
}

// ------------------------------------------------------------ overview

function overviewHtml() {
  const connected = S.agents.filter(a => a.connected && a.enabled).length;
  const cards = S.agents.map(a => `
    <div class="card agent">
      <div class="agent-head">${avatar(a)}<div><h3>${esc(a.label)}</h3><div class="muted small">${esc(a.vendor)} · ${esc(fmt(L.needs, { plan: a.plan }))}</div></div></div>
      <div class="chips">${agentChips(a)}</div>
      <div class="desc">${L.goodAt}${esc(L.good[a.id] || a.strengths)}</div>
      ${a.path ? `<div class="path mono">${esc(a.path)}</div>` : ''}
      <div class="actions">${agentActions(a)}</div>
    </div>`).join('');
  const running = S.running.length ? `
    <div class="card section"><h2>${L.runningTitle}</h2>
      ${S.running.map(j => `
        <div class="running-item"><div class="spinner"></div>
          <div style="flex:1"><b>${esc(who(j.caller))} → ${esc(who(j.agent))}</b><div class="muted small mono">${esc(j.cwd)}</div></div>
          <button class="btn sm danger" data-stop="${esc(j.id)}">${L.btnStop}</button>
        </div>`).join('')}
    </div>` : '';
  return `
    <div class="page-head"><div><h1>${L.ovTitle}</h1><div class="muted">${L.ovSub}</div></div></div>
    <div class="stats">
      <div class="card stat"><div class="num">${connected}</div><div class="lbl">${L.statConnected}</div></div>
      <div class="card stat"><div class="num">${S.running.length}</div><div class="lbl">${L.statRunning}</div></div>
      <div class="card stat"><div class="num">${S.lastHour}<span class="muted" style="font-size:15px"> / ${S.config.maxCallsPerHour}</span></div><div class="lbl">${L.statHour}</div></div>
    </div>
    ${running}
    <h2 class="section">${L.agentsTitle}</h2>
    <div class="grid">
      ${cards}
      <div class="card agent">
        <div class="agent-head"><div class="avatar av-soon">+</div><h3>${L.soonTitle}</h3></div>
        <div class="desc">${L.soonText}</div>
        <div class="soon-list"><span>Cursor CLI</span><span>GitHub Copilot CLI</span><span>Qwen Code</span><span>Kimi CLI</span><span>OpenCode</span><span>DeepSeek API</span></div>
      </div>
    </div>
    <div class="grid section">
      <div class="card howto">
        <h2>${L.howTitle}</h2>
        <ol>
          <li>${L.howSteps[0]}</li>
          <li>${L.howSteps[1]}${L.howEx.map(e => `<div class="quote">${esc(e)}</div>`).join('')}</li>
          <li>${L.howSteps[2]}</li>
          <li>${L.howSteps[3]}</li>
        </ol>
      </div>
      <div class="card">
        <h2>${L.wsTitle}</h2>
        <div class="mono" style="margin-bottom:12px;word-break:break-all">${esc(S.workspace || L.wsNone)}</div>
        <div class="row">
          ${S.workspace ? `<button class="btn sm" data-open="${esc(S.workspace)}">${L.btnOpen}</button>` : ''}
          <button class="btn sm" data-act-ws="change">${L.btnChange}</button>
        </div>
      </div>
    </div>`;
}

// ------------------------------------------------------------ history

let historyCache = [];
async function historyHtml() {
  historyCache = await call('history');
  if (!historyCache.length) return `<div class="page-head"><div><h1>${L.hiTitle}</h1><div class="muted">${L.hiSub}</div></div></div><div class="card empty">${L.hiEmpty}</div>`;
  const rows = historyCache.map((j, i) => {
    const u = j.usage;
    const tokens = u ? `${u.input.toLocaleString()} / ${(u.cached || 0).toLocaleString()} / ${u.output.toLocaleString()}` : '—';
    const cls = { done: 'ok', failed: 'bad', timeout: 'bad', cancelled: 'off', running: 'warn', lost: 'off' }[j.status] || 'off';
    return `<tr data-row="${i}">
      <td class="muted nowrap">${localTime(j.started)}</td>
      <td class="nowrap"><b>${esc(who(j.caller, true))}</b> → <b>${esc(who(j.agent, true))}</b><div class="muted small">${esc(L.mode[j.mode] || '')}</div></td>
      <td><div class="task">${esc(j.task)}</div></td>
      <td><span class="chip ${cls}">${esc(L.status[j.status] || j.status)}</span></td>
      <td class="muted">${j.secs != null ? j.secs + 's' : ''}</td>
      <td class="muted mono">${tokens}</td>
    </tr>`;
  }).join('');
  return `<div class="page-head"><div><h1>${L.hiTitle}</h1><div class="muted">${L.hiSub}</div></div></div>
    <div class="card" style="padding:6px 8px"><table>
      <thead><tr><th>${L.colTime}</th><th>${L.colWho}</th><th>${L.colTask}</th><th>${L.colStatus}</th><th>${L.colTime2}</th><th>${L.colTokens}</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
}

async function showJob(i) {
  const j = historyCache[i];
  const out = await call('output', j.job);
  const u = j.usage;
  const d = $('#drawer');
  d.innerHTML = `
    <div class="spread"><h2 style="margin:0">${esc(who(j.caller))} → ${esc(who(j.agent))}</h2><button class="btn sm" id="closeDrawer">${L.btnClose}</button></div>
    <div class="kv">
      <div>${L.dMode}</div><div>${esc(L.mode[j.mode] || '')}${j.resumed ? esc(L.dContinued) : ''}</div>
      <div>${L.dFolder}</div><div class="mono">${esc(j.cwd)}</div>
      <div>${L.dStatus}</div><div>${esc(L.status[j.status] || j.status)}</div>
      <div>${L.dTime}</div><div>${j.secs != null ? j.secs + 's' : ''} · ${localTime(j.started)}</div>
      <div>${L.dTokens}</div><div class="mono">${u ? `in ${u.input.toLocaleString()} (cached ${(u.cached || 0).toLocaleString()}) · out ${u.output.toLocaleString()}` : '—'}</div>
    </div>
    <h3>${L.dTask}</h3><div class="result" style="margin:8px 0 18px">${esc(j.task)}</div>
    <h3>${L.dReply}</h3><div class="result" style="margin-top:8px">${esc(out || '—')}</div>`;
  d.classList.remove('hidden');
  $('#closeDrawer').onclick = () => d.classList.add('hidden');
}

// ------------------------------------------------------------ try it

const tryForm = { agent: '', mode: 'read', cwd: '', task: '' };
function tryHtml() {
  const usable = S.agents.filter(a => a.installed && a.enabled);
  if (!usable.length) return `<div class="page-head"><div><h1>${L.tryTitle}</h1></div></div><div class="card empty">${L.tryNoAgent}</div>`;
  if (!usable.some(a => a.id === tryForm.agent)) tryForm.agent = usable[0].id;
  if (!tryForm.cwd) tryForm.cwd = S.workspace || S.defaultWorkspace;
  return `
    <div class="page-head"><div><h1>${L.tryTitle}</h1><div class="muted">${L.trySub}</div></div></div>
    <div class="card stack">
      <div class="try-grid">
        <label class="field">${L.tryAgent}
          <select id="tryAgent">${usable.map(a => `<option value="${a.id}" ${a.id === tryForm.agent ? 'selected' : ''}>${esc(a.label)}</option>`).join('')}</select></label>
        <div class="field"><span style="font-weight:500">${L.tryMode}</span>
          <div class="seg" id="tryMode">
            <button data-mode="read" class="${tryForm.mode === 'read' ? 'on' : ''}">${L.mode.read}</button>
            <button data-mode="write" class="${tryForm.mode === 'write' ? 'on' : ''}">${L.mode.write}</button>
          </div></div>
        <label class="field">${L.tryFolder}
          <div class="row"><input type="text" id="tryCwd" value="${esc(tryForm.cwd)}" style="flex:1"><button class="btn sm" id="tryPick">${L.btnChange}</button></div></label>
      </div>
      <label class="field">${L.tryTask}<textarea id="tryTask" placeholder="${esc(L.tryPlaceholder)}">${esc(tryForm.task)}</textarea></label>
      <div class="row">
        <button class="btn primary" id="trySend" ${tryBusy ? 'disabled' : ''}>${tryBusy ? L.btnSending : L.btnSend}</button>
        ${tryBusy ? `<div class="progress"><div class="spinner"></div><span id="tryProg">${esc(tryProgress)}</span></div>` : ''}
      </div>
      ${tryOut ? `<div><h3 style="margin-bottom:8px">${L.tryResult}</h3><div class="result">${esc(tryOut)}</div></div>` : ''}
    </div>`;
}

function bindTry() {
  const sync = () => {
    if (!$('#tryTask')) return;
    tryForm.agent = $('#tryAgent').value; tryForm.cwd = $('#tryCwd').value; tryForm.task = $('#tryTask').value;
  };
  if (!$('#tryTask')) return;
  ['#tryAgent', '#tryCwd', '#tryTask'].forEach(s => $(s).addEventListener('input', sync));
  $('#tryMode').onclick = e => { const m = e.target.dataset.mode; if (m) { sync(); tryForm.mode = m; render(); } };
  $('#tryPick').onclick = async () => { sync(); const d = await call('chooseFolder', tryForm.cwd); if (d) { tryForm.cwd = d; render(); } };
  $('#trySend').onclick = async () => {
    sync();
    if (!tryForm.task.trim()) return;
    tryBusy = true; tryOut = null; tryProgress = ''; render();
    try {
      const r = await call('tryTask', { ...tryForm });
      tryOut = (r.content || []).map(c => c.text).join('\n');
    } catch (e) { tryOut = e.message; }
    tryBusy = false; await refresh(); render();
  };
}

// ------------------------------------------------------------ settings

function settingsHtml() {
  const c = S.config;
  const num = (key, label, hint) => `<label class="field">${label}<input type="number" min="1" data-cfg="${key}" value="${c[key]}"><span class="hint">${hint}</span></label>`;
  return `
    <div class="page-head"><div><h1>${L.seTitle}</h1><div class="muted">${L.seSub}</div></div></div>
    <div class="stack">
      <div class="card">
        <h2>${L.seLimits}</h2>
        <div class="form-grid">
          ${num('maxCallsPerHour', L.seHour, L.seHourHint)}
          ${num('maxConcurrent', L.seConc, L.seConcHint)}
          ${num('timeoutMinutes', L.seTimeout, L.seTimeoutHint)}
          ${num('maxReplyChars', L.seReply, L.seReplyHint)}
        </div>
        <div class="spread" style="margin-top:18px">
          <div><b>${L.seHandoff}</b><div class="muted small">${L.seHandoffHint}</div></div>
          <label class="switch"><input type="checkbox" data-cfg-bool="writeHandoff" ${c.writeHandoff ? 'checked' : ''}><span></span></label>
        </div>
      </div>
      <div class="card">
        <h2>${L.seAgents}</h2>
        ${S.agents.map(a => `
          <div class="wz-agent">${avatar(a)}
            <div class="grow"><b>${esc(a.label)}</b>
              <label class="field" style="margin-top:6px"><span class="hint">${L.sePath}</span>
                <input type="text" data-path="${a.id}" value="${esc(c.agents[a.id] ? c.agents[a.id].path : '')}" placeholder="${esc(a.path)}"></label></div>
            <label class="switch"><input type="checkbox" data-enable="${a.id}" ${a.enabled ? 'checked' : ''}><span></span></label>
          </div>`).join('')}
      </div>
      <div class="card">
        <h2>${L.seAdvanced}</h2>
        <div class="row">
          <button class="btn" data-open="${esc(S.home)}">${L.btnOpenData}</button>
          <button class="btn" id="rewizard">${L.btnRewizard}</button>
          <button class="btn danger" id="disconnectAll">${L.btnDisconnectAll}</button>
        </div>
      </div>
    </div>`;
}

function bindSettings() {
  document.querySelectorAll('[data-cfg]').forEach(inp => inp.addEventListener('change', async () => {
    await call('saveConfig', { [inp.dataset.cfg]: inp.value }); await refresh(); toast(L.saved, 1200);
  }));
  document.querySelectorAll('[data-cfg-bool]').forEach(inp => inp.addEventListener('change', async () => {
    await call('saveConfig', { [inp.dataset.cfgBool]: inp.checked }); await refresh(); toast(L.saved, 1200);
  }));
  document.querySelectorAll('[data-enable]').forEach(inp => inp.addEventListener('change', async () => {
    await call('saveConfig', { agents: { [inp.dataset.enable]: { enabled: inp.checked } } }); await refresh(); toast(L.saved, 1200);
  }));
  document.querySelectorAll('[data-path]').forEach(inp => inp.addEventListener('change', async () => {
    await call('saveConfig', { agents: { [inp.dataset.path]: { path: inp.value.trim() } } }); await refresh(); render(); toast(L.saved, 1200);
  }));
  const rw = $('#rewizard');
  if (rw) rw.onclick = async () => { await call('reopenOnboarding'); wizardStep = 1; await refresh(); render(); };
  const da = $('#disconnectAll');
  if (da) da.onclick = async () => {
    for (const a of S.agents.filter(x => x.connected)) await call('disconnect', a.id);
    await refresh(); render();
  };
}

// ------------------------------------------------------------ first-time guide

let wsChoice = '';
function showWizard() {
  const w = $('#wizard');
  const steps = `<div class="steps">${[1, 2, 3, 4].map(n => `<div class="${n <= wizardStep ? 'on' : ''}"></div>`).join('')}</div>
    <div class="muted small" style="margin-bottom:6px">${fmt(L.wzStep, { n: wizardStep })}</div>`;
  let body = '', foot = '';
  if (wizardStep === 1) {
    body = `<img class="hero-img" src="icon.png" alt="">
      <h1>${L.wz1Title}</h1><p class="lead">${L.wz1Lead}</p>
      <ul class="bullets">${L.wz1Points.map(p => `<li>${p}</li>`).join('')}</ul>`;
    foot = `<span></span><button class="btn primary" data-wz="next">${L.btnNext}</button>`;
  }
  if (wizardStep === 2) {
    const connected = S.agents.filter(a => a.connected).length;
    body = `<h1>${L.wz2Title}</h1><p class="lead">${L.wz2Lead}</p>
      ${S.agents.map(a => `
        <div class="wz-agent">${avatar(a)}
          <div class="grow"><b>${esc(a.label)}</b><div class="chips row" style="margin-top:4px">${agentChips(a)}</div></div>
          <div class="actions">${agentActions(a, true)}</div>
        </div>`).join('')}
      <div style="margin-top:10px"><button class="btn sm ghost" data-wz="recheck">${L.wz2Recheck}</button></div>`;
    foot = `<button class="btn ghost" data-wz="back">${L.btnBack}</button>
      <div class="row">${connected < 2 ? `<span class="muted small">${L.wzNeedTwo}</span>` : ''}
      <button class="btn ${connected ? 'primary' : ''}" data-wz="next">${connected ? L.btnNext : L.btnSkip}</button></div>`;
  }
  if (wizardStep === 3) {
    if (!wsChoice) wsChoice = S.workspace || S.defaultWorkspace;
    body = `<h1>${L.wz3Title}</h1><p class="lead">${L.wz3Lead}</p>
      <div class="row"><input type="text" id="wsInput" value="${esc(wsChoice)}" style="flex:1"><button class="btn" data-wz="pick">${L.btnChange}</button></div>`;
    foot = `<button class="btn ghost" data-wz="back">${L.btnBack}</button><button class="btn primary" data-wz="usews">${L.btnUseThis}</button>`;
  }
  if (wizardStep === 4) {
    body = `<h1>${L.wz4Title}</h1><p class="lead">${L.wz4Lead}</p>
      <ol class="bullets">${L.wz4Points.map(p => `<li>${p}</li>`).join('')}</ol>
      <div class="quote mono" style="margin-top:14px">${esc(S.workspace)}</div>`;
    foot = `<button class="btn ghost" data-wz="back">${L.btnBack}</button><button class="btn primary" data-wz="done">${L.btnDone}</button>`;
  }
  w.innerHTML = `<div class="wizard">${steps}${body}<div class="foot">${foot}</div></div>`;
  w.classList.remove('hidden');
}

async function wizardAction(act) {
  if (act === 'next') wizardStep++;
  if (act === 'back') wizardStep--;
  if (act === 'recheck') await refresh();
  if (act === 'pick') { const d = await call('chooseFolder', $('#wsInput').value); if (d) wsChoice = d; }
  if (act === 'usews') {
    wsChoice = $('#wsInput').value.trim() || S.defaultWorkspace;
    await call('setWorkspace', wsChoice);
    await refresh();
    wizardStep = 4;
  }
  if (act === 'done') { await call('finishOnboarding'); await refresh(); }
  render();
}

// ------------------------------------------------------------ events

document.addEventListener('click', async e => {
  const t = e.target.closest('button, tr[data-row]');
  if (!t) return;
  if (t.classList.contains('nav')) { page = t.dataset.page; $('#drawer').classList.add('hidden'); render(); return; }
  if (t.dataset.act) return agentAction(t.dataset.act, t.dataset.id);
  if (t.dataset.wz) return wizardAction(t.dataset.wz);
  if (t.dataset.open) return call('openPath', t.dataset.open);
  if (t.dataset.stop) { await call('stop', t.dataset.stop); toast(L.tStopped); await refresh(); return render(); }
  if (t.dataset.actWs === 'change') {
    const d = await call('chooseFolder', S.workspace || S.defaultWorkspace);
    if (d) { await call('setWorkspace', d); await refresh(); render(); }
    return;
  }
  if (t.dataset.row !== undefined) return showJob(Number(t.dataset.row));
});

const observer = new MutationObserver(() => { if (page === 'try') bindTry(); if (page === 'settings') bindSettings(); });
observer.observe($('#main'), { childList: true });

relay.onProgress(m => { tryProgress = m; const el = $('#tryProg'); if (el) el.textContent = m; });

// Keep counts and running tasks fresh while the window is open.
setInterval(async () => {
  if (document.hidden || tryBusy || Object.keys(busy).length) return;
  const before = JSON.stringify([S.running, S.lastHour]);
  await refresh(true);
  if (JSON.stringify([S.running, S.lastHour]) !== before && (page === 'overview' || page === 'history')) render();
}, 4000);

(async () => { await refresh(); await render(); })();
