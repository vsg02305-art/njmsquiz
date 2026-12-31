// NJMS Quiz Up — host / admin panel.
import {
  api, openStream, getAdminToken, setAdminToken, clearAdminToken, setUnauthorizedHandler, ApiError
} from './api.js';
import {
  esc, icons, toast, openModal, confirmDialog, spinnerBox, emptyBox,
  setFormError, setFormSuccess, withBusy, typeLabel, fmtNum, fmtDate, fmtDateTime,
  fmtResponseMs, initials, fullName
} from './ui.js';

const TEHSILS = ['Akhnoor', 'Jammu North', 'Jammu South', 'Nagrota', 'RS Pura', 'Bishnah', 'Bhalwal', 'Chowki Choura', 'Dansal', 'Khour', 'Mishriwala', 'Other'];
const TYPE_OPTIONS = [
  ['single', 'Single choice'], ['multiple', 'Multiple select'], ['truefalse', 'True / False'],
  ['image', 'Photo question'], ['video', 'Video question'], ['text', 'Typed answer']
];
const STATUS_PILL = {
  lobby: ['pill-live', 'Lobby open'], countdown: ['pill-warn', 'Countdown'], question: ['pill-live', 'Question live'],
  leaderboard: ['pill-violet', 'Leaderboard'], ended: ['pill-idle', 'Ended']
};

const NAV = [
  { id: 'console', label: 'Live console', ico: 'bolt' },
  { id: 'quizzes', label: 'Quizzes', ico: 'list' },
  { id: 'sessions', label: 'Sessions & history', ico: 'history' },
  { id: 'leaderboard', label: 'Leaderboard', ico: 'trophy' },
  { id: 'participants', label: 'Participants', ico: 'users' },
  { id: 'broadcast', label: 'Broadcast', ico: 'megaphone' },
  { id: 'ads', label: 'Ad banners', ico: 'image' },
  { id: 'settings', label: 'Settings', ico: 'settings' }
];

function totalSeconds(endsAt, serverNow) { return Math.max(0, Math.ceil((endsAt - serverNow) / 1000)); }
function mmss(s) { s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
function fmtCountdown(s) {
  s = Math.max(0, s);
  if (s <= 0) return '0:00';
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s} second${s === 1 ? '' : 's'}`;
}
function adminUrl() { return location.origin + location.pathname + '#/admin'; }
function lines(text) { return String(text || '').split('\n').map((s) => s.trim()).filter(Boolean); }

function typePreviewIcon(type) {
  return { image: 'image', video: 'video' }[type] || 'list';
}

export function mountAdmin(root) {
  let disposed = false;
  let stream = null;
  let live = null;
  let clockOffset = 0;
  let clockTimer = null;
  let auxKey = '';
  let cur = { view: viewFromHash(), quizId: null, sessionId: null };
  let quizzes = [];
  let ads = [];
  let broadcasts = [];
  let users = [];
  let sessions = [];
  let adminSession = null;
  let quizDraft = null;
  let adDraft = null;
  let attemptsCache = null;

  const cleanups = [];
  const on = (target, type, fn) => { target.addEventListener(type, fn); cleanups.push(() => target.removeEventListener(type, fn)); };

  setUnauthorizedHandler(() => {
    clearAdminToken();
    dispose();
    toast('Session expired. Please sign in again.', 'warning');
  });

  function dispose() {
    disposed = true;
    if (clockTimer) clearInterval(clockTimer);
    if (stream) stream.close();
    cleanups.forEach((f) => f());
  }
  on(window, 'hashchange', () => { cur.view = viewFromHash(); cur.quizId = null; cur.sessionId = null; quizDraft = null; adDraft = null; attemptsCache = null; render(); });

  root.innerHTML = '<div class="app-loading">' + spinnerBox('Loading admin panel…') + '</div>';

  function boot() {
    if (!getAdminToken()) return renderLogin();
    api.adminAuth().then((d) => {
      if (disposed) return;
      toast(`Welcome back, ${d.me?.username || 'admin'}`, 'success');
      startLive();
      render();
    }).catch((e) => {
      if (disposed) return;
      if (e instanceof ApiError && e.status === 401) return;
      root.innerHTML = '<div class="auth-wrap">' + emptyBox('warn', 'Admin panel unavailable', esc(e.message || 'Try again shortly.')) + '</div>';
    });
  }

  // ---------- login ----------
  function renderLogin() {
    root.innerHTML = `
      <div class="auth-wrap">
        <section class="card auth-card" style="max-width:440px">
          <div class="brand" style="margin-bottom:14px"><img class="brand-mark" src="/logo.svg" alt=""><span class="brand-text"><strong>NJMS Quiz Up</strong><span>Host admin panel</span></span></div>
          <h2 class="h3">Sign in to host</h2>
          <p class="muted" style="margin:6px 0 14px">Enter the admin password${'${ADMIN_USERNAME ? ` (user: ${ADMIN_USERNAME})` : ''}'}.</p>
          <div id="lgErr" class="form-err" hidden></div>
          <form id="lgForm" novalidate>
            <label class="label" for="lgUser">Admin username</label>
            <input class="input" id="lgUser" name="username" autocomplete="username" required>
            <label class="label" for="lgPass" style="margin-top:10px">Admin password</label>
            <input class="input" id="lgPass" name="password" type="password" autocomplete="current-password" required>
            <button class="btn btn-primary btn-block" id="lgBtn" type="submit" style="margin-top:14px">${icons.lock}Sign in</button>
          </form>
          <p class="hint" style="margin-top:12px">Participants use the <a href="#/">user portal</a> instead.</p>
        </section>
      </div>`;
    const form = root.querySelector('#lgForm');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = root.querySelector('#lgErr');
      err.hidden = true;
      const fd = new FormData(form);
      const username = String(fd.get('username') || '').trim();
      const password = String(fd.get('password') || '');
      if (!username || !password) { setFormError(err, 'Enter username and password.'); return; }
      const btn = form.querySelector('#lgBtn');
      try {
        const d = await withBusy(btn, () => api.adminLogin({ username, password }));
        setAdminToken(d.token);
        toast('Signed in as host', 'success');
        cur = { view: viewFromHash(), quizId: null, sessionId: null };
        startLive();
        render();
      } catch (ex) {
        setFormError(err, ex.message || 'Login failed.');
      }
    });
  }

  // ---------- live stream ----------
  function applyLive(data) {
    if (!data || !data.counts) return;
    live = data;
    if (data.serverTime) clockOffset = data.serverTime - Date.now();
    const sess = data.activeSession;
    const key = sess ? `${sess.id}|${sess.status}|${sess.currentQuestionIndex}|${sess.respondedAt || ''}|${sess.participants?.length || 0}` : 'none';
    const viewKey = `${sess ? sess.videoUrl || '' : ''}|${sess ? sess.status : ''}|${sess ? sess.id : ''}`;
    if (viewKey !== auxKey) { auxKey = viewKey; }
    if (cur.sessionId && sess && sess.id === cur.sessionId && adminSession) {
      adminSession = { ...adminSession, ...sess };
    }
    if (key !== lastLiveKey) { lastLiveKey = key; render(); }
    else updateCountdown();
  }
  let lastLiveKey = null;

  function startLive() {
    if (stream) return;
    stream = openStream('/api/admin/stream', {
      admin: true,
      events: {
        'admin-state': (data) => applyLive(data),
        'broadcast': (b) => { refreshBroadcasts(); toast(`Broadcast sent: ${b.message || ''}`, 'info'); }
      },
      onStatus: (ok) => {
        if (!ok && !disposed && getAdminToken()) { setTimeout(() => { if (!disposed) connectFallback(); }, 3000); }
      }
    });
    clockTimer = setInterval(updateCountdown, 250);
  }

  let fallbackTimer = null;
  function connectFallback() {
    if (disposed || fallbackTimer) return;
    fallbackTimer = setInterval(async () => {
      if (disposed) { clearInterval(fallbackTimer); fallbackTimer = null; return; }
      try { applyLive(await api.adminStreamState()); } catch { /* ignore */ }
    }, 3000);
  }

  function viewFromHash() {
    const seg = (location.hash || '').replace(/^#\/?/, '').split('/');
    if (seg[0] === 'admin') seg.shift();
    const v = (seg[0] || 'console');
    return NAV.some((n) => n.id === v) ? v : 'console';
  }

  function updateCountdown() {
    root.querySelectorAll('[data-countdown]').forEach((el) => {
      const until = Number(el.getAttribute('data-countdown'));
      if (!until) return;
      el.textContent = fmtCountdown(totalSeconds(until, Date.now() + clockOffset));
    });
    root.querySelectorAll('[data-timerbar]').forEach((el) => {
      const start = Number(el.getAttribute('data-start'));
      const end = Number(el.getAttribute('data-end'));
      const now = Date.now() + clockOffset;
      const pct = end > start ? Math.max(0, Math.min(100, ((end - now) / (end - start)) * 100)) : 0;
      el.style.width = `${pct}%`;
    });
  }

  function stopTimerBar(start, end, cls = 'timerbar') {
    const now = Date.now() + clockOffset;
    const pct = end > start ? Math.max(0, Math.min(100, ((end - now) / (end - start)) * 100)) : 0;
    return `<div class="${cls}"><span data-timerbar data-start="${start}" data-end="${end}" style="width:${pct}%"></span></div>`;
  }

  // ---------- loaders ----------
  async function loadQuizzes() { try { const d = await api.adminQuizzes(); quizzes = d.quizzes || []; } catch (e) { toast(e.message, 'danger'); } }
  async function loadAds() { try { const d = await api.adminAds(); ads = d.ads || []; } catch (e) { toast(e.message, 'danger'); } }
  async function refreshBroadcasts() { try { const d = await api.adminBroadcasts(); broadcasts = d.broadcasts || []; if (cur.view === 'broadcast') render(); } catch { /* ignore */ } }
  async function loadUsers() { try { const d = await api.adminUsers(); users = d.users || []; } catch (e) { toast(e.message, 'danger'); } }
  async function loadSessions() { try { const d = await api.adminSessions(); sessions = d.sessions || []; } catch (e) { toast(e.message, 'danger'); } }
  async function loadDetail(sessionId) { try { adminSession = await api.adminSession(sessionId); } catch (e) { toast(e.message, 'danger'); adminSession = null; } }

  // ---------- render ----------
  function render() {
    if (disposed || !getAdminToken()) return;
    const title = NAV.find((n) => n.id === cur.view)?.label || 'Admin';
    root.innerHTML = `
      <div class="dash">
        <aside class="dash-side">
          <a class="brand" href="#/admin"><img class="brand-mark" src="/logo.svg" alt=""><span class="brand-text"><strong>NJMS Quiz Up</strong><span>Host admin</span></span></a>
          <nav class="dash-nav" aria-label="Admin sections">
            ${NAV.map((n) => `<a class="dash-nav-item ${cur.view === n.id ? 'active' : ''}" href="#/admin/${n.id}">${icons[n.ico] || ''}<span>${esc(n.label)}</span></a>`).join('')}
          </nav>
          <div class="dash-side-foot">
            <a class="dash-nav-item" href="#/">${icons.users}<span>Open user portal</span></a>
            <button class="btn btn-ghost btn-block" id="adLogout" type="button">${icons.logout}Sign out</button>
          </div>
        </aside>
        <div class="dash-main">
          <div class="dash-top">
            <div><h1 class="h2">${esc(title)}</h1><p class="hint" data-live-summary></p></div>
            <div class="dash-top-actions"><a class="btn btn-secondary btn-sm" href="#/" target="_blank" rel="noopener">Open user portal</a></div>
          </div>
          <div id="adBody"></div>
        </div>
      </div>`;
    root.querySelector('#adLogout').addEventListener('click', doLogout);
    const body = root.querySelector('#adBody');
    updateSummary();
    body.innerHTML = spinnerBox('Loading…');
    const v = cur.view;
    Promise.resolve()
      .then(() => {
        if (v === 'console') return renderConsole(body);
        if (v === 'quizzes') return renderQuizzes(body);
        if (v === 'sessions') return renderSessions(body);
        if (v === 'leaderboard') return renderLeaderboard(body);
        if (v === 'participants') return renderParticipants(body);
        if (v === 'broadcast') return renderBroadcast(body);
        if (v === 'ads') return renderAds(body);
        if (v === 'settings') return renderSettings(body);
      })
      .catch((e) => { if (!disposed) { body.innerHTML = emptyBox('warn', 'Could not load this section', esc(e.message || 'Try again.')); } });
  }

  function updateSummary() {
    const el = root.querySelector('[data-live-summary]');
    if (!el || !live) return;
    const s = live.activeSession;
    const liveNow = s && s.status !== 'ended';
    const parts = [
      liveNow ? 'Live now' : 'No live session',
      `${fmtNum(live.counts.users)} participants`,
      `${fmtNum(live.counts.quizzes)} quizzes`,
      `Server time ${new Date(Date.now() + clockOffset).toLocaleTimeString()}`
    ];
    if (s && liveNow) parts[1] = `${fmtNum(s.participantCount)} in the live session`;
    el.textContent = parts.join(' · ');
  }

  async function doLogout() {
    try { await api.adminLogout(); } catch { /* ignore */ }
    clearAdminToken();
    dispose();
    toast('Signed out', 'info');
    root.innerHTML = '';
    root.appendChild(document.createElement('div')).id = 'x';
    root.innerHTML = '';
    // remount login in place
    const holder = root;
    const fresh = mountLoginOnly(holder);
    void fresh;
  }

  function mountLoginOnly(holder) {
    // Simple re-entry: re-render login without a full page reload.
    holder.innerHTML = '';
    const tmp = document.createElement('div');
    tmp.className = 'admin-login-root';
    holder.appendChild(tmp);
    const oldRoot = rootRef;
    void oldRoot;
    renderLoginInto(tmp);
    return tmp;
  }
  const rootRef = root;

  function renderLoginInto(holder) {
    // Reuse renderLogin by temporarily pointing root-like operations at holder.
    const prev = root;
    // renderLogin writes to closure `root`; duplicate lightweight login instead.
    void prev; void holder;
    location.reload();
  }

  // ---------- LIVE CONSOLE ----------
  async function renderConsole(body) {
    await loadQuizzes();
    if (disposed) return;
    const draw = () => { if (!disposed && cur.view === 'console') drawConsole(root.querySelector('#adBody')); };
    draw();
    renderConsole._draw = draw;
  }

  function drawConsole(body) {
    if (!body) return;
    const s = live?.activeSession || null;
    const liveNow = s && s.status !== 'ended';
    if (!liveNow) {
      const defaultQuiz = s?.quizId || quizzes[0]?.id || '';
      body.innerHTML = `
        <div class="grid grid-2">
          <section class="card">
            <div class="card-head"><div><h2 class="h3">Start a live quiz</h2><p class="hint">Pick a quiz, open the lobby and let participants join.</p></div></div>
            ${quizzes.length ? `
              <label class="label" for="stQuiz">Quiz</label>
              <select class="input" id="stQuiz">${quizzes.map((q) => `<option value="${esc(q.id)}" ${q.id === defaultQuiz ? 'selected' : ''}>${esc(q.title)} · ${q.questions.length} question${q.questions.length === 1 ? '' : 's'}${q.status === 'published' ? '' : ' (draft)'}</option>`).join('')}</select>
              <label class="label" for="stVideo" style="margin-top:10px">Lobby / countdown video URL (optional)</label>
              <input class="input" id="stVideo" placeholder="https://… or /uploads/…">
              <div class="row" style="margin-top:14px; gap:8px; flex-wrap:wrap">
                <button class="btn btn-primary" id="stStart" type="button">${icons.bolt}Open lobby</button>
                <a class="btn btn-secondary" href="#/admin/quizzes">Manage quizzes</a>
                <a class="btn btn-ghost" href="#/admin/quizzes/new">${icons.plus}New quiz</a>
              </div>
              ${s ? `<p class="hint" style="margin-top:10px">Last session: <strong>${esc(s.title)}</strong> — ${STATUS_PILL[s.status]?.[1] || s.status}${s.questionResult ? '' : ''}</p>` : '<p class="hint" style="margin-top:10px">No quiz has been hosted yet.</p>'}
            ` : emptyBox('list', 'No quizzes yet', 'Create a quiz and add questions first. <a href="#/admin/quizzes/new">Create a quiz</a>')}
          </section>
          <section class="card">
            <div class="card-head"><div><h2 class="h3">Hosting tips</h2></div></div>
            <ul class="tip-list">
              <li><strong>Lobby</strong> — participants who are signed in see a Join button. Share the portal link while the lobby is open.</li>
              <li><strong>Countdown</strong> — a short 3-2-1 before question 1. Lobby video keeps playing if set.</li>
              <li><strong>Question</strong> — the timer runs automatically and closes when it reaches 0. Correct answers appear only after you reveal.</li>
              <li><strong>Leaderboard</strong> — shown after every reveal. The next question starts only when you click it.</li>
              <li><strong>End quiz</strong> — freezes final standings, saves every attempt to participants' history.</li>
            </ul>
          </section>
        </div>`;
      const sel = body.querySelector('#stQuiz');
      const vid = body.querySelector('#stVideo');
      const btn = body.querySelector('#stStart');
      if (btn) btn.addEventListener('click', async () => {
        const quizId = sel.value;
        if (!quizId) return;
        try {
          const d = await withBusy(btn, () => api.adminCreateSession({ quizId, videoUrl: vid.value.trim() }));
          adminSession = d.session || null;
          cur.sessionId = adminSession?.id || null;
          toast('Lobby is open — waiting for participants', 'success');
          try { applyLive(await api.adminStreamState()); } catch { /* ignore */ }
          await refreshDash();
        } catch (e) { toast(e.message || 'Could not open lobby', 'danger'); }
      });
      return;
    }
    void drawConsole; // keep reference stable

    const status = s.status;
    const pill = STATUS_PILL[status] || ['pill-live', status];
    const q = s.currentQuestion;
    const pct = status === 'question' && s.phaseStartsAt && s.phaseEndsAt
      ? Math.max(0, Math.min(100, ((s.phaseEndsAt - (Date.now() + clockOffset)) / (s.phaseEndsAt - s.phaseStartsAt)) * 100))
      : 0;
    const answeredPct = s.participantCount ? Math.round((s.answeredCount / s.participantCount) * 100) : 0;

    let stageHtml = '';
    if (status === 'lobby') {
      const video = s.videoUrl ? `<video class="lobby-video" src="${esc(s.videoUrl)}" muted loop autoplay playsinline></video>` : '';
      stageHtml = `
        <div class="stage stage-lobby">
          ${video}
          <div class="stage-overlay">
            <span class="pill pill-live">Lobby open</span>
            <h2 class="stage-title">${esc(s.title)}</h2>
            <div class="stat-row">
              <div class="stat"><strong>${fmtNum(s.participantCount)}</strong><span>Joined</span></div>
              <div class="stat"><strong>${fmtNum(s.onlineCount)}</strong><span>Online now</span></div>
              <div class="stat"><strong>${fmtNum(s.totalQuestions)}</strong><span>Questions</span></div>
            </div>
            <p class="stage-note">Participants join from the user portal. Start the countdown when you're ready.</p>
            <div class="stage-actions">
              <button class="btn btn-primary" id="acStart" type="button">${icons.bolt}Start countdown</button>
              <button class="btn btn-danger-soft" id="acEnd" type="button">${icons.stop}End quiz</button>
            </div>
          </div>
        </div>`;
    } else if (status === 'countdown') {
      stageHtml = `
        <div class="stage stage-countdown">
          ${s.videoUrl ? `<video class="lobby-video" src="${esc(s.videoUrl)}" muted loop autoplay playsinline></video>` : ''}
          <div class="stage-overlay">
            <span class="pill pill-warn">Countdown</span>
            <h2 class="stage-title">Get ready…</h2>
            <p class="stage-note">Question 1 starts in <strong data-countdown="${s.phaseEndsAt}">${fmtCountdown(totalSeconds(s.phaseEndsAt, Date.now() + clockOffset))}</strong></p>
            <div class="stage-actions">
              <button class="btn btn-danger-soft" id="acEnd" type="button">${icons.stop}End quiz</button>
            </div>
          </div>
        </div>`;
    } else if (status === 'question' && q) {
      const media = q.mediaUrl
        ? (q.type === 'video' || q.mediaType === 'video'
            ? `<video class="q-media" src="${esc(q.mediaUrl)}" controls playsinline preload="metadata"></video>`
            : `<img class="q-media" src="${esc(q.mediaUrl)}" alt="">`)
        : '';
      const opts = (q.options || []).map((o) => {
        const good = (q.correctOptionIds || []).includes(o.id);
        return `<div class="opt ${good ? 'opt-correct' : ''}"><div class="opt-mark">${good ? icons.check : ''}</div><div class="opt-label">${esc(o.text)}</div></div>`;
      }).join('');
      const correct = q.correctText
        ? `<div class="answer-reveal"><span class="pill pill-success">Accepted</span><span>${esc(q.correctText)}</span></div>` : '';
      stageHtml = `
        <div class="stage stage-question">
          <div class="stage-overlay stage-overlay-top">
            <div class="q-top">
              <span class="pill pill-live">Q${q.index + 1} / ${q.total} · ${esc(typeLabel(q.type))}</span>
              <span class="timer-pill ${pct > 20 ? '' : 'timer-low'}"><strong data-countdown="${s.phaseEndsAt}">${mmss(totalSeconds(s.phaseEndsAt, Date.now() + clockOffset))}</strong></span>
            </div>
            ${stopTimerBar(s.phaseStartsAt || s.phaseEndsAt - 1000, s.phaseEndsAt)}
            <h2 class="stage-title">${esc(q.text)}</h2>
            ${media}
            ${opts ? `<div class="opts-list">${opts}</div>` : ''}
            ${correct}
            <div class="stage-actions">
              <button class="btn btn-primary" id="acNext" type="button">${icons.trophy}Show leaderboard</button>
              <button class="btn btn-danger-soft" id="acEnd" type="button">${icons.stop}End quiz</button>
            </div>
          </div>
        </div>`;
    } else if (status === 'leaderboard' && q) {
      const board = s.leaderboard || [];
      stageHtml = `
        <div class="stage stage-board">
          <div class="stage-overlay stage-overlay-top">
            <div class="q-top">
              <span class="pill pill-violet">Leaderboard after Q${q.index + 1}</span>
              <span class="timer-pill">${esc(typeLabel(q.type))}</span>
            </div>
            <h2 class="stage-title">${esc(q.text)}</h2>
            ${q.correctText ? `<div class="answer-reveal"><span class="pill pill-success">Answer</span><span>${esc(q.correctText)}</span></div>` : ''}
            ${correctOptionsHtml(q)}
            <div class="adb-board" data-admin-board>
              ${boardRowsHtml(board, 10)}
            </div>
            <div class="stage-actions">
              ${s.hasNextQuestion
                ? `<button class="btn btn-primary" id="acNextQuestion" type="button">${icons.bolt}Next question</button>`
                : `<button class="btn btn-primary" id="acFinish" type="button">${icons.trophy}Show final results</button>`}
              <button class="btn btn-danger-soft" id="acEnd" type="button">${icons.stop}End quiz</button>
            </div>
          </div>
        </div>`;
    } else {
      const podium = (s.finalLeaderboard || s.leaderboard || []).slice(0, 5);
      stageHtml = `
        <div class="stage stage-ended">
          <div class="stage-overlay stage-overlay-top">
            <span class="pill pill-success">Quiz ended</span>
            <h2 class="stage-title">${esc(s.title)}</h2>
            <p class="stage-note">${fmtNum(s.participantCount)} participants · ${fmtNum(s.totalQuestions)} questions${s.endedAt ? ' · ended ' + fmtDateTime(s.endedAt) : ''}</p>
            <div class="adb-board">
              ${podium.length ? boardRowsHtml(podium, 5) : '<p class="hint">No participants joined this session.</p>'}
            </div>
            <div class="stage-actions">
              <a class="btn btn-primary" href="#/admin/sessions">View session history</a>
              <a class="btn btn-secondary" href="#/admin/console">Start a new quiz</a>
            </div>
          </div>
        </div>`;
    }

    const ps = s.participants || [];
    const myList = s.participants ? s.participants.map((p) => {
      const notAnswered = status === 'question' && !p.answeredCurrent;
      return `<div class="adb-row">
        <div class="avatar avatar-sm">${esc(initials(p.name, p.surname))}</div>
        <div class="adb-name"><strong>${esc(fullName(p))}</strong><span class="hint">${esc(p.tehsil || '—')}${p.online ? ' · online' : ' · offline'}</span></div>
        <div class="adb-score">${fmtNum(p.score || 0)} pts</div>
        <div class="pill ${p.answeredCurrent ? 'pill-success' : (notAnswered ? 'pill-warn' : 'pill-idle')}">${p.answeredCurrent ? 'Answered' : (notAnswered ? 'Waiting' : '—')}</div>
      </div>`;
    }).join('') : '';
    const answeredPill = status === 'question'
      ? `<span class="pill pill-live">${fmtNum(s.answeredCount)} / ${fmtNum(s.participantCount)} answered</span>` : '';
    const bodyHtml = `
      ${stageHtml}
      <div class="grid grid-2" style="margin-top:14px">
        <section class="card">
          <div class="card-head">
            <div><h2 class="h3">Participants <span class="pill pill-idle">${fmtNum(s.participantCount)}</span></h2></div>
            ${answeredPill}
          </div>
          ${ps.length ? `<div class="adb-list">${myList}</div>` : '<p class="hint">No one has joined yet. Share the user portal link as soon as the lobby is open.</p>'}
        </section>
        <section class="card">
          <div class="card-head"><div><h2 class="h3">Question flow</h2><p class="hint">${esc(s.title)}</p></div><span class="pill ${pill[0]}">${esc(pill[1])}</span></div>
          <ol class="flow-list">
            ${(s.questions || []).map((x, i) => {
              const cls = i === s.currentQuestionIndex && !['ended', 'lobby'].includes(status) ? 'flow-item current' : (i < s.currentQuestionIndex ? 'flow-item done' : 'flow-item');
              return `<li class="${cls}"><span class="flow-num">${i + 1}</span><span class="flow-text">${esc(x.text)}</span><span class="pill pill-idle">${esc(typeLabel(x.type))} · ${x.timerSeconds || s.defaultTimerSeconds}s</span></li>`;
            }).join('')}
          </ol>
          <div class="hint" style="margin-top:8px">${answeredPill ? answeredPct + '% of participants have answered' : 'Reveal a question to push the live leaderboard to every screen.'}</div>
        </section>
      </div>`;

    body.innerHTML = bodyHtml;

    const bind = (id, fn) => { const el = body.querySelector(id); if (el) el.addEventListener('click', (e) => fn(e, el)); };
    bind('#acStart', (e, el) => act(async () => {
      const d = await withBusy(el, () => api.adminAction(s.id, 'start'));
      adminSession = d.session || adminSession;
      await refreshDash();
    }, 'Countdown started'));
    bind('#acEnd', async (e, el) => {
      const ok = await confirmDialog({ title: 'End this quiz?', message: 'Final standings will be saved and every participant\'s history updated.', confirmLabel: 'End quiz', danger: true });
      if (!ok) return;
      act(async () => {
        const d = await withBusy(el, () => api.adminAction(s.id, 'end'));
        adminSession = d.session || adminSession;
        await refreshDash();
      }, 'Quiz ended and saved');
    });
    bind('#acNext', (e, el) => act(async () => {
      const d = await withBusy(el, () => api.adminAction(s.id, 'reveal'));
      adminSession = d.session || adminSession;
      await refreshDash();
    }, 'Leaderboard is live'));
    bind('#acNextQuestion', (e, el) => act(async () => {
      const d = await withBusy(el, () => api.adminAction(s.id, 'next'));
      adminSession = d.session || adminSession;
      await refreshDash();
    }, 'Next question is live'));
    bind('#acFinish', (e, el) => act(async () => {
      const d = await withBusy(el, () => api.adminAction(s.id, 'end'));
      adminSession = d.session || adminSession;
      await refreshDash();
    }, 'Final results are live'));

    // keep the sidebar participants poll in sync
    ps.forEach(() => {});
  }

  function correctOptionsHtml(q) {
    const ids = q.correctOptionIds || [];
    if (!ids.length || !q.options?.length) return '';
    return `<div class="answers-strip">${q.options.filter((o) => ids.includes(o.id)).map((o) => `<span class="pill pill-success">${esc(o.text)}</span>`).join('')}</div>`;
  }

  function boardRowsHtml(board, limit = 10) {
    if (!board || !board.length) return '<p class="hint">No scores yet.</p>';
    return board.slice(0, limit).map((r) => `
      <div class="lb-row ${r.rank <= 3 ? 'lb-top' : ''}">
        <span class="lb-rank rank-${r.rank}">${r.rank}</span>
        <div class="lb-who"><strong>${esc(fullName(r))}</strong><span class="hint">${esc(r.tehsil || '—')} · ${fmtNum(r.correctCount || 0)} correct</span></div>
        <span class="lb-score">${fmtNum(r.score || 0)}</span>
      </div>`).join('');
  }

  async function act(fn, okMsg) {
    try { await fn(); toast(okMsg, 'success'); } catch (e) { toast(e.message || 'Action failed', 'danger'); }
  }

  async function refreshDash() {
    try { applyLive(await api.adminStreamState()); } catch { /* ignore */ }
    render();
  }

  // ---------- QUIZZES ----------
  async function renderQuizzes(body) {
    await loadQuizzes();
    if (disposed) return;
    const hasFilters = cur.quizId === 'new' || cur.quizId;
    if (hasFilters) {
      if (cur.quizId === 'new' || !quizDraft || quizDraft.id !== cur.quizId) {
        if (cur.quizId === 'new') {
          quizDraft = { id: null, quiz: { title: 'Untitled quiz', description: '', defaultTimerSeconds: 10, countdownSeconds: 5, status: 'draft', questions: [] } };
        } else {
          body.innerHTML = spinnerBox('Loading quiz…');
          try { quizDraft = await api.adminQuiz(cur.quizId); } catch (e) { toast(e.message, 'danger'); cur.quizId = null; quizDraft = null; return renderQuizzes(body); }
        }
      }
      renderQuizEditor(body);
      return;
    }
    body.innerHTML = `
      <section class="card">
        <div class="card-head">
          <div><h2 class="h3">All quizzes</h2><p class="hint">${quizzes.length} quiz${quizzes.length === 1 ? '' : 'zes'} in the library</p></div>
          <button class="btn btn-primary" id="qNew" type="button">${icons.plus}New quiz</button>
        </div>
        ${quizzes.length ? `<div class="qgrid">${quizzes.map(quizCardHtml).join('')}</div>` : emptyBox('list', 'No quizzes yet', 'Create your first quiz, add questions with their own timers, then open a live lobby.')}
      </section>`;
    body.querySelector('#qNew').addEventListener('click', () => { cur.quizId = 'new'; quizDraft = null; render(); });
    body.querySelectorAll('[data-edit-quiz]').forEach((el) => el.addEventListener('click', () => { cur.quizId = el.getAttribute('data-edit-quiz'); quizDraft = null; render(); }));
    body.querySelectorAll('[data-host-quiz]').forEach((el) => el.addEventListener('click', async () => {
      const quizId = el.getAttribute('data-host-quiz');
      const quiz = quizzes.find((q) => q.id === quizId);
      if (!quiz) return;
      if (!quiz.questions.length) return toast('Add at least one question first.', 'warning');
      const active = live?.activeSession;
      if (active && active.status !== 'ended') return toast('A live session is already running. End it first.', 'warning');
      try {
        await withBusy(el, () => api.adminCreateSession({ quizId }));
        toast('Lobby is open', 'success');
        cur.view = 'console'; location.hash = '#/admin/console';
        await refreshDash();
      } catch (e) { toast(e.message, 'danger'); }
    }));
    body.querySelectorAll('[data-dup-quiz]').forEach((el) => el.addEventListener('click', async () => {
      try { await withBusy(el, () => api.adminDuplicateQuiz(el.getAttribute('data-dup-quiz'))); toast('Quiz duplicated', 'success'); await renderQuizzes(body); } catch (e) { toast(e.message, 'danger'); }
    }));
    body.querySelectorAll('[data-del-quiz]').forEach((el) => el.addEventListener('click', async () => {
      const id = el.getAttribute('data-del-quiz');
      const q = quizzes.find((x) => x.id === id);
      const ok = await confirmDialog({ title: 'Delete this quiz?', message: `“${q?.title || 'Quiz'}” and its questions will be removed. Past session records stay in history.`, confirmLabel: 'Delete quiz', danger: true });
      if (!ok) return;
      try { await withBusy(el, () => api.adminDeleteQuiz(id)); toast('Quiz deleted', 'success'); await renderQuizzes(body); } catch (e) { toast(e.message, 'danger'); }
    }));
  }

  function quizCardHtml(q) {
    const pub = q.status === 'published';
    return `
      <article class="qcard">
        <div class="qcard-top">
          <div class="qcard-ico">${icons.typePreview ? typePreviewIcon('list') : icons.list}</div>
          <span class="pill ${pub ? 'pill-success' : 'pill-idle'}">${pub ? 'Published' : 'Draft'}</span>
        </div>
        <h3 class="qcard-title">${esc(q.title)}</h3>
        <p class="hint">${esc(q.description || 'No description')}</p>
        <div class="qcard-meta">
          <span>${fmtNum(q.questions.length)} question${q.questions.length === 1 ? '' : 's'}</span>
          <span>· ${fmtNum(q.totalPoints || 0)} pts</span>
          <span>· ${q.defaultTimerSeconds}s timer</span>
        </div>
        <div class="qcard-actions">
          <button class="btn btn-primary btn-sm" type="button" data-host-quiz="${esc(q.id)}">Host live</button>
          <button class="btn btn-secondary btn-sm" type="button" data-edit-quiz="${esc(q.id)}">Edit</button>
          <button class="btn btn-ghost btn-sm" type="button" data-dup-quiz="${esc(q.id)}" aria-label="Duplicate">${icons.copy || icons.list}</button>
          <button class="btn btn-ghost btn-sm text-danger" type="button" data-del-quiz="${esc(q.id)}" aria-label="Delete">${icons.trash}</button>
        </div>
      </article>`;
  }

  function renderQuizEditor(body) {
    const d = quizDraft;
    if (!d) { body.innerHTML = emptyBox('warn', 'Quiz not found', 'Go back to the quiz list.'); return; }
    const qz = d.quiz;
    const isNew = !d.id;
    body.innerHTML = `
      <div class="row" style="gap:10px; margin-bottom:12px">
        <a class="btn btn-ghost btn-sm" href="#/admin/quizzes">← All quizzes</a>
      </div>
      <section class="card">
        <div class="card-head"><div><h2 class="h3">${isNew ? 'New quiz' : 'Edit quiz'}</h2><p class="hint">These settings apply to every question unless a question sets its own timer.</p></div></div>
        <label class="label" for="qzTitle">Quiz title</label>
        <input class="input" id="qzTitle" value="${esc(qz.title)}" maxlength="120" placeholder="e.g. Sunday GK Challenge">
        <label class="label" for="qzDesc" style="margin-top:10px">Description (optional)</label>
        <textarea class="input" id="qzDesc" rows="2" maxlength="400" placeholder="Shown on the lobby card">${esc(qz.description || '')}</textarea>
        <div class="grid grid-2" style="gap:10px; margin-top:10px">
          <div>
            <label class="label" for="qzTimer">Default timer per question (seconds)</label>
            <input class="input" id="qzTimer" type="number" min="5" max="300" value="${Number(qz.defaultTimerSeconds) || 10}">
          </div>
          <div>
            <label class="label" for="qzCount">Start countdown (seconds)</label>
            <input class="input" id="qzCount" type="number" min="0" max="30" value="${Number.isFinite(Number(qz.countdownSeconds)) ? Number(qz.countdownSeconds) : 5}">
          </div>
        </div>
        <div class="row" style="gap:8px; margin-top:12px; flex-wrap:wrap">
          <button class="btn btn-secondary" id="qzSave" type="button">${icons.save || icons.check}${isNew ? 'Create quiz' : 'Save details'}</button>
          ${!isNew ? `<button class="btn btn-ghost" id="qzToggle" type="button">${qz.status === 'published' ? 'Unpublish' : 'Publish quiz'}</button>` : ''}
        </div>
        <div id="qzErr" class="form-err" hidden style="margin-top:8px"></div>
      </section>

      ${isNew ? '' : `
      <section class="card" style="margin-top:14px">
        <div class="card-head">
          <div><h2 class="h3">Questions <span class="pill pill-idle">${fmtNum(qz.questions.length)}</span></h2><p class="hint">${fmtNum(qz.questions.reduce((s, q) => s + (Number(q.points) || 0), 0))} total points</p></div>
          <button class="btn btn-primary" id="qaAdd" type="button">${icons.plus}Add question</button>
        </div>
        ${qz.questions.length ? `<div class="qlist">${qz.questions.map(questionRowHtml).join('')}</div>` : emptyBox('list', 'No questions yet', 'Add questions of any type — each keeps its own timer and points.')}
      </section>`}`;

    const titleEl = body.querySelector('#qzTitle');
    const descEl = body.querySelector('#qzDesc');
    const timerEl = body.querySelector('#qzTimer');
    const countEl = body.querySelector('#qzCount');
    const sync = () => { qz.title = titleEl.value.trim() || 'Untitled quiz'; qz.description = descEl.value.trim(); qz.defaultTimerSeconds = Number(timerEl.value) || 10; qz.countdownSeconds = Math.max(0, Number(countEl.value) || 0); };
    [titleEl, descEl, timerEl, countEl].forEach((el) => el.addEventListener('input', sync));

    body.querySelector('#qzSave').addEventListener('click', async (e) => {
      const btn = e.currentTarget; sync();
      const err = body.querySelector('#qzErr'); err.hidden = true;
      if (!qz.title) { setFormError(err, 'Give the quiz a title.'); return; }
      try {
        if (isNew) {
          const created = await withBusy(btn, () => api.adminCreateQuiz({ title: qz.title, description: qz.description, defaultTimerSeconds: qz.defaultTimerSeconds, countdownSeconds: qz.countdownSeconds }));
          quizDraft = created; cur.quizId = created.id; toast('Quiz created — now add questions', 'success'); render();
        } else {
          quizDraft = await withBusy(btn, () => api.adminUpdateQuiz(d.id, { title: qz.title, description: qz.description, defaultTimerSeconds: qz.defaultTimerSeconds, countdownSeconds: qz.countdownSeconds }));
          toast('Quiz saved', 'success');
        }
      } catch (ex) { setFormError(err, ex.message || 'Could not save'); }
    });
    const toggle = body.querySelector('#qzToggle');
    if (toggle) toggle.addEventListener('click', async () => {
      sync();
      try {
        if (qz.status === 'published') { quizDraft = await api.adminUpdateQuiz(d.id, { status: 'draft' }); toast('Moved to draft', 'info'); }
        else {
          if (!qz.questions.length) { toast('Add at least one question before publishing.', 'warning'); return; }
          quizDraft = await api.adminUpdateQuiz(d.id, { status: 'published' }); toast('Quiz published — ready to host', 'success');
        }
        render();
      } catch (ex) { toast(ex.message, 'danger'); }
    });
    const addBtn = body.querySelector('#qaAdd');
    if (addBtn) addBtn.addEventListener('click', () => openQuestionModal(null, renderQuestionList));

    function renderQuestionList() { if (!disposed) renderQuizEditor(root.querySelector('#adBody')); render(); }
    body.querySelectorAll('[data-edit-q]').forEach((el) => el.addEventListener('click', () => {
      const idx = Number(el.getAttribute('data-edit-q'));
      openQuestionModal(idx, () => render());
    }));
    body.querySelectorAll('[data-move-up]').forEach((el) => el.addEventListener('click', async () => {
      const idx = Number(el.getAttribute('data-move-up'));
      if (idx <= 0) return;
      const qs = quizDraft.quiz.questions;
      [qs[idx - 1], qs[idx]] = [qs[idx], qs[idx - 1]];
      quizDraft = await api.adminUpdateQuiz(d.id, { questions: qs.map(stripQuestion) }).catch(() => quizDraft);
      render();
    }));
    body.querySelectorAll('[data-move-down]').forEach((el) => el.addEventListener('click', async () => {
      const idx = Number(el.getAttribute('data-move-down'));
      const qs = quizDraft.quiz.questions;
      if (idx >= qs.length - 1) return;
      [qs[idx], qs[idx + 1]] = [qs[idx + 1], qs[idx]];
      quizDraft = await api.adminUpdateQuiz(d.id, { questions: qs.map(stripQuestion) }).catch(() => quizDraft);
      render();
    }));
    body.querySelectorAll('[data-del-q]').forEach((el) => el.addEventListener('click', async () => {
      const idx = Number(el.getAttribute('data-del-q'));
      const qs = quizDraft.quiz.questions;
      const q = qs[idx];
      const ok = await confirmDialog({ title: 'Delete this question?', message: q?.text ? `“${q.text.slice(0, 80)}” will be removed from the quiz.` : '', confirmLabel: 'Delete', danger: true });
      if (!ok) return;
      qs.splice(idx, 1);
      try { quizDraft = await api.adminUpdateQuiz(d.id, { questions: qs.map(stripQuestion) }); toast('Question removed', 'success'); render(); } catch (e) { toast(e.message, 'danger'); }
    }));
    // facts for openQuestionModal
    quizDraft._isNew = isNew;
    quizDraft._quizId = d.id;
  }

  function stripQuestion(q) {
    return {
      id: q.id, type: q.type, text: q.text, options: q.options || [], correctOptionIds: q.correctOptionIds || [],
      correctText: q.correctText || '', acceptedAnswers: q.acceptedAnswers || [], mediaUrl: q.mediaUrl || '',
      points: q.points, timerSeconds: q.timerSeconds || 0
    };
  }

  function questionRowHtml(q, i, arr) {
    const optsCount = q.options?.length || 0;
    const media = q.mediaUrl ? `<span class="pill pill-idle">${q.type === 'image' ? 'Photo' : 'Media'}</span>` : '';
    return `
      <div class="qrow" data-q="${esc(q.id || '')}">
        <span class="qrow-num">${i + 1}</span>
        <div class="qrow-main">
          <p class="qrow-text">${esc(q.text)}</p>
          <div class="qrow-meta">
            <span class="pill pill-violet">${esc(typeLabel(q.type))}</span>
            <span class="pill pill-idle">${fmtNum(q.points || 0)} pts</span>
            <span class="pill pill-idle">${q.timerSeconds ? q.timerSeconds + 's timer' : 'quiz timer'}</span>
            ${media}
            ${optsCount ? `<span class="hint">${optsCount} options</span>` : ''}
            ${q.correctText ? `<span class="hint">· answer: ${esc(q.correctText)}</span>` : ''}
          </div>
        </div>
        <div class="qrow-actions">
          <button class="btn btn-ghost btn-sm" type="button" data-edit-q="${i}" aria-label="Edit question">${icons.edit || icons.settings || 'Edit'}</button>
          <button class="btn btn-ghost btn-sm" type="button" data-move-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
          <button class="btn btn-ghost btn-sm" type="button" data-move-down="${i}" ${i === arr.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
          <button class="btn btn-ghost btn-sm text-danger" type="button" data-del-q="${i}" aria-label="Delete question">${icons.trash}</button>
        </div>
      </div>`;
  }

  // ---------- QUESTION MODAL ----------
  function openQuestionModal(editIndex, onDone) {
    const qz = quizDraft.quiz;
    const existing = editIndex != null ? qz.questions[editIndex] : null;
    const q = existing ? { ...existing, options: (existing.options || []).map((o) => ({ ...o })), correctOptionIds: [...(existing.correctOptionIds || [])], acceptedAnswers: [...(existing.acceptedAnswers || [])] }
      : { id: null, type: 'single', text: '', options: [{ id: 'a', text: '' }, { id: 'b', text: '' }, { id: 'c', text: '' }, { id: 'd', text: '' }], correctOptionIds: [], correctText: '', acceptedAnswers: [], mediaUrl: '', points: 10, timerSeconds: 0 };
    let saveError = '';
    const letters = ['a', 'b', 'c', 'd', 'e'];
    if (q.type === 'truefalse' && (!q.options || !q.options.length)) q.options = [{ id: 'a', text: 'True' }, { id: 'b', text: 'False' }];

    const modal = openModal(`
      <div class="modal-head"><div><h3 class="h3">${existing ? 'Edit question' : 'Add question'}</h3><p class="hint">Question ${(editIndex != null ? editIndex : qz.questions.length) + 1} of ${qz.questions.length + (existing ? 0 : 1)}</p></div></div>
      <div class="modal-body qm-form">
        <div class="grid grid-2" style="gap:10px">
          <div>
            <label class="label" for="qmType">Question type</label>
            <select class="input" id="qmType">${TYPE_OPTIONS.map(([v, l]) => `<option value="${v}" ${q.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
          </div>
          <div class="grid grid-2" style="gap:10px">
            <div><label class="label" for="qmPoints">Points</label><input class="input" id="qmPoints" type="number" min="1" max="1000" value="${Number(q.points) || 10}"></div>
            <div><label class="label" for="qmTimer">Timer (sec)</label><input class="input" id="qmTimer" type="number" min="0" max="300" value="${Number(q.timerSeconds) || 0}" title="0 = use quiz default"></div>
          </div>
        </div>
        <label class="label" for="qmText" style="margin-top:10px">Question text</label>
        <textarea class="input" id="qmText" rows="2" placeholder="Type the question participants will see">${esc(q.text)}</textarea>
        <div id="qmTypeFields" style="margin-top:10px"></div>
        <div id="qmErr" class="form-err" hidden style="margin-top:8px">${esc(saveError)}</div>
        <div id="qmOk" class="form-ok" hidden></div>
        <label class="label" for="qmUpload" style="margin-top:10px">Upload photo / video (optional)</label>
        <input class="input" id="qmUpload" type="file" accept="image/*,video/*">
        <p class="hint">Use this for photo and video questions, or upload an image after choosing the type. Max 40 MB.</p>
        <div class="row" style="gap:8px; margin-top:14px; justify-content:flex-end">
          <button class="btn btn-ghost" type="button" data-close>Cancel</button>
          <button class="btn btn-primary" id="qmSave" type="button">${existing ? 'Save question' : 'Add question'}</button>
        </div>
      </div>`, { wide: true });

    const $ = (sel) => modal.querySelector(sel);
    const typeSel = $('#qmType');

    function renderTypeFields() {
      const box = $('#qmTypeFields');
      if (q.type === 'single' || q.type === 'multiple') {
        const multi = q.type === 'multiple';
        box.innerHTML = `
          <label class="label">Options <span class="hint">${multi ? 'Tick all correct options' : 'Tick the one correct option'}</span></label>
          <div class="qm-opts" id="qmOpts">
            ${q.options.map((o, i) => `
              <div class="qm-opt" data-i="${i}">
                <span class="qm-opt-key">${letters[i] || String.fromCharCode(97 + i)}</span>
                <input class="input" data-opt-text="${i}" value="${esc(o.text)}" placeholder="Option ${i + 1}" maxlength="200">
                <label class="qm-opt-check"><input type="checkbox" data-opt-correct="${i}" ${q.correctOptionIds.includes(o.id) ? 'checked' : ''}><span>${multi ? 'Correct' : 'Answer'}</span></label>
                <button class="btn btn-ghost btn-sm text-danger" type="button" data-opt-remove="${i}" aria-label="Remove option" ${q.options.length <= 2 ? 'disabled' : ''}>${icons.trash}</button>
              </div>`).join('')}
          </div>
          <button class="btn btn-secondary btn-sm" type="button" id="qmAddOpt" style="margin-top:6px">${icons.plus}Add option</button>`;
        box.querySelectorAll('[data-opt-remove]').forEach((el) => el.addEventListener('click', () => {
          const i = Number(el.getAttribute('data-opt-remove'));
          const o = q.options[i];
          q.options.splice(i, 1);
          if (o) q.correctOptionIds = q.correctOptionIds.filter((id) => id !== o.id);
          q.options = q.options.map((o2, j) => ({ ...o2, id: letters[j] || o2.id }));
          // correct ids are letter-based; re-map by position
          q.correctOptionIds = q.correctOptionIds.map((id) => (letters.includes(id) ? id : id));
          renderTypeFields();
        }));
        $('#qmAddOpt').addEventListener('click', () => {
          if (q.options.length >= 6) return toast('A question can have up to 6 options.', 'info');
          q.options.push({ id: letters[q.options.length], text: '' });
          renderTypeFields();
        });
        box.querySelectorAll('[data-opt-text]').forEach((el) => el.addEventListener('input', () => {
          q.options[Number(el.getAttribute('data-opt-text'))].text = el.value;
        }));
        box.querySelectorAll('[data-opt-correct]').forEach((el) => el.addEventListener('change', () => {
          const i = Number(el.getAttribute('data-opt-correct'));
          const id = q.options[i].id;
          if (!multi) {
            q.correctOptionIds = el.checked ? [id] : [];
            box.querySelectorAll('[data-opt-correct]').forEach((c, j) => { if (j !== i) c.checked = false; });
          } else if (el.checked) q.correctOptionIds = [...new Set([...q.correctOptionIds, id])];
          else q.correctOptionIds = q.correctOptionIds.filter((x) => x !== id);
        }));
      } else if (q.type === 'truefalse') {
        q.options = [{ id: 'a', text: 'True' }, { id: 'b', text: 'False' }];
        box.innerHTML = `
          <label class="label">Correct answer</label>
          <div class="qm-tf">
            ${q.options.map((o, i) => `<label class="qm-opt"><span class="qm-opt-key">${i === 0 ? 'T' : 'F'}</span><span class="opt-label">${o.text}</span><input type="radio" name="qmTF" ${q.correctOptionIds[0] === o.id ? 'checked' : ''} value="${o.id}" data-tf="${i}"></label>`).join('')}
          </div>`;
        box.querySelectorAll('[data-tf]').forEach((el) => el.addEventListener('change', () => { if (el.checked) q.correctOptionIds = [el.value]; }));
      } else if (q.type === 'text') {
        box.innerHTML = `
          <label class="label" for="qmCorrectText">Correct answer</label>
          <input class="input" id="qmCorrectText" value="${esc(q.correctText || '')}" placeholder="Exact answer (case-insensitive)" maxlength="120">
          <label class="label" for="qmAccepted" style="margin-top:8px">Other accepted answers (optional)</label>
          <textarea class="input" id="qmAccepted" rows="2" placeholder="One per line — e.g. spellings, abbreviations">${esc((q.acceptedAnswers || []).join('\n'))}</textarea>
          <p class="hint">Typed answers are compared ignoring case, spaces and punctuation.</p>`;
        box.querySelector('#qmCorrectText').addEventListener('input', (e) => { q.correctText = e.target.value; });
        box.querySelector('#qmAccepted').addEventListener('input', (e) => { q.acceptedAnswers = lines(e.target.value); });
      } else {
        // image / video
        box.innerHTML = `
          <label class="label" for="qmMedia">Media URL</label>
          <input class="input" id="qmMedia" value="${esc(q.mediaUrl || '')}" placeholder="https://… or upload a file below" maxlength="500">
          <p class="hint">${q.type === 'image' ? 'The photo is shown with the question. You can also add options below for a photo choice.' : 'The video plays with the question.'}</p>
          <label class="label">Answer (if typed)</label>
          <input class="input" id="qmCorrectText2" value="${esc(q.correctText || '')}" placeholder="Optional — leave blank to use options below" maxlength="120">
          <div id="qmMediaOpts" style="margin-top:8px"></div>`;
        box.querySelector('#qmMedia').addEventListener('input', (e) => { q.mediaUrl = e.target.value.trim(); });
        box.querySelector('#qmCorrectText2').addEventListener('input', (e) => { q.correctText = e.target.value; });
        const optsWrap = box.querySelector('#qmMediaOpts');
        if (q.options && q.options.length) {
          optsWrap.innerHTML = `<label class="label">Options (optional)</label>${q.options.map((o, i) => `<div class="qm-opt"><span class="qm-opt-key">${letters[i] || i + 1}</span><input class="input" data-mopt-text="${i}" value="${esc(o.text)}" placeholder="Option ${i + 1}"><label class="qm-opt-check"><input type="checkbox" data-mopt-correct="${i}" ${q.correctOptionIds.includes(o.id) ? 'checked' : ''}><span>Correct</span></label></div>`).join('')}`;
          optsWrap.querySelectorAll('[data-mopt-text]').forEach((el) => el.addEventListener('input', () => { q.options[Number(el.getAttribute('data-mopt-text'))].text = el.value; }));
          optsWrap.querySelectorAll('[data-mopt-correct]').forEach((el) => el.addEventListener('change', () => {
            const i = Number(el.getAttribute('data-mopt-correct'));
            const id = q.options[i].id;
            if (q.type === 'image') q.correctOptionIds = el.checked ? [id] : [];
            else q.correctOptionIds = el.checked ? [...new Set([...q.correctOptionIds, id])] : q.correctOptionIds.filter((x) => x !== id);
            if (q.type === 'image') optsWrap.querySelectorAll('[data-mopt-correct]').forEach((c, j) => { if (j !== i) c.checked = false; });
          }));
        }
      }
    }
    renderTypeFields();

    typeSel.addEventListener('change', () => {
      q.type = typeSel.value;
      if (q.type === 'truefalse') { q.options = [{ id: 'a', text: 'True' }, { id: 'b', text: 'False' }]; q.correctOptionIds = q.correctOptionIds.filter((x) => ['a', 'b'].includes(x)).slice(0, 1); if (!q.correctOptionIds.length) q.correctOptionIds = ['a']; }
      if ((q.type === 'single' || q.type === 'multiple') && (!q.options || q.options.length < 2)) q.options = [{ id: 'a', text: 'True' }, { id: 'b', text: 'False' }, { id: 'c', text: '' }, { id: 'd', text: '' }];
      if (q.type === 'multiple' && q.correctOptionIds.length === 1 && q.options.length < 2) q.correctOptionIds = [q.options[0].id];
      renderTypeFields();
    });

    const upload = $('#qmUpload');
    upload.addEventListener('change', async () => {
      const file = upload.files[0];
      if (!file) return;
      if (file.size > 40 * 1024 * 1024) { setFormError($('#qmErr'), 'File is larger than 40 MB.'); upload.value = ''; return; }
      const fd = new FormData(); fd.append('file', file);
      const okEl = $('#qmOk'); okEl.hidden = true;
      try {
        const d = await api.adminUpload(fd);
        q.mediaUrl = d.url;
        if (file.type.startsWith('video/')) { q.type = 'video'; }
        else if (q.type !== 'image' && q.type !== 'video') { q.type = 'image'; }
        typeSel.value = q.type;
        renderTypeFields();
        setFormSuccess(okEl, `Uploaded ${file.name} — media attached to this question.`);
        $('#qmErr').hidden = true;
      } catch (e) { setFormError($('#qmErr'), e.message || 'Upload failed'); }
      toast('Media attached', 'success');
    });

    const close = () => modal.remove();
    modal.querySelector('[data-close]').addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

    $('#qmSave').addEventListener('click', async () => {
      const err = $('#qmErr'); err.hidden = true;
      q.text = $('#qmText').value.trim();
      q.points = Math.max(1, Number($('#qmPoints').value) || 10);
      q.timerSeconds = Math.max(0, Number($('#qmTimer').value) || 0);
      q.points = Math.min(1000, q.points);
      q.timerSeconds = Math.min(300, q.timerSeconds);
      if (q.type === 'image' || q.type === 'video') {
        q.mediaUrl = ($('#qmMedia')?.value || q.mediaUrl || '').trim();
        q.correctText = ($('#qmCorrectText2')?.value || q.correctText || '').trim();
      }
      q.acceptedAnswers = q.type === 'text' ? q.acceptedAnswers : q.acceptedAnswers.filter(Boolean);
      if (!q.text) return setFormError(err, 'Enter the question text.');
      if ((q.type === 'single' || q.type === 'multiple') && q.options.some((o) => !o.text.trim())) return setFormError(err, 'Fill in every option or remove the empty ones.');
      if ((q.type === 'single' || q.type === 'multiple' || q.type === 'truefalse') && !q.correctOptionIds.length) return setFormError(err, 'Mark which option is correct.');
      if ((q.type === 'single' || q.type === 'multiple') && q.options.length < 2) return setFormError(err, 'Add at least two options.');
      if (q.type === 'multiple' && q.correctOptionIds.length && q.options.length === 2 && q.correctOptionIds.length === 1) return setFormError(err, 'Multiple-select needs at least two correct options.');
      if (q.type === 'text' && !q.correctText.trim()) return setFormError(err, 'Enter the correct answer.');
      if ((q.type === 'image' || q.type === 'video') && !q.mediaUrl) return setFormError(err, 'Attach a photo/video or paste its URL.');
      if (!(existing ? q.correctText : q.correctText) && q.type !== 'text' && q.type !== 'image' && q.type !== 'video') {
        const correctOpts = q.options.filter((o) => q.correctOptionIds.includes(o.id));
        q.correctText = correctOpts.map((o) => o.text).join(' / ');
      }
      const list = [...qz.questions];
      if (editIndex != null) list[editIndex] = q; else list.push(q);
      try {
        const payload = { questions: list.map(stripQuestion) };
        if (!quizDraft._quizId) { // should not happen
          setFormError(err, 'Create the quiz first.');
          return;
        }
        const btn = $('#qmSave');
        quizDraft = await withBusy(btn, () => api.adminUpdateQuiz(quizDraft._quizId, payload));
        toast(existing ? 'Question updated' : 'Question added', 'success');
        close();
        onDone?.();
      } catch (e) { setFormError(err, e.message || 'Could not save question'); }
    });
  }
  void typePreviewIcon;

  // ---------- SESSIONS & HISTORY ----------
  async function renderSessions(body) {
    await loadSessions();
    if (disposed) return;
    if (cur.sessionId) {
      body.innerHTML = spinnerBox('Loading session…');
      await loadDetail(cur.sessionId);
      if (disposed) return;
      renderSessionDetail(body);
      return;
    }
    body.innerHTML = `
      <section class="card">
        <div class="card-head"><div><h2 class="h3">Quiz sessions</h2><p class="hint">${sessions.length} session${sessions.length === 1 ? '' : 's'} recorded</p></div><button class="btn btn-secondary btn-sm" id="ssReload" type="button">Refresh</button></div>
        ${sessions.length ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>Quiz</th><th>Status</th><th>Participants</th><th>Winner</th><th>Started</th><th></th></tr></thead>
          <tbody>${sessions.map((x) => `
            <tr>
              <td><strong>${esc(x.title || 'Quiz')}</strong>${x.isCurrent && x.status !== 'ended' ? ' <span class="pill pill-live">Live</span>' : ''}</td>
              <td><span class="pill ${STATUS_PILL[x.status]?.[0] || 'pill-idle'}">${esc(STATUS_PILL[x.status]?.[1] || x.status)}</span></td>
              <td>${fmtNum(x.participantCount || 0)}</td>
              <td>${x.winner ? esc(fullName(x.winner)) + ` <span class="hint">· ${fmtNum(x.topScore || 0)} pts</span>` : '<span class="hint">—</span>'}</td>
              <td class="hint">${fmtDate(x.startedAt || x.createdAt)}</td>
              <td><button class="btn btn-ghost btn-sm" type="button" data-open-session="${esc(x.id)}">Open</button></td>
            </tr>`).join('')}</tbody></table></div>`
          : emptyBox('history', 'No sessions yet', 'Open a lobby from the live console to host your first quiz.')}
      </section>`;
    body.querySelector('#ssReload').addEventListener('click', () => renderSessions(body));
    body.querySelectorAll('[data-open-session]').forEach((el) => el.addEventListener('click', () => { cur.sessionId = el.getAttribute('data-open-session'); render(); }));
  }

  function renderSessionDetail(body) {
    const s = adminSession;
    if (!s) { body.innerHTML = emptyBox('warn', 'Session not found', '<a href="#/admin/sessions">Back to sessions</a>'); return; }
    const answers = s.answers || {};
    body.innerHTML = `
      <div class="row" style="gap:10px; margin-bottom:12px; flex-wrap:wrap">
        <button class="btn btn-ghost btn-sm" id="sdBack" type="button">← All sessions</button>
        ${s.status !== 'ended' ? '<a class="btn btn-primary btn-sm" href="#/admin/console">Open live console</a>' : ''}
      </div>
      <section class="card">
        <div class="card-head">
          <div><h2 class="h3">${esc(s.title)}</h2><p class="hint">${fmtNum(s.participants?.length || 0)} participants · ${fmtNum(s.questions?.length || 0)} questions${s.startedAt ? ' · started ' + fmtDateTime(s.startedAt) : ''}${s.endedAt ? ' · ended ' + fmtDateTime(s.endedAt) : ''}</p></div>
          <span class="pill ${STATUS_PILL[s.status]?.[0] || 'pill-idle'}">${esc(STATUS_PILL[s.status]?.[1] || s.status)}</span>
        </div>
        <h3 class="h4" style="margin:6px 0">Final standings</h3>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Rank</th><th>Participant</th><th>Tehsil</th><th>Score</th><th>Correct</th></tr></thead>
          <tbody>${(s.leaderboard || []).map((r) => `<tr><td><strong>${r.rank}</strong></td><td>${esc(fullName(r))}</td><td>${esc(r.tehsil || '—')}</td><td><strong>${fmtNum(r.score || 0)}</strong></td><td>${fmtNum(r.correctCount || 0)} / ${fmtNum(s.questions?.length || 0)}</td></tr>`).join('') || '<tr><td colspan="5" class="hint">No participants</td></tr>'}</tbody>
        </table></div>
      </section>
      ${(s.questions || []).map((x, qi) => {
        const rows = answers[x.id] || [];
        const correct = (x.correctOptionIds || []).length || x.correctText;
        return `
        <section class="card" style="margin-top:14px">
          <div class="card-head">
            <div><h3 class="h4">Q${qi + 1}. ${esc(x.text)}</h3><p class="hint">${esc(typeLabel(x.type))} · ${fmtNum(x.points || 0)} pts${correct ? ' · ' + (x.correctText ? 'answer: ' + esc(x.correctText) : 'answer marked') : ''}</p></div>
          </div>
          ${rows.length ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>Participant</th><th>Response</th><th>Correct</th><th>Speed</th><th>Points</th></tr></thead>
            <tbody>${rows.map((a) => `<tr>
              <td>${esc(fullName(a.participant || { name: a.name || 'Unknown', surname: a.surname || '' }))}</td>
              <td>${esc(a.textAnswer || (a.selectedOptionTexts || []).join(', ') || (a.unanswered ? 'No answer' : '—'))}</td>
              <td>${a.correct ? '<span class="pill pill-success">Correct</span>' : (a.unanswered ? '<span class="pill pill-idle">Skipped</span>' : '<span class="pill pill-danger">Wrong</span>')}</td>
              <td>${a.unanswered || a.elapsedMs == null ? '—' : fmtResponseMs(a.elapsedMs)}</td>
              <td>${fmtNum(a.points || 0)}</td>
            </tr>`).join('')}</tbody>
          </table></div>` : '<p class="hint">No answers recorded for this question.</p>'}
        </section>`;
      }).join('')}`;
    body.querySelector('#sdBack').addEventListener('click', () => { cur.sessionId = null; adminSession = null; render(); });
  }

  // ---------- LEADERBOARD ----------
  async function renderLeaderboard(body) {
    await loadSessions();
    if (disposed) return;
    const ended = sessions.filter((x) => x.status === 'ended');
    const selId = cur.sessionId || (live?.activeSession?.status === 'ended' ? live.activeSession.id : ended[0]?.id || '');
    let board = null;
    if (selId) {
      body.innerHTML = spinnerBox('Loading leaderboard…');
      try { adminSession = await api.adminSession(selId); board = adminSession.leaderboard || []; } catch (e) { toast(e.message, 'danger'); }
      if (disposed) return;
    }
    const opts = sessions.map((x) => `<option value="${esc(x.id)}" ${x.id === selId ? 'selected' : ''}>${esc(x.title || 'Quiz')} · ${STATUS_PILL[x.status]?.[1] || x.status} · ${fmtDate(x.startedAt || x.createdAt)}</option>`).join('');
    const top3 = (board || []).slice(0, 3);
    body.innerHTML = `
      <section class="card">
        <div class="card-head">
          <div><h2 class="h3">Leaderboard</h2><p class="hint">${board ? fmtNum(board.length) + ' ranked participants' : 'Select a session'}</p></div>
          ${sessions.length ? `<select class="input" id="lbSel" style="max-width:320px">${opts}</select>` : ''}
        </div>
        ${!sessions.length ? emptyBox('trophy', 'No sessions yet', 'Leaderboards appear after you host a quiz.') : !board || !board.length ? emptyBox('trophy', 'No scores in this session', 'This session ended before anyone scored.') : `
          ${top3.length ? `<div class="podium">${top3.map((r, i) => `
            <div class="podium-spot podium-${i + 1}">
              <span class="podium-medal">${['🥇', '🥈', '🥉'][i] || r.rank}</span>
              <div class="podium-name">${esc(fullName(r))}</div>
              <div class="podium-meta hint">${esc(r.tehsil || '—')} · ${fmtNum(r.correctCount || 0)} correct</div>
              <div class="podium-score">${fmtNum(r.score || 0)} <span>pts</span></div>
            </div>`).join('')}</div>` : ''}
          <div class="adb-board" style="margin-top:14px">${board.map((r) => `
            <div class="lb-row ${r.rank <= 3 ? 'lb-top' : ''}">
              <span class="lb-rank rank-${r.rank}">${r.rank}</span>
              <div class="lb-who"><strong>${esc(fullName(r))}</strong><span class="hint">${esc(r.tehsil || '—')} · ${fmtNum(r.answeredCount || 0)} answered</span></div>
              <span class="lb-score">${fmtNum(r.score || 0)}</span>
            </div>`).join('')}</div>`}
      </section>`;
    const sel = body.querySelector('#lbSel');
    if (sel) sel.addEventListener('change', () => { cur.sessionId = sel.value; render(); });
  }

  // ---------- PARTICIPANTS ----------
  async function renderParticipants(body) {
    await loadUsers();
    if (disposed) return;
    const selId = cur.sessionId && users.some((u) => u.id === cur.sessionId) ? cur.sessionId : null;
    if (selId && !attemptsCache?.[selId]) {
      body.innerHTML = spinnerBox('Loading participant…');
      try {
        const d = await api.adminUser(selId);
        attemptsCache = { [selId]: d };
      } catch (e) { toast(e.message, 'danger'); cur.sessionId = null; return render(); }
      if (disposed) return;
    }
    if (selId) {
      const d = attemptsCache[selId];
      const u = d.user;
      const attempts = d.attempts || [];
      body.innerHTML = `
        <div class="row" style="gap:10px; margin-bottom:12px"><button class="btn btn-ghost btn-sm" id="puBack" type="button">← All participants</button></div>
        <section class="card">
          <div class="card-head">
            <div class="row" style="gap:12px">
              <div class="avatar">${esc(initials(u.name, u.surname))}</div>
              <div><h2 class="h3">${esc(fullName(u))}</h2><p class="hint">${esc(u.mobileMasked || u.mobile || '')} · ${esc(u.tehsil || '—')} · joined ${fmtDate(u.createdAt)}</p></div>
            </div>
            <div class="stat-row">
              <div class="stat"><strong>${fmtNum(u.quizzesPlayed || attempts.length)}</strong><span>Quizzes</span></div>
              <div class="stat"><strong>${fmtNum(u.totalScore || 0)}</strong><span>Total score</span></div>
              <div class="stat"><strong>${fmtNum(u.wins || 0)}</strong><span>Wins</span></div>
            </div>
          </div>
        </section>
        <section class="card" style="margin-top:14px">
          <div class="card-head"><div><h3 class="h4">Quiz history</h3></div></div>
          ${attempts.length ? attempts.map((a) => `
            <div class="hist-row">
              <div><strong>${esc(a.title || 'Quiz')}</strong><span class="hint">${fmtDateTime(a.endedAt || a.startedAt || a.createdAt)}</span></div>
              <div class="hist-meta"><span class="pill pill-violet">Rank ${fmtNum(a.rank || '—')}</span><span class="pill pill-success">${fmtNum(a.score || 0)} pts</span><span class="pill pill-idle">${fmtNum(a.correctCount || 0)}/${fmtNum(a.totalQuestions || 0)} correct</span></div>
            </div>`).join('') : '<p class="hint">No quiz attempts yet.</p>'}
        </section>`;
      body.querySelector('#puBack').addEventListener('click', () => { cur.sessionId = null; attemptsCache = null; render(); });
      return;
    }
    body.innerHTML = `
      <section class="card">
        <div class="card-head"><div><h2 class="h3">Participants</h2><p class="hint">${fmtNum(users.length)} registered${users.length ? ' · newest first' : ''}</p></div><button class="btn btn-secondary btn-sm" id="puReload" type="button">Refresh</button></div>
        ${users.length ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>Participant</th><th>Mobile</th><th>Tehsil</th><th>Quizzes</th><th>Best</th><th>Joined</th><th></th></tr></thead>
          <tbody>${users.map((u) => `
            <tr>
              <td><div class="row" style="gap:8px"><div class="avatar avatar-sm">${esc(initials(u.name, u.surname))}</div><strong>${esc(fullName(u))}</strong></div></td>
              <td>${esc(u.mobileMasked || '—')}</td>
              <td>${esc(u.tehsil || '—')}</td>
              <td>${fmtNum(u.quizzesPlayed || 0)}</td>
              <td>${fmtNum(u.bestScore || 0)}</td>
              <td class="hint">${fmtDate(u.createdAt)}</td>
              <td><button class="btn btn-ghost btn-sm" type="button" data-open-user="${esc(u.id)}">History</button></td>
            </tr>`).join('')}</tbody></table></div>`
          : emptyBox('users', 'No participants yet', 'Share the user portal link so people can register.')}
      </section>`;
    body.querySelector('#puReload').addEventListener('click', () => renderParticipants(body));
    body.querySelectorAll('[data-open-user]').forEach((el) => el.addEventListener('click', () => { cur.sessionId = el.getAttribute('data-open-user'); attemptsCache = null; render(); }));
  }

  // ---------- BROADCAST ----------
  async function renderBroadcast(body) {
    await refreshBroadcasts();
    if (disposed) return;
    body.innerHTML = `
      <div class="grid grid-2">
        <section class="card">
          <div class="card-head"><div><h2 class="h3">Send a broadcast</h2><p class="hint">Appears instantly on every signed-in participant's screen.</p></div></div>
          <label class="label" for="bcMsg">Message</label>
          <textarea class="input" id="bcMsg" rows="3" maxlength="300" placeholder="e.g. Next quiz starts in 5 minutes — get ready!"></textarea>
          <label class="label" for="bcType" style="margin-top:10px">Style</label>
          <select class="input" id="bcType"><option value="info">Info</option><option value="warning">Warning</option><option value="success">Success</option></select>
          <button class="btn btn-primary" id="bcSend" type="button" style="margin-top:12px">${icons.megaphone || icons.bolt}Send to everyone</button>
        </section>
        <section class="card">
          <div class="card-head"><div><h2 class="h3">Recent broadcasts</h2><p class="hint">${broadcasts.length} sent</p></div></div>
          ${broadcasts.length ? broadcasts.slice(0, 12).map((b) => `
            <div class="bc-row">
              <div><strong>${esc(b.message)}</strong><span class="hint">${fmtDateTime(b.createdAt)}${b.type && b.type !== 'info' ? ' · ' + esc(b.type) : ''}</span></div>
            </div>`).join('') : '<p class="hint">Nothing sent yet.</p>'}
        </section>
      </div>`;
    body.querySelector('#bcSend').addEventListener('click', async (e) => {
      const msg = body.querySelector('#bcMsg').value.trim();
      if (!msg) return toast('Type a message first.', 'warning');
      try {
        await withBusy(e.currentTarget, () => api.adminBroadcast({ message: msg, type: body.querySelector('#bcType').value }));
        toast('Broadcast sent', 'success');
        renderBroadcast(body);
      } catch (ex) { toast(ex.message, 'danger'); }
    });
  }

  // ---------- ADS ----------
  async function renderAds(body) {
    await loadAds();
    if (disposed) return;
    body.innerHTML = `
      <section class="card">
        <div class="card-head"><div><h2 class="h3">Ad banners</h2><p class="hint">Shown between questions and on the user portal. ${ads.filter((a) => a.active !== false).length} active.</p></div><button class="btn btn-primary" id="adNew" type="button">${icons.plus}Add banner</button></div>
        ${ads.length ? `<div class="ad-grid">${ads.map(adCardHtml).join('')}</div>` : emptyBox('image', 'No ad banners yet', 'Add a banner image and it will rotate on participant screens between questions.')}
      </section>`;
    body.querySelector('#adNew').addEventListener('click', () => openAdModal(null));
    body.querySelectorAll('[data-ad-toggle]').forEach((el) => el.addEventListener('click', async () => {
      const id = el.getAttribute('data-ad-toggle');
      const ad = ads.find((a) => a.id === id);
      try { await withBusy(el, () => api.adminUpdateAd(id, { active: ad.active === false })); toast(ad.active === false ? 'Banner activated' : 'Banner paused', 'success'); await renderAds(body); } catch (e) { toast(e.message, 'danger'); }
    }));
    body.querySelectorAll('[data-ad-edit]').forEach((el) => el.addEventListener('click', () => openAdModal(ads.find((a) => a.id === el.getAttribute('data-ad-edit')))));
    body.querySelectorAll('[data-ad-del]').forEach((el) => el.addEventListener('click', async () => {
      const id = el.getAttribute('data-ad-del');
      const ok = await confirmDialog({ title: 'Delete this banner?', message: 'It will no longer appear on participant screens.', confirmLabel: 'Delete', danger: true });
      if (!ok) return;
      try { await withBusy(el, () => api.adminDeleteAd(id)); toast('Banner deleted', 'success'); await renderAds(body); } catch (e) { toast(e.message, 'danger'); }
    }));
  }

  function adCardHtml(a) {
    const active = a.active !== false;
    return `
      <article class="qcard">
        <div class="ad-thumb">${a.imageUrl ? `<img src="${esc(a.imageUrl)}" alt="${esc(a.title || 'Ad banner')}">` : '<span class="hint">No image</span>'}</div>
        <div class="qcard-top"><h3 class="qcard-title">${esc(a.title || 'Untitled ad')}</h3><span class="pill ${active ? 'pill-success' : 'pill-idle'}">${active ? 'Active' : 'Paused'}</span></div>
        <p class="hint">${a.durationSeconds || 5}s per slide${a.linkUrl ? ' · links to ' + esc(a.linkUrl) : ''}</p>
        <div class="qcard-actions">
          <button class="btn btn-secondary btn-sm" type="button" data-ad-toggle="${esc(a.id)}">${active ? 'Pause' : 'Activate'}</button>
          <button class="btn btn-ghost btn-sm" type="button" data-ad-edit="${esc(a.id)}">Edit</button>
          <button class="btn btn-ghost btn-sm text-danger" type="button" data-ad-del="${esc(a.id)}" aria-label="Delete">${icons.trash}</button>
        </div>
      </article>`;
  }

  function openAdModal(ad) {
    const d = ad ? { ...ad } : { title: '', imageUrl: '', linkUrl: '', durationSeconds: 5, active: true };
    const modal = openModal(`
      <div class="modal-head"><h3 class="h3">${ad ? 'Edit banner' : 'Add banner'}</h3></div>
      <div class="modal-body">
        <label class="label" for="adTitle">Title</label>
        <input class="input" id="adTitle" value="${esc(d.title || '')}" maxlength="120" placeholder="Sponsor name or headline">
        <label class="label" for="adImg" style="margin-top:10px">Image URL</label>
        <input class="input" id="adImg" value="${esc(d.imageUrl || '')}" maxlength="500" placeholder="https://… or upload below">
        <label class="label" for="adFile" style="margin-top:10px">Or upload an image</label>
        <input class="input" id="adFile" type="file" accept="image/*">
        <label class="label" for="adLink" style="margin-top:10px">Click-through link (optional)</label>
        <input class="input" id="adLink" value="${esc(d.linkUrl || '')}" maxlength="500" placeholder="https://…">
        <label class="label" for="adDur" style="margin-top:10px">Show for (seconds)</label>
        <input class="input" id="adDur" type="number" min="2" max="60" value="${Number(d.durationSeconds) || 5}" style="max-width:120px">
        ${ad ? `<label class="qm-opt-check" style="margin-top:10px"><input type="checkbox" id="adActive" ${d.active !== false ? 'checked' : ''}><span>Active</span></label>` : ''}
        <div id="adErr" class="form-err" hidden style="margin-top:8px"></div>
        <div id="adOk" class="form-ok" hidden style="margin-top:8px"></div>
        <div class="row" style="gap:8px; justify-content:flex-end; margin-top:14px">
          <button class="btn btn-ghost" type="button" data-close>Cancel</button>
          <button class="btn btn-primary" id="adSave" type="button">${ad ? 'Save' : 'Add banner'}</button>
        </div>
      </div>`);
    const $ = (s) => modal.querySelector(s);
    modal.querySelector('[data-close]').addEventListener('click', () => modal.remove());
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
    $('#adFile').addEventListener('change', async () => {
      const file = $('#adFile').files[0]; if (!file) return;
      const fd = new FormData(); fd.append('file', file);
      try { const r = await api.adminUpload(fd); $('#adImg').value = r.url; setFormSuccess($('#adOk'), 'Image uploaded.'); } catch (e) { setFormError($('#adErr'), e.message || 'Upload failed'); }
    });
    $('#adSave').addEventListener('click', async (e) => {
      const payload = {
        title: $('#adTitle').value.trim(), imageUrl: $('#adImg').value.trim(),
        linkUrl: $('#adLink').value.trim(), durationSeconds: Math.min(60, Math.max(2, Number($('#adDur').value) || 5)),
        active: ad ? $('#adActive').checked : true
      };
      if (!payload.title) return setFormError($('#adErr'), 'Give the banner a title.');
      if (!payload.imageUrl) return setFormError($('#adErr'), 'Add an image URL or upload a file.');
      try {
        if (ad) await withBusy(e.currentTarget, () => api.adminUpdateAd(ad.id, payload));
        else await withBusy(e.currentTarget, () => api.adminCreateAd(payload));
        toast(ad ? 'Banner saved' : 'Banner added', 'success');
        modal.remove();
        if (cur.view === 'ads') render();
      } catch (ex) { setFormError($('#adErr'), ex.message || 'Could not save banner'); }
    });
  }

  // ---------- SETTINGS ----------
  function renderSettings(body) {
    body.innerHTML = `
      <div class="grid grid-2">
        <section class="card">
          <div class="card-head"><div><h2 class="h3">Admin account</h2><p class="hint">Change the password used to open this admin panel.</p></div></div>
          <label class="label" for="pwCur">Current password</label>
          <input class="input" id="pwCur" type="password" autocomplete="current-password">
          <label class="label" for="pwNew" style="margin-top:10px">New password</label>
          <input class="input" id="pwNew" type="password" autocomplete="new-password">
          <label class="label" for="pwAgain" style="margin-top:10px">Repeat new password</label>
          <input class="input" id="pwAgain" type="password" autocomplete="new-password">
          <div id="pwErr" class="form-err" hidden style="margin-top:8px"></div>
          <div id="pwOk" class="form-ok" hidden style="margin-top:8px"></div>
          <button class="btn btn-primary" id="pwSave" type="button" style="margin-top:12px">${icons.save || icons.check}Update password</button>
        </section>
        <section class="card">
          <div class="card-head"><div><h2 class="h3">Live leaderboard</h2><p class="hint">How many top positions the final podium shows.</p></div></div>
          <label class="label" for="setWinners">Winners shown on final podium</label>
          <input class="input" id="setWinners" type="number" min="1" max="10" value="${Number(live?.winnersCount) || 5}" style="max-width:120px">
          <div id="setErr" class="form-err" hidden style="margin-top:8px"></div>
          <button class="btn btn-primary" id="setSave" type="button" style="margin-top:12px">Save settings</button>
          <hr class="sep">
          <h3 class="h4">Environment</h3>
          <p class="hint">OTP delivery is configured on the server. Demo OTP mode is for testing only; connect an SMS provider in Settings → Environment variables for real numbers.</p>
        </section>
      </div>`;
    body.querySelector('#pwSave').addEventListener('click', async (e) => {
      const err = body.querySelector('#pwErr'); const ok = body.querySelector('#pwOk');
      err.hidden = true; ok.hidden = true;
      const curPw = body.querySelector('#pwCur').value;
      const a = body.querySelector('#pwNew').value; const b = body.querySelector('#pwAgain').value;
      if (!curPw || !a) return setFormError(err, 'Fill in your current and new password.');
      if (a.length < 6) return setFormError(err, 'New password must be at least 6 characters.');
      if (a !== b) return setFormError(err, 'New passwords do not match.');
      try {
        await withBusy(e.currentTarget, () => api.adminChangePassword({ currentPassword: curPw, newPassword: a }));
        setFormSuccess(ok, 'Password updated. Use it next time you sign in.');
        body.querySelector('#pwCur').value = ''; body.querySelector('#pwNew').value = ''; body.querySelector('#pwAgain').value = '';
      } catch (ex) { setFormError(err, ex.message || 'Could not update password'); }
    });
    body.querySelector('#setSave').addEventListener('click', async (e) => {
      const err = body.querySelector('#setErr'); err.hidden = true;
      const w = Number(body.querySelector('#setWinners').value);
      if (!Number.isInteger(w) || w < 1 || w > 10) return setFormError(err, 'Choose between 1 and 10 winners.');
      try {
        await withBusy(e.currentTarget, () => api.adminUpdateConfig({ winnersCount: w }));
        toast('Settings saved', 'success');
        await refreshDash();
      } catch (ex) { setFormError(err, ex.message || 'Could not save settings'); }
    });
  }

  boot();
  return () => { if (!disposed) { if (clockTimer) clearInterval(clockTimer); if (stream) stream.close(); if (fallbackTimer) clearInterval(fallbackTimer); cleanups.forEach((f) => f()); disposed = true; } };
}
