'use strict';
/* global relay, I18N */

let S = null;           // latest state from the app
let page = 'home';
let L = I18N.en;
const busy = {};        // agent id -> 'check' | 'connect'
let homePrompt = '';
let leader = '';
let setupRun = null;    // first-run progress: { running, items: { key: {status, message} }, found }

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
  catch (e) { toast(fmt(L.tErr, { e: e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }), 6000); throw e; }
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
const short = id => who(id, true);

// ------------------------------------------------------------ language and theme

function applyPrefs() {
  const lang = S.prefs.lang === 'auto' ? (/^zh/i.test(S.locale) ? 'zh' : 'en') : S.prefs.lang;
  L = lang === 'zh' ? I18N.zh : I18N.en;
  document.documentElement.lang = lang;
  if (S.prefs.theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = S.prefs.theme;
  document.querySelectorAll('[data-t]').forEach(el => { el.textContent = L[el.dataset.t]; });
  $('#langSel').innerHTML = [['auto', L.langAuto], ['zh', '中文'], ['en', 'English']]
    .map(([v, t]) => `<option value="${v}" ${S.prefs.lang === v ? 'selected' : ''}>${t}</option>`).join('');
  $('#themeSeg').innerHTML = [['system', L.themeSystem], ['light', L.themeLight], ['dark', L.themeDark]]
    .map(([v, t]) => `<button data-theme-set="${v}" class="${S.prefs.theme === v ? 'on' : ''}">${t}</button>`).join('');
}

async function setPrefs(p) {
  await call('setPrefs', p);
  await refresh(true);
  render();
}

// ------------------------------------------------------------ refresh

async function refresh(light) {
  S = await call('state', !!light);
  applyPrefs();
  const max = S.config.maxCallsPerHour;
  $('#hourBar').style.width = Math.min(100, (S.lastHour / max) * 100) + '%';
  $('#hourText').textContent = fmt(L.hourUsed, { n: S.lastHour, max });
  $('#versionText').textContent = fmt(L.version, { v: S.version });
}

async function render() {
  document.querySelectorAll('.nav').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  const main = $('#main');
  if (page === 'home') main.innerHTML = await homeHtml();
  if (page === 'overview') main.innerHTML = overviewHtml();
  if (page === 'history') main.innerHTML = await historyHtml();
  if (page === 'settings') main.innerHTML = settingsHtml();
  if (page === 'home') bindHome();
  if (page === 'settings') bindSettings();
  renderSetup();
}

// ------------------------------------------------------------ agents

const ready = a => a.installed && a.connected && a.enabled && a.signedIn !== false;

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
  if (!a.connected) {
    b.push(busy[a.id] === 'connect'
      ? `<button class="btn primary sm" disabled>${L.btnConnecting}</button>`
      : `<button class="btn primary sm" data-act="connect" data-id="${a.id}">${L.btnConnect}</button>`);
  }
  b.push(busy[a.id] === 'check'
    ? `<button class="btn sm" disabled>${L.btnChecking}</button>`
    : `<button class="btn sm" data-act="check" data-id="${a.id}">${L.btnCheck}</button>`);
  if (a.connected && !compact) {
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

// ------------------------------------------------------------ start page

let historyCache = [];
async function homeHtml() {
  const leaders = S.agents.filter(a => (a.installed || a.desktop) && a.enabled && a.signedIn !== false);
  if (!leaders.some(a => a.id === leader)) leader = (leaders.find(a => a.id === S.prefs.dispatcher) || leaders[0] || {}).id || '';
  historyCache = await call('history');
  const recent = historyCache.slice(0, 5);
  const hero = leaders.length ? `
    <div class="card hero">
      <h1>${L.homeTitle}</h1>
      <div class="muted">${L.homeSub}</div>
      <div class="open-grid">${leaders.map(a => `
        <button class="open-card" data-start="${a.id}">${avatar(a)}
          <span><b>${esc(fmt(L.openWith, { name: short(a.id) }))}</b><span class="muted small">${a.desktop && S.prefs.openIn !== 'terminal' ? L.viaApp : L.viaTerminal}</span></span>
        </button>`).join('')}
      </div>
      <details class="prompt-box" ${homePrompt ? 'open' : ''}><summary>${L.promptOptional}</summary>
        <textarea id="homePrompt" placeholder="${esc(L.homePlaceholder)}">${esc(homePrompt)}</textarea>
      </details>
    </div>` : `<div class="card empty">${L.noLeader}</div>`;
  const team = S.agents.map(a => `
    <div class="mini-agent u2">${avatar(a)}
      <div class="grow"><b>${esc(short(a.id))}</b><div class="chips row u3">${agentChips(a)}</div></div>
      ${ready(a) ? '' : `<div class="actions">${agentActions(a, true)}</div>`}
    </div>`).join('');
  const running = S.running.length ? `
    <div class="card section"><h2>${L.runningTitle}</h2>
      ${S.running.map(j => `
        <div class="running-item"><div class="spinner"></div>
          <div class="u4"><b>${esc(short(j.caller))} → ${esc(short(j.agent))}</b><div class="muted small mono">${esc(j.cwd)}</div></div>
          <button class="btn sm danger" data-stop="${esc(j.id)}">${L.btnStop}</button>
        </div>`).join('')}
    </div>` : '';
  const recentHtml = recent.length ? recent.map((j, i) => {
    const cls = { done: 'ok', failed: 'bad', timeout: 'bad', cancelled: 'off', running: 'warn', lost: 'off' }[j.status] || 'off';
    return `<div class="recent-item" data-row="${i}"><span class="muted small nowrap">${localTime(j.started)}</span>
      <b class="nowrap">${esc(short(j.caller))} → ${esc(short(j.agent))}</b><span class="task">${esc(j.task)}</span>
      <span class="chip ${cls}">${esc(L.status[j.status] || j.status)}</span></div>`;
  }).join('') : `<div class="muted">${L.recentEmpty}</div>`;
  return `
    ${hero}
    ${running}
    <div class="two-col section">
      <div class="card"><div class="spread"><h2>${L.recentTitle}</h2><button class="btn sm ghost" data-goto="history">${L.recentMore}</button></div>${recentHtml}</div>
      <div class="card"><div class="spread"><h2>${L.teamTitle}</h2><button class="btn sm ghost" data-goto="overview">${L.teamMore}</button></div>${team}
        <div class="muted small u5">${L.autoStartNote}</div>
        <div class="muted small u5">${L.wsTitle}：<span class="mono">${esc(S.workspace || S.defaultWorkspace)}</span>
          <button class="btn sm ghost" data-open="${esc(S.workspace || S.defaultWorkspace)}">${L.btnOpen}</button></div>
      </div>
    </div>`;
}

function bindHome() {
  const ta = $('#homePrompt');
  if (ta) ta.addEventListener('input', () => { homePrompt = ta.value; });
  document.querySelectorAll('[data-start]').forEach(btn => btn.onclick = async () => {
    const agent = btn.dataset.start;
    if (ta) homePrompt = ta.value;
    const r = await call('startChat', { agent, prompt: homePrompt });
    toast(fmt(r.via === 'app' ? (homePrompt.trim() ? L.tStartedApp : L.tStartedAppEmpty) : L.tStarted, { name: who(agent) }), 9000);
    homePrompt = '';
    await refresh(true); render();
  });
}

// ------------------------------------------------------------ team page

function overviewHtml() {
  const connected = S.agents.filter(a => a.connected && a.enabled).length;
  const cards = S.agents.map(a => `
    <div class="card agent">
      <div class="agent-head">${avatar(a)}<div><h3>${esc(a.label)}</h3><div class="muted small">${esc(a.vendor)} · ${esc(fmt(L.needs, { plan: a.plan }))}</div></div></div>
      <div class="chips">${agentChips(a)}</div>
      <div class="desc">${L.goodAt}${esc(L.good[a.id] || a.strengths)}</div>
      <div class="actions">${agentActions(a)}</div>
    </div>`).join('');
  return `
    <div class="page-head"><div><h1>${L.ovTitle}</h1><div class="muted">${L.ovSub} ${L.autoStartNote}</div></div></div>
    <div class="stats">
      <div class="card stat"><div class="num">${connected}</div><div class="lbl">${L.statConnected}</div></div>
      <div class="card stat"><div class="num">${S.running.length}</div><div class="lbl">${L.statRunning}</div></div>
      <div class="card stat"><div class="num">${S.lastHour}<span class="muted u6"> / ${S.config.maxCallsPerHour}</span></div><div class="lbl">${L.statHour}</div></div>
    </div>
    <div class="grid">
      ${cards}
      <div class="card agent">
        <div class="agent-head"><div class="avatar av-soon">+</div><h3>${L.soonTitle}</h3></div>
        <div class="desc">${L.soonText}</div>
        <div class="soon-list"><span>Cursor CLI</span><span>GitHub Copilot CLI</span><span>Qwen Code</span><span>Kimi CLI</span><span>OpenCode</span><span>DeepSeek</span></div>
      </div>
    </div>`;
}

// ------------------------------------------------------------ history

async function historyHtml() {
  historyCache = await call('history');
  if (!historyCache.length) return `<div class="page-head"><div><h1>${L.hiTitle}</h1><div class="muted">${L.hiSub}</div></div></div><div class="card empty">${L.hiEmpty}</div>`;
  const rows = historyCache.map((j, i) => {
    const u = j.usage;
    const tokens = u ? `${u.input.toLocaleString()} / ${(u.cached || 0).toLocaleString()} / ${u.output.toLocaleString()}` : '—';
    const cls = { done: 'ok', failed: 'bad', timeout: 'bad', cancelled: 'off', running: 'warn', lost: 'off' }[j.status] || 'off';
    return `<tr data-row="${i}">
      <td class="muted nowrap">${localTime(j.started)}</td>
      <td class="nowrap"><b>${esc(short(j.caller))}</b> → <b>${esc(short(j.agent))}</b><div class="muted small">${esc(L.mode[j.mode] || '')}</div></td>
      <td><div class="task">${esc(j.task)}</div></td>
      <td><span class="chip ${cls}">${esc(L.status[j.status] || j.status)}</span></td>
      <td class="muted">${j.secs != null ? j.secs + 's' : ''}</td>
      <td class="muted mono">${tokens}</td>
    </tr>`;
  }).join('');
  return `<div class="page-head"><div><h1>${L.hiTitle}</h1><div class="muted">${L.hiSub}</div></div></div>
    <div class="card u7"><table>
      <thead><tr><th>${L.colTime}</th><th>${L.colWho}</th><th>${L.colTask}</th><th>${L.colStatus}</th><th>${L.colTime2}</th><th>${L.colTokens}</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
}

async function showJob(i) {
  const j = historyCache[i];
  if (!j) return;
  const out = await call('output', j.job);
  const u = j.usage;
  const d = $('#drawer');
  d.innerHTML = `
    <div class="spread"><h2 class="u8">${esc(who(j.caller))} → ${esc(who(j.agent))}</h2><button class="btn sm" id="closeDrawer">${L.btnClose}</button></div>
    <div class="kv">
      <div>${L.dMode}</div><div>${esc(L.mode[j.mode] || '')}${j.resumed ? esc(L.dContinued) : ''}</div>
      <div>${L.dFolder}</div><div class="mono">${esc(j.cwd)}</div>
      <div>${L.dStatus}</div><div>${esc(L.status[j.status] || j.status)}</div>
      <div>${L.dTime}</div><div>${j.secs != null ? j.secs + 's' : ''} · ${localTime(j.started)}</div>
      <div>${L.dTokens}</div><div class="mono">${u ? `${u.input.toLocaleString()} / ${(u.cached || 0).toLocaleString()} / ${u.output.toLocaleString()}` : '—'}</div>
    </div>
    <h3>${L.dTask}</h3><div class="result u9">${esc(j.task)}</div>
    <h3>${L.dReply}</h3><div class="result u10">${esc(out || '—')}</div>`;
  d.classList.remove('hidden');
  $('#closeDrawer').onclick = () => d.classList.add('hidden');
}

// ------------------------------------------------------------ settings

function settingsHtml() {
  const c = S.config;
  const num = (key, label, hint) => `<label class="field">${label}<input type="number" min="1" data-cfg="${key}" value="${c[key]}"><span class="hint">${hint}</span></label>`;
  const opt = (cur, list) => list.map(([v, t]) => `<button data-${cur.attr}="${v}" class="${cur.val === v ? 'on' : ''}">${t}</button>`).join('');
  return `
    <div class="page-head"><div><h1>${L.seTitle}</h1><div class="muted">${L.seSub}</div></div></div>
    <div class="stack">
      <div class="card">
        <h2>${L.seLook}</h2>
        <div class="row u11">
          <div class="row"><span>${L.seLang}</span><div class="seg">${opt({ attr: 'lang-set', val: S.prefs.lang }, [['auto', L.langAuto], ['zh', '中文'], ['en', 'English']])}</div></div>
          <div class="row"><span>${L.seOpenIn}</span><div class="seg">${opt({ attr: 'open-in', val: S.prefs.openIn }, [['app', L.openApp], ['terminal', L.openTerminal]])}</div></div>
          <div class="row"><span>${L.seTheme}</span><div class="seg">${opt({ attr: 'theme-set', val: S.prefs.theme }, [['system', L.themeSystem], ['light', L.themeLight], ['dark', L.themeDark]])}</div></div>
        </div>
      </div>
      <div class="card">
        <h2>${L.seWorkspace}</h2>
        <div class="muted small u12">${L.seWorkspaceHint}</div>
        <div class="row"><span class="mono u13">${esc(S.workspace || S.defaultWorkspace)}</span>
          <button class="btn sm" data-open="${esc(S.workspace || S.defaultWorkspace)}">${L.btnOpen}</button>
          <button class="btn sm" data-act-ws="change">${L.btnChange}</button></div>
      </div>
      <div class="card">
        <h2>${L.seLimits}</h2>
        <div class="form-grid">
          ${num('maxCallsPerHour', L.seHour, L.seHourHint)}
          ${num('maxConcurrent', L.seConc, L.seConcHint)}
          ${num('timeoutMinutes', L.seTimeout, L.seTimeoutHint)}
          ${num('maxReplyChars', L.seReply, L.seReplyHint)}
        </div>
        <div class="spread u14">
          <div><b>${L.seHandoff}</b><div class="muted small">${L.seHandoffHint}</div></div>
          <label class="switch"><input type="checkbox" data-cfg-bool="writeHandoff" ${c.writeHandoff ? 'checked' : ''}><span></span></label>
        </div>
      </div>
      <div class="card">
        <h2>${L.seAgents}</h2>
        ${S.agents.map(a => `
          <div class="wz-agent">${avatar(a)}
            <div class="grow"><b>${esc(a.label)}</b>
              <label class="field u15"><span class="hint">${L.sePath}</span>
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
  const saved = async () => { await refresh(true); toast(L.saved, 1200); };
  document.querySelectorAll('[data-cfg]').forEach(inp => inp.addEventListener('change', async () => {
    await call('saveConfig', { [inp.dataset.cfg]: inp.value }); await saved();
  }));
  document.querySelectorAll('[data-cfg-bool]').forEach(inp => inp.addEventListener('change', async () => {
    await call('saveConfig', { [inp.dataset.cfgBool]: inp.checked }); await saved();
  }));
  document.querySelectorAll('[data-enable]').forEach(inp => inp.addEventListener('change', async () => {
    await call('saveConfig', { agents: { [inp.dataset.enable]: { enabled: inp.checked } } }); await saved();
  }));
  document.querySelectorAll('[data-path]').forEach(inp => inp.addEventListener('change', async () => {
    await call('saveConfig', { agents: { [inp.dataset.path]: { path: inp.value.trim() } } }); await refresh(); render(); toast(L.saved, 1200);
  }));
  const rw = $('#rewizard');
  if (rw) rw.onclick = () => startSetup();
  const da = $('#disconnectAll');
  if (da) da.onclick = async () => {
    for (const a of S.agents.filter(x => x.connected)) await call('disconnect', a.id);
    await refresh(); render();
  };
}

// ------------------------------------------------------------ automatic first-run setup

async function startSetup() {
  setupRun = { running: true, items: {}, found: null };
  renderSetup();
  try { await call('autoSetup'); } catch {}
  setupRun.running = false;
  await refresh();
  render();
}

relay.onSetup(m => {
  if (!setupRun) return;
  if (m.step === 'find') setupRun.found = m.found;
  setupRun.items[m.step] = { status: m.status, message: m.message };
  renderSetup();
});

function renderSetup() {
  const w = $('#wizard');
  if (!setupRun) { w.classList.add('hidden'); return; }
  const it = k => setupRun.items[k] || { status: 'wait' };
  const dot = st => st === 'done' ? '<div class="dot done">✓</div>' : st === 'failed' ? '<div class="dot failed">!</div>'
    : st === 'working' ? '<div class="spinner"></div>' : '<div class="dot wait"></div>';
  const row = (label, k, extra = '') => `<div class="setup-item">${dot(it(k).status)}<div class="grow">${label}${extra}</div></div>`;
  const found = setupRun.found || [];
  const names = found.map(short).join('、');
  let list = row(L.sFind, 'find', setupRun.found ? `<div class="muted small">${found.length ? fmt(L.sFound, { n: found.length, names }) : L.sNone}</div>` : '');
  for (const id of found) list += row(fmt(L.sConnect, { name: short(id) }), 'connect:' + id);
  list += row(L.sWorkspace, 'workspace', it('workspace').status === 'done' && S ? `<div class="muted small mono">${esc(S.workspace || S.defaultWorkspace)}</div>` : '');
  for (const id of found) list += row(fmt(L.sLogin, { name: short(id) }), 'login:' + id);

  let need = '';
  if (!setupRun.running && S) {
    const items = [];
    for (const a of S.agents) {
      if (!a.installed) items.push([a, fmt(L.needInstall, { name: a.label })]);
      else if (!a.connected) items.push([a, fmt(L.needConnect, { name: a.label })]);
      else if (a.signedIn === false) items.push([a, fmt(L.needLogin, { name: a.label })]);
    }
    if (items.length) {
      need = `<div class="need"><b>${L.setupNeed}</b>${items.map(([a, t]) => `
        <div class="setup-item">${avatar(a)}<div class="grow">${esc(t)}</div><div class="row">${agentActions(a, true)}</div></div>`).join('')}</div>`;
    }
  }
  const done = !setupRun.running;
  w.innerHTML = `<div class="wizard">
    <img class="hero-img" src="icon.png" alt="">
    <h1>${done ? L.setupDoneTitle : L.setupTitle}</h1>
    <p class="lead">${done ? L.setupDoneSub : L.setupSub}</p>
    <div class="setup-list">${list}</div>
    ${need}
    <div class="foot">${done ? `<button class="btn ghost" id="setupAgain">${L.btnRecheckAll}</button><button class="btn primary big" id="setupClose">${L.btnEnter}</button>` : '<span></span>'}</div>
  </div>`;
  w.classList.remove('hidden');
  const close = $('#setupClose');
  if (close) close.onclick = () => { setupRun = null; page = 'home'; render(); };
  const again = $('#setupAgain');
  if (again) again.onclick = () => startSetup();
}

// ------------------------------------------------------------ events

document.addEventListener('change', e => {
  if (e.target.id === 'langSel') setPrefs({ lang: e.target.value });
});

document.addEventListener('click', async e => {
  const t = e.target.closest('button, tr[data-row], .recent-item');
  if (!t) return;
  if (t.classList.contains('nav')) { page = t.dataset.page; $('#drawer').classList.add('hidden'); render(); return; }
  if (t.dataset.goto) { page = t.dataset.goto; render(); return; }
  if (t.dataset.themeSet) return setPrefs({ theme: t.dataset.themeSet });
  if (t.dataset.langSet) return setPrefs({ lang: t.dataset.langSet });
  if (t.dataset.openIn) return setPrefs({ openIn: t.dataset.openIn });
  if (t.dataset.act) return agentAction(t.dataset.act, t.dataset.id);
  if (t.dataset.open) return call('openPath', t.dataset.open);
  if (t.dataset.stop) { await call('stop', t.dataset.stop); toast(L.tStopped); await refresh(); return render(); }
  if (t.dataset.actWs === 'change') {
    const d = await call('chooseFolder', S.workspace || S.defaultWorkspace);
    if (d) { await call('setWorkspace', d); await refresh(); render(); }
    return;
  }
  if (t.dataset.row !== undefined) return showJob(Number(t.dataset.row));
});

// Keep counts and running tasks fresh while the window is open.
setInterval(async () => {
  if (document.hidden || setupRun || Object.keys(busy).length) return;
  if (document.activeElement && /TEXTAREA|INPUT/.test(document.activeElement.tagName)) return;
  const before = JSON.stringify([S.running, S.lastHour]);
  await refresh(true);
  if (JSON.stringify([S.running, S.lastHour]) !== before && page !== 'settings') render();
}, 4000);

(async () => {
  await refresh();
  if (!S.onboarded) startSetup();
  await render();
})();
