// NJMS Quiz Up — host / admin panel.
import {
  api, openStream, getAdminToken, setAdminToken, clearAdminToken, setUnauthorizedHandler, getServerClockOffset
} from './api.js';
import {
  esc, icons, toast, openModal, confirmDialog, spinnerBox, emptyBox,
  setFormError, withBusy, typeLabel, fmtNum, fmtDate, fmtDateTime,
  fmtResponseMs, fullName, brandLogo, DEFAULT_LOGO_URL
} from './ui.js';

// All admin requests authenticate with the admin token.
const adm = {
  get: (path) => api.get(path, { admin: true }),
  post: (path, body) => api.post(path, body ?? {}, { admin: true }),
  put: (path, body) => api.put(path, body ?? {}, { admin: true }),
  del: (path) => api.del(path, { admin: true }),
  upload: (file) => api.upload('/api/admin/upload', file, { admin: true }),
  uploadLogo: (file) => api.upload('/api/admin/logo', file, { admin: true }),
  removeLogo: () => api.del('/api/admin/logo', { admin: true })
};

const NAV = [
  { key: 'console', label: 'Live console', icon: 'live' },
  { key: 'quizzes', label: 'Quizzes & questions', icon: 'list' },
  { key: 'sessions', label: 'Sessions & history', icon: 'history' },
  { key: 'leaderboard', label: 'Leaderboard', icon: 'trophy' },
  { key: 'participants', label: 'Participants', icon: 'users' },
  { key: 'broadcast', label: 'Broadcast', icon: 'megaphone' },
  { key: 'notifications', label: 'Notifications', icon: 'send' },
  { key: 'ads', label: 'Ads', icon: 'image' },
  { key: 'settings', label: 'Settings', icon: 'settings' }
];

const VIEW_TITLES = {
  console: 'Live console', quizzes: 'Quizzes & questions', sessions: 'Sessions & history',
  leaderboard: 'Leaderboard', participants: 'Participants', broadcast: 'Broadcast',
  notifications: 'In-app notifications', ads: 'Sponsored ads', settings: 'Settings'
};

const VIEW_HINTS = {
  console: 'Start a live quiz, control the stage, run the timeline and send quick updates.',
  quizzes: 'Create quizzes and add questions one by one or upload them in bulk.',
  sessions: 'Every past session with its results, answers and exports.',
  leaderboard: 'Overall ranking across all quizzes and sessions.',
  participants: 'Registered players and their contact details.',
  broadcast: 'Push a live in-app notification to every participant screen right now.',
  notifications: 'Schedule and manage messages shown inside the participant app.',
  ads: 'Upload image or video ads that rotate on the participant portal.',
  settings: 'Logo, quiz defaults and host account information.'
};

const STATUS_PILL = {
  lobby: 'pill-live', countdown: 'pill-warn', prequestion: 'pill-warn', question: 'pill-live',
  leaderboard: 'pill-violet', ended: 'pill-idle'
};
const STATUS_LABEL = {
  lobby: 'Lobby open', countdown: 'Countdown', prequestion: 'Get ready', question: 'Question live',
  leaderboard: 'Leaderboard', ended: 'Ended'
};

let uidCounter = 0;
function rid(prefix = 'o') {
  uidCounter += 1;
  return `${prefix}_${Date.now().toString(36)}${uidCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function parseRoute() {
  let h = location.hash || '';
  if (h === '#/admin' || h === '#/admin/' || h === '') return { view: 'console', sub: null };
  if (h.startsWith('#/admin/')) h = h.slice('#/admin/'.length);
  else h = h.replace(/^#\/?/, '');
  const [rawView, rawSub] = h.split('/');
  let view = 'console';
  try { view = decodeURIComponent(rawView || 'console'); } catch { view = rawView || 'console'; }
  let sub = null;
  if (rawSub) {
    const clean = rawSub.split('?')[0];
    try { sub = decodeURIComponent(clean); } catch { sub = clean; }
  }
  return { view, sub };
}

function fmtClock(secs) {
  if (secs >= 60) return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  return `${secs}s`;
}

function tableHtml(headers, rows) {
  return `<div class="table-wrap"><table class="table">
    <thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}

// Downloads that require the admin bearer token must go through fetch + blob.
async function downloadAdmin(path, filename) {
  const token = getAdminToken();
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  let res;
  try {
    res = await fetch(path, { headers, credentials: 'same-origin' });
  } catch {
    throw new Error('Network problem — could not reach the quiz server.');
  }
  if (!res.ok) {
    let msg = `Download failed (${res.status}).`;
    try {
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('json')) { const d = await res.json(); if (d && d.error) msg = d.error; }
    } catch { /* ignore */ }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function createAdminApp(root) {
  const state = {
    me: null,               // { username, usingDefaultPassword }
    live: null,             // adminLiveState
    clockOffset: 0,
    lastLiveKey: '',
    liveSig: '',
    stream: null,
    pollTimer: null,
    clockTimer: null,
    refreshTimer: null,
    loading: new Set(),
    loadError: {},
    quizzes: null,          // quiz summaries
    quizDraft: null,        // { id|null, key, quiz }
    sessions: null,         // session summaries
    sessionView: null,      // { id, session, answers, quiz }
    users: null,            // { list, total }
    userQuery: '',
    broadcasts: null,
    bcDraft: '',
    ads: null,
    notifications: null,
    noteKind: 'message',
    config: null,
    logoUrl: '',
    lobbyVideoDraft: null,  // { sessionId, value }
    timelineDraft: null,    // { sessionId, items, dirty }
    musicDraft: null,       // { sessionId, key, url, title, volume, dirty }
    disposed: false
  };

  // ---------- auth plumbing ----------
  setUnauthorizedHandler((info) => {
    if (state.disposed) return;
    if (!info || !info.admin || info.path === '/api/admin/login') return;
    if (!getAdminToken()) return;
    clearAdminToken();
    resetData();
    stopLive();
    state.me = null;
    toast('Your host session expired. Please sign in again.', 'warning');
    render();
  });

  function resetData() {
    state.live = null; state.lastLiveKey = ''; state.liveSig = '';
    state.quizzes = null; state.quizDraft = null;
    state.sessions = null; state.sessionView = null;
    state.users = null; state.userQuery = '';
    state.broadcasts = null; state.bcDraft = '';
    state.ads = null; state.notifications = null; state.config = null;
    state.loading.clear(); state.loadError = {};
    state.lobbyVideoDraft = null;
  }

  // ---------- navigation ----------
  function go(hash) {
    if (location.hash === hash || (!location.hash && hash === '#/admin')) render();
    else location.hash = hash;
  }

  // ---------- live state (SSE + polling fallback) ----------
  function ensureLive() {
    if (state.stream || state.pollTimer || state.disposed) return;
    if (!state.clockTimer) state.clockTimer = setInterval(tickClock, 200);
    if (typeof EventSource === 'undefined') { startPolling(); return; }
    const es = openStream('/api/admin/stream', {
      admin: true,
      events: {
        'admin-state': (d) => applyLive(d),
        'broadcast': (b) => onBroadcastEvent(b),
        'notifications': () => onNotificationsEvent()
      },
      onStatus: (s) => { if (s === 'error') scheduleStateRefresh(); }
    });
    if (!es) { startPolling(); return; }
    state.stream = es;
    refreshLive();
  }

  function startPolling() {
    if (state.pollTimer || state.disposed) return;
    refreshLive();
    state.pollTimer = setInterval(() => { refreshLive(); }, 2500);
  }

  async function refreshLive() {
    try {
      const d = await adm.get('/api/admin/state');
      applyLive(d);
    } catch { /* transient; stream or next poll retries */ }
  }

  function scheduleStateRefresh() {
    if (state.refreshTimer || state.disposed) return;
    state.refreshTimer = setTimeout(() => {
      state.refreshTimer = null;
      if (state.disposed) return;
      if (!state.stream || state.stream.readyState === 2) {
        if (state.stream) {
          try { state.stream.close(); } catch { /* ignore */ }
          state.stream = null;
          startPolling();
        }
        refreshLive();
      }
    }, 1800);
  }

  function liveKey() {
    const s = state.live?.activeSession;
    if (!s) return 'none';
    const music = s.backgroundMusic || {};
    return [s.id, s.status, s.currentQuestionIndex, s.participantCount, s.onlineCount,
      s.answeredCount, s.phaseEndsAt || 0, s.phaseStartedAt || 0, s.videoUrl || '',
      s.currentTimelineIndex ?? -1, (s.timeline || []).length, state.live?.activeAdId || '',
      s.stoppedAt || 0, (s.timeline || []).map((seg) => `${seg.type}:${seg.id || ''}:${seg.url || ''}:${seg.title || ''}:${seg.durationSeconds || 0}`).join(','),
      `${music.playing ? 1 : 0}|${music.url || ''}|${music.title || ''}|${music.volume ?? ''}|${music.loop === false ? 0 : 1}`].join('|');
  }

  function applyLive(data) {
    if (!data || state.disposed) return;
    state.live = data;
    state.clockOffset = getServerClockOffset();
    const s = data.activeSession || null;
    const sig = s ? `${s.id}|${s.status}` : 'none';
    const sigChanged = sig !== state.liveSig;
    state.liveSig = sig;
    const key = liveKey();
    const changed = key !== state.lastLiveKey;
    state.lastLiveKey = key;
    updateLiveChrome();
    if (!changed) return;
    const input = root.querySelector('[data-lobby-video]');
    if (input) state.lobbyVideoDraft = { sessionId: s?.id || null, value: input.value };
    const r = parseRoute();
    if (r.view === 'console') {
      paintView();
    } else if (r.view === 'leaderboard') {
      const viewing = state.sessionView?.id || r.sub;
      if (sigChanged || (s && viewing === s.id)) paintView();
    } else if (r.view === 'sessions') {
      if (!r.sub && sigChanged) { state.sessions = null; paintView(); }
      else if (r.sub && state.sessionView && s && state.sessionView.id === s.id) {
        state.sessionView = null;
        paintView();
      }
    }
  }

  function tickClock() {
    if (state.disposed || !root.querySelector('#dashView')) return;
    const now = Date.now() + getServerClockOffset();
    const s = state.live?.activeSession;
    const big = root.querySelector('[data-countdown-big]');
    if (big && s && s.phaseEndsAt) {
      const secs = Math.max(0, Math.ceil((s.phaseEndsAt - now) / 1000));
      big.textContent = s.status === 'prequestion' ? String(secs) : fmtClock(secs);
    }
    const pill = root.querySelector('[data-countdown-pill]');
    if (pill && s && s.phaseEndsAt) {
      pill.textContent = `${Math.max(0, Math.ceil((s.phaseEndsAt - now) / 1000))}s left`;
    }
    const segClock = root.querySelector('[data-seg-clock]');
    if (segClock && s && s.status === 'video' && s.phaseEndsAt) {
      segClock.textContent = `${Math.max(0, Math.ceil((s.phaseEndsAt - now) / 1000))}s`;
    }
    const bar = root.querySelector('[data-timerbar]');
    if (bar && s && s.status === 'question' && s.phaseEndsAt) {
      const total = Math.max(1000, (s.phaseEndsAt - (s.phaseStartedAt || now)));
      const left = Math.max(0, s.phaseEndsAt - now);
      bar.style.width = `${Math.max(0, Math.min(100, (left / total) * 100))}%`;
    }
  }

  function updateLiveChrome() {
    const pill = root.querySelector('[data-live-pill]');
    if (!pill) return;
    const s = state.live?.activeSession;
    if (!s) {
      pill.className = 'pill pill-idle';
      pill.textContent = 'No live quiz';
      return;
    }
    pill.className = `pill ${STATUS_PILL[s.status] || 'pill-idle'}`;
    let text = STATUS_LABEL[s.status] || s.status;
    if (s.status === 'question' || s.status === 'prequestion') text += ` · Q${(s.currentQuestionIndex || 0) + 1}/${s.totalQuestions}`;
    if (s.status === 'lobby' || s.status === 'countdown' || s.status === 'prequestion' || s.status === 'question') text += ` · ${fmtNum(s.participantCount)} players`;
    pill.textContent = text;
  }

  // ---------- data loading ----------
  async function loadOnce(key, fn) {
    if (state.loading.has(key)) return;
    state.loading.add(key);
    try {
      await fn();
      delete state.loadError[key];
    } catch (err) {
      if (err?.status === 401) return;
      state.loadError[key] = err?.message || 'Could not load data.';
    } finally {
      state.loading.delete(key);
      if (!state.disposed) paintView();
    }
  }

  function needLoad(el, key, fn, text) {
    const err = state.loadError[key];
    if (err) {
      el.innerHTML = `<div class="card"><h3>Could not load</h3><p class="muted">${esc(err)}</p>
        <button class="btn btn-primary" data-retry type="button">Try again</button></div>`;
      const b = el.querySelector('[data-retry]');
      if (b) b.addEventListener('click', () => { delete state.loadError[key]; el.innerHTML = spinnerBox(text); loadOnce(key, fn); });
      return;
    }
    el.innerHTML = spinnerBox(text);
    loadOnce(key, fn);
  }

  // ---------- render entry ----------
  let metaLogoLoaded = false;
  function setLogo(url) {
    state.logoUrl = url || '';
    root.querySelectorAll('.brand-logo').forEach((node) => { node.innerHTML = brandLogo(state.logoUrl); });
  }
  async function loadMetaLogo() {
    if (metaLogoLoaded) return;
    metaLogoLoaded = true;
    try {
      const meta = await api.get('/api/meta', { token: null });
      setLogo(meta?.logoUrl || '');
    } catch { metaLogoLoaded = false; }
  }
  function renderLogin(message) {
    stopLive();
    loadMetaLogo();
    root.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-card">
        <div class="brand"><div class="brand-mark brand-logo">${brandLogo(state.logoUrl)}</div><div class="brand-name">NJMS Quiz Up</div></div>
        <h2 class="auth-title">Host panel sign in</h2>
        <p class="auth-sub">Set up quizzes, run the live quiz and control what participants see.</p>
        ${message ? `<div class="form-error show" role="alert">${esc(message)}</div>` : ''}
        <form id="adminLoginForm" class="form" novalidate>
          <label class="field"><span>Username</span><input class="input" name="username" autocomplete="username" required /></label>
          <label class="field"><span>Password</span><input class="input" name="password" type="password" autocomplete="current-password" required /></label>
          <div class="form-error" role="alert"></div>
          <button class="btn btn-primary btn-block btn-lg" type="submit">${icons.shield}<span>Sign in</span></button>
        </form>
        <div class="hint">The host account is configured with the <span class="mono">ADMIN_USERNAME</span> and <span class="mono">ADMIN_PASSWORD</span> environment variables.</div>
        <a class="side-link" href="#/">← Back to the participant portal</a>
      </div>
    </div>`;
    const form = root.querySelector('#adminLoginForm');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const username = form.username.value.trim();
      const password = form.password.value;
      if (!username || !password) { setFormError(form, 'Enter your username and password.'); return; }
      const btn = form.querySelector('button[type=submit]');
      withBusy(btn, async () => {
        try {
          const res = await api.post('/api/admin/login', { username, password }, { admin: true });
          setAdminToken(res.token);
          resetData();
          state.me = { username: res.username, usingDefaultPassword: Boolean(res.usingDefaultPassword) };
          ensureLive();
          toast('Signed in to the host panel.', 'success');
          go('#/admin/console');
        } catch (err) {
          setFormError(form, err?.message || 'Sign in failed.');
        }
      });
    });
  }

  let bootInFlight = false;
  async function boot() {
    if (bootInFlight) return;
    bootInFlight = true;
    try {
      try {
        const meta = await api.get('/api/meta', { token: null });
        state.logoUrl = meta?.logoUrl || '';
      } catch { /* logo is optional */ }
      const me = await adm.get('/api/admin/me');
      state.me = { username: me.username, usingDefaultPassword: Boolean(me.usingDefaultPassword) };
      ensureLive();
      render();
    } catch (err) {
      if (getAdminToken()) {
        root.innerHTML = `<div class="app-loading"><div class="card">
          <h3>Could not open the host panel</h3>
          <p class="muted">${esc(err?.message || 'Network error. Please check your connection.')}</p>
          <button class="btn btn-primary" id="bootRetry" type="button">Try again</button>
        </div></div>`;
        const b = root.querySelector('#bootRetry');
        if (b) b.addEventListener('click', () => { root.innerHTML = `<div class="app-loading">${spinnerBox('Opening host panel…')}</div>`; boot(); });
      }
    } finally {
      bootInFlight = false;
    }
  }

  function render() {
    if (state.disposed) return;
    if (!getAdminToken()) {
      state.me = null;
      renderLogin();
      return;
    }
    if (!state.me) {
      root.innerHTML = `<div class="app-loading">${spinnerBox('Opening host panel…')}</div>`;
      boot();
      return;
    }
    ensureLive();
    renderShell();
  }

  function renderShell() {
    const r = parseRoute();
    const title = VIEW_TITLES[r.view] || 'Host panel';
    root.innerHTML = `
    <div class="dash">
      <aside class="dash-side">
        <a class="dash-brand" href="#/admin/console"><span class="brand-mark brand-logo">${brandLogo(state.logoUrl)}</span><span class="dash-brand-text"><strong>NJMS Quiz Up</strong><small>host panel</small></span></a>
        <nav class="dash-nav" aria-label="Host panel">
          ${NAV.map((n) => { const on = r.view === n.key; return `<a class="dash-nav-item${on ? ' active' : ''}" href="#/admin/${n.key}"${on ? ' aria-current="page"' : ''}>${icons[n.icon]}<span>${esc(n.label)}</span></a>`; }).join('')}
        </nav>
        <div class="dash-side-foot">
          <a class="dash-nav-item" href="#/">${icons.user}<span>Participant portal</span></a>
          <button class="dash-nav-item" id="adminLogout" type="button">${icons.logout}<span>Sign out</span></button>
        </div>
      </aside>
      <main class="dash-main">
        <header class="dash-top">
          <div><h1 class="dash-title">${esc(title)}</h1>
            <div class="dash-sub">${esc(VIEW_HINTS[r.view] || 'Manage your live quiz.')} <span class="faint">· Signed in as ${esc(state.me?.username || 'admin')}</span></div></div>
          <div class="dash-top-actions"><span class="pill pill-idle" data-live-pill>…</span></div>
        </header>
        <div id="dashView" class="dash-view"></div>
      </main>
    </div>`;
    const logout = root.querySelector('#adminLogout');
    if (logout) logout.addEventListener('click', () => {
      clearAdminToken();
      resetData();
      stopLive();
      state.me = null;
      toast('Signed out.', 'info');
      if (location.hash === '#/admin') render(); else go('#/admin');
    });
    paintView();
    updateLiveChrome();
    tickClock();
  }

  function paintView() {
    const el = root.querySelector('#dashView');
    if (!el || state.disposed) return;
    const r = parseRoute();
    updateLiveChrome();
    try {
      if (r.view === 'quizzes') { if (r.sub) paintQuizEditor(el, r.sub); else paintQuizzes(el); }
      else if (r.view === 'sessions') { if (r.sub) paintSessionDetail(el, r.sub); else paintSessions(el); }
      else if (r.view === 'leaderboard') paintLeaderboard(el, r);
      else if (r.view === 'participants') paintParticipants(el);
      else if (r.view === 'broadcast') paintBroadcast(el);
      else if (r.view === 'notifications') paintNotifications(el);
      else if (r.view === 'ads') paintAds(el);
      else if (r.view === 'settings') paintSettings(el);
      else paintConsole(el);
    } catch (err) {
      console.error('[admin] paint error', err);
      el.innerHTML = `<div class="card"><h3>Could not render this screen</h3><p class="muted">${esc(err?.message || String(err))}</p></div>`;
    }
  }

  // ---------- LIVE CONSOLE ----------
  function paintConsole(el) {
    if (!state.live) {
      el.innerHTML = spinnerBox('Connecting to live state…');
      ensureLive();
      refreshLive();
      return;
    }
    const s = state.live.activeSession;
    if (s && s.status !== 'ended') { renderLiveConsole(el, s); return; }
    renderConsoleSetup(el, s && s.status === 'ended' ? s : null);
  }

  function endedSummaryHtml(session) {
    const board = session.leaderboard || [];
    const top = board.slice(0, 3);
    return `<div class="card">
      <div class="card-head"><h3 class="card-title">${icons.trophy} Last finished quiz</h3><span class="pill pill-idle">Ended</span></div>
      <div class="bold">${esc(session.title)}</div>
      <div class="muted small">${fmtNum(session.participantCount)} participants · ${fmtNum(session.totalQuestions)} questions · finished ${esc(fmtDateTime(session.endedAt))}</div>
      ${top.length ? `<div class="podium mt-16">${top.map((r, i) => `<div class="podium-item"><div class="podium-rank">#${r.rank || i + 1}</div><div class="podium-name">${esc(r.name)} ${esc(r.surname)}</div><div class="podium-score">${fmtNum(r.score)} pts</div></div>`).join('')}</div>`
        : `<div class="muted mt-16">No participants joined this session.</div>`}
      <div class="action-row mt-16">
        <a class="btn btn-ghost btn-sm" href="#/admin/leaderboard/${encodeURIComponent(session.id)}">${icons.trophy}<span>Full leaderboard</span></a>
        <a class="btn btn-ghost btn-sm" href="#/admin/sessions/${encodeURIComponent(session.id)}">${icons.history}<span>Session report</span></a>
      </div>
    </div>`;
  }

  function renderConsoleSetup(el, endedSession) {
    if (!state.quizzes) {
      return needLoad(el, 'quizzes', async () => {
        const d = await adm.get('/api/admin/quizzes');
        state.quizzes = d.quizzes || [];
      }, 'Loading quizzes…');
    }
    const quizzes = state.quizzes || [];
    const ready = quizzes.filter((q) => (q.questionCount || 0) > 0);
    const selectable = ready.length ? ready : quizzes;
    const quizOptions = selectable.map((q) => `<option value="${esc(q.id)}">${esc(q.title)} · ${fmtNum(q.questionCount || 0)} question${(q.questionCount || 0) === 1 ? '' : 's'}</option>`).join('');
    el.innerHTML = `
    <div class="grid grid-2 console-grid">
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.play} Host a live quiz</h3></div>
        ${selectable.length ? `
        <form id="startLiveForm" class="form" novalidate>
          <label class="field"><span>Quiz</span><select class="input" name="quizId" required>${quizOptions}</select></label>
          <label class="field"><span>Lobby video URL <span class="faint">(optional)</span></span><input class="input" name="videoUrl" type="url" placeholder="https://example.com/welcome.mp4" /></label>
          <div class="form-error" role="alert"></div>
          <button class="btn btn-lg btn-primary" type="submit">${icons.bolt}<span>Open lobby</span></button>
        </form>
        <div class="hint">Opening the lobby makes the “Join quiz” button appear in the participant portal for signed-in users. Questions begin only when you press Start quiz.</div>
        ` : `<p class="muted">No quizzes yet. Create a quiz and add questions to get started.</p>
        <a class="btn btn-primary" href="#/admin/quizzes/new">${icons.plus}<span>Create a quiz</span></a>`}
      </section>
      <div class="side-col">
        ${endedSession ? endedSummaryHtml(endedSession) : `
        <div class="card">
          <div class="card-head"><h3 class="card-title">${icons.info} How the live flow works</h3></div>
          <ol class="flow-list">
            <li><span class="flow-num">1</span><div><strong>Open the lobby</strong><div class="muted small">Signed-in participants get a “Join quiz” button instantly.</div></div></li>
            <li><span class="flow-num">2</span><div><strong>Start the quiz</strong><div class="muted small">A short countdown runs, then the first timed question opens for everyone at once.</div></div></li>
            <li><span class="flow-num">3</span><div><strong>Reveal or let the timer end</strong><div class="muted small">Faster correct answers earn more points. The live leaderboard appears after every question.</div></div></li>
            <li><span class="flow-num">4</span><div><strong>Next question, then finish</strong><div class="muted small">The final leaderboard is saved to every participant’s quiz history.</div></div></li>
          </ol>
        </div>`}
      </div>
    </div>`;
    const form = el.querySelector('#startLiveForm');
    if (form) form.addEventListener('submit', (e) => {
      e.preventDefault();
      const quizId = form.quizId.value;
      const videoUrl = form.videoUrl.value.trim();
      const btn = form.querySelector('button[type=submit]');
      withBusy(btn, async () => {
        try {
          const d = await adm.post('/api/admin/sessions', { quizId });
          if (videoUrl && d.session) {
            await adm.post(`/api/admin/sessions/${encodeURIComponent(d.session.id)}/video`, { url: videoUrl });
          }
          toast('Lobby opened — waiting for participants.', 'success');
          state.quizzes = null;
          if (d.session && state.live) {
            state.live = { ...state.live, activeSession: d.session };
            state.lastLiveKey = liveKey();
          }
          refreshLive();
          paintView();
        } catch (err) { setFormError(form, err?.message || 'Could not open the lobby.'); }
      });
    });
  }

  function participantRowHtml(p, isQuestion) {
    return `<div class="adb-row">
      <span class="dot${p.online ? ' dot-on' : ''}"></span>
      <div class="adb-name"><strong>${esc(fullName(p))}</strong><span class="adb-sub">${esc(p.tehsil || '—')} · ${fmtNum(p.score || 0)} pts</span></div>
      <span class="adb-score">${isQuestion ? (p.answeredCurrent ? `+${fmtNum(p.currentPoints ?? 0)}` : '…') : ''}</span>
    </div>`;
  }

  function lobbyStageHtml(s) {
    const draft = state.lobbyVideoDraft && state.lobbyVideoDraft.sessionId === s.id
      ? state.lobbyVideoDraft.value
      : (s.videoUrl || '');
    return `<section class="card stage">
      <div class="stage-head"><span class="pill pill-live">Lobby open</span>${(s.timeline || []).length ? `<span class="pill pill-idle">${fmtNum(s.timeline.length)} timeline segments</span>` : ''}</div>
      <h2 class="stage-title">${esc(s.title)}</h2>
      <p class="muted">${esc(s.description || 'Waiting for participants to join the quiz.')}</p>
      <div class="grid grid-4 mt-16">
        <div class="stat"><div class="stat-label">Joined</div><div class="stat-value">${fmtNum(s.participantCount)}</div></div>
        <div class="stat"><div class="stat-label">Online</div><div class="stat-value">${fmtNum(s.onlineCount)}</div></div>
        <div class="stat"><div class="stat-label">Questions</div><div class="stat-value">${fmtNum(s.totalQuestions)}</div></div>
        <div class="stat"><div class="stat-label">Countdown</div><div class="stat-value">${fmtNum(s.countdownSeconds || 0)}s</div></div>
      </div>
      <div class="stage-actions">
        <button class="btn btn-primary btn-lg" data-act="start" type="button">${icons.play}<span>Start quiz</span></button>
        <button class="btn btn-danger" data-act="end" type="button">${icons.x}<span>Cancel session</span></button>
      </div>
      <div class="hint">Build the run order in the timeline panel: mix video segments and quiz questions, then press Start quiz. The first segment opens after the lobby countdown.</div>
      <form id="lobbyVideoForm" class="row video-form" novalidate>
        <input class="input grow" name="videoUrl" data-lobby-video type="url" placeholder="Lobby video URL (optional, https://…)" value="${esc(draft)}" />
        <button class="btn btn-ghost" type="submit">${icons.check}<span>Save video</span></button>
      </form>
      <div class="hint">Participants waiting in the lobby watch this video. Use a direct https video file such as an .mp4 — leave blank for no video.</div>
    </section>`;
  }

  function countdownStageHtml(s) {
    return `<section class="card stage stage-center">
      <div class="eyebrow">${esc(s.title)}</div>
      <div class="big-countdown" data-countdown-big>…</div>
      <p class="muted">${fmtNum(s.participantCount)} participants are in. The first question opens automatically when the countdown reaches zero.</p>
      <div class="stage-actions">
        <button class="btn btn-warn" data-act="stop" type="button">${icons.x}<span>Pause quiz</span></button>
        <button class="btn btn-danger" data-act="end" type="button">${icons.x}<span>End quiz</span></button>
      </div>
    </section>`;
  }

  function videoStageHtml(s) {
    const seg = (s.timeline || [])[s.currentTimelineIndex ?? 0] || {};
    const remaining = s.phaseEndsAt ? Math.max(0, Math.ceil((s.phaseEndsAt - Date.now()) / 1000)) : (seg.durationSeconds || 0);
    return `<section class="card stage stage-center">
      <div class="stage-head"><span class="pill pill-live">Video segment</span><span class="pill pill-violet">${fmtNum(s.currentTimelineIndex + 1)} of ${fmtNum((s.timeline || []).length)}</span></div>
      <h2 class="stage-title">${esc(seg.title || 'Video segment')}</h2>
      <div class="q-media tl-video"><video src="${esc(seg.url || '')}" autoplay playsinline controls></video></div>
      <div class="grid grid-2 mt-16">
        <div class="stat"><div class="stat-label">Segment timer</div><div class="stat-value" data-seg-clock>${remaining}s</div></div>
        <div class="stat"><div class="stat-label">Participants</div><div class="stat-value">${fmtNum(s.participantCount || 0)}</div></div>
      </div>
      <div class="stage-actions">
        <button class="btn btn-primary" data-act="next" type="button">${icons.play}<span>Skip to next segment</span></button>
        <button class="btn btn-warn" data-act="stop" type="button">${icons.x}<span>Pause quiz</span></button>
        <button class="btn btn-danger" data-act="end" type="button">${icons.x}<span>End quiz</span></button>
      </div>
      <div class="hint">The video advances automatically when the segment timer ends.</div>
    </section>`;
  }

  function stoppedStageHtml(s) {
    return `<section class="card stage stage-center">
      <div class="stage-head"><span class="pill pill-warn">Paused</span></div>
      <h2 class="stage-title">Quiz paused</h2>
      <p class="muted">The timer and background music are frozen for everyone. Resume to continue from the exact moment you paused, or end the quiz to publish results.</p>
      <div class="stage-actions">
        <button class="btn btn-primary btn-lg" data-act="start" type="button">${icons.play}<span>Resume quiz</span></button>
        <button class="btn btn-danger" data-act="end" type="button">${icons.x}<span>End quiz</span></button>
      </div>
    </section>`;
  }

  function preQuestionStageHtml(s) {
    const targetNo = (Number.isInteger(s.currentQuestionIndex) ? s.currentQuestionIndex : 0) + 1;
    return `<section class="card stage">
      <div class="stage-head">
        <span class="pill pill-warn">Get ready</span>
        <span class="pill pill-idle">Question ${fmtNum(targetNo)} of ${fmtNum(s.totalQuestions || 0)}</span>
      </div>
      <div class="center">
        <div class="eyebrow">Next question starts in</div>
        <div class="big-countdown" data-countdown-big>…</div>
        <h2 class="stage-title">Get ready for Question ${fmtNum(targetNo)}</h2>
        <p class="muted">Host and players share the same 5-second countdown. The question opens and the timer starts automatically when it hits zero.</p>
      </div>
      <div class="stage-actions">
        <button class="btn btn-warn" data-act="stop" type="button">${icons.x}<span>Pause quiz</span></button>
        <button class="btn btn-danger" data-act="end" type="button">${icons.x}<span>End quiz</span></button>
      </div>
      <div class="hint">Pause freezes the pre-question countdown; Resume continues from the remaining seconds.</div>
    </section>`;
  }

  function questionStageHtml(s, q) {
    if (!q) return `<section class="card stage"><div class="muted">Loading question…</div></section>`;
    const timer = (s.phaseEndsAt && s.phaseStartedAt)
      ? Math.max(1, Math.round((s.phaseEndsAt - s.phaseStartedAt) / 1000))
      : (q.timerSeconds || s.defaultTimerSeconds || 10);
    const options = q.options || [];
    const opts = options.map((o, i) => `<div class="opt"><span class="opt-mark">${String.fromCharCode(65 + i)}</span><span class="opt-label">${esc(o.text)}</span></div>`).join('');
    const media = q.mediaUrl && q.mediaType === 'image'
      ? `<div class="q-media"><img src="${esc(q.mediaUrl)}" alt="Question image" /></div>`
      : q.mediaUrl && q.mediaType === 'video'
        ? `<div class="q-media"><video src="${esc(q.mediaUrl)}" controls muted playsinline></video></div>`
        : '';
    const keyHtml = q.type === 'text'
      ? `<div class="bold">${esc(q.correctText || '—')}</div>${(q.acceptedAnswers && q.acceptedAnswers.length) ? `<div class="muted small">Also accepted: ${esc(q.acceptedAnswers.join(', '))}</div>` : ''}`
      : `<div class="bold">${esc(options.filter((o) => (q.correctOptionIds || []).includes(o.id)).map((o) => o.text).join(' · ') || '—')}</div>`;
    return `<section class="card stage">
      <div class="stage-head">
        <span class="pill pill-live">Question ${(q.index || 0) + 1} of ${fmtNum(q.total || s.totalQuestions)}</span>
        <span class="pill pill-violet">${esc(typeLabel(q.type))}</span>
        <span class="pill pill-warn" data-countdown-pill>—</span>
      </div>
      <h2 class="stage-title">${esc(q.text)}</h2>
      ${media}
      ${q.type === 'text' ? `<div class="answer-reveal"><span class="eyebrow">Typed answer question</span><div class="muted">Participants type their answer and submit before the timer ends.</div></div>` : `<div class="opts-list">${opts}</div>`}
      <div class="timerbar"><div class="timerbar-fill" data-timerbar style="width:100%"></div></div>
      <div class="grid grid-3 mt-16">
        <div class="stat"><div class="stat-label">Answered</div><div class="stat-value">${fmtNum(q.answeredCount || 0)} / ${fmtNum(q.totalParticipants ?? s.participantCount ?? 0)}</div></div>
        <div class="stat"><div class="stat-label">Points</div><div class="stat-value">${fmtNum(q.points || 10)}</div></div>
        <div class="stat"><div class="stat-label">Timer</div><div class="stat-value">${fmtNum(timer)}s</div></div>
      </div>
      <details class="answer-key"><summary>Answer key (host only — players cannot see this)</summary>${keyHtml}</details>
      <div class="stage-actions">
        <button class="btn btn-primary" data-act="reveal" type="button">${icons.eye}<span>Reveal answer now</span></button>
        <button class="btn btn-warn" data-act="stop" type="button">${icons.x}<span>Pause quiz</span></button>
        <button class="btn btn-danger" data-act="end" type="button">${icons.x}<span>End quiz</span></button>
      </div>
      <div class="hint">Fully automatic: when everyone answers or the timer runs out, the answer is revealed and the leaderboard pops up, then the next question opens on its own. Press Reveal to jump ahead, or Pause to freeze the timer if needed.</div>
    </section>`;
  }

  function leaderboardStageHtml(s, q) {
    const board = s.leaderboard || [];
    const timeline = s.timeline || [];
    const nextIndex = (s.currentTimelineIndex ?? -1) + 1;
    const hasNext = nextIndex < timeline.length;
    const nextSeg = hasNext ? timeline[nextIndex] : null;
    const nextLabel = nextSeg && nextSeg.type === 'video' ? 'Play video' : 'Next question';
    const rows = board.slice(0, 12).map((r) => `<div class="adb-row">
      <span class="rank-badge">${r.rank}</span>
      <div class="adb-name"><strong>${esc(r.name)} ${esc(r.surname)}</strong><span class="adb-sub">${esc(r.tehsil || '—')} · ${fmtNum(r.correctCount || 0)} correct</span></div>
      <span class="adb-score">${fmtNum(r.score)}</span>
    </div>`).join('');
    const answer = q
      ? (q.type === 'text'
        ? (q.correctText || '—')
        : ((q.options || []).filter((o) => (q.correctOptionIds || []).includes(o.id)).map((o) => o.text).join(' · ') || '—'))
      : '';
    return `<section class="card stage">
      <div class="stage-head">
        <span class="pill pill-violet">Leaderboard on screen</span>
        ${q ? `<span class="pill pill-idle">After question ${(q.index || 0) + 1} of ${fmtNum(q.total || s.totalQuestions)}</span>` : ''}
      </div>
      <h2 class="stage-title">${esc(s.title)}</h2>
      ${answer ? `<div class="muted">Correct answer: <strong>${esc(answer)}</strong></div>` : ''}
      <div class="adb-list mt-16">${rows || '<div class="muted small">No scores yet.</div>'}</div>
      <div class="stage-actions">
        <button class="btn btn-primary btn-lg" data-act="next" type="button">${hasNext ? icons.play : icons.trophy}<span>${hasNext ? `${nextLabel} now` : 'Show final results now'}</span></button>
        <button class="btn btn-warn" data-act="stop" type="button">${icons.x}<span>Pause quiz</span></button>
        <button class="btn btn-danger" data-act="end" type="button">${icons.x}<span>End quiz</span></button>
      </div>
      <div class="hint">${hasNext ? `The next segment (${esc(nextLabel)}) opens automatically in a few seconds. Press the button to skip the wait, or Pause to freeze the countdown.` : 'Final results publish automatically in a few seconds and the attempt is saved to every participant’s history. Press Pause to hold here.'}</div>
    </section>`;
  }

  function timelineItemsFor(s) {
    const draft = state.timelineDraft;
    if (!draft || draft.sessionId !== s.id || !draft.dirty) {
      const next = { sessionId: s.id, items: (s.timeline || []).map((seg) => ({ ...seg })), dirty: false };
      state.timelineDraft = next;
      return next;
    }
    return draft;
  }

  function musicDraftFor(s) {
    const m = s.backgroundMusic || {};
    return {
      url: m.url || '',
      title: m.title || 'Background music',
      volume: m.volume ?? 0.35,
      loop: m.loop !== false,
      playing: Boolean(m.playing)
    };
  }

  function timelinePanelHtml(s) {
    const editable = s.status === 'lobby' || s.status === 'stopped';
    const draft = timelineItemsFor(s);
    const items = draft.items;
    const questions = s.questions || [];
    const used = new Set(items.filter((it) => it.type === 'question').map((it) => it.questionId));
    const available = questions.filter((q) => !used.has(q.id));
    const curIdx = s.currentTimelineIndex ?? -1;
    const rows = items.length
      ? items.map((it, i) => {
          const isNow = s.status === 'video' && i === curIdx;
          const meta = it.type === 'video'
            ? `Video segment · ${fmtNum(it.durationSeconds || 15)}s`
            : 'Quiz question';
          return `<div class="tl-row${isNow ? ' tl-now' : ''}">
            <span class="tl-num">${fmtNum(i + 1)}</span>
            <div class="tl-info"><strong>${esc(it.title || meta)}</strong><span class="muted small">${meta}</span></div>
            ${editable ? `<div class="tl-actions">
              <button class="icon-btn" type="button" data-tl-up="${i}" ${i === 0 ? 'disabled' : ''} title="Move up" aria-label="Move up">↑</button>
              <button class="icon-btn" type="button" data-tl-down="${i}" ${i === items.length - 1 ? 'disabled' : ''} title="Move down" aria-label="Move down">↓</button>
              <button class="icon-btn" type="button" data-tl-remove="${i}" title="Remove" aria-label="Remove">✕</button>
            </div>` : ''}
          </div>`;
        }).join('')
      : '<div class="muted small">No timeline segments yet. Add a video segment or a quiz question to build the run order.</div>';
    const qOptions = available.map((q) => `<option value="${esc(q.id)}">${fmtNum((q.index ?? 0) + 1)}. ${esc(String(q.text || 'Question').slice(0, 70))}</option>`).join('');
    return `<section class="card tl-panel">
      <div class="card-head"><h3 class="card-title">${icons.live} Timeline</h3>
        <span class="pill ${draft.dirty ? 'pill-warn' : 'pill-idle'}">${draft.dirty ? 'Unsaved changes' : `${fmtNum(items.length)} segments`}</span></div>
      <div class="tl-list">${rows}</div>
      ${editable ? `
        <form id="tlAddVideoForm" class="form mt-16" novalidate>
          <div class="field-label">Add video segment</div>
          <div class="row">
            <input class="input grow" name="tlVideoTitle" maxlength="120" placeholder="Segment title (e.g. Intro clip)" />
            <input class="input" name="tlVideoDuration" type="number" min="3" max="600" value="15" style="max-width:110px" title="Duration in seconds" />
          </div>
          <div class="row">
            <input class="input grow" name="tlVideoUrl" placeholder="https://… video URL or upload" />
            <label class="btn btn-ghost"><span>${icons.upload} Upload</span><input type="file" name="tlVideoFile" accept="video/*" hidden /></label>
            <button class="btn btn-primary" type="submit">Add video</button>
          </div>
        </form>
        <div class="form mt-12">
          <div class="field-label">Add quiz question</div>
          <div class="row">
            <select class="input grow" data-tl-question ${available.length ? '' : 'disabled'}>
              ${qOptions || '<option value="">All questions are already on the timeline</option>'}
            </select>
            <button class="btn btn-ghost" type="button" data-tl-add-question ${available.length ? '' : 'disabled'}>Add question</button>
          </div>
        </div>
        <div class="row mt-12">
          <button class="btn btn-primary" type="button" data-tl-save ${draft.dirty ? '' : 'disabled'}>${icons.check}<span>Save timeline</span></button>
          <button class="btn btn-ghost" type="button" data-tl-revert ${draft.dirty ? '' : 'disabled'}>Revert</button>
        </div>
        <div class="hint">Stop the quiz before editing the timeline. Video segments run for their timer, quiz questions wait for answers as usual.</div>`
      : '<div class="hint">The timeline is locked while the quiz is running. Stop the quiz in the stage area to edit the run order.</div>'}
    </section>`;
  }

  function musicPanelHtml(s) {
    const d = musicDraftFor(s);
    return `<section class="card tl-panel">
      <div class="card-head"><h3 class="card-title">${icons.play} Background music</h3>
        <span class="pill ${d.playing ? 'pill-live' : 'pill-idle'}">${d.playing ? 'Playing' : 'Off'}</span></div>
      <form id="musicForm" class="form" novalidate>
        <label class="field"><span>Title</span><input class="input" name="musicTitle" maxlength="120" value="${esc(d.title)}" /></label>
        <div class="field"><span>Audio file <span class="faint">(URL or upload)</span></span>
          <div class="row">
            <input class="input grow" name="musicUrl" value="${esc(d.url)}" placeholder="https://… or upload an audio file" />
            <label class="btn btn-ghost"><span>${icons.upload} Upload</span><input type="file" name="musicFile" accept="audio/*" hidden /></label>
          </div>
        </div>
        <div class="grid grid-2">
          <label class="field"><span>Volume</span><input class="input" name="musicVolume" type="range" min="0" max="1" step="0.05" value="${esc(d.volume)}" /></label>
          <div class="field"><span>Options</span><label class="opt-row-key"><input type="checkbox" name="musicLoop" ${d.loop ? 'checked' : ''} /><span>Loop while quiz runs</span></label></div>
        </div>
        <div class="row">
          <button class="btn ${d.playing ? 'btn-warn' : 'btn-primary'}" type="button" data-music-toggle>${icons.play}<span>${d.playing ? 'Stop music' : 'Start music'}</span></button>
          <button class="btn btn-ghost" type="submit">${icons.check}<span>Save music</span></button>
        </div>
      </form>
      <div class="hint">Participants hear this in a loop synced to the host (browsers may need one tap on the screen to allow audio). Starting the quiz automatically starts saved music; stopping or ending the quiz stops it.</div>
    </section>`;
  }

  function liveAdPanelHtml() {
    const ads = state.ads || [];
    const activeId = state.live?.activeAdId || null;
    const active = ads.find((a) => a.id === activeId);
    const opts = ads.map((a) => `<option value="${esc(a.id)}"${a.id === activeId ? ' selected' : ''}>${esc(a.title || 'Advertisement')} · ${a.mediaType === 'video' ? 'Video' : 'Image'}</option>`).join('');
    return `<section class="card">
      <div class="card-head"><h3 class="card-title">${icons.eye} Live advertisement</h3><span class="pill ${active ? 'pill-live' : 'pill-idle'}">${active ? 'Showing now' : 'Not showing'}</span></div>
      ${ads.length
        ? `<div class="row gap-8 mt-8">
            <select class="input grow" id="liveAdSelect" aria-label="Advertisement to show" ${active ? 'disabled' : ''}>${opts}</select>
            ${active
              ? `<button class="btn btn-warn" data-ad-hide type="button">${icons.x}<span>Hide ad</span></button>`
              : `<button class="btn btn-primary" data-ad-show type="button">${icons.play}<span>Show ad</span></button>`}
          </div>
          <div class="hint">${active ? `“${esc(active.title || 'Advertisement')}” is on every participant’s screen right now.` : 'Shows the selected video or image ad on every participant screen instantly, then hide it whenever you like.'}</div>`
        : `<div class="hint">No ads yet. Open the <a href="#/admin/ads">Ads</a> page to upload an image or video advertisement first.</div>`}
    </section>`;
  }

  function renderLiveConsole(el, s) {
    const q = s.currentQuestion;
    const ps = s.participants || [];
    let main;
    if (s.status === 'lobby') main = lobbyStageHtml(s);
    else if (s.status === 'countdown') main = countdownStageHtml(s);
    else if (s.status === 'video') main = videoStageHtml(s);
    else if (s.status === 'stopped') main = stoppedStageHtml(s);
    else if (s.status === 'prequestion') main = preQuestionStageHtml(s);
    else if (s.status === 'question') main = questionStageHtml(s, q);
    else main = leaderboardStageHtml(s, q);
    el.innerHTML = `
    <div class="grid grid-2 console-grid">
      ${main}
      <aside class="side-col">
        <section class="card">
          <div class="card-head"><h3 class="card-title">${icons.users} In the room</h3><span class="pill pill-idle">${fmtNum(s.onlineCount || 0)} online</span></div>
          <div class="adb-list">
            ${ps.length ? ps.slice(0, 80).map((p) => participantRowHtml(p, s.status === 'question')).join('')
              : '<div class="muted small">No one has joined yet. The “Join quiz” button appears in the participant portal while the lobby is open.</div>'}
          </div>
          ${ps.length > 80 ? `<div class="hint">Showing the first 80 of ${fmtNum(ps.length)} participants.</div>` : ''}
        </section>
        ${liveAdPanelHtml()}
        ${musicPanelHtml(s)}
      </aside>
    </div>
    ${timelinePanelHtml(s)}`;
    el.querySelectorAll('[data-act]').forEach((btn) => btn.addEventListener('click', () => onConsoleAction(btn, s)));

    const adShow = el.querySelector('[data-ad-show]');
    if (adShow) adShow.addEventListener('click', () => {
      const sel = el.querySelector('#liveAdSelect');
      const id = sel ? sel.value : '';
      if (!id) { toast('Choose an advertisement first.', 'warning'); return; }
      withBusy(adShow, async () => {
        try {
          await adm.post(`/api/admin/ads/${encodeURIComponent(id)}/start`, {});
          state.ads = (state.ads || []).map((a) => ({ ...a, active: a.id === id }));
          if (state.live) state.live = { ...state.live, activeAdId: id, adStartedAt: Date.now() };
          state.lastLiveKey = liveKey();
          toast('Advertisement is live on participants’ screens.', 'success');
          paintView();
          refreshLive();
        } catch (err) { toast(err?.message || 'Could not show the ad.', 'danger'); }
      });
    });
    const adHide = el.querySelector('[data-ad-hide]');
    if (adHide) adHide.addEventListener('click', () => {
      const activeId = state.live?.activeAdId || '';
      if (!activeId) return;
      withBusy(adHide, async () => {
        try {
          await adm.post(`/api/admin/ads/${encodeURIComponent(activeId)}/stop`, {});
          state.ads = (state.ads || []).map((a) => ({ ...a, active: false }));
          if (state.live) state.live = { ...state.live, activeAdId: null, adStartedAt: null };
          state.lastLiveKey = liveKey();
          toast('Live ad hidden.', 'success');
          paintView();
          refreshLive();
        } catch (err) { toast(err?.message || 'Could not hide the ad.', 'danger'); }
      });
    });
    if (state.ads === null) {
      adm.get('/api/admin/ads').then((d) => {
        state.ads = (d && d.ads) || [];
        state.lastLiveKey = '';
        paintView();
      }).catch(() => { state.ads = []; });
    }
    const vf = el.querySelector('#lobbyVideoForm');
    if (vf) vf.addEventListener('submit', (e) => {
      e.preventDefault();
      const url = vf.videoUrl.value.trim();
      const b = vf.querySelector('button[type=submit]');
      withBusy(b, async () => {
        try {
          const d = await adm.post(`/api/admin/sessions/${encodeURIComponent(s.id)}/video`, { url });
          state.lobbyVideoDraft = { sessionId: s.id, value: url };
          if (d.session && state.live) {
            state.live = { ...state.live, activeSession: d.session };
            state.lastLiveKey = liveKey();
          }
          toast(url ? 'Lobby video saved.' : 'Lobby video cleared.', 'success');
          paintView();
        } catch (err) { toast(err?.message || 'Could not save the video.', 'danger'); }
      });
    });

    const draft = timelineItemsFor(s);
    const rerender = () => { state.lastLiveKey = liveKey(); paintView(); };
    el.querySelectorAll('[data-tl-up]').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.tlUp);
      if (i > 0 && i < draft.items.length) {
        const [it] = draft.items.splice(i, 1);
        draft.items.splice(i - 1, 0, it);
        draft.dirty = true;
        rerender();
      }
    }));
    el.querySelectorAll('[data-tl-down]').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.tlDown);
      if (i >= 0 && i < draft.items.length - 1) {
        const [it] = draft.items.splice(i, 1);
        draft.items.splice(i + 1, 0, it);
        draft.dirty = true;
        rerender();
      }
    }));
    el.querySelectorAll('[data-tl-remove]').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.tlRemove);
      if (i >= 0 && i < draft.items.length) {
        draft.items.splice(i, 1);
        draft.dirty = true;
        rerender();
      }
    }));
    const addQBtn = el.querySelector('[data-tl-add-question]');
    if (addQBtn) addQBtn.addEventListener('click', () => {
      const sel = el.querySelector('[data-tl-question]');
      const qid = sel ? sel.value : '';
      const qq = (s.questions || []).find((x) => x.id === qid);
      if (!qq) return;
      draft.items.push({ id: `seg_q_${qq.id}`, type: 'question', questionId: qq.id, title: qq.text || 'Quiz question', durationSeconds: null });
      draft.dirty = true;
      rerender();
    });
    const addVideoForm = el.querySelector('#tlAddVideoForm');
    if (addVideoForm) {
      const vFile = addVideoForm.querySelector('[name=tlVideoFile]');
      vFile.addEventListener('change', () => {
        const file = vFile.files && vFile.files[0];
        if (!file) return;
        const submit = addVideoForm.querySelector('button[type=submit]');
        withBusy(submit, async () => {
          try {
            const res = await adm.upload(file);
            addVideoForm.tlVideoUrl.value = (res && res.url) || '';
            toast('Video uploaded.', 'success');
          } catch (err) { vFile.value = ''; toast(err?.message || 'Upload failed.', 'danger'); }
        });
      });
      addVideoForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const url = addVideoForm.tlVideoUrl.value.trim();
        if (!url) { toast('Upload a video or paste a direct video URL first.', 'warning'); return; }
        const dur = Math.max(3, Math.min(600, Number(addVideoForm.tlVideoDuration.value) || 15));
        draft.items.push({
          id: `seg_v_${Date.now().toString(36)}`,
          type: 'video',
          title: addVideoForm.tlVideoTitle.value.trim() || 'Video segment',
          url,
          durationSeconds: dur
        });
        draft.dirty = true;
        rerender();
      });
    }
    const saveTl = el.querySelector('[data-tl-save]');
    if (saveTl) saveTl.addEventListener('click', () => {
      withBusy(saveTl, async () => {
        try {
          const items = draft.items.map((it) => it.type === 'video'
            ? { id: it.id, type: 'video', title: it.title, url: it.url, durationSeconds: it.durationSeconds }
            : { type: 'question', questionId: it.questionId });
          const d = await adm.put(`/api/admin/sessions/${encodeURIComponent(s.id)}/timeline`, { items });
          if (d.session && state.live) state.live = { ...state.live, activeSession: d.session };
          state.timelineDraft = null;
          state.lastLiveKey = liveKey();
          toast('Timeline saved.', 'success');
          paintView();
          refreshLive();
        } catch (err) { toast(err?.message || 'Could not save the timeline.', 'danger'); }
      });
    });
    const revertTl = el.querySelector('[data-tl-revert]');
    if (revertTl) revertTl.addEventListener('click', () => {
      state.timelineDraft = null;
      rerender();
    });

    const musicForm = el.querySelector('#musicForm');
    if (musicForm) {
      const mFile = musicForm.querySelector('[name=musicFile]');
      mFile.addEventListener('change', () => {
        const file = mFile.files && mFile.files[0];
        if (!file) return;
        const saveBtn = musicForm.querySelector('button[type=submit]');
        withBusy(saveBtn, async () => {
          try {
            const res = await adm.upload(file);
            musicForm.musicUrl.value = (res && res.url) || '';
            toast('Music uploaded — press Save music to store it.', 'success');
          } catch (err) { mFile.value = ''; toast(err?.message || 'Upload failed.', 'danger'); }
        });
      });
      const readMusic = (playingOverride) => {
        const cur = musicDraftFor(s);
        return {
          url: musicForm.musicUrl.value.trim(),
          title: musicForm.musicTitle.value.trim() || 'Background music',
          volume: Math.max(0, Math.min(1, Number(musicForm.musicVolume.value))),
          loop: Boolean(musicForm.musicLoop.checked),
          playing: playingOverride !== undefined ? Boolean(playingOverride) : cur.playing
        };
      };
      const sendMusic = (payload, btn, okMessage) => {
        if (payload.playing && !payload.url) { toast('Upload or paste a background music file first.', 'warning'); return; }
        withBusy(btn, async () => {
          try {
            const d = await adm.put(`/api/admin/sessions/${encodeURIComponent(s.id)}/music`, payload);
            if (d.session && state.live) state.live = { ...state.live, activeSession: d.session };
            state.lastLiveKey = liveKey();
            toast(okMessage, 'success');
            paintView();
            refreshLive();
          } catch (err) { toast(err?.message || 'Could not update music.', 'danger'); }
        });
      };
      const toggleBtn = musicForm.querySelector('[data-music-toggle]');
      toggleBtn.addEventListener('click', () => {
        const playing = !musicDraftFor(s).playing;
        sendMusic(readMusic(playing), toggleBtn, playing ? 'Background music started.' : 'Background music stopped.');
      });
      musicForm.addEventListener('submit', (e) => {
        e.preventDefault();
        sendMusic(readMusic(), musicForm.querySelector('button[type=submit]'), 'Background music saved.');
      });
    }

    tickClock();
  }

  async function onConsoleAction(btn, s) {
    const act = btn.dataset.act;
    if (act === 'end') {
      const ok = await confirmDialog({
        title: 'End this quiz session?',
        message: 'Participants will see the final leaderboard and this attempt is saved to their quiz history.',
        confirmLabel: 'End quiz',
        danger: true
      });
      if (!ok) return;
    }
    await withBusy(btn, async () => {
      try {
        const d = await adm.post(`/api/admin/sessions/${encodeURIComponent(s.id)}/${act}`, {});
        if (d.session && state.live) {
          state.live = { ...state.live, activeSession: d.session };
          state.lastLiveKey = liveKey();
        }
        if (d.message) toast(d.message, 'info');
        else if (act === 'start') toast(s.status === 'stopped' ? 'Quiz resumed — picks up exactly where it was paused.' : 'Quiz started.', 'success');
        else if (act === 'stop') toast('Quiz paused — the timer is frozen for everyone.', 'info');
        else if (act === 'reveal') toast('Answer revealed — leaderboard is live.', 'success');
        else if (act === 'next') toast('Next question is live.', 'success');
        else if (act === 'end') { toast('Quiz ended. Final results published.', 'success'); state.sessions = null; }
        if (act === 'start' || act === 'end' || act === 'next') state.quizzes = null;
        state.lobbyVideoDraft = null;
        paintView();
        refreshLive();
      } catch (err) { toast(err?.message || 'Action failed.', 'danger'); }
    });
  }

  // ---------- QUIZZES ----------
  function paintQuizzes(el) {
    if (!state.quizzes) {
      return needLoad(el, 'quizzes', async () => {
        const d = await adm.get('/api/admin/quizzes');
        state.quizzes = d.quizzes || [];
      }, 'Loading quizzes…');
    }
    const list = state.quizzes || [];
    el.innerHTML = `
    <div class="stack">
      <div class="action-row">
        <a class="btn btn-primary" href="#/admin/quizzes/new">${icons.plus}<span>New quiz</span></a>
        <button class="btn btn-ghost" data-refresh type="button">${icons.clock}<span>Refresh</span></button>
      </div>
      ${list.length ? `<div class="grid grid-2">${list.map(quizCardHtml).join('')}</div>`
        : `<div class="card">${emptyBox(icons.list, 'No quizzes yet', 'Create your first quiz, add timed questions of different types, then host it live from the live console.')}</div>`}
    </div>`;
    el.querySelector('[data-refresh]')?.addEventListener('click', () => { state.quizzes = null; paintView(); });
    el.querySelectorAll('[data-del-quiz]').forEach((b) => b.addEventListener('click', async () => {
      const quiz = list.find((q) => q.id === b.dataset.delQuiz);
      if (!quiz) return;
      const ok = await confirmDialog({
        title: 'Delete this quiz?',
        message: `“${quiz.title}” and its ${fmtNum(quiz.questionCount || 0)} questions will be permanently removed. Past session reports stay available.`,
        confirmLabel: 'Delete quiz',
        danger: true
      });
      if (!ok) return;
      await withBusy(b, async () => {
        try {
          await adm.del(`/api/admin/quizzes/${encodeURIComponent(quiz.id)}`);
          state.quizzes = null;
          if (state.quizDraft?.id === quiz.id) state.quizDraft = null;
          toast('Quiz deleted.', 'success');
          paintView();
        } catch (err) { toast(err?.message || 'Delete failed.', 'danger'); }
      });
    }));
  }

  function toLocalInput(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function quizCardHtml(q) {
    const count = q.questionCount || 0;
    const soon = q.scheduledAt && q.scheduledAt > Date.now();
    return `<section class="card">
      <div class="card-head"><h3 class="card-title">${esc(q.title)}</h3><span class="pill ${soon ? 'pill-violet' : count ? 'pill-live' : 'pill-idle'}">${soon ? `Upcoming · ${esc(fmtDateTime(q.scheduledAt))}` : `${fmtNum(count)} question${count === 1 ? '' : 's'}`}</span></div>
      <p class="muted small">${esc(q.description || 'No description.')}</p>
      <div class="grid grid-2 mt-16">
        <div class="stat"><div class="stat-label">Total points</div><div class="stat-value">${fmtNum(q.totalPoints || 0)}</div></div>
        <div class="stat"><div class="stat-label">Default timer</div><div class="stat-value">${fmtNum(q.defaultTimerSeconds || 0)}s</div></div>
        <div class="stat"><div class="stat-label">Upcoming date &amp; time</div><div class="stat-value small">${q.scheduledAt ? esc(fmtDateTime(q.scheduledAt)) : 'Not scheduled'}</div></div>
        <div class="stat"><div class="stat-label">Updated</div><div class="stat-value small">${esc(fmtDate(q.updatedAt || q.createdAt))}</div></div>
      </div>
      <div class="action-row mt-16">
        <a class="btn btn-ghost btn-sm" href="#/admin/quizzes/${encodeURIComponent(q.id)}">${icons.edit}<span>Edit & questions</span></a>
        <button class="btn btn-ghost btn-sm" data-del-quiz="${esc(q.id)}" type="button">${icons.trash}<span>Delete</span></button>
      </div>
    </section>`;
  }

  async function reloadQuiz(quizId) {
    const d = await adm.get(`/api/admin/quizzes/${encodeURIComponent(quizId)}`);
    if (state.quizDraft && state.quizDraft.id === quizId) {
      state.quizDraft.quiz = d.quiz;
    }
    state.quizzes = null;
    return d.quiz;
  }

  function paintQuizEditor(el, quizId) {
    if (quizId === 'new') {
      if (!state.quizDraft || state.quizDraft.id !== null) {
        state.quizDraft = {
          id: null, key: 'new',
          quiz: { title: '', description: '', defaultTimerSeconds: 30, countdownSeconds: 5, scheduledAt: null, questions: [] }
        };
      }
      renderQuizEditor(el, state.quizDraft);
      return;
    }
    if (!state.quizDraft || state.quizDraft.id !== quizId || state.quizDraft.key !== `quiz:${quizId}`) {
      return needLoad(el, `quiz:${quizId}`, async () => {
        const d = await adm.get(`/api/admin/quizzes/${encodeURIComponent(quizId)}`);
        state.quizDraft = { id: quizId, key: `quiz:${quizId}`, quiz: d.quiz };
      }, 'Loading quiz…');
    }
    renderQuizEditor(el, state.quizDraft);
  }

  function qrowHtml(q, i, total) {
    const timerText = q.timerSeconds ? `${q.timerSeconds}s` : 'quiz default';
    const answerText = q.type === 'text'
      ? (q.correctText || '')
      : (q.options || []).filter((o) => (q.correctOptionIds || []).includes(o.id)).map((o) => o.text).join('; ');
    return `<div class="qrow">
      <span class="qrow-num">${i + 1}</span>
      <div class="qrow-main">
        <div class="qrow-text">${esc(q.text)}</div>
        <div class="qrow-meta">
          <span class="pill pill-idle">${esc(typeLabel(q.type))}</span>
          <span class="pill pill-idle">${fmtNum(q.points ?? 10)} pts</span>
          <span class="pill pill-idle">${esc(timerText)}</span>
          <span class="muted small">Answer: ${esc(answerText || '—')}</span>
        </div>
      </div>
      <div class="qrow-actions">
        <button class="icon-btn" data-q-up="${esc(q.id)}" type="button" title="Move up" ${i === 0 ? 'disabled' : ''}>${icons.up}</button>
        <button class="icon-btn" data-q-down="${esc(q.id)}" type="button" title="Move down" ${i === total - 1 ? 'disabled' : ''}>${icons.down}</button>
        <button class="icon-btn" data-q-edit="${esc(q.id)}" type="button" title="Edit question">${icons.edit}</button>
        <button class="icon-btn" data-q-del="${esc(q.id)}" type="button" title="Delete question">${icons.trash}</button>
      </div>
    </div>`;
  }

  function renderQuizEditor(el, draft) {
    const quiz = draft.quiz || {};
    const qs = quiz.questions || [];
    el.innerHTML = `
    <div class="stack">
      <div class="action-row"><a class="btn btn-ghost" href="#/admin/quizzes">${icons.list}<span>All quizzes</span></a></div>
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.edit} Quiz details</h3>${draft.id ? '<span class="pill pill-live">Saved</span>' : '<span class="pill pill-warn">Not saved yet</span>'}</div>
        <form id="quizDetailsForm" class="form" novalidate>
          <label class="field"><span>Quiz theme / title</span><input class="input" name="title" maxlength="120" required value="${esc(quiz.title || '')}" placeholder="e.g. General Knowledge Grand Quiz" /></label>
          <label class="field"><span>Description</span><textarea class="input" name="description" rows="2" maxlength="500" placeholder="Shown in the lobby and on the public upcoming quiz panel">${esc(quiz.description || '')}</textarea></label>
          <div class="grid grid-2">
            <label class="field"><span>Default timer per question (seconds)</span><input class="input" name="defaultTimerSeconds" type="number" min="5" max="300" value="${esc(quiz.defaultTimerSeconds ?? 30)}" /></label>
            <label class="field"><span>Pre-quiz countdown (seconds)</span><input class="input" name="countdownSeconds" type="number" min="0" max="120" value="${esc(quiz.countdownSeconds ?? 5)}" /></label>
          </div>
          <label class="field"><span>Upcoming quiz date &amp; time (optional)</span><input class="input" name="scheduledAt" type="datetime-local" value="${esc(toLocalInput(quiz.scheduledAt))}" /></label>
          <div class="form-error" role="alert"></div>
          <div class="action-row"><button class="btn btn-primary" type="submit">${icons.check}<span>${draft.id ? 'Save details' : 'Create quiz'}</span></button></div>
        </form>
        <div class="hint">Each question can override the default timer (5–300 seconds). A future date &amp; time above shows this quiz in the public “Upcoming Quiz” panel with its theme; clear the field to remove it.</div>
      </section>
      <section class="card">
        <div class="card-head">
          <h3 class="card-title">${icons.list} Questions <span class="pill pill-idle">${fmtNum(qs.length)}</span></h3>
          <div class="action-row">
            <button class="btn btn-ghost btn-sm" id="bulkUploadBtn" type="button" ${draft.id ? '' : 'disabled'}>${icons.upload}<span>Bulk upload</span></button>
            <button class="btn btn-ghost btn-sm" id="tplCsvBtn" type="button">${icons.download}<span>CSV format</span></button>
            <button class="btn btn-ghost btn-sm" id="tplJsonBtn" type="button">${icons.download}<span>JSON format</span></button>
            <button class="btn btn-primary btn-sm" id="addQuestionBtn" type="button" ${draft.id ? '' : 'disabled'}>${icons.plus}<span>Add question</span></button>
          </div>
        </div>
        ${draft.id ? '' : '<div class="hint">Save the quiz details first, then add questions.</div>'}
        ${qs.length ? `<div class="qlist">${qs.map((q, i) => qrowHtml(q, i, qs.length)).join('')}</div>` : '<div class="muted small mt-16">No questions yet.</div>'}
      </section>
    </div>`;

    const form = el.querySelector('#quizDetailsForm');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const schedRaw = form.scheduledAt.value.trim();
      const schedMs = schedRaw ? new Date(schedRaw).getTime() : null;
      const payload = {
        title: form.title.value.trim(),
        description: form.description.value.trim(),
        defaultTimerSeconds: Number(form.defaultTimerSeconds.value),
        countdownSeconds: Number(form.countdownSeconds.value),
        scheduledAt: schedMs
      };
      if (payload.title.length < 3) { setFormError(form, 'Quiz theme must be at least 3 characters.'); return; }
      if (schedRaw && !Number.isFinite(schedMs)) { setFormError(form, 'Enter a valid upcoming date & time, or leave the field blank.'); return; }
      const btn = form.querySelector('button[type=submit]');
      withBusy(btn, async () => {
        try {
          if (draft.id) {
            const d = await adm.put(`/api/admin/quizzes/${encodeURIComponent(draft.id)}`, payload);
            state.quizDraft = { id: draft.id, key: draft.key, quiz: d.quiz };
            state.quizzes = null;
            toast('Quiz details saved.', 'success');
            paintView();
          } else {
            const d = await adm.post('/api/admin/quizzes', payload);
            state.quizDraft = { id: d.quiz.id, key: `quiz:${d.quiz.id}`, quiz: d.quiz };
            state.quizzes = null;
            toast('Quiz created. Now add your questions.', 'success');
            go(`#/admin/quizzes/${encodeURIComponent(d.quiz.id)}`);
          }
        } catch (err) { setFormError(form, err?.message || 'Could not save the quiz.'); }
      });
    });

    const addBtn = el.querySelector('#addQuestionBtn');
    if (addBtn) addBtn.addEventListener('click', () => {
      if (!draft.id) return;
      openQuestionModal(draft.id, null, async () => { await reloadQuiz(draft.id); paintView(); });
    });
    el.querySelector('#bulkUploadBtn')?.addEventListener('click', () => {
      if (!draft.id) return;
      openBulkModal(draft.id, async () => { await reloadQuiz(draft.id); paintView(); });
    });
    el.querySelector('#tplCsvBtn')?.addEventListener('click', async (e) => {
      await withBusy(e.currentTarget, async () => {
        try { await downloadAdmin('/api/admin/questions/template?format=csv', 'njms-question-template.csv'); }
        catch (err) { toast(err?.message || 'Could not download the template.', 'danger'); }
      });
    });
    el.querySelector('#tplJsonBtn')?.addEventListener('click', async (e) => {
      await withBusy(e.currentTarget, async () => {
        try { await downloadAdmin('/api/admin/questions/template?format=json', 'njms-question-template.json'); }
        catch (err) { toast(err?.message || 'Could not download the template.', 'danger'); }
      });
    });

    const findQ = (id) => (state.quizDraft?.quiz?.questions || []).find((q) => q.id === id);
    el.querySelectorAll('[data-q-edit]').forEach((b) => b.addEventListener('click', () => {
      const q = findQ(b.dataset.qEdit);
      if (q) openQuestionModal(draft.id, q, async () => { await reloadQuiz(draft.id); paintView(); });
    }));
    el.querySelectorAll('[data-q-del]').forEach((b) => b.addEventListener('click', async () => {
      const q = findQ(b.dataset.qDel);
      if (!q) return;
      const ok = await confirmDialog({
        title: 'Delete this question?',
        message: `“${q.text.slice(0, 80)}${q.text.length > 80 ? '…' : ''}” will be removed from the quiz.`,
        confirmLabel: 'Delete question', danger: true
      });
      if (!ok) return;
      await withBusy(b, async () => {
        try {
          await adm.del(`/api/admin/quizzes/${encodeURIComponent(draft.id)}/questions/${encodeURIComponent(q.id)}`);
          await reloadQuiz(draft.id);
          toast('Question deleted.', 'success');
          paintView();
        } catch (err) { toast(err?.message || 'Could not delete the question.', 'danger'); }
      });
    }));
    el.querySelectorAll('[data-q-up], [data-q-down]').forEach((b) => b.addEventListener('click', async () => {
      const qid = b.dataset.qUp || b.dataset.qDown;
      const dir = b.dataset.qUp ? -1 : 1;
      const qsNow = state.quizDraft?.quiz?.questions || [];
      const idx = qsNow.findIndex((q) => q.id === qid);
      const j = idx + dir;
      if (idx < 0 || j < 0 || j >= qsNow.length) return;
      const order = qsNow.map((q) => q.id);
      [order[idx], order[j]] = [order[j], order[idx]];
      await withBusy(b, async () => {
        try {
          await adm.post(`/api/admin/quizzes/${encodeURIComponent(draft.id)}/questions/reorder`, { order });
          await reloadQuiz(draft.id);
          paintView();
        } catch (err) { toast(err?.message || 'Could not reorder questions.', 'danger'); }
      });
    }));
  }

  function openQuestionModal(quizId, existing, onDone) {
    const isEdit = Boolean(existing);
    const d = {
      type: existing?.type || 'single',
      text: existing?.text || '',
      options: (existing?.options || []).map((o) => ({ id: o.id, text: o.text })),
      correctOptionIds: existing?.correctOptionIds ? [...existing.correctOptionIds] : [],
      correctText: existing?.correctText || '',
      acceptedAnswers: (existing?.acceptedAnswers || []).join('\n'),
      mediaUrl: existing?.mediaUrl || '',
      points: existing?.points ?? 10,
      timerSeconds: existing?.timerSeconds ?? ''
    };
    if (d.type !== 'text' && d.options.length < 2) {
      d.options = [{ id: rid('o'), text: '' }, { id: rid('o'), text: '' }];
    }
    if (d.type === 'truefalse') {
      if (d.options.length !== 2) d.options = [{ id: rid('o'), text: 'True' }, { id: rid('o'), text: 'False' }];
      d.options[0].text = 'True';
      d.options[1].text = 'False';
    }

    const dlg = openModal(`
      <div class="modal-head"><h3 class="modal-title">${isEdit ? 'Edit question' : 'Add question'}</h3>
        <button class="icon-btn" data-close type="button" aria-label="Close">${icons.x}</button></div>
      <form id="qForm" novalidate>
        <div class="modal-body" id="qFormBody"></div>
        <div class="modal-foot">
          <button class="btn btn-ghost" data-close type="button">Cancel</button>
          <button class="btn btn-primary" type="submit">${icons.check}<span>${isEdit ? 'Save question' : 'Add question'}</span></button>
        </div>
      </form>`, { wide: true });

    const body = dlg.root.querySelector('#qFormBody');

    function collect() {
      const t = body.querySelector('[name=qtext]'); if (t) d.text = t.value;
      const p = body.querySelector('[name=points]'); if (p) d.points = p.value;
      const ti = body.querySelector('[name=timer]'); if (ti) d.timerSeconds = ti.value;
      if (d.type === 'text') {
        const c = body.querySelector('[name=correctText]'); if (c) d.correctText = c.value;
        const a = body.querySelector('[name=acceptedAnswers]'); if (a) d.acceptedAnswers = a.value;
      } else {
        if (d.type !== 'truefalse') {
          const texts = [...body.querySelectorAll('[data-opt-text]')].map((inp) => inp.value);
          d.options = d.options.map((o, i) => ({ id: o.id, text: i < texts.length ? texts[i] : o.text }));
        }
        d.correctOptionIds = [...body.querySelectorAll('[data-correct]:checked')].map((el) => el.value);
      }
      const m = body.querySelector('[name=mediaUrl]'); if (m) d.mediaUrl = m.value.trim();
    }

    function paintBody() {
      const isChoice = d.type !== 'text';
      const tf = d.type === 'truefalse';
      const mediaType = d.type === 'image' ? 'image' : d.type === 'video' ? 'video' : null;
      const typeOptions = ['single', 'multiple', 'truefalse', 'image', 'video', 'text']
        .map((t) => `<option value="${t}"${t === d.type ? ' selected' : ''}>${esc(typeLabel(t))}</option>`).join('');
      const optRows = isChoice && !tf ? d.options.map((o, i) => `
        <div class="opt-row">
          <input class="input grow" data-opt-text value="${esc(o.text)}" placeholder="Option ${i + 1}" maxlength="200" />
          <label class="opt-row-key"><input type="${d.type === 'multiple' ? 'checkbox' : 'radio'}" name="correct" data-correct value="${esc(o.id)}" ${d.correctOptionIds.includes(o.id) ? 'checked' : ''} /><span>Correct</span></label>
          <button class="icon-btn" type="button" data-opt-remove="${i}" title="Remove option" ${d.options.length <= 2 ? 'disabled' : ''}>${icons.trash}</button>
        </div>`).join('') : '';
      const tfHtml = tf ? `
        <div class="field"><span>Correct answer</span>
          <div class="opt-row">
            <label class="opt-row-key"><input type="radio" name="correct" data-correct value="${esc(d.options[0].id)}" ${d.correctOptionIds.includes(d.options[0].id) ? 'checked' : ''} /><span>True is correct</span></label>
            <label class="opt-row-key"><input type="radio" name="correct" data-correct value="${esc(d.options[1].id)}" ${d.correctOptionIds.includes(d.options[1].id) ? 'checked' : ''} /><span>False is correct</span></label>
          </div>
        </div>` : '';
      const textHtml = d.type === 'text' ? `
        <label class="field"><span>Correct answer</span><input class="input" name="correctText" maxlength="200" value="${esc(d.correctText)}" placeholder="Exact expected answer" /></label>
        <label class="field"><span>Alternative accepted answers <span class="faint">(one per line, optional)</span></span><textarea class="input" name="acceptedAnswers" rows="2" placeholder="Also accept these spellings">${esc(d.acceptedAnswers)}</textarea></label>` : '';
      const mediaHtml = mediaType ? `
        <div class="field"><span>${mediaType === 'image' ? 'Question image' : 'Question video'} <span class="faint">(URL or upload)</span></span>
          <div class="row">
            <input class="input grow" name="mediaUrl" type="url" value="${esc(d.mediaUrl)}" placeholder="https://…" />
            <label class="btn btn-ghost"><span>${icons.upload} Upload</span><input type="file" name="mediaFile" accept="${mediaType}/*" hidden /></label>
          </div>
          ${d.mediaUrl ? `<div class="file-note mono small">${esc(d.mediaUrl)}</div>` : '<div class="hint">Upload a file from your device or paste a direct https link.</div>'}
        </div>` : '';
      body.innerHTML = `
        <div class="form">
          <label class="field"><span>Question type</span><select class="input" name="qtype">${typeOptions}</select></label>
          <label class="field"><span>Question</span><textarea class="input" name="qtext" rows="2" maxlength="600" placeholder="Type the question participants will see…">${esc(d.text)}</textarea></label>
          ${tfHtml}
          ${isChoice && !tf ? `<div class="field"><span>Options <span class="faint">(2–8, tick the correct one${d.type === 'multiple' ? 's' : ''})</span></span>
            <div class="opt-rows" id="optRows">${optRows}</div>
            <button class="btn btn-ghost btn-sm" type="button" id="addOptBtn" ${d.options.length >= 8 ? 'disabled' : ''}>${icons.plus}<span>Add option</span></button></div>` : ''}
          ${textHtml}
          ${mediaHtml}
          <div class="grid grid-2">
            <label class="field"><span>Points</span><input class="input" name="points" type="number" min="1" max="100000" value="${esc(d.points)}" /></label>
            <label class="field"><span>Timer override <span class="faint">(seconds, optional)</span></span><input class="input" name="timer" type="number" min="5" max="300" value="${esc(d.timerSeconds)}" placeholder="Use quiz default" /></label>
          </div>
          <div class="form-error" role="alert"></div>
        </div>`;
      bindBody();
    }

    function bindBody() {
      const typeSel = body.querySelector('[name=qtype]');
      if (typeSel) typeSel.addEventListener('change', () => {
        collect();
        d.type = typeSel.value;
        if (d.type === 'truefalse') {
          if (d.options.length !== 2) d.options = [{ id: rid('o'), text: 'True' }, { id: rid('o'), text: 'False' }];
          d.options[0].text = 'True';
          d.options[1].text = 'False';
          d.correctOptionIds = d.correctOptionIds.filter((id) => d.options.some((o) => o.id === id));
        } else if (d.type !== 'text') {
          if (d.options.length < 2) d.options = [{ id: rid('o'), text: '' }, { id: rid('o'), text: '' }];
          d.correctOptionIds = d.correctOptionIds.filter((id) => d.options.some((o) => o.id === id));
        }
        paintBody();
      });
      const addBtn = body.querySelector('#addOptBtn');
      if (addBtn) addBtn.addEventListener('click', () => {
        collect();
        if (d.options.length < 8) d.options.push({ id: rid('o'), text: '' });
        paintBody();
      });
      body.querySelectorAll('[data-opt-remove]').forEach((b) => b.addEventListener('click', () => {
        collect();
        if (d.options.length <= 2) return;
        const removed = d.options.splice(Number(b.dataset.optRemove), 1)[0];
        d.correctOptionIds = d.correctOptionIds.filter((id) => id !== removed.id);
        paintBody();
      }));
      const fileInput = body.querySelector('[name=mediaFile]');
      if (fileInput) fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        collect();
        setFormError(body, '');
        try {
          const res = await adm.upload(file);
          d.mediaUrl = res.url;
          paintBody();
          toast('File uploaded.', 'success');
        } catch (err) {
          fileInput.value = '';
          setFormError(body, err?.message || 'Upload failed.');
        }
      });
    }

    const form = dlg.root.querySelector('#qForm');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      collect();
      const payload = {
        type: d.type,
        text: (d.text || '').trim(),
        points: Number(d.points) || 10,
        timerSeconds: d.timerSeconds === '' || d.timerSeconds === null || d.timerSeconds === undefined ? null : Number(d.timerSeconds)
      };
      if (d.type === 'text') {
        payload.correctText = (d.correctText || '').trim();
        payload.acceptedAnswers = (d.acceptedAnswers || '').split('\n').map((s) => s.trim()).filter(Boolean);
      } else {
        payload.options = d.options.map((o) => ({ id: o.id, text: (o.text || '').trim() }));
        payload.correctOptionIds = d.correctOptionIds;
        if (d.type === 'image' || d.type === 'video') payload.mediaUrl = d.mediaUrl || '';
      }
      if (!payload.text) { setFormError(body, 'Question text is required.'); return; }
      if (d.type === 'text') {
        if (!payload.correctText) { setFormError(body, 'Correct answer text is required.'); return; }
      } else {
        if (payload.options.some((o) => !o.text)) { setFormError(body, 'Every option needs text.'); return; }
        if (!payload.correctOptionIds.length) { setFormError(body, 'Select the correct answer.'); return; }
        if ((d.type === 'image' || d.type === 'video') && !d.mediaUrl) {
          setFormError(body, d.type === 'image' ? 'Add an image URL or upload an image.' : 'Add a video URL or upload a video.');
          return;
        }
      }
      const submitBtn = form.querySelector('button[type=submit]');
      withBusy(submitBtn, async () => {
        try {
          if (isEdit) {
            await adm.put(`/api/admin/quizzes/${encodeURIComponent(quizId)}/questions/${encodeURIComponent(existing.id)}`, payload);
          } else {
            await adm.post(`/api/admin/quizzes/${encodeURIComponent(quizId)}/questions`, payload);
          }
          dlg.close();
          toast(isEdit ? 'Question updated.' : 'Question added.', 'success');
          await onDone();
        } catch (err) { setFormError(body, err?.message || 'Could not save the question.'); }
      });
    });

    paintBody();
    return dlg;
  }

  function openBulkModal(quizId, onDone) {
    const dlg = openModal(`
      <div class="modal-head"><h3 class="modal-title">Bulk upload questions</h3>
        <button class="icon-btn" data-close type="button" aria-label="Close">${icons.x}</button></div>
      <form id="bulkForm" novalidate>
        <div class="modal-body">
          <div class="form">
            <div class="hint">Upload a CSV or JSON file, or paste CSV rows below. Download a template to see the format for every question type (single, multiple, true/false, image, video, text). Up to 100 questions per upload.</div>
            <div class="action-row">
              <button class="btn btn-ghost btn-sm" type="button" id="bulkTplCsv">${icons.download}<span>CSV template</span></button>
              <button class="btn btn-ghost btn-sm" type="button" id="bulkTplJson">${icons.download}<span>JSON template</span></button>
            </div>
            <label class="field"><span>Question file <span class="faint">(.csv or .json)</span></span>
              <input class="input" type="file" name="bulkFile" accept=".csv,.json,text/csv,application/json" /></label>
            <label class="field"><span>…or paste CSV rows</span>
              <textarea class="input" name="bulkText" rows="6" placeholder="question,type,option1,option2,option3,option4,correct,points,timerSeconds,mediaUrl,acceptedAnswers"></textarea></label>
            <div class="form-error" role="alert"></div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" data-close type="button">Cancel</button>
          <button class="btn btn-primary" type="submit">${icons.upload}<span>Upload questions</span></button>
        </div>
      </form>`, { wide: true });

    const form = dlg.root.querySelector('#bulkForm');
    form.querySelector('#bulkTplCsv').addEventListener('click', async (e) => {
      await withBusy(e.currentTarget, async () => {
        try { await downloadAdmin('/api/admin/questions/template?format=csv', 'njms-question-template.csv'); }
        catch (err) { setFormError(form, err?.message || 'Could not download the template.'); }
      });
    });
    form.querySelector('#bulkTplJson').addEventListener('click', async (e) => {
      await withBusy(e.currentTarget, async () => {
        try { await downloadAdmin('/api/admin/questions/template?format=json', 'njms-question-template.json'); }
        catch (err) { setFormError(form, err?.message || 'Could not download the template.'); }
      });
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      setFormError(form, '');
      const file = form.bulkFile.files && form.bulkFile.files[0];
      const text = form.bulkText.value.trim();
      const btn = form.querySelector('button[type=submit]');
      withBusy(btn, async () => {
        try {
          let payload;
          if (file) {
            const content = await file.text();
            if (!content.trim()) { setFormError(form, 'The selected file is empty.'); return; }
            if (/\.json$/i.test(file.name) || content.trim().startsWith('[') || content.trim().startsWith('{')) {
              let parsed;
              try { parsed = JSON.parse(content); } catch { setFormError(form, 'That JSON file could not be parsed. Check it matches the template.'); return; }
              payload = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.questions) ? parsed.questions : parsed);
            } else {
              payload = { csv: content };
            }
          } else if (text) {
            payload = { csv: text };
          } else {
            setFormError(form, 'Choose a CSV/JSON file or paste CSV rows first.');
            return;
          }
          const d = await adm.post(`/api/admin/quizzes/${encodeURIComponent(quizId)}/questions/bulk`, payload);
          dlg.close();
          toast(`${fmtNum(d.added || 0)} question${(d.added || 0) === 1 ? '' : 's'} uploaded.`, 'success');
          await onDone();
        } catch (err) { setFormError(form, err?.message || 'Bulk upload failed.'); }
      });
    });
    return dlg;
  }

  // ---------- SESSIONS ----------
  function paintSessions(el) {
    if (!state.sessions) {
      return needLoad(el, 'sessions', async () => {
        const d = await adm.get('/api/admin/sessions');
        state.sessions = d.sessions || [];
      }, 'Loading sessions…');
    }
    const list = state.sessions || [];
    el.innerHTML = `
    <div class="stack">
      <div class="action-row">
        <button class="btn btn-ghost" data-refresh type="button">${icons.clock}<span>Refresh</span></button>
        <button class="btn btn-ghost" data-export-all="csv" type="button">${icons.download}<span>Export all results (CSV)</span></button>
        <button class="btn btn-ghost" data-export-all="json" type="button">${icons.download}<span>Export all results (JSON)</span></button>
      </div>
      ${list.length ? `<div class="card">
        ${tableHtml(['Quiz', 'Status', 'Players', 'Questions', 'Winner', 'Started', ''], list.map((s) => [
          `<a class="bold" href="#/admin/sessions/${encodeURIComponent(s.id)}">${esc(s.title)}</a>${s.isCurrent ? ' <span class="pill pill-live">current</span>' : ''}`,
          `<span class="pill ${STATUS_PILL[s.status] || 'pill-idle'}">${esc(STATUS_LABEL[s.status] || s.status)}</span>`,
          fmtNum(s.participantCount),
          s.status === 'question' ? `${fmtNum((s.currentQuestionIndex || 0) + 1)} / ${fmtNum(s.questionCount)}` : fmtNum(s.questionCount),
          s.winner ? `${esc(s.winner)} <span class="muted small">${fmtNum(s.topScore)} pts</span>` : '<span class="muted">—</span>',
          `<span class="small muted">${esc(s.startedAt ? fmtDateTime(s.startedAt) : fmtDateTime(s.createdAt))}</span>`,
          `<a class="btn btn-ghost btn-sm" href="#/admin/leaderboard/${encodeURIComponent(s.id)}">${icons.trophy}<span>Leaderboard</span></a>`
        ]))}
      </div>` : `<div class="card">${emptyBox(icons.history, 'No sessions yet', 'Host a quiz from the live console to start recording sessions and reports here.')}</div>`}
    </div>`;
    el.querySelector('[data-refresh]')?.addEventListener('click', () => { state.sessions = null; paintView(); });
    el.querySelectorAll('[data-export-all]').forEach((b) => b.addEventListener('click', async () => {
      const fmt = b.dataset.exportAll === 'json' ? 'json' : 'csv';
      const url = fmt === 'json' ? '/api/admin/results/export.json' : '/api/admin/results/export.csv';
      await withBusy(b, async () => {
        try { await downloadAdmin(url, `njms-all-results.${fmt}`); toast('Results exported.', 'success'); }
        catch (err) { toast(err?.message || 'Could not export results.', 'danger'); }
      });
    }));
  }

  function paintSessionDetail(el, id) {
    if (!state.sessionView || state.sessionView.id !== id) {
      return needLoad(el, `session:${id}`, async () => {
        const d = await adm.get(`/api/admin/sessions/${encodeURIComponent(id)}`);
        let quiz = null;
        if (d.session && d.session.quizId) {
          try {
            const qz = await adm.get(`/api/admin/quizzes/${encodeURIComponent(d.session.quizId)}`);
            quiz = qz.quiz;
          } catch { quiz = null; }
        }
        state.sessionView = { id, session: d.session, answers: d.answers || {}, quiz };
      }, 'Loading session report…');
    }
    const sv = state.sessionView;
    const s = sv.session;
    if (!s) { el.innerHTML = `<div class="card">${emptyBox(icons.history, 'Session not found', 'This session may have been removed.')}</div>`; return; }
    const board = s.leaderboard || [];
    const qById = {};
    for (const q of (sv.quiz?.questions || [])) qById[q.id] = q;
    el.innerHTML = `
    <div class="stack">
      <div class="action-row">
        <a class="btn btn-ghost" href="#/admin/sessions">${icons.history}<span>All sessions</span></a>
        <a class="btn btn-ghost" href="#/admin/leaderboard/${encodeURIComponent(s.id)}">${icons.trophy}<span>Leaderboard view</span></a>
        ${s.status !== 'ended' ? `<a class="btn btn-primary" href="#/admin/console">${icons.live}<span>Open live console</span></a>` : ''}
        <button class="btn btn-ghost" data-export-session="csv" type="button">${icons.download}<span>Export CSV</span></button>
        <button class="btn btn-ghost" data-export-session="questions" type="button">${icons.download}<span>Export answers</span></button>
        <button class="btn btn-ghost" data-export-session="json" type="button">${icons.download}<span>Export JSON</span></button>
      </div>
      <section class="card">
        <div class="card-head"><h3 class="card-title">${esc(s.title)}</h3><span class="pill ${STATUS_PILL[s.status] || 'pill-idle'}">${esc(STATUS_LABEL[s.status] || s.status)}</span></div>
        <p class="muted small">${esc(s.description || '')}</p>
        <div class="grid grid-4 mt-16">
          <div class="stat"><div class="stat-label">Participants</div><div class="stat-value">${fmtNum(s.participantCount)}</div></div>
          <div class="stat"><div class="stat-label">Questions</div><div class="stat-value">${fmtNum(s.totalQuestions)}</div></div>
          <div class="stat"><div class="stat-label">Started</div><div class="stat-value small">${s.startedAt ? esc(fmtDateTime(s.startedAt)) : '—'}</div></div>
          <div class="stat"><div class="stat-label">Ended</div><div class="stat-value small">${s.endedAt ? esc(fmtDateTime(s.endedAt)) : '—'}</div></div>
        </div>
      </section>
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.trophy} Standings</h3></div>
        ${board.length ? tableHtml(['#', 'Participant', 'Tehsil', 'Score', 'Correct', 'Answered'], board.map((r) => [
          `<span class="rank-badge">${r.rank}</span>`,
          `<strong>${esc(r.name)} ${esc(r.surname)}</strong>`,
          esc(r.tehsil || '—'),
          fmtNum(r.score),
          fmtNum(r.correctCount || 0),
          fmtNum(r.answeredCount || 0)
        ])) : '<div class="muted small">No participants in this session.</div>'}
      </section>
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.list} Question-by-question audit</h3></div>
        ${(s.questions || []).map((pq, i) => {
          const full = qById[pq.id] || {};
          const rows = (sv.answers || {})[pq.id] || [];
          const optMap = {};
          for (const o of (full.options || [])) optMap[o.id] = o.text;
          const correctLabel = pq.type === 'text'
            ? (full.correctText || '')
            : (full.options || []).filter((o) => (full.correctOptionIds || []).includes(o.id)).map((o) => o.text).join('; ');
          const rowsHtml = rows.length ? tableHtml(['Participant', 'Response', 'Result', 'Points', 'Time'], rows.map((a) => {
            const resp = a.unanswered
              ? '<span class="muted">No answer</span>'
              : pq.type === 'text'
                ? esc(a.textAnswer || '—')
                : esc((a.selectedOptionIds || []).map((oid) => optMap[oid] || oid).join(', ') || '—');
            const result = a.unanswered ? '<span class="pill pill-idle">Skipped</span>'
              : a.correct ? '<span class="pill pill-success">Correct</span>' : '<span class="pill pill-warn">Wrong</span>';
            const time = (a.unanswered || a.elapsedMs === null || a.elapsedMs === undefined) ? '—' : fmtResponseMs(a.elapsedMs);
            return [`<strong>${esc(a.name)} ${esc(a.surname)}</strong>`, resp, result, fmtNum(a.points || 0), time];
          })) : '<div class="muted small">No answers recorded for this question.</div>';
          return `<details class="audit-q"${i === 0 ? ' open' : ''}>
            <summary><strong>Q${i + 1}.</strong> ${esc(pq.text)} <span class="pill pill-idle">${esc(typeLabel(pq.type))}</span>
              <span class="muted small">${fmtNum(pq.points)} pts${correctLabel ? ` · answer: ${esc(correctLabel)}` : ''}</span></summary>
            ${rowsHtml}
          </details>`;
        }).join('') || '<div class="muted small">No questions.</div>'}
      </section>
    </div>`;
    el.querySelectorAll('[data-export-session]').forEach((b) => b.addEventListener('click', async () => {
      const enc = encodeURIComponent(s.id);
      const map = {
        csv: [`/api/admin/sessions/${enc}/export.csv`, `njms-leaderboard-${s.id}.csv`],
        questions: [`/api/admin/sessions/${enc}/export-questions.csv`, `njms-results-by-question-${s.id}.csv`],
        json: [`/api/admin/sessions/${enc}/export.json`, `njms-results-${s.id}.json`]
      };
      const [url, name] = map[b.dataset.exportSession] || map.csv;
      await withBusy(b, async () => {
        try { await downloadAdmin(url, name); toast('Export downloaded.', 'success'); }
        catch (err) { toast(err?.message || 'Could not export results.', 'danger'); }
      });
    }));
  }

  // ---------- LEADERBOARD ----------
  function paintLeaderboard(el, r) {
    if (!state.sessions) {
      return needLoad(el, 'sessions', async () => {
        const d = await adm.get('/api/admin/sessions');
        state.sessions = d.sessions || [];
      }, 'Loading sessions…');
    }
    const sessions = state.sessions || [];
    const liveS = state.live?.activeSession || null;
    let id = r.sub;
    if (!id) {
      const preferred = sessions.find((s) => s.status === 'ended') || sessions[0] || (liveS ? { id: liveS.id } : null);
      id = preferred ? preferred.id : null;
    }
    if (!id) {
      el.innerHTML = `<div class="card">${emptyBox(icons.trophy, 'No leaderboard yet', 'Once a quiz session has run, the live standings appear here ready to display.')}</div>`;
      return;
    }
    const live = liveS && liveS.id === id ? liveS : null;
    if (!live && (!state.sessionView || state.sessionView.id !== id)) {
      return needLoad(el, `session:${id}`, async () => {
        const d = await adm.get(`/api/admin/sessions/${encodeURIComponent(id)}`);
        state.sessionView = { id, session: d.session, answers: d.answers || {}, quiz: null };
      }, 'Loading leaderboard…');
    }
    const s = live || state.sessionView.session;
    if (!s) { el.innerHTML = `<div class="card">${emptyBox(icons.trophy, 'Session not found', 'Pick another session below.')}</div>`; return; }
    const board = s.leaderboard || [];
    const winnersCount = Math.max(1, Math.min(10, Number(state.config?.winnersCount) || 5));
    const select = sessions.length ? `<select class="input" id="lbSelect">${sessions.map((x) => `<option value="${esc(x.id)}"${x.id === id ? ' selected' : ''}>${esc(x.title)} · ${esc(STATUS_LABEL[x.status] || x.status)}${x.startedAt ? ` · ${esc(fmtDate(x.startedAt))}` : ''}</option>`).join('')}</select>` : '';
    const top = board.slice(0, 3);
    el.innerHTML = `
    <div class="stack">
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.trophy} ${esc(s.title)}</h3><span class="pill ${STATUS_PILL[s.status] || 'pill-idle'}">${esc(STATUS_LABEL[s.status] || s.status)}</span></div>
        <div class="action-row">
          <button class="btn btn-ghost btn-sm" data-lb-export="csv" type="button">${icons.download}<span>Export CSV</span></button>
          <button class="btn btn-ghost btn-sm" data-lb-export="questions" type="button">${icons.download}<span>Export answers</span></button>
          <button class="btn btn-ghost btn-sm" data-lb-export="json" type="button">${icons.download}<span>Export JSON</span></button>
        </div>
        <div class="row"><span class="muted small">Session</span>${select || '<span class="muted small">—</span>'}</div>
        <div class="grid grid-3 mt-16">
          <div class="stat"><div class="stat-label">Participants</div><div class="stat-value">${fmtNum(s.participantCount)}</div></div>
          <div class="stat"><div class="stat-label">Questions</div><div class="stat-value">${fmtNum(s.totalQuestions)}${s.status === 'question' ? ` <span class="muted small">Q${(s.currentQuestionIndex || 0) + 1}</span>` : ''}</div></div>
          <div class="stat"><div class="stat-label">Top score</div><div class="stat-value">${board[0] ? fmtNum(board[0].score) : '—'}</div></div>
        </div>
      </section>
      ${top.length ? `<section class="card elevated">
        <div class="card-head"><h3 class="card-title">${icons.trophy} Podium</h3><span class="pill pill-violet">Top ${fmtNum(Math.min(winnersCount, top.length))} winners</span></div>
        <div class="podium">${top.map((row, i) => `<div class="podium-item">
          <div class="podium-rank">#${row.rank || i + 1}</div>
          <div class="podium-name">${esc(row.name)} ${esc(row.surname)}</div>
          <div class="muted small">${esc(row.tehsil || '')}</div>
          <div class="podium-score">${fmtNum(row.score)} pts</div>
        </div>`).join('')}</div>
      </section>` : ''}
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.list} Full standings</h3>${board.length ? `<span class="pill pill-idle">${fmtNum(board.length)} players</span>` : ''}</div>
        ${board.length ? board.map((row) => `<div class="lb-row${(row.rank || 0) <= winnersCount ? ' lb-winner' : ''}">
          <span class="rank-badge">${row.rank}</span>
          <div class="lb-who"><strong>${esc(row.name)} ${esc(row.surname)}</strong><span class="muted small">${esc(row.tehsil || '—')} · ${fmtNum(row.correctCount || 0)} correct / ${fmtNum(row.answeredCount || 0)} answered</span></div>
          <span class="lb-score">${fmtNum(row.score)}<small> pts</small></span>
        </div>`).join('') : '<div class="muted small">No participants joined this session.</div>'}
      </section>
    </div>`;
    const sel = el.querySelector('#lbSelect');
    if (sel) sel.addEventListener('change', () => go(`#/admin/leaderboard/${encodeURIComponent(sel.value)}`));
    el.querySelectorAll('[data-lb-export]').forEach((b) => b.addEventListener('click', async () => {
      const enc = encodeURIComponent(s.id);
      const map = {
        csv: [`/api/admin/sessions/${enc}/export.csv`, `njms-leaderboard-${s.id}.csv`],
        questions: [`/api/admin/sessions/${enc}/export-questions.csv`, `njms-results-by-question-${s.id}.csv`],
        json: [`/api/admin/sessions/${enc}/export.json`, `njms-results-${s.id}.json`]
      };
      const [url, name] = map[b.dataset.lbExport] || map.csv;
      await withBusy(b, async () => {
        try { await downloadAdmin(url, name); toast('Export downloaded.', 'success'); }
        catch (err) { toast(err?.message || 'Could not export results.', 'danger'); }
      });
    }));
  }

  // ---------- PARTICIPANTS ----------
  function paintParticipants(el) {
    if (!state.users) {
      return needLoad(el, 'users', async () => {
        const d = await adm.get('/api/admin/users');
        state.users = { list: d.users || [], total: d.total ?? (d.users || []).length };
      }, 'Loading participants…');
    }
    const all = state.users.list || [];
    el.innerHTML = `
    <div class="stack">
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.users} Registered participants</h3><span class="pill pill-idle">${fmtNum(state.users.total ?? all.length)} total</span></div>
        <div class="row">
          <input class="input grow" id="userSearch" placeholder="Search by name, mobile or tehsil" value="${esc(state.userQuery || '')}" />
          <button class="btn btn-ghost" id="usersRefresh" type="button">${icons.clock}<span>Refresh</span></button>
        </div>
      </section>
      <section class="card" id="usersTableCard"></section>
    </div>`;
    const paintTable = () => {
      const card = el.querySelector('#usersTableCard');
      if (!card) return;
      const q = (state.userQuery || '').trim().toLowerCase();
      const rows = all.filter((u) => !q || `${u.name} ${u.surname} ${u.mobile || ''} ${u.tehsil || ''}`.toLowerCase().includes(q));
      card.innerHTML = `<div class="card-head"><h3 class="card-title">${icons.list} ${fmtNum(rows.length)} shown</h3></div>
        ${rows.length ? tableHtml(['Participant', 'Mobile', 'Tehsil', 'Quizzes', 'Total score', 'Best', 'Wins', 'Registered'], rows.map((u) => [
          `<span class="bold">${esc(u.name)} ${esc(u.surname)}</span>`,
          `<span class="mono small">${esc(u.mobile || '—')}</span>`,
          esc(u.tehsil || '—'),
          fmtNum(u.quizzesPlayed || 0),
          fmtNum(u.totalScore || 0),
          fmtNum(u.bestScore || 0),
          fmtNum(u.wins || 0),
          `<span class="small muted">${esc(fmtDate(u.createdAt))}</span>`
        ])) : '<div class="muted small">No participants match this search.</div>'}`;
    };
    paintTable();
    const inp = el.querySelector('#userSearch');
    if (inp) inp.addEventListener('input', () => { state.userQuery = inp.value; paintTable(); });
    const rb = el.querySelector('#usersRefresh');
    if (rb) rb.addEventListener('click', () => { state.users = null; paintView(); });
  }

  // ---------- IN-APP NOTIFICATIONS ----------
  function onNotificationsEvent() {
    if (state.disposed) return;
    if (parseRoute().view === 'notifications') refreshNotificationsList();
  }

  async function refreshNotificationsList() {
    try {
      const d = await adm.get('/api/admin/notifications');
      state.notifications = d.notifications || [];
    } catch { return; }
    const host = root.querySelector('#notifList');
    if (host) host.innerHTML = notificationsListHtml(state.notifications);
  }

  function notificationsListHtml(list) {
    const rows = [...(list || [])].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 30);
    if (!rows.length) return '<div class="muted small">No notifications sent yet.</div>';
    return rows.map((n) => {
      const isTimer = n.kind === 'quiz-timer';
      const activeNow = n.active !== false && (!n.endsAt || n.endsAt > Date.now());
      return `<div class="notif-row${activeNow ? ' is-active' : ''}">
        <span class="notif-row-ico">${isTimer ? '⏱' : '📢'}</span>
        <div class="notif-row-body">
          <div class="notif-row-title"><strong>${esc(n.title || (isTimer ? 'Quiz-start timer' : 'Text message'))}</strong>
            <span class="pill ${activeNow ? 'pill-success' : 'pill-idle'}">${activeNow ? 'On screen' : 'Ended'}</span>
            ${isTimer && n.countdownSeconds ? `<span class="pill pill-warn">${fmtNum(n.countdownSeconds)}s countdown</span>` : ''}</div>
          ${n.message ? `<div class="muted small">${esc(n.message)}</div>` : ''}
          <div class="faint small">Sent ${esc(fmtDateTime(n.createdAt))}${n.endsAt ? ` · ends ${esc(fmtDateTime(n.endsAt))}` : ''}</div>
        </div>
        <div class="action-row">
          ${activeNow ? `<button class="btn btn-danger btn-sm" data-note-stop="${esc(n.id)}" type="button">Stop</button>` : ''}
          <button class="btn btn-ghost btn-sm" data-note-del="${esc(n.id)}" type="button">${icons.trash}<span>Delete</span></button>
        </div>
      </div>`;
    }).join('');
  }

  function paintNotifications(el) {
    if (!state.notifications) {
      return needLoad(el, 'notifications', async () => {
        const d = await adm.get('/api/admin/notifications');
        state.notifications = d.notifications || [];
      }, 'Loading notifications…');
    }
    const kind = state.noteKind === 'quiz-timer' ? 'quiz-timer' : 'message';
    el.innerHTML = `
    <div class="stack">
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.megaphone} Show a notification on participants’ screens</h3></div>
        <form id="noteForm" class="form" novalidate>
          <div class="field"><span>Notification type</span>
            <div class="seg-row">
              <label class="seg-opt"><input type="radio" name="noteKind" value="message" ${kind === 'message' ? 'checked' : ''} /><span>📢 Text message</span></label>
              <label class="seg-opt"><input type="radio" name="noteKind" value="quiz-timer" ${kind === 'quiz-timer' ? 'checked' : ''} /><span>⏱ Quiz-start countdown</span></label>
            </div>
          </div>
          <label class="field"><span>Title</span><input class="input" name="noteTitle" maxlength="80" placeholder="e.g. Next quiz starts soon" /></label>
          <label class="field"><span>Message</span><textarea class="input" name="noteMessage" rows="2" maxlength="300" placeholder="Short text shown to every participant"></textarea></label>
          <div class="grid grid-2">
            <label class="field" id="noteCountdownField"><span>Countdown before quiz starts (seconds)</span><input class="input" name="noteCountdown" type="number" min="5" max="86400" value="60" /></label>
            <label class="field"><span id="noteDurationLabel">${kind === 'quiz-timer' ? 'Keep timer on screen after it hits zero (seconds)' : 'Show message for (seconds)'}</span><input class="input" name="noteDuration" type="number" min="3" max="3600" value="${kind === 'quiz-timer' ? 15 : 30}" /></label>
          </div>
          <label class="field"><span>Style</span><select class="input" name="noteType">
            <option value="info">Info</option><option value="success">Success</option>
            <option value="warning">Warning</option><option value="danger">Alert</option>
          </select></label>
          <div class="form-error" role="alert"></div>
          <button class="btn btn-primary" type="submit">${icons.send}<span>Send notification</span></button>
        </form>
        <div class="hint">Appears instantly as a banner on every open participant screen. Use the quiz-start countdown for “quiz starts in …” timers, or a text message for short announcements.</div>
      </section>
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.history} Notification history</h3></div>
        <div id="notifList">${notificationsListHtml(state.notifications)}</div>
      </section>
    </div>`;

    const form = el.querySelector('#noteForm');
    const syncKindFields = () => {
      const k = form.querySelector('[name=noteKind]:checked')?.value === 'quiz-timer' ? 'quiz-timer' : 'message';
      state.noteKind = k;
      const countField = form.querySelector('#noteCountdownField');
      const durLabel = form.querySelector('#noteDurationLabel');
      if (countField) countField.style.display = k === 'quiz-timer' ? '' : 'none';
      if (durLabel) durLabel.textContent = k === 'quiz-timer' ? 'Keep timer on screen after it hits zero (seconds)' : 'Show message for (seconds)';
      form.noteDuration.value = k === 'quiz-timer' ? 15 : 30;
    };
    form.querySelectorAll('[name=noteKind]').forEach((r) => r.addEventListener('change', syncKindFields));
    form.querySelector('#noteCountdownField').style.display = kind === 'quiz-timer' ? '' : 'none';

    const listHost = el.querySelector('#notifList');
    listHost.addEventListener('click', async (e) => {
      const stopBtn = e.target.closest('[data-note-stop]');
      const delBtn = e.target.closest('[data-note-del]');
      if (stopBtn) {
        await withBusy(stopBtn, async () => {
          try {
            await adm.post(`/api/admin/notifications/${encodeURIComponent(stopBtn.dataset.noteStop)}/stop`, {});
            if (state.notifications) state.notifications = state.notifications.map((n) => (n.id === stopBtn.dataset.noteStop ? { ...n, active: false, endsAt: Date.now() } : n));
            listHost.innerHTML = notificationsListHtml(state.notifications);
            toast('Notification stopped.', 'success');
          } catch (err) { toast(err?.message || 'Could not stop the notification.', 'danger'); }
        });
      } else if (delBtn) {
        const ok = await confirmDialog({ title: 'Delete this notification?', message: 'It will be removed from the history list.', confirmLabel: 'Delete notification', danger: true });
        if (!ok) return;
        await withBusy(delBtn, async () => {
          try {
            await adm.del(`/api/admin/notifications/${encodeURIComponent(delBtn.dataset.noteDel)}`);
            if (state.notifications) state.notifications = state.notifications.filter((n) => n.id !== delBtn.dataset.noteDel);
            listHost.innerHTML = notificationsListHtml(state.notifications);
            toast('Notification deleted.', 'success');
          } catch (err) { toast(err?.message || 'Could not delete the notification.', 'danger'); }
        });
      }
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const k = form.querySelector('[name=noteKind]:checked')?.value === 'quiz-timer' ? 'quiz-timer' : 'message';
      const title = form.noteTitle.value.trim();
      const message = form.noteMessage.value.trim();
      if (!title && !message) { setFormError(form, 'Write a title or message first.'); return; }
      const payload = {
        kind: k, title, message, type: form.noteType.value,
        durationSeconds: Number(form.noteDuration.value) || (k === 'quiz-timer' ? 15 : 30)
      };
      if (k === 'quiz-timer') payload.countdownSeconds = Number(form.noteCountdown.value) || 60;
      const btn = form.querySelector('button[type=submit]');
      withBusy(btn, async () => {
        try {
          const d = await adm.post('/api/admin/notifications', payload);
          if (d.notification) {
            state.notifications = [{ ...d.notification, active: true }, ...(state.notifications || [])];
          } else {
            const listed = await adm.get('/api/admin/notifications');
            state.notifications = listed.notifications || [];
          }
          form.noteTitle.value = '';
          form.noteMessage.value = '';
          listHost.innerHTML = notificationsListHtml(state.notifications);
          toast(k === 'quiz-timer' ? 'Quiz-start timer sent to participants.' : 'Notification sent to participants.', 'success');
        } catch (err) { setFormError(form, err?.message || 'Could not send the notification.'); }
      });
    });
  }

  // ---------- BROADCAST ----------
  function onBroadcastEvent(b) {
    if (!b || state.disposed) return;
    if (state.broadcasts && !state.broadcasts.some((x) => x.id === b.id)) state.broadcasts.push(b);
    if (parseRoute().view === 'broadcast') {
      const ta = root.querySelector('#bcForm [name=message]');
      if (ta) state.bcDraft = ta.value;
      paintView();
    }
  }

  function paintBroadcast(el) {
    if (!state.broadcasts) {
      return needLoad(el, 'broadcasts', async () => {
        const d = await adm.get('/api/admin/broadcasts');
        state.broadcasts = d.broadcasts || [];
      }, 'Loading broadcasts…');
    }
    const list = [...(state.broadcasts || [])].reverse().slice(0, 30);
    el.innerHTML = `
    <div class="stack">
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.megaphone} Send a live announcement</h3></div>
        <form id="bcForm" class="form" novalidate>
          <label class="field"><span>Message</span><textarea class="input" name="message" rows="2" maxlength="500" placeholder="e.g. Round 2 starts in two minutes">${esc(state.bcDraft || '')}</textarea></label>
          <label class="field"><span>Style</span><select class="input" name="type">
            <option value="info">Info</option><option value="success">Success</option>
            <option value="warning">Warning</option><option value="danger">Alert</option>
          </select></label>
          <div class="form-error" role="alert"></div>
          <button class="btn btn-primary" type="submit">${icons.send}<span>Send to everyone</span></button>
        </form>
        <div class="hint">The announcement pops up instantly on every open participant screen.</div>
      </section>
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.history} Recent announcements</h3></div>
        ${list.length ? list.map((b) => `<div class="bc-item">
          <span class="pill ${b.type === 'success' ? 'pill-success' : (b.type === 'warning' || b.type === 'danger') ? 'pill-warn' : 'pill-idle'}">${esc(b.type || 'info')}</span>
          <div class="bc-msg">${esc(b.message)}</div>
          <span class="muted small">${esc(fmtDateTime(b.createdAt))}</span>
        </div>`).join('') : '<div class="muted small">Nothing sent yet.</div>'}
      </section>
    </div>`;
    const form = el.querySelector('#bcForm');
    form.message.addEventListener('input', () => { state.bcDraft = form.message.value; });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const message = form.message.value.trim();
      if (message.length < 2) { setFormError(form, 'Write a message first.'); return; }
      const btn = form.querySelector('button[type=submit]');
      withBusy(btn, async () => {
        try {
          const d = await adm.post('/api/admin/broadcasts', { message, type: form.type.value });
          if (state.broadcasts && d.broadcast && !state.broadcasts.some((b) => b.id === d.broadcast.id)) {
            state.broadcasts.push(d.broadcast);
          }
          state.bcDraft = '';
          toast('Announcement sent.', 'success');
          paintView();
        } catch (err) { setFormError(form, err?.message || 'Could not send the announcement.'); }
      });
    });
  }

  // ---------- ADS ----------
  function adMediaOf(a) {
    return a.mediaUrl || a.videoUrl || a.imageUrl || '';
  }
  function adIsVideo(a) {
    const src = adMediaOf(a);
    if (a.mediaType) return a.mediaType === 'video';
    return /\.(mp4|webm|mov|ogv|ogg)(\?|#|$)/i.test(src);
  }
  function adCardHtml(a) {
    const src = adMediaOf(a);
    const isVideo = adIsVideo(a);
    const liveNow = state.live?.activeAdId === a.id;
    const thumb = !src ? '' : isVideo
      ? `<video src="${esc(src)}" muted loop playsinline autoplay preload="metadata"></video>`
      : `<img src="${esc(src)}" alt="${esc(a.title || 'Ad')}" loading="lazy" />`;
    return `<section class="card ad-card${liveNow ? ' is-live' : ''}">
      <div class="ad-thumb">${thumb}<span class="ad-kind">${isVideo ? '▶ Video ad' : 'Image ad'}</span></div>
      <div class="card-head"><h3 class="card-title">${esc(a.title || 'Untitled ad')}</h3>
        <span class="pill ${liveNow ? 'pill-live' : a.active ? 'pill-success' : 'pill-idle'}">${liveNow ? 'Live now' : a.active ? 'Active' : 'Paused'}</span></div>
      <div class="muted small">${liveNow
        ? 'Now showing on the ad panels on both sides of the quiz screen and in the in-screen banner.'
        : `Ready · shown for ${fmtNum(a.durationSeconds || 8)}s per ad slot between questions and in the lobby.`}</div>
      <div class="action-row mt-16">
        ${liveNow
          ? `<button class="btn btn-danger btn-sm" data-ad-stop="${esc(a.id)}" type="button">${icons.x}<span>Stop ad</span></button>`
          : `<button class="btn btn-primary btn-sm" data-ad-start="${esc(a.id)}" type="button">${icons.play}<span>Start ad</span></button>`}
        <button class="btn btn-ghost btn-sm" data-ad-edit="${esc(a.id)}" type="button">${icons.edit}<span>Edit</span></button>
        <button class="btn btn-ghost btn-sm" data-ad-del="${esc(a.id)}" type="button">${icons.trash}<span>Delete</span></button>
      </div>
    </section>`;
  }

  function paintAds(el) {
    if (!state.ads) {
      return needLoad(el, 'ads', async () => {
        const d = await adm.get('/api/admin/ads');
        state.ads = d.ads || [];
      }, 'Loading ads…');
    }
    const list = state.ads || [];
    el.innerHTML = `
    <div class="stack">
      <div class="action-row">
        <button class="btn btn-primary" id="addAdBtn" type="button">${icons.plus}<span>New ad</span></button>
        <button class="btn btn-ghost" id="adsRefresh" type="button">${icons.clock}<span>Refresh</span></button>
      </div>
      ${list.length ? `<div class="grid grid-2">${list.map(adCardHtml).join('')}</div>`
        : `<div class="card">${emptyBox(icons.image, 'No ads yet', 'Upload an image or video ad, then press Start ad to show it on the ad panels on both sides of the quiz screen.')}</div>`}
    </div>`;
    el.querySelector('#addAdBtn')?.addEventListener('click', () => openAdModal(null));
    el.querySelector('#adsRefresh')?.addEventListener('click', () => { state.ads = null; paintView(); });
    el.querySelectorAll('[data-ad-edit]').forEach((b) => b.addEventListener('click', () => {
      const ad = list.find((a) => a.id === b.dataset.adEdit);
      if (ad) openAdModal(ad);
    }));
    el.querySelectorAll('[data-ad-start]').forEach((b) => b.addEventListener('click', async () => {
      const ad = list.find((a) => a.id === b.dataset.adStart);
      if (!ad) return;
      await withBusy(b, async () => {
        try {
          const d = await adm.post(`/api/admin/ads/${encodeURIComponent(ad.id)}/start`, {});
          state.ads = (state.ads || []).map((a) => (a.id === ad.id ? { ...a, ...(d.ad || {}), active: true } : a));
          await refreshLive();
          toast('Ad is now live on participant screens.', 'success');
          paintView();
        } catch (err) { toast(err?.message || 'Could not start the ad.', 'danger'); }
      });
    }));
    el.querySelectorAll('[data-ad-stop]').forEach((b) => b.addEventListener('click', async () => {
      const ad = list.find((a) => a.id === b.dataset.adStop);
      if (!ad) return;
      await withBusy(b, async () => {
        try {
          const d = await adm.post(`/api/admin/ads/${encodeURIComponent(ad.id)}/stop`, {});
          state.ads = (state.ads || []).map((a) => (a.id === ad.id ? { ...a, ...(d.ad || {}), active: false } : a));
          await refreshLive();
          toast('Ad stopped.', 'success');
          paintView();
        } catch (err) { toast(err?.message || 'Could not stop the ad.', 'danger'); }
      });
    }));
    el.querySelectorAll('[data-ad-del]').forEach((b) => b.addEventListener('click', async () => {
      const ad = list.find((a) => a.id === b.dataset.adDel);
      if (!ad) return;
      const ok = await confirmDialog({ title: 'Delete this ad?', message: `“${ad.title || 'Untitled ad'}” will stop showing to participants.`, confirmLabel: 'Delete ad', danger: true });
      if (!ok) return;
      await withBusy(b, async () => {
        try {
          await adm.del(`/api/admin/ads/${encodeURIComponent(ad.id)}`);
          state.ads = (state.ads || []).filter((a) => a.id !== ad.id);
          toast('Ad deleted.', 'success');
          paintView();
        } catch (err) { toast(err?.message || 'Could not delete the ad.', 'danger'); }
      });
    }));
  }

  async function refreshAds() {
    try {
      const d = await adm.get('/api/admin/ads');
      state.ads = d.ads || [];
    } catch { state.ads = null; }
  }

  function openAdModal(existing) {
    const isEdit = Boolean(existing);
    const existingMedia = existing ? (existing.mediaUrl || existing.videoUrl || existing.imageUrl || '') : '';
    const d = {
      title: existing?.title || '',
      mediaUrl: existingMedia,
      mediaType: existing && existing.mediaType ? existing.mediaType : (/\.(mp4|webm|mov|ogv|ogg)(\?|#|$)/i.test(existingMedia) ? 'video' : 'image'),
      durationSeconds: existing?.durationSeconds ?? 8,
      active: existing ? existing.active !== false : true
    };
    const dlg = openModal(`
      <div class="modal-head"><h3 class="modal-title">${isEdit ? 'Edit ad' : 'New ad'}</h3>
        <button class="icon-btn" data-close type="button" aria-label="Close">${icons.x}</button></div>
      <form id="adForm" novalidate>
        <div class="modal-body">
          <div class="form">
            <label class="field"><span>Title</span><input class="input" name="title" maxlength="80" value="${esc(d.title)}" placeholder="e.g. NJMS Academy admissions open" /></label>
            <div class="field"><span>Ad type</span>
              <div class="seg-row">
                <label class="seg-opt"><input type="radio" name="adMediaType" value="image" ${d.mediaType === 'image' ? 'checked' : ''} /><span>🖼 Image ad</span></label>
                <label class="seg-opt"><input type="radio" name="adMediaType" value="video" ${d.mediaType === 'video' ? 'checked' : ''} /><span>🎬 Video ad</span></label>
              </div>
            </div>
            <div class="field"><span id="adMediaLabel">${d.mediaType === 'video' ? 'Ad video' : 'Ad image'} <span class="faint">(URL or upload)</span></span>
              <div class="row">
                <input class="input grow" name="mediaUrl" type="url" value="${esc(d.mediaUrl)}" placeholder="https://…" />
                <label class="btn btn-ghost"><span>${icons.upload} Upload</span><input type="file" name="adFile" accept="image/*,video/*" hidden /></label>
              </div>
              <div id="adPreview">${d.mediaUrl ? `<div class="ad-thumb small-thumb">${d.mediaType === 'video' ? `<video src="${esc(d.mediaUrl)}" muted loop playsinline autoplay preload="metadata"></video>` : `<img src="${esc(d.mediaUrl)}" alt="" />`}</div>` : '<div class="hint">Upload an image (JPG, PNG, WEBP, GIF) or video (MP4, WEBM, MOV, OGV), or paste a direct https link.</div>'}</div>
            </div>
            <div class="grid grid-2">
              <label class="field"><span>Display duration (seconds)</span><input class="input" name="durationSeconds" type="number" min="3" max="120" value="${esc(d.durationSeconds)}" /></label>
              <label class="field"><span>Status</span>
                <label class="opt-row-key"><input type="checkbox" name="active" ${d.active ? 'checked' : ''} /><span>Active — show to participants</span></label>
              </label>
            </div>
            <div class="form-error" role="alert"></div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" data-close type="button">Cancel</button>
          <button class="btn btn-primary" type="submit">${icons.check}<span>${isEdit ? 'Save ad' : 'Create ad'}</span></button>
        </div>
      </form>`, { wide: true });

    const form = dlg.root.querySelector('#adForm');
    const previewHost = form.querySelector('#adPreview');
    const mediaLabel = (t) => `${t === 'video' ? 'Ad video' : 'Ad image'} <span class="faint">(URL or upload)</span>`;
    const paintPreview = () => {
      const src = form.mediaUrl.value.trim();
      if (!src) {
        previewHost.innerHTML = '<div class="hint">Upload an image (JPG, PNG, WEBP, GIF) or video (MP4, WEBM, MOV, OGV), or paste a direct https link.</div>';
        return;
      }
      previewHost.innerHTML = d.mediaType === 'video'
        ? `<div class="ad-thumb small-thumb"><video src="${esc(src)}" muted loop playsinline autoplay preload="metadata"></video></div>`
        : `<div class="ad-thumb small-thumb"><img src="${esc(src)}" alt="" /></div>`;
    };
    form.querySelectorAll('[name=adMediaType]').forEach((r) => r.addEventListener('change', () => {
      d.mediaType = r.value === 'video' ? 'video' : 'image';
      const label = form.querySelector('#adMediaLabel');
      if (label) label.innerHTML = mediaLabel(d.mediaType);
      paintPreview();
    }));
    form.mediaUrl.addEventListener('input', () => { d.mediaUrl = form.mediaUrl.value.trim(); paintPreview(); });
    const fileInput = form.querySelector('[name=adFile]');
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      setFormError(form, '');
      try {
        const res = await adm.upload(file);
        d.mediaUrl = res.url;
        if (res.kind === 'video' || res.kind === 'image') d.mediaType = res.kind;
        form.mediaUrl.value = res.url;
        const radio = form.querySelector(`[name=adMediaType][value="${d.mediaType}"]`);
        if (radio) radio.checked = true;
        const label = form.querySelector('#adMediaLabel');
        if (label) label.innerHTML = mediaLabel(d.mediaType);
        paintPreview();
        toast(d.mediaType === 'video' ? 'Video uploaded.' : 'Image uploaded.', 'success');
      } catch (err) { fileInput.value = ''; setFormError(form, err?.message || 'Upload failed.'); }
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const mediaType = form.querySelector('[name=adMediaType]:checked')?.value === 'video' ? 'video' : 'image';
      const payload = {
        title: form.title.value.trim(),
        mediaType,
        mediaUrl: form.mediaUrl.value.trim(),
        durationSeconds: Number(form.durationSeconds.value) || 8,
        active: Boolean(form.active.checked)
      };
      if (!payload.mediaUrl) { setFormError(form, mediaType === 'video' ? 'Upload an ad video or enter a video URL.' : 'Upload an ad image or enter an image URL.'); return; }
      const btn = form.querySelector('button[type=submit]');
      withBusy(btn, async () => {
        try {
          if (isEdit) await adm.put(`/api/admin/ads/${encodeURIComponent(existing.id)}`, payload);
          else await adm.post('/api/admin/ads', payload);
          dlg.close();
          toast(isEdit ? 'Ad saved.' : 'Ad created.', 'success');
          await refreshAds();
          paintView();
        } catch (err) { setFormError(form, err?.message || 'Could not save the ad.'); }
      });
    });
    return dlg;
  }

  // ---------- SETTINGS ----------
  function paintSettings(el) {
    if (!state.config) {
      return needLoad(el, 'config', async () => {
        state.config = await adm.get('/api/admin/config');
      }, 'Loading settings…');
    }
    const cfg = state.config || {};
    el.innerHTML = `
    <div class="stack">
      ${state.me?.usingDefaultPassword ? `<div class="card warn-card">
        <span class="warn-ico">${icons.shield}</span>
        <div><strong>Default admin password in use.</strong>
          <div class="muted small">Set <span class="mono">ADMIN_USERNAME</span> and <span class="mono">ADMIN_PASSWORD</span> in the deployment environment and redeploy to secure the host panel.</div></div>
      </div>` : ''}
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.trophy} Leaderboard winners</h3></div>
        <form id="cfgForm" class="form" novalidate>
          <label class="field"><span>Winners highlighted on the leaderboard (1–10)</span>
            <input class="input" name="winnersCount" type="number" min="1" max="10" value="${esc(cfg.winnersCount ?? 5)}" /></label>
          <div class="form-error" role="alert"></div>
          <button class="btn btn-primary" type="submit">${icons.check}<span>Save settings</span></button>
        </form>
        <div class="hint">Applies to the live leaderboard, the final results screen and the podium highlight.</div>
      </section>
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.image} Portal logo</h3></div>
        <div class="logo-settings">
          <span class="brand-mark brand-logo logo-preview">${brandLogo(cfg.logoUrl || state.logoUrl || '')}</span>
          <div class="logo-actions">
            <button class="btn btn-ghost" type="button" id="logoPick">${icons.upload}<span>Upload new logo</span></button>
            <input type="file" id="logoFile" accept="image/png,image/jpeg,image/webp,image/gif" hidden />
            ${cfg.logoUrl && cfg.logoUrl !== DEFAULT_LOGO_URL ? `<button class="btn btn-danger btn-ghost" type="button" id="logoRemove">${icons.trash}<span>Remove custom logo</span></button>` : ''}
          </div>
        </div>
        <div class="hint">PNG, JPG, WEBP or GIF up to 25 MB. The current default is the NJMS Quiz Up logo. The logo appears in the participant portal header, the host panel and the sign-in screen; removing a custom logo restores the default logo.</div>
      </section>
      <section class="card">
        <div class="card-head"><h3 class="card-title">${icons.shield} Host account</h3></div>
        <div class="kv-row"><span class="muted">Username</span><span class="mono">${esc(state.me?.username || 'admin')}</span></div>
        <div class="muted small mt-8">The host username and password are configured with the <span class="mono">ADMIN_USERNAME</span> and <span class="mono">ADMIN_PASSWORD</span> environment variables. Changing them requires a redeploy.</div>
      </section>
    </div>`;
    const form = el.querySelector('#cfgForm');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const winnersCount = Number(form.winnersCount.value);
      if (!Number.isFinite(winnersCount) || winnersCount < 1 || winnersCount > 10) {
        setFormError(form, 'Winners must be between 1 and 10.');
        return;
      }
      const btn = form.querySelector('button[type=submit]');
      withBusy(btn, async () => {
        try {
          const d = await adm.put('/api/admin/config', { winnersCount });
          state.config = d;
          toast('Settings saved.', 'success');
          paintView();
        } catch (err) { setFormError(form, err?.message || 'Could not save settings.'); }
      });
    });

    const logoPick = el.querySelector('#logoPick');
    const logoFile = el.querySelector('#logoFile');
    logoPick?.addEventListener('click', () => logoFile?.click());
    logoFile?.addEventListener('change', () => {
      const file = logoFile.files && logoFile.files[0];
      if (!file) return;
      withBusy(logoPick, async () => {
        try {
          const d = await adm.uploadLogo(file);
          state.config = { ...(state.config || {}), logoUrl: d.logoUrl || '' };
          setLogo(d.logoUrl || '');
          toast('Logo updated.', 'success');
          paintView();
        } catch (err) {
          toast(err?.message || 'Could not upload the logo.', 'danger');
          logoFile.value = '';
        }
      });
    });
    el.querySelector('#logoRemove')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      withBusy(btn, async () => {
        try {
          const d = await adm.removeLogo();
          state.config = { ...(state.config || {}), logoUrl: d.logoUrl || '' };
          setLogo(d.logoUrl || '');
          toast('Custom logo removed — default badge restored.', 'success');
          paintView();
        } catch (err) { toast(err?.message || 'Could not remove the logo.', 'danger'); }
      });
    });
  }

  // ---------- teardown ----------
  function stopLive() {
    if (state.stream) { try { state.stream.close(); } catch { /* ignore */ } state.stream = null; }
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    if (state.refreshTimer) { clearTimeout(state.refreshTimer); state.refreshTimer = null; }
    if (state.clockTimer) { clearInterval(state.clockTimer); state.clockTimer = null; }
  }

  function destroy() {
    state.disposed = true;
    stopLive();
  }

  return { render, destroy };
}
