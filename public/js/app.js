// NJMS Quiz Up — participant app (landing, auth, live play, leaderboard, history, profile).
import {
  api, getUserToken, setUserToken, getCachedUser, setCachedUser, clearUserToken, openStream, getServerClockOffset
} from './api.js';
import {
  esc, icons, initials, fullName, fmtNum, fmtDate, fmtDateTime, fmtResponseMs,
  toast, confirmDialog, spinnerBox, emptyBox, typeLabel, brandLogo
} from './ui.js';

const OTP_KEY = 'njms.otp.pending';
const FEATURES = [
  { ico: 'bolt', tone: 'lime', title: 'Live, timed questions', text: 'Every question has its own countdown. Faster correct answers earn more points.' },
  { ico: 'trophy', tone: 'amber', title: 'Instant leaderboard', text: 'After each question the live leaderboard updates for everyone on the portal.' },
  { ico: 'list', tone: 'violet', title: 'Six question formats', text: 'Single choice, multiple select, true / false, photo, video and typed answers.' },
  { ico: 'history', tone: 'teal', title: 'History & profile', text: 'Review every quiz you played, your rank, score and each answer.' }
];

function readPendingOtp() {
  try {
    const raw = sessionStorage.getItem(OTP_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function savePendingOtp(v) {
  try { sessionStorage.setItem(OTP_KEY, JSON.stringify(v)); } catch { /* ignore */ }
}
function clearPendingOtp() {
  try { sessionStorage.removeItem(OTP_KEY); } catch { /* ignore */ }
}
function digitsOnly(v) { return String(v || '').replace(/\D+/g, ''); }
function prettyMobile(m) {
  const d = digitsOnly(m);
  return d.length === 10 ? `+91 ${d.slice(0, 5)} ${d.slice(5)}` : (d ? `+91 ${d}` : '');
}
function prettyTehsil(m) { return m ? `Nagpur (${m})` : '—'; }
function mmss(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function fmtSchedule(ts) {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString('en-IN', {
      weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  } catch { return '—'; }
}
function untilText(ts, nowMs) {
  const diff = Math.max(0, ts - nowMs);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Starting any moment';
  if (mins < 60) return `Starts in ${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hrs < 24) return `Starts in ${hrs}h${rem ? ` ${rem}m` : ''}`;
  const days = Math.floor(hrs / 24);
  return `Starts in ${days} day${days === 1 ? '' : 's'}`;
}
function phaseLabel(phase) {
  return ({
    idle: 'No quiz scheduled', join: 'Join now', lobby: 'Waiting to start', countdown: 'Starting soon',
    prequestion: 'Get ready', question: 'Question live', leaderboard: 'Leaderboard live', ended: 'Quiz finished'
  })[phase] || 'Live';
}
function phasePill(phase) {
  if (phase === 'question' || phase === 'countdown' || phase === 'prequestion' || phase === 'leaderboard' || phase === 'lobby') {
    return `<span class="pill pill-live"><span class="online-dot"></span>${esc(phaseLabel(phase))}</span>`;
  }
  if (phase === 'join') return `<span class="pill pill-success">${esc(phaseLabel(phase))}</span>`;
  if (phase === 'ended') return `<span class="pill pill-violet">${esc(phaseLabel(phase))}</span>`;
  return `<span class="pill pill-idle">${esc(phaseLabel(phase))}</span>`;
}

export function createUserApp(root) {
  const state = {
    meta: null,
    token: getUserToken(),
    user: getCachedUser(),
    me: null,
    live: null,
    publicLive: null,
    otp: readPendingOtp(),
    stream: null,
    streamStatus: 'idle',
    offset: 0,
    selected: new Set(),
    selectedFor: '',
    textDraft: '',
    playKey: '',
    landingKey: '',
    lbKey: '',
    historyKey: '',
    routeData: { key: '', data: null },
    lastPath: '',
    shellDirty: true,
    renderSeq: 0,
    booting: false,
    bootPromise: null,
    tickTimer: null,
    publicTimer: null,
    adSession: '',
    adCycleStart: 0,
    destroyed: false,
    els: { view: null }
  };

  /* ---------------------------------- routing ---------------------------------- */
  function currentPath() {
    const raw = (location.hash || '').replace(/^#/, '');
    const path = raw.split('?')[0] || '/';
    return path.startsWith('/') ? path : `/${path}`;
  }
  function go(path) { location.hash = `#${path}`; }
  function now() { return Date.now() + getServerClockOffset(); }
  function needsAuth(path) {
    return path === '/play' || path === '/history' || path.startsWith('/history/') || path === '/profile';
  }

  /* ---------------------------------- shell ---------------------------------- */
  function currentLogoUrl() {
    return state.meta?.logoUrl || state.live?.logoUrl || state.publicLive?.logoUrl || '';
  }
  function applyBrandLogo() {
    const url = currentLogoUrl();
    if (state.lastBrandLogo === url) return;
    state.lastBrandLogo = url;
    const el = root.querySelector('.brand-logo');
    if (el) el.innerHTML = brandLogo(url);
  }
  function topbarHtml() {
    const path = currentPath();
    const active = (href, exact) => (exact ? path === href : (path === href || (href !== '/' && path.startsWith(href)))) ? ' active' : '';
    const aria = (href, exact) => (active(href, exact) ? ' aria-current="page"' : '');
    const liveOn = Boolean(state.live && state.live.session && state.live.phase !== 'ended' && state.live.phase !== 'idle');
    const authed = Boolean(state.token);
    const right = authed
      ? `<a class="user-chip" href="#/profile" title="Your profile">
           <span class="avatar sm">${initials(state.user?.name, state.user?.surname)}</span>
           <span class="user-chip-name">${esc(fullName(state.user) || 'My profile')}</span>
         </a>
         <button class="btn btn-ghost btn-sm" type="button" data-logout>${icons.logout}<span>Sign out</span></button>`
      : `<a class="btn btn-ghost btn-sm" href="#/login">Log in</a><a class="btn btn-primary btn-sm" href="#/register">Register</a>`;
    return `<header class="topbar"><div class="topbar-inner">
      <a class="brand" href="#/"><span class="brand-mark brand-logo">${brandLogo(currentLogoUrl())}</span><span class="brand-name">NJMS <em>Quiz Up</em></span></a>
      <nav class="nav">
        <a class="nav-link${active('/', true)}"${aria('/', true)} href="#/"><span class="online-dot${liveOn ? '' : ' hidden'}" data-nav-live-dot></span>Live Quiz</a>
        <a class="nav-link${active('/leaderboard')}"${aria('/leaderboard')} href="#/leaderboard">Leaderboard</a>
        ${authed
          ? `<a class="nav-link${active('/history')}"${aria('/history')} href="#/history">History</a>
        <a class="nav-link${active('/profile')}"${aria('/profile')} href="#/profile">Profile</a>`
          : ''}
      </nav>
      <div class="topbar-right">${right}</div>
    </div></header>`;
  }
  function footerHtml() {
    return `<footer class="site-foot"><div class="narrow between">
      <span>© ${new Date().getFullYear()} Nagpur Jila Maheshwari Sabha — NJMS Quiz Up</span>
      <span class="faint">Live quiz portal · <a href="#/admin" title="Host admin panel">Host panel</a></span>
    </div></footer>`;
  }
  function ensureShell() {
    if (state.destroyed) return;
    root.innerHTML = `${topbarHtml()}<main class="page"><div id="view"></div></main>${footerHtml()}`;
    state.lastBrandLogo = currentLogoUrl();
    state.els.view = document.getElementById('view');
    const logoutBtn = root.querySelector('[data-logout]');
    if (logoutBtn) logoutBtn.addEventListener('click', () => doLogout(false));
  }
  function setView(html) {
    if (state.destroyed) return;
    if (state.qKeys) { document.removeEventListener('keydown', state.qKeys); state.qKeys = null; }
    if (state.els.view) state.els.view.innerHTML = html;
  }
  function view() { return state.els.view; }
  function pageHead(title, sub, rightHtml = '') {
    return `<div class="page-head between"><div><h1 class="page-title">${esc(title)}</h1>${sub ? `<p class="page-sub">${esc(sub)}</p>` : ''}</div>${rightHtml}</div>`;
  }

  /* ---------------------------------- session ---------------------------------- */
  function localLogout() {
    clearUserToken();
    if (state.stream) { try { state.stream.close(); } catch { /* ignore */ } }
    state.stream = null;
    state.token = '';
    state.user = null;
    state.me = null;
    state.live = null;
    state.notifications = [];
    paintNotifications();
    removeAdRails();
    state.playKey = '';
    state.shellDirty = true;
    clearPendingOtp();
    state.otp = null;
    startPublicPoll();
  }
  function doLogout(expired) {
    stopBackgroundMusic();
    localLogout();
    toast(expired ? 'Your session expired. Please log in again.' : 'You have been signed out.', expired ? 'warning' : 'info');
    go('/');
  }
  function connectStream() {
    if (state.stream) { try { state.stream.close(); } catch { /* ignore */ } state.stream = null; }
    if (!state.token) return;
    state.stream = openStream('/api/live/stream', {
      events: {
        state: (data) => applyLive(data),
        broadcast: (data) => {
          if (data && data.message) toast(`📣 ${data.message}`, 'info', 9000);
        },
        notifications: (data) => applyNotifications(data)
      },
      onStatus: (s) => {
        state.streamStatus = s;
        if (s === 'open') {
          const dot = root.querySelector('[data-nav-live-dot]');
          if (dot) dot.classList.remove('hidden');
        }
      }
    });
  }
  async function refreshLive() {
    if (!state.token) return null;
    try {
      const data = await api.get('/api/live/state');
      state.live = data;
      applyBrandLogo();
      state.offset = getServerClockOffset();
      if (Array.isArray(data.notifications)) applyNotifications({ notifications: data.notifications, serverTime: data.serverTime });
      return data;
    } catch (e) {
      if (e.status !== 401) toast(e.message || 'Could not load live quiz.', 'danger');
      return null;
    }
  }
  let musicEl = null;
  let musicUrl = '';
  let musicOn = false;
  function stopBackgroundMusic() {
    musicOn = false;
    if (musicEl) { try { musicEl.pause(); } catch { /* ignore */ } }
  }
  function syncBackgroundMusic() {
    const live = state.live;
    const s = live && live.session;
    const m = s && s.backgroundMusic;
    const active = Boolean(state.token && m && m.url && m.playing && live.phase !== 'idle' && live.phase !== 'ended');
    if (!active) { stopBackgroundMusic(); return; }
    musicOn = true;
    if (!musicEl) {
      musicEl = document.createElement('audio');
      musicEl.id = 'njmsBackgroundMusic';
      musicEl.preload = 'auto';
      musicEl.style.display = 'none';
      document.body.appendChild(musicEl);
    }
    musicEl.volume = Math.max(0, Math.min(1, Number(m.volume ?? 0.35)));
    musicEl.loop = m.loop !== false;
    if (musicUrl !== m.url) {
      musicUrl = m.url;
      musicEl.src = m.url;
    }
    if (musicEl.paused) {
      const p = musicEl.play();
      if (p && typeof p.catch === 'function') p.catch(() => { /* resumed on next tap */ });
    }
  }
  function unlockBackgroundMusic() {
    if (!musicOn || !musicEl || !musicEl.paused) return;
    const p = musicEl.play();
    if (p && typeof p.catch === 'function') p.catch(() => { /* ignore */ });
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', unlockBackgroundMusic, { passive: true });
    document.addEventListener('keydown', unlockBackgroundMusic);
  }

  function applyLive(next) {
    if (!next || state.destroyed) return;
    state.live = next;
    syncBackgroundMusic();
    applyBrandLogo();
    syncLiveAd(next);
    state.offset = getServerClockOffset();
    if (Array.isArray(next.notifications)) applyNotifications({ notifications: next.notifications, serverTime: next.serverTime });
    const liveOn = Boolean(next.session && next.phase !== 'ended' && next.phase !== 'idle');
    const dot = root.querySelector('[data-nav-live-dot]');
    if (dot) dot.classList.toggle('hidden', !liveOn);
    if (state.booting) return;
    const path = currentPath();
    if (path === '/') renderLanding();
    else if (path === '/play') renderPlay();
    else if (path === '/leaderboard') renderLeaderboard();
  }
  function startPublicPoll() {
    if (state.publicTimer) return;
    const fetchPub = async () => {
      if (state.destroyed || state.token) return;
      try {
        const pl = await api.get('/api/live/public', { token: null });
        state.publicLive = pl;
        applyBrandLogo();
        const path = currentPath();
        if (path === '/') renderLanding();
        else if (path === '/leaderboard') renderLeaderboard();
      } catch { /* ignore */ }
    };
    fetchPub();
    state.publicTimer = setInterval(fetchPub, 10000);
  }
  function stopPublicPoll() {
    if (state.publicTimer) clearInterval(state.publicTimer);
    state.publicTimer = null;
  }

  /* ---------------------------------- boot ---------------------------------- */
  function ensureBoot() {
    if (state.bootPromise) return state.bootPromise;
    state.booting = true;
    state.bootPromise = (async () => {
      try {
        state.meta = await api.get('/api/meta', { token: null });
      } catch {
        state.meta = { appName: 'NJMS Quiz Up', tehsils: [], smsProvider: 'demo', demoOtp: true, otpTtlSeconds: 300, otpResendSeconds: 30 };
      }
      if (state.token) {
        stopPublicPoll();
        try {
          const me = await api.get('/api/me');
          state.me = me;
          state.user = me.user;
          setCachedUser(me.user);
        } catch (e) {
          if (e.status === 401) { localLogout(); }
        }
        if (state.token) {
          connectStream();
          await refreshLive();
        }
      } else {
        startPublicPoll();
      }
      state.booting = false;
      state.shellDirty = true;
    })().catch(() => { state.booting = false; }).finally(() => { state.bootPromise = null; });
    return state.bootPromise;
  }

  /* ---------------------------------- ticker ---------------------------------- */
  function startTicker() {
    if (state.tickTimer) return;
    state.tickTimer = setInterval(tick, 100);
  }
  function tick() {
    const v = view();
    if (!v) return;
    // Paint any live countdown first so a faster clock tick cannot delay it.
    const bigCd = v.querySelector('[data-countdown-big]');
    if (bigCd) updateCountdown(bigCd);
    const fill = v.querySelector('[data-timer-fill]');
    if (fill) updateQuestionTimer(fill);
    const cd = v.querySelector('[data-countdown-big]');
    if (cd) updateCountdown(cd);
    const resend = v.querySelector('[data-resend-btn]');
    if (resend) updateResend(resend);
    const exp = v.querySelector('[data-otp-expiry]');
    if (exp) updateOtpExpiry(exp);
    const vleft = v.querySelector('[data-video-left]');
    if (vleft && state.live && state.live.phase === 'video' && state.live.session && state.live.session.phaseEndsAt) {
      vleft.textContent = `${Math.max(0, Math.ceil((state.live.session.phaseEndsAt - now()) / 1000))}s`;
    }
    updateAdSlot();
    updateAdRails();
    if (state.live) syncLiveAd(state.live);
    updateNotificationTimers();
  }
  function updateQuestionTimer(fill) {
    const q = state.live && state.live.question;
    if (!q || !q.endsAt) return;
    const total = Math.max(1, Number(q.timerSeconds) || 15) * 1000;
    const remainMs = Math.max(0, q.endsAt - now());
    const secs = Math.ceil(remainMs / 1000);
    const pct = Math.max(0, Math.min(100, (remainMs / total) * 100));
    fill.style.width = `${pct}%`;
    fill.classList.toggle('warn', secs <= 6 && secs > 3);
    fill.classList.toggle('danger', secs <= 3);
    const label = view().querySelector('[data-timer-text]');
    if (label) {
      label.textContent = secs > 0 ? `${secs}s` : "Time's up";
      label.classList.toggle('low', secs <= 3);
    }
    const submit = view().querySelector('[data-submit]');
    if (submit && secs <= 0 && !submit.dataset.locked) {
      submit.dataset.locked = '1';
      submit.disabled = true;
      submit.innerHTML = 'Time is up';
    }
  }
  function updateCountdown(cd) {
    const s = state.live && state.live.session;
    const endsAt = Number(cd.dataset.endsAt) || Number(s && s.phaseEndsAt) || 0;
    if (!endsAt) return;
    const remainMs = Math.max(0, endsAt - now());
    const secs = Math.ceil(remainMs / 1000);
    const val = secs > 0 ? String(secs) : 'GO!';
    if (cd.dataset.val === val) return;
    cd.dataset.val = val;
    cd.textContent = val;
    cd.classList.remove('pulse-scale');
    void cd.offsetWidth;
    cd.classList.add('pulse-scale');
  }
  function updateResend(btn) {
    const otp = state.otp;
    if (!otp) return;
    const left = Math.max(0, Math.ceil(((otp.resendAt || 0) - Date.now()) / 1000));
    btn.disabled = left > 0;
    btn.textContent = left > 0 ? `Resend OTP in ${left}s` : 'Resend OTP';
  }
  function updateOtpExpiry(el) {
    const otp = state.otp;
    if (!otp) return;
    const left = Math.max(0, Math.ceil(((otp.expiresAt || 0) - Date.now()) / 1000));
    el.textContent = left > 0 ? `Code expires in ${mmss(left)}` : 'Code expired — request a new one';
  }
  function adMediaHtml(ad) {
    const src = ad.mediaUrl || ad.videoUrl || ad.imageUrl || '';
    if (!src) return '';
    const isVideo = (ad.mediaType || (/\.(mp4|webm|mov|ogv|ogg)(\?|#|$)/i.test(src) ? 'video' : 'image')) === 'video';
    if (isVideo) {
      return `<video class="ad-media" src="${esc(src)}" autoplay muted loop playsinline preload="auto"></video>`;
    }
    return `<img class="ad-media" src="${esc(src)}" alt="${esc(ad.title || 'Advertisement')}" loading="lazy" />`;
  }
  function adHtml(ad) {
    const isVideo = (ad.mediaType === 'video');
    return `<div class="ad-banner ${isVideo ? 'is-video' : 'is-image'}">
      <div class="ad-banner-media">${adMediaHtml(ad)}</div>
      <div class="ad-banner-meta"><div class="ad-banner-label">${isVideo ? 'Video ad' : 'Sponsored'}</div><div class="ad-banner-title">${esc(ad.title || '')}</div></div>
    </div>`;
  }
  function railAdHtml(ad) {
    const isVideo = (ad.mediaType === 'video');
    return `<div class="ad-rail-card ${isVideo ? 'is-video' : ''}">
      <div class="ad-rail-label">${isVideo ? '▶ Video ad' : 'Sponsored'}</div>
      <div class="ad-rail-media">${adMediaHtml(ad)}</div>
      <div class="ad-rail-title">${esc(ad.title || '')}</div>
    </div>`;
  }
  function syncLiveAd(live) {
    const existing = document.querySelector('[data-live-ad-overlay]');
    const adId = currentPath() === '/play' && live && live.activeAdId ? live.activeAdId : null;
    if (state.liveAdDismissed && state.liveAdDismissed !== adId) state.liveAdDismissed = '';
    const ad = adId ? ((live.ads || []).find((a) => a.id === adId) || (live.ads || []).find((a) => a.isFeatured)) : null;
    if (!ad || state.liveAdDismissed === ad.id) {
      if (existing) existing.remove();
      state.liveAdShown = '';
      return;
    }
    if (state.liveAdShown === ad.id && existing) return;
    if (existing) existing.remove();
    state.liveAdShown = ad.id;
    const isVideo = ad.mediaType === 'video';
    const wrap = document.createElement('div');
    wrap.className = 'live-ad-overlay';
    wrap.setAttribute('data-live-ad-overlay', '');
    wrap.setAttribute('role', 'complementary');
    wrap.setAttribute('aria-label', 'Live advertisement');
    wrap.innerHTML = `<div class="live-ad-card">
        <div class="live-ad-head">
          <span class="pill pill-live"><span class="online-dot"></span> Live ad</span>
          <span class="live-ad-title">${esc(ad.title || 'Advertisement')}</span>
          <button class="live-ad-close" type="button" aria-label="Hide advertisement">✕</button>
        </div>
        <div class="live-ad-media">${isVideo
          ? `<video src="${esc(ad.url)}" autoplay muted loop playsinline preload="auto"></video>`
          : `<img src="${esc(ad.url)}" alt="${esc(ad.title || 'Advertisement')}" />`}</div>
      </div>`;
    wrap.querySelector('.live-ad-close')?.addEventListener('click', () => {
      state.liveAdDismissed = ad.id;
      wrap.remove();
    });
    document.body.appendChild(wrap);
  }
  function adSlotHtml(ads) {
    if (!ads || !ads.length) return '';
    if (state.adSession !== (state.live?.session?.id || '')) {
      state.adSession = state.live?.session?.id || '';
      state.adCycleStart = now();
    }
    return `<div data-ad-slot>${adHtml(pickAd(ads))}</div>`;
  }
  function pickAd(ads) {
    if (!ads.length) return null;
    const featured = ads.find((a) => a.isFeatured);
    if (featured) return featured;
    if (ads.length === 1) return ads[0];
    const cycle = ads.reduce((acc, a) => acc + (Number(a.durationSeconds) || 5), 0) || 1;
    let pos = ((now() - state.adCycleStart) / 1000) % cycle;
    if (pos < 0) pos += cycle;
    for (const ad of ads) {
      const d = Number(ad.durationSeconds) || 5;
      if (pos < d) return ad;
      pos -= d;
    }
    return ads[0];
  }
  function updateAdSlot() {
    const v = view();
    if (!v) return;
    const slot = v.querySelector('[data-ad-slot]');
    if (!slot) return;
    const ads = (state.live && state.live.ads) || [];
    if (!ads.length) { slot.innerHTML = ''; return; }
    const ad = pickAd(ads);
    if (!ad) return;
    if (slot.dataset.adId !== ad.id) {
      slot.dataset.adId = ad.id;
      slot.innerHTML = adHtml(ad);
    }
  }
  /* ------------------------- side ad panels (desktop) ------------------------- */
  function ensureAdRails() {
    let left = document.getElementById('adRailLeft');
    let right = document.getElementById('adRailRight');
    if (!left || !right) {
      if (left) left.remove();
      if (right) right.remove();
      left = document.createElement('aside');
      left.id = 'adRailLeft';
      left.className = 'ad-rail ad-rail-left';
      left.setAttribute('aria-label', 'Advertisement');
      right = document.createElement('aside');
      right.id = 'adRailRight';
      right.className = 'ad-rail ad-rail-right';
      right.setAttribute('aria-label', 'Advertisement');
      document.body.append(left, right);
    }
    return [left, right];
  }
  function removeAdRails() {
    document.body.classList.remove('has-ad-rails');
    document.getElementById('adRailLeft')?.remove();
    document.getElementById('adRailRight')?.remove();
  }
  function updateAdRails() {
    const onPlay = currentPath() === '/play' && Boolean(state.token);
    const ads = (state.live && state.live.ads) || [];
    if (!onPlay || !ads.length) { removeAdRails(); return; }
    const leftAd = pickAd(ads);
    if (!leftAd) { removeAdRails(); return; }
    const idx = ads.findIndex((a) => a.id === leftAd.id);
    const rightAd = (!leftAd.isFeatured && ads.length > 1) ? ads[(idx + 1) % ads.length] : leftAd;
    const [left, right] = ensureAdRails();
    document.body.classList.add('has-ad-rails');
    if (left.dataset.adId !== leftAd.id) { left.dataset.adId = leftAd.id; left.innerHTML = railAdHtml(leftAd); }
    if (right.dataset.adId !== rightAd.id) { right.dataset.adId = rightAd.id; right.innerHTML = railAdHtml(rightAd); }
  }
  /* ------------------------- in-app notifications ------------------------- */
  function ensureNotifHost() {
    let host = document.getElementById('njmsNotifHost');
    if (!host) {
      host = document.createElement('div');
      host.id = 'njmsNotifHost';
      host.className = 'notif-host';
      host.setAttribute('aria-live', 'polite');
      document.body.appendChild(host);
    }
    return host;
  }
  function applyNotifications(data) {
    if (!data || state.destroyed) return;
    const list = Array.isArray(data.notifications) ? data.notifications : [];
    if (data.serverTime) state.offset = getServerClockOffset();
    state.notifications = list.filter((n) => n && n.active !== false);
    state.seenNotes = state.seenNotes || new Set();
    for (const n of state.notifications) {
      const sig = `${n.id}:${n.createdAt || n.targetAt || ''}`;
      if (!state.seenNotes.has(sig)) {
        state.seenNotes.add(sig);
        if (n.kind === 'message' && (n.message || n.title)) toast(`📢 ${n.title ? `${n.title}: ` : ''}${n.message || ''}`, 'info', 8000);
        else if (n.kind === 'quiz-timer') toast(`⏱ ${n.title || 'Quiz starts soon'}`, 'warning', 6000);
      }
    }
    paintNotifications();
  }
  function notifCountdownText(n) {
    const target = Number(n.targetAt || 0);
    if (!target) return '';
    const left = Math.max(0, Math.ceil((target - now()) / 1000));
    return left > 0 ? mmss(left) : 'Starting now!';
  }
  function paintNotifications() {
    const list = state.notifications || [];
    const host = ensureNotifHost();
    if (!list.length) { host.innerHTML = ''; host.classList.remove('has-items'); return; }
    host.classList.add('has-items');
    const dismissed = state.noteDismissed || (state.noteDismissed = {});
    const show = list.filter((n) => !dismissed[`${n.id}:${n.createdAt || ''}`] && !(n.endsAt && n.endsAt <= now()));
    host.innerHTML = show.map((n) => {
      const key = `${n.id}:${n.createdAt || ''}`;
      const isTimer = n.kind === 'quiz-timer' || n.type === 'countdown';
      const countdown = (n.targetAt && (isTimer || n.type === 'countdown'))
        ? `<div class="notif-count" data-note-countdown="${esc(n.targetAt)}">${notifCountdownText(n)}</div>`
        : '';
      const body = n.message ? `<div class="notif-msg">${esc(n.message)}</div>` : '';
      return `<div class="notif-banner ${isTimer ? 'is-timer' : 'is-message'}" role="status">
        <span class="notif-ico">${isTimer ? '⏱' : '📢'}</span>
        <div class="notif-body">
          <div class="notif-title">${esc(n.title || (isTimer ? 'Quiz starting soon' : 'Announcement'))}</div>
          ${body}
        </div>
        ${countdown}
        <button class="notif-x" type="button" data-note-dismiss="${esc(key)}" aria-label="Dismiss notification">✕</button>
      </div>`;
    }).join('');
    host.querySelectorAll('[data-note-dismiss]').forEach((b) => b.addEventListener('click', () => {
      dismissed[b.dataset.noteDismiss] = true;
      paintNotifications();
    }));
  }
  function updateNotificationTimers() {
    const list = state.notifications || [];
    if (!list.length) return;
    document.querySelectorAll('[data-note-countdown]').forEach((el) => {
      const target = Number(el.dataset.noteCountdown || 0);
      const left = Math.max(0, Math.ceil((target - now()) / 1000));
      const text = left > 0 ? mmss(left) : 'Starting now!';
      if (el.textContent !== text) el.textContent = text;
    });
    if (list.some((n) => n.endsAt && n.endsAt <= now())) {
      state.notifications = list.filter((n) => !(n.endsAt && n.endsAt <= now()));
      paintNotifications();
    }
  }

  /* ---------------------------------- route render ---------------------------------- */
  async function render(forceShell = false) {
    if (state.destroyed) return;
    const path = currentPath();
    if (!state.meta && !state.bootPromise) {
      if (!state.els.view) ensureShell();
      setView(spinnerBox('Loading NJMS Quiz Up…'));
      await ensureBoot();
    }
    if (state.shellDirty || path !== state.lastPath || forceShell || !state.els.view) {
      state.lastPath = path;
      state.shellDirty = false;
      ensureShell();
    }
    await renderView();
  }

  async function renderView() {
    if (state.destroyed) return;
    const seq = ++state.renderSeq;
    const path = currentPath();

    if (needsAuth(path) && !state.token) {
      state.lastPath = '/login';
      state.shellDirty = false;
      toast('Please log in to continue.', 'info', 3000);
      go('/login');
      renderShellOnly();
      return;
    }

    if (path === '/') { await renderLanding(); return; }
    if (path === '/login') { renderLogin(); return; }
    if (path === '/register') { renderRegister(); return; }
    if (path === '/otp') { renderOtp(); return; }
    if (path === '/play') { await renderPlay(); return; }
    if (path === '/leaderboard') { await renderLeaderboard(); return; }
    if (path === '/history') { await renderHistory(seq); return; }
    if (path.startsWith('/history/')) { await renderHistoryDetail(seq, path.slice('/history/'.length)); return; }
    if (path === '/profile') { await renderProfile(seq); return; }

    setView(`${emptyBox(icons.info, 'Page not found', 'That page does not exist. Head back to the live quiz portal.')}
      <div class="center mt-16"><a class="btn btn-primary" href="#/">Go to home</a></div>`);
  }
  function renderShellOnly() {
    if (state.destroyed || !state.meta) return;
    ensureShell();
  }

  /* ---------------------------------- landing ---------------------------------- */
  function liveSummary() {
    const l = state.live;
    if (l && l.session) {
      return {
        live: !['idle', 'ended'].includes(l.phase) && Boolean(l.session.isActiveLive),
        phase: l.phase === 'join' && l.session.status === 'lobby' ? 'lobby' : l.phase,
        title: l.session.title,
        participantCount: l.session.participantCount,
        questionCount: l.session.totalQuestions,
        endedAt: l.session.endedAt || null
      };
    }
    return state.publicLive || { live: false, phase: 'idle' };
  }
  function upcomingPanelHtml(list) {
    const rows = list.length
      ? list.map((u) => `<div class="upcoming-item" data-upcoming-id="${esc(u.id)}">
          <div class="upcoming-main">
            <div class="upcoming-label">Quiz theme</div>
            <div class="upcoming-theme">${esc(u.theme || u.title || 'Quiz')}</div>
            ${u.description ? `<div class="muted small">${esc(u.description)}</div>` : ''}
            <div class="upcoming-when">${icons.clock}<span><span class="upcoming-label">Date &amp; Time</span> ${esc(fmtSchedule(u.scheduledAt))}</span></div>
          </div>
          <span class="pill pill-violet">${esc(untilText(u.scheduledAt, now()))}</span>
        </div>`).join('')
      : `<div class="muted small">No upcoming quiz has been announced yet. The next quiz’s theme and date &amp; time will appear here as soon as the host schedules it.</div>`;
    return `<section class="mt-24" data-upcoming-panel>
      <div class="card elevated">
        <div class="card-head"><h3 class="card-title">${icons.clock}<span>Upcoming Quiz</span></h3><span class="pill pill-idle">Quiz updates</span></div>
        <div class="upcoming-list">${rows}</div>
      </div>
    </section>`;
  }
  async function renderLanding() {
    if (state.token) {
      const liveNow = Boolean(state.live && state.live.session && state.live.phase !== 'ended' && state.live.phase !== 'idle');
      const joined = Boolean(liveNow && state.live.joined);
      const key = `member|${state.user?.id || ''}|${liveNow ? 1 : 0}|${joined ? 1 : 0}`;
      if (key !== state.landingKey || !view() || !view().querySelector('[data-member-live-landing]')) {
        state.landingKey = key;
        setView(`
          <div data-member-live-landing class="narrow">
            <section class="card elevated member-live-card">
              <div class="eyebrow">NJMS Quiz Up</div>
              <h1 class="section-title">Live Quiz</h1>
              <div class="member-live-status">
                <span class="pill ${liveNow ? 'pill-live' : 'pill-idle'}">${liveNow ? '<span class="online-dot"></span>Live now' : 'Waiting for the host'}</span>
                <span class="muted small">${liveNow ? (joined ? 'You are in this quiz. Open the quiz screen to continue playing.' : 'The quiz is running — join before the next question.') : 'No quiz is running yet. Open the quiz screen and you will be ready the moment the host starts.'}</span>
              </div>
              <a class="btn btn-primary btn-lg member-live-cta" href="#/play">${icons.play}<span>Join live quiz</span></a>
            </section>
          </div>`);
      }
      return;
    }
    const sum = liveSummary();
    const upcoming = state.live && Array.isArray(state.live.upcoming)
      ? state.live.upcoming
      : (state.publicLive && Array.isArray(state.publicLive.upcoming) ? state.publicLive.upcoming : []);
    const upcomingKey = upcoming.map((u) => `${u.id}@${u.scheduledAt}`).join(',');
    const key = [sum.live ? 1 : 0, sum.phase || '', sum.title || '', sum.participantCount || 0, sum.questionCount || 0, state.token ? 1 : 0, sum.endedAt || '', upcomingKey].join('|');
    if (key === state.landingKey && view() && view().querySelector('[data-landing-key]')) return;
    state.landingKey = key;

    const v = view();
    const inSession = sum.live;
    const primaryCta = state.token
      ? `<a class="btn btn-primary btn-lg" href="#/play">${inSession ? 'Join the live quiz' : 'Go to live quiz'} ${icons.play}</a>`
      : `<a class="btn btn-primary btn-lg" href="#/register">${icons.user}<span>Register &amp; play</span></a>`;
    const secondaryCta = state.token
      ? `<a class="btn btn-ghost btn-lg" href="#/leaderboard">${icons.trophy}<span>Leaderboard</span></a>`
      : `<a class="btn btn-ghost btn-lg" href="#/login">${icons.user}<span>Log in</span></a><a class="btn btn-ghost btn-lg" href="#/leaderboard">${icons.trophy}<span>Leaderboard</span></a>`;

    const banner = inSession
      ? `<section class="live-banner" data-slot-banner>
          <div class="row gap-8"><span class="pill pill-live"><span class="online-dot"></span>LIVE NOW</span></div>
          <div class="grow"><div class="bold" style="font-size:1.12rem">${esc(sum.title || 'Live quiz')}</div>
            <div class="muted small">${esc(phaseLabel(sum.phase))} · ${fmtNum(sum.participantCount || 0)} participant${(sum.participantCount || 0) === 1 ? '' : 's'} · ${fmtNum(sum.questionCount || 0)} question${(sum.questionCount || 0) === 1 ? '' : 's'}${state.live && state.live.joined ? ' · You are in this quiz' : ''}</div></div>
          <a class="btn btn-primary" href="${state.token ? '#/play' : '#/register'}">${state.token ? (state.live && state.live.joined ? 'Open quiz' : 'Join now') : 'Register to play'}</a>
        </section>`
      : sum.phase === 'ended' && sum.endedAt
        ? `<section class="live-banner"><div class="grow"><div class="bold" style="font-size:1.05rem">${esc(sum.title || 'Last quiz')} has finished</div>
           <div class="muted small">Ended ${esc(fmtDateTime(sum.endedAt))} · ${fmtNum(sum.participantCount || 0)} participants</div></div>
           <a class="btn btn-ghost" href="#/leaderboard">See final leaderboard</a></section>`
        : `<section class="live-banner"><div class="grow"><div class="bold" style="font-size:1.05rem">No quiz is live right now</div>
           <div class="muted small">The host can start a quiz any moment. Register once and you are ready when it begins.</div></div>
           ${state.token ? '<a class="btn btn-ghost" href="#/history">My past attempts</a>' : '<a class="btn btn-ghost" href="#/leaderboard">View leaderboard</a>'}</section>`;

    setView(`
      <div data-landing-key="${esc(key)}">
      <section class="hero">
        <div class="hero-copy">
          <div class="eyebrow">Nagpur Jila Maheshwari Sabha · Live quiz portal</div>
          <h1 class="hero-title">NJMS <em>Quiz Up</em></h1>
          <p class="hero-sub">Register on your phone with a quick OTP, join the live quiz from the host, answer timed questions of every kind and watch the leaderboard update live on the screen after every question.</p>
          <div class="hero-cta">${primaryCta}${secondaryCta}</div>
          <div class="hero-facts">
            <div class="fact"><div class="fact-value">${inSession ? fmtNum(sum.participantCount || 0) : '—'}</div><div class="fact-label">Players in live quiz</div></div>
            <div class="fact"><div class="fact-value">${inSession ? fmtNum(sum.questionCount || 0) : '6'}</div><div class="fact-label">${inSession ? 'Questions today' : 'Question formats'}</div></div>
            <div class="fact"><div class="fact-value">Live</div><div class="fact-label">Leaderboard after each question</div></div>
          </div>
        </div>
        <figure class="hero-art">
          <img src="/assets/njms-quiz-up-event-badge.jpg" alt="NJMS Quiz Up Event Badge — brain, lightbulb, question marks and trophy" width="960" height="640" loading="eager" decoding="async" />
        </figure>
      </section>
      ${banner}
      ${upcomingPanelHtml(upcoming)}
      <section class="features-section mt-24">
        <div class="features-head">
          <div>
            <div class="eyebrow">Why players love it</div>
            <h2 class="section-title">Fast, friendly live play</h2>
          </div>
          <p class="features-lead">Simple on every phone. Exciting on the big screen.</p>
        </div>
        <div class="feature-grid">
          ${FEATURES.map((f, i) => `<article class="feature-card tone-${f.tone || 'lime'}">
            <div class="feature-top"><span class="feature-ico">${icons[f.ico] || icons.bolt}</span><span class="feature-num">0${i + 1}</span></div>
            <div class="feature-title">${esc(f.title)}</div>
            <p class="feature-text">${esc(f.text)}</p>
          </article>`).join('')}
        </div>
      </section>
      <section class="mt-24">
        <div class="eyebrow">How it works</div>
        <div class="grid grid-3" style="margin-top:12px">
          <div class="card"><div class="card-title">1. Register</div><div class="muted">Enter your name, surname, tehsil and mobile number. Verify the 6-digit OTP sent by SMS.</div></div>
          <div class="card"><div class="card-title">2. Play live</div><div class="muted">When the host opens a quiz, open the live screen and tap “Join”. Every question is timed.</div></div>
          <div class="card"><div class="card-title">3. Track your record</div><div class="muted">Watch the leaderboard after each question. Log in to see your full attempt history and profile.</div></div>
        </div>
      </section>
      </div>`);
  }

  /* ---------------------------------- login ---------------------------------- */
  function renderLogin() {
    if (state.token) { go('/'); return; }
    setView(`
      <div class="auth-wrap">
        <div class="auth-card card elevated">
          <div class="auth-title">Welcome back</div>
          <div class="auth-sub">Log in with the mobile number you registered with. We will send a fresh 6-digit OTP.</div>
          <form class="form" data-login-form novalidate>
            <div class="field">
              <label class="field-label" for="login-mobile">Mobile number</label>
              <div class="input-row"><span class="pill mono">+91</span>
                <input id="login-mobile" class="input" type="tel" inputmode="numeric" autocomplete="tel" placeholder="10-digit mobile number" maxlength="10" data-mobile />
              </div>
            </div>
            <div class="form-error"></div>
            <button class="btn btn-primary btn-block btn-lg" type="submit">${icons.send}<span>Send OTP</span></button>
          </form>
          <div class="hint mt-16">New to NJMS Quiz Up? <a href="#/register" class="bold">Create your account</a></div>
        </div>
      </div>`);
    const form = view().querySelector('[data-login-form]');
    const errBox = form.querySelector('.form-error');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox.classList.remove('show');
      const mobile = digitsOnly(form.querySelector('[data-mobile]').value).slice(-10);
      if (!/^[6-9]\d{9}$/.test(mobile)) { showErr(errBox, 'Enter a valid 10-digit Indian mobile number.'); return; }
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner sm"></span><span>Sending…</span>';
      try {
        const res = await api.post('/api/auth/otp/request', { purpose: 'login', mobile }, { token: null });
        state.otp = {
          otpSessionId: res.otpSessionId, mobile: res.mobile, purpose: 'login',
          demo: res.demo, demoCode: res.demoCode, provider: res.provider,
          expiresAt: Date.now() + (res.expiresInSeconds || 300) * 1000,
          resendAt: Date.now() + (res.resendAfterSeconds || 30) * 1000
        };
        savePendingOtp(state.otp);
        go('/otp');
      } catch (err) {
        btn.disabled = false;
        btn.innerHTML = `${icons.send}<span>Send OTP</span>`;
        showErr(errBox, err.message || 'Could not send the OTP.');
      }
    });
  }
  function showErr(box, message) {
    if (!box) return;
    if (message) { box.textContent = message; box.classList.add('show'); }
    else { box.textContent = ''; box.classList.remove('show'); }
  }

  /* ---------------------------------- register ---------------------------------- */
  function tehsils() {
    const list = (state.meta && Array.isArray(state.meta.tehsils) && state.meta.tehsils.length) ? state.meta.tehsils : ['Nagpur'];
    return list;
  }
  function renderRegister() {
    if (state.token) { go('/'); return; }
    const options = [`<option value="" disabled selected>Select your tehsil…</option>`]
      .concat(tehsils().map((t) => `<option value="${esc(t)}">${esc(t)}</option>`)).join('');
    setView(`
      <div class="auth-wrap">
        <div class="auth-card card elevated">
          <div class="auth-title">Create your account</div>
          <div class="auth-sub">Register once with your mobile number. You will verify it with a 6-digit OTP.</div>
          <form class="form" data-register-form novalidate>
            <div class="grid grid-2">
              <div class="field">
                <label class="field-label" for="reg-name">First name</label>
                <input id="reg-name" class="input" type="text" autocomplete="given-name" maxlength="40" placeholder="e.g. Aarav" data-name />
              </div>
              <div class="field">
                <label class="field-label" for="reg-surname">Surname</label>
                <input id="reg-surname" class="input" type="text" autocomplete="family-name" maxlength="40" placeholder="e.g. Sharma" data-surname />
              </div>
            </div>
            <div class="field">
              <label class="field-label" for="reg-tehsil">Tehsil</label>
              <select id="reg-tehsil" class="input" data-tehsil>${options}</select>
            </div>
            <div class="field">
              <label class="field-label" for="reg-mobile">Mobile number</label>
              <div class="input-row"><span class="pill mono">+91</span>
                <input id="reg-mobile" class="input" type="tel" inputmode="numeric" autocomplete="tel" placeholder="10-digit mobile number" maxlength="10" data-mobile />
              </div>
            </div>
            <div class="form-error"></div>
            <button class="btn btn-primary btn-block btn-lg" type="submit">${icons.send}<span>Send OTP</span></button>
          </form>
          <div class="hint mt-16">Already registered? <a href="#/login" class="bold">Log in with OTP</a></div>
        </div>
      </div>`);
    const form = view().querySelector('[data-register-form]');
    const errBox = form.querySelector('.form-error');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      showErr(errBox, '');
      const name = form.querySelector('[data-name]').value.trim().replace(/\s+/g, ' ');
      const surname = form.querySelector('[data-surname]').value.trim().replace(/\s+/g, ' ');
      const tehsil = form.querySelector('[data-tehsil]').value;
      const mobile = digitsOnly(form.querySelector('[data-mobile]').value).slice(-10);
      if (name.length < 2) { showErr(errBox, 'Enter your first name (at least 2 characters).'); return; }
      if (surname.length < 2) { showErr(errBox, 'Enter your surname (at least 2 characters).'); return; }
      if (!tehsil) { showErr(errBox, 'Select your tehsil.'); return; }
      if (!/^[6-9]\d{9}$/.test(mobile)) { showErr(errBox, 'Enter a valid 10-digit Indian mobile number.'); return; }
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner sm"></span><span>Sending…</span>';
      try {
        const res = await api.post('/api/auth/otp/request', { purpose: 'register', name, surname, tehsil, mobile }, { token: null });
        state.otp = {
          otpSessionId: res.otpSessionId, mobile: res.mobile, purpose: 'register',
          demo: res.demo, demoCode: res.demoCode, provider: res.provider,
          expiresAt: Date.now() + (res.expiresInSeconds || 300) * 1000,
          resendAt: Date.now() + (res.resendAfterSeconds || 30) * 1000
        };
        savePendingOtp(state.otp);
        go('/otp');
      } catch (err) {
        btn.disabled = false;
        btn.innerHTML = `${icons.send}<span>Send OTP</span>`;
        showErr(errBox, err.message || 'Could not send the OTP.');
      }
    });
  }

  /* ---------------------------------- OTP ---------------------------------- */
  function renderOtp() {
    const otp = state.otp;
    if (!otp || !otp.otpSessionId) {
      toast('Request an OTP first.', 'info');
      go(otp && otp.purpose === 'register' ? '/register' : '/login');
      return;
    }
    if (state.token) { go('/'); return; }
    const demoBox = otp.demo && otp.demoCode
      ? `<div class="demo-code" data-demo-box>
           <div class="between"><span class="pill pill-warn">Demo mode</span><button class="btn btn-ghost btn-sm" type="button" data-autofill>Autofill code</button></div>
           <div class="muted small mt-8">SMS gateway is not configured, so the OTP is shown here: <span class="bold mono" data-demo-code>${esc(otp.demoCode)}</span></div>
         </div>`
      : '';
    const backTo = otp.purpose === 'register' ? '/register' : '/login';
    setView(`
      <div class="auth-wrap">
        <div class="auth-card card elevated">
          <div class="auth-title">Verify your mobile</div>
          <div class="auth-sub">${otp.purpose === 'register' ? 'Create account' : 'Log in'} · ${esc(prettyMobile(otp.mobile))}<br />We sent a 6-digit OTP to this number.</div>
          ${demoBox}
          <form class="form" data-otp-form novalidate>
            <div class="otp-inputs" data-otp-inputs>
              ${[0, 1, 2, 3, 4, 5].map((i) => `<input class="input otp-digit" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="1" aria-label="OTP digit ${i + 1}" autocomplete="${i === 0 ? 'one-time-code' : 'off'}" data-otp-digit="${i}" />`).join('')}
            </div>
            <div class="muted small" data-otp-expiry></div>
            <div class="form-error"></div>
            <button class="btn btn-primary btn-block btn-lg" type="submit" data-verify-btn>${icons.shield}<span>Verify &amp; continue</span></button>
          </form>
          <div class="between mt-16">
            <a href="#${backTo}" class="side-link" data-change-number>Change number</a>
            <button class="btn btn-ghost btn-sm" type="button" data-resend-btn>Resend OTP</button>
          </div>
        </div>
      </div>`);
    const v = view();
    const inputs = [...v.querySelectorAll('[data-otp-digit]')];
    const form = v.querySelector('[data-otp-form]');
    const errBox = form.querySelector('.form-error');
    const verifyBtn = v.querySelector('[data-verify-btn]');
    const readCode = () => inputs.map((i) => digitsOnly(i.value).slice(-1)).join('');

    inputs.forEach((inp, idx) => {
      inp.addEventListener('input', () => {
        const d = digitsOnly(inp.value);
        inp.value = d.slice(-1);
        if (inp.value && idx < inputs.length - 1) inputs[idx + 1].focus();
        showErr(errBox, '');
        if (readCode().length === 6) verify(otp);
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !inp.value && idx > 0) { inputs[idx - 1].focus(); inputs[idx - 1].value = ''; }
        if (e.key === 'ArrowLeft' && idx > 0) inputs[idx - 1].focus();
        if (e.key === 'ArrowRight' && idx < inputs.length - 1) inputs[idx + 1].focus();
      });
      inp.addEventListener('paste', (e) => {
        e.preventDefault();
        const text = digitsOnly((e.clipboardData || window.clipboardData).getData('text')).slice(0, 12);
        if (!text) return;
        const chars = text.split('');
        // If pasted 6 digits start at first box, otherwise fill from current
        const start = text.length === 6 ? 0 : idx;
        chars.slice(0, inputs.length - start).forEach((ch, k) => { inputs[start + k].value = ch; });
        const next = Math.min(inputs.length - 1, start + chars.length);
        inputs[next].focus();
        if (readCode().length === 6) verify(otp);
      });
    });
    form.addEventListener('submit', (e) => { e.preventDefault(); verify(otp); });
    const autofill = v.querySelector('[data-autofill]');
    if (autofill) autofill.addEventListener('click', () => {
      const code = String(otp.demoCode || '').split('');
      inputs.forEach((inp, i) => { inp.value = code[i] || ''; });
      inputs[inputs.length - 1].focus();
      verify(otp);
    });
    const resendBtn = v.querySelector('[data-resend-btn]');
    resendBtn.addEventListener('click', async () => {
      if (resendBtn.disabled) return;
      resendBtn.disabled = true;
      try {
        const res = await api.post('/api/auth/otp/resend', { otpSessionId: otp.otpSessionId }, { token: null });
        state.otp = {
          ...otp, otpSessionId: res.otpSessionId || otp.otpSessionId, demo: res.demo, demoCode: res.demoCode, provider: res.provider,
          expiresAt: Date.now() + (res.expiresInSeconds || 300) * 1000,
          resendAt: Date.now() + (res.resendAfterSeconds || 30) * 1000
        };
        savePendingOtp(state.otp);
        inputs.forEach((i) => { i.value = ''; });
        inputs[0].focus();
        showErr(errBox, '');
        toast('A new OTP has been sent.', 'success');
        if (res.demo && res.demoCode) { renderOtpWithCode(res.demoCode); }
        else { renderView(); }
      } catch (err) {
        showErr(errBox, err.message || 'Could not resend the OTP.');
        if (err.status === 410) {
          clearPendingOtp();
          state.otp = null;
          go(backTo);
        }
      }
    });
    let verifying = false;
    async function verify(pending) {
      if (verifying) return;
      const code = readCode();
      if (code.length !== 6) { showErr(errBox, 'Enter the 6-digit OTP.'); return; }
      verifying = true;
      verifyBtn.disabled = true;
      verifyBtn.innerHTML = '<span class="spinner sm"></span><span>Verifying…</span>';
      try {
        const res = await api.post('/api/auth/otp/verify', { otpSessionId: pending.otpSessionId, code }, { token: null });
        setUserToken(res.token);
        setCachedUser(res.user);
        state.token = res.token;
        state.user = res.user;
        state.me = null;
        state.live = null;
        clearPendingOtp();
        state.otp = null;
        state.shellDirty = true;
        stopPublicPoll();
        connectStream();
        const live = await refreshLive();
        toast(`Welcome, ${fullName(res.user)}!`, 'success');
        const inSession = live && live.session && live.phase !== 'ended' && live.phase !== 'idle';
        go(inSession ? '/play' : '/');
      } catch (err) {
        verifying = false;
        verifyBtn.disabled = false;
        verifyBtn.innerHTML = `${icons.shield}<span>Verify &amp; continue</span>`;
        showErr(errBox, err.message || 'Verification failed.');
        inputs[inputs.length - 1].focus();
        inputs[inputs.length - 1].select();
        if (err.status === 410) {
          clearPendingOtp();
          state.otp = null;
          setTimeout(() => go(backTo), 1200);
        }
      }
    }
  }
  function renderOtpWithCode(code) {
    const el = view() && view().querySelector('[data-demo-code]');
    if (el) el.textContent = code;
    else renderView();
  }

  /* ---------------------------------- shared live bits ---------------------------------- */
  function lbRowHtml(row, compact = false) {
    const cls = ['lb-row'];
    if (row.rank <= 3 && row.rank >= 1 && !compact) cls.push(`top${row.rank}`);
    if (row.isMe) cls.push('me');
    const sub = compact
      ? `${esc(row.tehsil || '')}${row.correct != null ? ` · ${row.correct ? 'correct' : (row.unanswered ? 'no answer' : 'wrong')}` : ''}`
      : `${esc(row.tehsil || '')}${row.correctCount != null ? ` · ${fmtNum(row.correctCount)} correct` : ''}`;
    const score = row.points != null ? row.points : row.score;
    return `<div class="${cls.join(' ')}">
      <div class="rank-badge">${fmtNum(row.rank)}</div>
      <div class="avatar sm">${initials(row.name, row.surname)}</div>
      <div class="grow">
        <div class="lb-name">${esc(fullName(row))}${row.isMe ? '<span class="lb-you">YOU</span>' : ''}</div>
        <div class="lb-sub">${sub}</div>
      </div>
      <div class="lb-score">${fmtNum(score || 0)}</div>
    </div>`;
  }
  function podiumHtml(rows) {
    const top = (rows || []).slice(0, 3);
    if (!top.length) return '';
    return `<div class="podium">${top.map((r) => `
      <div class="podium-item p${r.rank}">
        <div class="avatar">${initials(r.name, r.surname)}</div>
        <div class="podium-name">${esc(fullName(r))}</div>
        <div class="podium-block">
          <div class="podium-rank">${r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : '🥉'}</div>
          <div class="podium-score">${fmtNum(r.score)} pts</div>
        </div>
      </div>`).join('')}</div>`;
  }
  function leaderboardCardHtml(live, { title = 'Live leaderboard', rows, showPodium = false } = {}) {
    const list = rows || live.leaderboard || [];
    if (!list.length) return '';
    return `<div class="card elevated" data-lb-card>
      <div class="card-head"><div class="card-title">${icons.trophy}<span>${esc(title)}</span></div><span class="pill pill-violet">${fmtNum(list.length)} players</span></div>
      ${showPodium ? podiumHtml(list) : ''}
      <div class="lb">
        ${list.map((r) => lbRowHtml(r, showPodium === false && !('correctCount' in r))).join('')}
      </div>
    </div>`;
  }

  /* ---------------------------------- play ---------------------------------- */
  function playKeyFor(live) {
    const s = live.session;
    if (!s) return 'none';
    if (live.phase === 'join') return `join|${s.id}|${s.participantCount}|${s.onlineCount}|${s.status}`;
    if (live.phase === 'lobby') return `lobby|${s.id}|${s.participantCount}|${s.onlineCount}|${s.totalQuestions}`;
    if (live.phase === 'countdown') return `cd|${s.id}|${s.phaseEndsAt}|${s.participantCount}`;
    if (live.phase === 'prequestion') return `pre|${s.id}|${s.phaseEndsAt || 0}|${s.currentQuestionIndex || 0}`;
    if (live.phase === 'video') return `video|${s.id}|${s.currentTimelineIndex ?? -1}|${s.phaseEndsAt || 0}|${(s.currentTimelineSegment || {}).url || ''}`;
    if (live.phase === 'stopped') return `stop|${s.id}|${s.stoppedAt || 0}`;
    if (live.phase === 'question') return `q|${s.id}|${s.currentQuestionIndex}|${live.question ? live.question.id : ''}|${live.myAnswerSubmitted ? 1 : 0}`;
    if (live.phase === 'leaderboard') {
      const qr = live.questionResult || {};
      return `lb|${s.id}|${s.currentQuestionIndex}|${qr.answeredCount != null ? qr.answeredCount : ''}|${live.my ? live.my.score : ''}|${live.my ? live.my.rank : ''}|${live.leaderboard.length}`;
    }
    return `end|${s.id}|${live.podium ? live.podium.length : 0}|${live.my ? live.my.score : ''}|${live.my ? live.my.rank : ''}`;
  }
  async function renderPlay() {
    const v = view();
    if (!state.live) {
      setView(spinnerBox('Connecting to the live quiz…'));
      const seq = ++state.renderSeq;
      await refreshLive();
      if (seq !== state.renderSeq) return;
    }
    if (!v) return;
    const live = state.live;
    if (!live) {
      setView(`${emptyBox(icons.info, 'Live quiz unavailable', 'Could not load the live quiz. Check your connection and try again.')}
        <div class="center mt-16"><button class="btn btn-primary" type="button" data-retry-live>Try again</button></div>`);
      const b = view().querySelector('[data-retry-live]');
      if (b) b.addEventListener('click', async () => { b.disabled = true; await renderPlay(); });
      return;
    }
    const key = playKeyFor(live);
    if (key === state.playKey && v.querySelector('[data-play-key]')) {
      tick();
      return;
    }
    state.playKey = key;

    if (live.phase === 'idle' || !live.session) {
      setView(`<div data-play-key="${esc(key)}">${emptyBox(icons.live, 'No quiz is live right now', 'The host has not opened a quiz yet. Keep this page open — the screen will switch automatically when the quiz starts.')}
        <div class="center mt-16 row gap-8" style="justify-content:center"><a class="btn btn-ghost" href="#/">Back to home</a><a class="btn btn-ghost" href="#/history">My history</a></div></div>`);
      return;
    }

    const s = live.session;
    const totalQ = Math.max(1, Number(s.totalQuestions) || 0);
    const currentNo = live.phase === 'ended'
      ? totalQ
      : Math.min(totalQ, Math.max(1, Number((live.question && live.question.index != null ? live.question.index : s.currentQuestionIndex) || 0) + 1));
    const progressPct = live.phase === 'ended' ? 100 : ['prequestion', 'question', 'leaderboard'].includes(live.phase) ? Math.round((Math.max(0, currentNo - 1) / totalQ) * 100) : 0;
    const phaseText = live.phase === 'ended' ? 'Quiz finished' : live.phase === 'prequestion' ? `Question ${fmtNum(currentNo)} of ${fmtNum(totalQ)} starts soon` : ['question', 'leaderboard'].includes(live.phase) ? `Question ${fmtNum(currentNo + (live.phase === 'leaderboard' ? 0 : 1))} of ${fmtNum(totalQ)}` : 'Waiting for the host';
    const head = `
      <div class="quiz-stage-bar">
        <div class="quiz-top between">
          <div class="quiz-house">
            <div class="quiz-kicker"><span class="quiz-show-mark">${icons.live}<span>NJMS QUIZ UP</span></span>${phasePill(live.phase)}</div>
            <div class="quiz-title">${esc(s.title)}</div>
            <div class="quiz-meta muted small">${esc(s.description || '') || `${fmtNum(s.totalQuestions || 0)} questions · Live now`}</div>
          </div>
          <div class="quiz-scoreboard">
            ${live.my ? `<span class="pill pill-score">${icons.trophy}<span>${fmtNum(live.my.score)} pts</span></span><span class="pill">Rank #${live.my.rank != null ? fmtNum(live.my.rank) : '—'}</span>` : '<span class="pill pill-live"><span class="online-dot"></span>LIVE</span>'}
            <span class="pill">${fmtNum(s.participantCount || 0)} players</span>
          </div>
        </div>
        <div class="quiz-progress-wrap">
          <div class="quiz-progress-label"><span>${phaseText}</span><span>${progressPct}%</span></div>
          <div class="quiz-progress"><div class="quiz-progress-fill" style="width:${progressPct}%"></div></div>
        </div>
      </div>`;

    if (live.phase === 'join') {
      setView(`<div data-play-key="${esc(key)}">${head}
        <div class="card elevated mt-16">
          <div class="card-title">${icons.play}<span>Join the live quiz</span></div>
          <p class="muted">${esc(s.description || 'The host is hosting a live quiz right now. Join before the first question begins.')}</p>
          <div class="grid grid-3 mt-16">
            <div class="stat"><div class="stat-label">Players joined</div><div class="stat-value">${fmtNum(s.participantCount)}</div></div>
            <div class="stat"><div class="stat-label">Questions</div><div class="stat-value">${fmtNum(s.totalQuestions)}</div></div>
            <div class="stat"><div class="stat-label">Timer per question</div><div class="stat-value">${fmtNum(s.timerSeconds || s.defaultTimerSeconds || 15)}s</div></div>
          </div>
          <div class="mt-24"><button class="btn btn-primary btn-lg btn-block" type="button" data-join>${icons.play}<span>Join now</span></button></div>
          <div class="hint mt-8">You can join from any device — your account keeps your score.</div>
        </div>
        ${adSlotHtml(live.ads)}
      </div>`);
      const btn = view().querySelector('[data-join]');
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner sm"></span><span>Joining…</span>';
        try {
          await api.post('/api/live/join', {});
          toast('You are in! Good luck 🎉', 'success');
        } catch (e) {
          toast(e.message || 'Could not join.', 'danger');
        }
        await refreshLive();
        state.playKey = '';
        renderPlay();
      });
      return;
    }

    if (live.phase === 'lobby') {
      setView(`<div data-play-key="${esc(key)}">${head}
        <div class="card elevated mt-16 center">
          <div class="avatar lg" style="margin:0 auto 10px">${initials(state.user?.name, state.user?.surname)}</div>
          <div class="bold" style="font-size:1.2rem">You're in, ${esc(fullName(state.user))}!</div>
          <div class="muted mt-8">The host will start the quiz shortly. Keep this screen open — questions will appear automatically.</div>
          <div class="grid grid-3 mt-24">
            <div class="stat"><div class="stat-label">Players joined</div><div class="stat-value">${fmtNum(s.participantCount)}</div></div>
            <div class="stat"><div class="stat-label">Online now</div><div class="stat-value">${fmtNum(s.onlineCount)}</div></div>
            <div class="stat"><div class="stat-label">Questions</div><div class="stat-value">${fmtNum(s.totalQuestions)}</div></div>
          </div>
          <div class="hint mt-16">${esc(s.totalQuestions)} questions · timer starts as soon as the host begins.</div>
        </div>
        ${adSlotHtml(live.ads)}
      </div>`);
      return;
    }

    if (live.phase === 'countdown') {
      setView(`<div data-play-key="${esc(key)}">${head}
        <div class="card elevated mt-16 center">
          <div class="eyebrow">Get ready — quiz starts in</div>
          <div class="big-countdown" data-countdown-big data-ends-at="${s.phaseEndsAt || ''}" data-val="" aria-live="polite">…</div>
          <div class="muted">${fmtNum(s.participantCount)} players are ready. First question opens when the countdown hits zero.</div>
        </div>
        ${adSlotHtml(live.ads)}
      </div>`);
      const cd = view().querySelector('[data-countdown-big]');
      if (cd) updateCountdown(cd);
      return;
    }

    if (live.phase === 'video') {
      renderVideoPhase(live, key, head);
      return;
    }

    if (live.phase === 'stopped') {
      setView(`<div data-play-key="${esc(key)}">${head}
        <div class="card elevated mt-16 center">
          <div class="eyebrow">Quiz paused</div>
          <div class="bold" style="font-size:1.25rem">The host has paused the quiz</div>
          <div class="muted mt-8">The timer is frozen. Sit tight — the screen continues exactly where it stopped when the host resumes.</div>
        </div>
        ${adSlotHtml(live.ads)}
      </div>`);
      return;
    }

    if (live.phase === 'prequestion') {
      const targetNo = (Number.isInteger(s.currentQuestionIndex) ? s.currentQuestionIndex : 0) + 1;
      setView(`<div data-play-key="${esc(key)}">${head}
        <div class="card elevated mt-16 center">
          <div class="eyebrow">Next question starts in</div>
          <div class="big-countdown" data-countdown-big data-ends-at="${s.phaseEndsAt || ''}" data-val="" aria-live="polite">…</div>
          <h2 class="stage-title">Get ready for Question ${fmtNum(targetNo)} of ${fmtNum(s.totalQuestions || 0)}</h2>
          <div class="muted">The question opens and the timer starts automatically when the countdown hits zero.</div>
        </div>
        ${adSlotHtml(live.ads)}
      </div>`);
      const cd = view().querySelector('[data-countdown-big]');
      if (cd) updateCountdown(cd);
      return;
    }

    if (live.phase === 'question') {
      renderQuestionPhase(live, key, head);
      return;
    }

    if (live.phase === 'leaderboard') {
      renderLeaderboardPhase(live, key, head);
      return;
    }

    // ended
    renderEndedPhase(live, key, head);
  }

  function renderQuestionPhase(live, key, head) {
    const q = live.question;
    const s = live.session;
    if (!q) {
      setView(`<div data-play-key="${esc(key)}">${head}<div class="card mt-16">${spinnerBox('Loading question…')}</div></div>`);
      return;
    }
    if (state.selectedFor !== q.id) {
      state.selectedFor = q.id;
      state.selected = new Set();
      state.textDraft = '';
    }
    const submitted = Boolean(live.myAnswerSubmitted);
    const my = live.myAnswer || {};
    const isText = q.type === 'text';
    const isMulti = q.type === 'multiple';
    const disabled = submitted ? 'disabled' : '';

    let media = '';
    if (q.mediaUrl) {
      media = q.mediaType === 'video'
        ? `<div class="q-media"><video src="${esc(q.mediaUrl)}" controls playsinline preload="metadata"></video></div>`
        : `<div class="q-media"><img src="${esc(q.mediaUrl)}" alt="Question image" /></div>`;
    }
    let answerArea;
    if (isText) {
      const draft = submitted ? (my.textAnswer || '') : state.textDraft;
      answerArea = `<div class="field">
          <label class="field-label" for="text-answer">Your answer</label>
          <input id="text-answer" class="input" type="text" maxlength="120" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Type your answer…" value="${esc(draft || '')}" data-text-answer ${disabled} />
        </div>`;
    } else {
      answerArea = `<div class="options${q.options.length <= 4 ? ' two-col' : ''}">
        ${q.options.map((o, i) => `<button type="button" class="option${state.selected.has(o.id) ? ' selected' : ''}" data-opt-id="${esc(o.id)}" ${disabled}>
            <span class="option-key">${String.fromCharCode(65 + i)}</span>
            <span class="option-text">${esc(o.text)}</span>
          </button>`).join('')}
      </div>`;
    }

    const submitRow = submitted
      ? `<div class="submit-row"><span class="submitted-badge">${icons.check}<span>Answer submitted — waiting for the result…</span></span><span class="muted small">${fmtNum(s.participantCount)} players in quiz</span></div>`
      : `<div class="submit-row">
          <span class="muted small">${isMulti ? 'Select all correct options, then submit.' : isText ? 'Type your answer, then submit.' : 'Pick one answer and submit.'}${!isText && q.options.length <= 9 ? ` <span class="kbd-hint"><kbd>1</kbd>–<kbd>${Math.min(9, q.options.length)}</kbd> or <kbd>A</kbd>–<kbd>${String.fromCharCode(64 + Math.min(9, q.options.length))}</kbd> to pick · <kbd>Enter</kbd> to submit</span>` : ''}</span>
          <button class="btn btn-primary btn-lg" type="button" data-submit disabled>Submit answer</button>
        </div>`;

    setView(`<div data-play-key="${esc(key)}">${head}
      <div class="card q-card elevated mt-16">
        <div class="q-timer-head">
          <span class="q-round-badge">${icons.bolt}<span>${isMulti ? 'Multiple answers' : isText ? 'Typed answer' : 'Pick one answer'}</span></span>
          <div class="timer-row"><span class="row gap-6 timer-label">${icons.clock}<span>Time left</span></span><span class="timer-seconds" data-timer-text>${esc(String(q.timerSeconds || 15))}s</span></div>
        </div>
        <div class="timer-track"><div class="timer-fill" data-timer-fill style="width:100%"></div></div>
        <div class="q-head mt-16">
          <span class="q-index">Question ${fmtNum(q.index + 1)} of ${fmtNum(q.total)}</span>
          <span class="pill pill-violet">${esc(typeLabel(q.type))}</span>
          <span class="pill">+${fmtNum(q.points)} pts</span>
        </div>
        <div class="q-text">${esc(q.text)}</div>
        ${media}
        ${answerArea}
        ${submitRow}
      </div>
    </div>`);

    const v = view();
    const submit = v.querySelector('[data-submit]');
    if (!submit) { tick(); return; }

    const syncSubmit = () => {
      if (isText) {
        const inp = v.querySelector('[data-text-answer]');
        submit.disabled = !(inp && inp.value.trim().length > 0);
      } else {
        submit.disabled = state.selected.size === 0;
      }
    };
    if (isText) {
      const inp = v.querySelector('[data-text-answer]');
      inp.addEventListener('input', () => { state.textDraft = inp.value; syncSubmit(); });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !submit.disabled) { e.preventDefault(); doSubmit(); } });
      setTimeout(() => { try { inp.focus(); } catch { /* ignore */ } }, 30);
    } else {
      v.querySelectorAll('.option[data-opt-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.optId;
          if (isMulti) {
            if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
          } else {
            state.selected = new Set([id]);
          }
          v.querySelectorAll('.option[data-opt-id]').forEach((b) => {
            b.classList.toggle('selected', state.selected.has(b.dataset.optId));
          });
          syncSubmit();
        });
      });
      // Desktop keyboard shortcuts: 1-9 / A-I pick an option, Enter submits.
      const optionBtns = [...v.querySelectorAll('.option[data-opt-id]')];
      const keyHandler = (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
        const t = e.target || {};
        if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable) return;
        const digit = '123456789'.indexOf(e.key);
        const letter = typeof e.key === 'string' ? 'abcdefghi'.indexOf(e.key.toLowerCase()) : -1;
        const idx = digit >= 0 ? digit : letter;
        if (idx >= 0 && idx < optionBtns.length && !optionBtns[idx].disabled) {
          e.preventDefault();
          optionBtns[idx].click();
          return;
        }
        if (e.key === 'Enter' && !submit.disabled) {
          e.preventDefault();
          submit.click();
        }
      };
      document.addEventListener('keydown', keyHandler);
      state.qKeys = keyHandler;
    }
    syncSubmit();
    const doSubmit = async () => {
      if (submit.disabled) return;
      const payload = { questionId: q.id };
      if (isText) payload.textAnswer = (state.textDraft || '').trim();
      else payload.selectedOptionIds = [...state.selected];
      submit.disabled = true;
      submit.innerHTML = '<span class="spinner sm"></span><span>Submitting…</span>';
      try {
        await api.post('/api/live/answer', payload);
        toast('Answer locked in!', 'success', 2200);
      } catch (e) {
        toast(e.message || 'Could not submit your answer.', 'danger');
      }
      await refreshLive();
      state.playKey = '';
      renderPlay();
    };
    submit.addEventListener('click', doSubmit);
    tick();
  }

  function renderVideoPhase(live, key, head) {
    const s = live.session;
    const seg = s.currentTimelineSegment || {};
    const remaining = s.phaseEndsAt ? Math.max(0, Math.ceil((s.phaseEndsAt - now()) / 1000)) : (seg.durationSeconds || 0);
    setView(`<div data-play-key="${esc(key)}">${head}
      <div class="card elevated mt-16">
        <div class="card-head"><div class="card-title">${icons.play}<span>${esc(seg.title || 'Video segment')}</span></div>
          <span class="pill pill-violet">Video segment</span></div>
        <div class="q-media tl-video"><video src="${esc(seg.url || '')}" autoplay playsinline controls preload="auto"></video></div>
        <div class="center mt-8"><button class="btn btn-ghost btn-sm" type="button" data-video-tap style="display:none">Tap for sound</button></div>
        <div class="quiz-progress-wrap mt-16">
          <div class="quiz-progress-label"><span>Quiz continues in</span><span data-video-left>${remaining}s</span></div>
          <div class="quiz-progress"><div class="quiz-progress-fill" style="width:100%"></div></div>
        </div>
        <div class="hint">Watch the clip — the quiz continues automatically when the segment ends.</div>
      </div>
      ${adSlotHtml(live.ads)}
    </div>`);
    const v = view().querySelector('video');
    const tap = view().querySelector('[data-video-tap]');
    if (v) {
      v.play().catch(() => {
        v.muted = true;
        v.play().catch(() => { /* ignore */ });
        if (tap) tap.style.display = '';
      });
    }
    if (tap) tap.addEventListener('click', () => {
      if (v) { v.muted = false; v.play().catch(() => { /* ignore */ }); }
      tap.style.display = 'none';
    });
  }

  function renderLeaderboardPhase(live, key, head) {
    const q = live.question;
    const qr = live.questionResult;
    const my = live.myAnswer;
    const s = live.session;

    let banner = '';
    if (my && my.submitted) {
      if (my.unanswered) {
        banner = `<div class="result-banner skip">${icons.clock}<div class="grow"><div class="bold">Time ran out</div><div class="muted small">You did not answer this question in time.</div></div><div class="result-points">0 pts</div></div>`;
      } else if (my.correct) {
        banner = `<div class="result-banner ok">${icons.check}<div class="grow"><div class="bold">Correct! ${my.points > 0 ? `+${fmtNum(my.points)} points` : ''}</div><div class="muted small">Answered in ${esc(fmtResponseMs(my.elapsedMs))} · speed bonus included</div></div><div class="result-points">+${fmtNum(my.points || 0)}</div></div>`;
      } else {
        banner = `<div class="result-banner bad">${icons.x}<div class="grow"><div class="bold">Not quite right</div><div class="muted small">The correct answer is shown below. ${my.points > 0 ? `You earned +${fmtNum(my.points)} points.` : '0 points this round.'}</div></div><div class="result-points">+${fmtNum(my.points || 0)}</div></div>`;
      }
    } else if (!live.joined) {
      banner = `<div class="result-banner skip">${icons.info}<div class="grow"><div class="bold">You are not playing this quiz</div><div class="muted small">This is the live leaderboard — join the next quiz when the host opens it.</div></div></div>`;
    }

    let reveal = '';
    if (q && qr) {
      const correctSet = new Set(qr.correctOptionIds || []);
      const mine = new Set((my && my.selectedOptionIds) || []);
      const optsHtml = (q.type === 'text')
        ? `<div class="answer-reveal"><div class="field-label">Correct answer</div><div class="bold" style="font-size:1.1rem">${esc(qr.correctText || '—')}</div>
           ${qr.acceptedAnswers && qr.acceptedAnswers.length ? `<div class="muted small mt-8">Also accepted: ${qr.acceptedAnswers.map(esc).join(', ')}</div>` : ''}
           ${my && my.submitted && !my.unanswered ? `<div class="muted small mt-8">Your answer: <span class="bold">${esc(my.textAnswer || '—')}</span></div>` : ''}</div>`
        : `<div class="options${(q.options || []).length <= 4 ? ' two-col' : ''}">
            ${(q.options || []).map((o, i) => {
              const isCorrect = correctSet.has(o.id);
              const isMine = mine.has(o.id) && my && my.submitted && !my.unanswered;
              const cls = ['option'];
              if (isCorrect) cls.push('correct');
              if (isMine && !isCorrect) cls.push('wrong');
              if (isMine && isCorrect) cls.push('selected');
              return `<div class="${cls.join(' ')}"><span class="option-key">${String.fromCharCode(65 + i)}</span><span class="option-text">${esc(o.text)}</span></div>`;
            }).join('')}
          </div>`;
      reveal = `<div class="card elevated mt-16">
        <div class="q-head"><span class="q-index">Question ${fmtNum((q.index || 0) + 1)} of ${fmtNum(q.total || s.totalQuestions)}</span>
          <span class="pill pill-violet">${esc(typeLabel(q.type))}</span>
          <span class="pill">${fmtNum(qr.correctCount)} of ${fmtNum(qr.totalParticipants)} correct</span>
          <span class="pill pill-idle">${fmtNum(qr.answeredCount)} of ${fmtNum(qr.totalParticipants)} answered</span></div>
        <div class="q-text">${esc(q.text)}</div>
        ${optsHtml}
      </div>`;
    }

    const perQ = qr && qr.perQuestionLeaderboard ? qr.perQuestionLeaderboard : [];
    const perQCard = perQ.length
      ? `<div class="card elevated mt-16">
          <div class="card-head"><div class="card-title">${icons.bolt}<span>This question's winners</span></div><span class="pill pill-violet">+points for this question</span></div>
          <div class="lb">${perQ.slice(0, 10).map((r) => `
            <div class="lb-row${r.isMe ? ' me' : ''}${r.rank <= 3 ? ` top${r.rank}` : ''}">
              <div class="rank-badge">${fmtNum(r.rank)}</div>
              <div class="avatar sm">${initials(r.name, r.surname)}</div>
              <div class="grow"><div class="lb-name">${esc(fullName(r))}${r.isMe ? '<span class="lb-you">YOU</span>' : ''}</div>
                <div class="lb-sub">${esc(r.tehsil || '')} · ${r.unanswered ? 'no answer' : (r.correct ? `correct in ${esc(fmtResponseMs(r.elapsedMs))}` : 'wrong answer')}</div></div>
              <div class="lb-score">+${fmtNum(r.points || 0)}</div>
            </div>`).join('')}</div>
        </div>`
      : '';

    const overall = leaderboardCardHtml(live, { title: `Overall leaderboard after question ${fmtNum((q ? q.index : 0) + 1)}` });

    setView(`<div data-play-key="${esc(key)}">${head}
      <div class="mt-16">${banner}</div>
      ${reveal}
      ${perQCard}
      ${overall ? `<div class="mt-16">${overall}</div>` : ''}
      <div class="hint mt-16 center">${live.hasNextQuestion ? 'The next question opens automatically in a few seconds — stay on this screen.' : 'Last question done. Final results publish automatically in a few seconds…'}</div>
      ${adSlotHtml(live.ads)}
    </div>`);
  }

  function renderEndedPhase(live, key, head) {
    const s = live.session;
    const my = live.my;
    const podium = live.podium || live.leaderboard.slice(0, live.winnersCount || 5);
    const banner = live.joined && my
      ? `<div class="result-banner ok">${icons.trophy}<div class="grow"><div class="bold">Quiz complete — you finished #${my.rank != null ? fmtNum(my.rank) : '—'} of ${fmtNum(s.participantCount)}</div>
          <div class="muted small">${fmtNum(my.score)} points · ${fmtNum(my.correctCount)} correct · ${fmtNum(my.answeredCount)} answered</div></div>
          <a class="btn btn-primary btn-sm" href="#/history/${encodeURIComponent(s.id)}">View my result</a></div>`
      : `<div class="result-banner skip">${icons.trophy}<div class="grow"><div class="bold">${esc(s.title)} has finished</div><div class="muted small">${fmtNum(s.participantCount)} players took part · ended ${esc(fmtDateTime(s.endedAt))}</div></div>
         ${state.token ? `<a class="btn btn-ghost btn-sm" href="#/history">My history</a>` : `<a class="btn btn-primary btn-sm" href="#/register">Register for next time</a>`}</div>`;
    setView(`<div data-play-key="${esc(key)}">${head}
      <div class="mt-16">${banner}</div>
      <div class="card elevated mt-16">
        <div class="card-head"><div class="card-title">${icons.trophy}<span>Final results · Top ${fmtNum(podium.length)}</span></div><a class="side-link" href="#/leaderboard">Open full leaderboard</a></div>
        ${podiumHtml(podium)}
      </div>
      ${leaderboardCardHtml(live, { title: 'Final leaderboard', rows: live.leaderboard })}
      <div class="center mt-24 row gap-8" style="justify-content:center">
        <a class="btn btn-ghost" href="#/">Back to home</a>
        ${state.token ? '<a class="btn btn-ghost" href="#/history">My history</a>' : ''}
      </div>
      ${adSlotHtml(live.ads)}
    </div>`);
  }

  /* ---------------------------------- leaderboard page ---------------------------------- */
  async function renderLeaderboard() {
    let live;
    if (state.token) {
      if (!state.live) await refreshLive();
      live = state.live;
    } else {
      if (!state.publicLive) {
        try { state.publicLive = await api.get('/api/live/public', { token: null }); } catch { state.publicLive = null; }
      }
      live = state.publicLive;
    }
    const s = live && live.session;
    const key = s ? `lbpage|${s.id}|${live.phase}|${s.currentQuestionIndex}|${live.leaderboard.map((r) => `${r.rank}:${r.score}`).join(',')}|${live.podium.length}|${live.join ? '' : ''}${state.token ? 1 : 0}` : 'lbpage|none';
    if (key === state.lbKey && view() && view().querySelector('[data-lb-page]')) return;
    state.lbKey = key;

    if (!s || live.phase === 'idle') {
      setView(`<div data-lb-page="${esc(key)}">${pageHead('Live leaderboard', 'Scores update automatically after every question.')}
        ${emptyBox(icons.trophy, 'No quiz results yet', 'As soon as the host opens a quiz and reveals a question, the leaderboard appears here live.')}
        <div class="center mt-16"><a class="btn btn-primary" href="#/">Go to home</a></div></div>`);
      return;
    }
    const showBoard = live.phase === 'leaderboard' || live.phase === 'ended' || (live.phase !== 'join' && live.leaderboard.length > 0);
    const titleByPhase = { join: 'Waiting for the quiz to start', lobby: 'Lobby', countdown: 'Quiz starting…', question: 'Question in progress', leaderboard: 'Leaderboard', ended: 'Final leaderboard' };
    const activeQ = s.currentQuestionIndex >= 0 ? s.currentQuestionIndex + 1 : 0;
    setView(`<div data-lb-page="${esc(key)}">
      ${pageHead(s.title, `${phaseLabel(live.phase)}${activeQ ? ` · Question ${activeQ} of ${s.totalQuestions}` : ` · ${s.totalQuestions} questions`} · ${fmtNum(s.participantCount)} players`, `${live.phase === 'ended' ? '' : (state.token ? `<a class="btn btn-primary" href="#/play">${live.joined ? 'Open quiz' : 'Join quiz'}</a>` : `<a class="btn btn-primary" href="#/register">Register to play</a>`)}`)}
      ${live.phase === 'ended' && live.podium.length ? `<div class="card elevated"><div class="card-head"><div class="card-title">${icons.trophy}<span>Winners</span></div><span class="pill pill-violet">Top ${fmtNum(live.podium.length)}</span></div>${podiumHtml(live.podium)}</div>` : ''}
      ${showBoard && live.leaderboard.length
        ? leaderboardCardHtml(live, { title: live.phase === 'ended' ? 'Final leaderboard' : 'Live leaderboard' })
        : emptyBox(icons.trophy, titleByPhase[live.phase] || 'Waiting', live.phase === 'join' ? 'Scores will appear as soon as the first question is revealed.' : 'The leaderboard appears live after the first question is revealed.')}
      ${live.phase === 'ended' && state.token && live.joined ? `<div class="center mt-16"><a class="btn btn-ghost" href="#/history/${encodeURIComponent(s.id)}">View my full result</a></div>` : ''}
    </div>`);
  }

  /* ---------------------------------- history ---------------------------------- */
  async function renderHistory(seq) {
    const v = view();
    setView(spinnerBox('Loading your quiz history…'));
    let data;
    try {
      data = await api.get('/api/me/history');
    } catch (e) {
      if (seq !== state.renderSeq) return;
      setView(`${emptyBox(icons.warn, 'Could not load history', e.message || 'Please try again.')}
        <div class="center mt-16"><button class="btn btn-primary" type="button" data-retry>Try again</button></div>`);
      const b = view().querySelector('[data-retry]');
      if (b) b.addEventListener('click', () => renderView());
      return;
    }
    if (seq !== state.renderSeq) return;
    const st = data.stats || {};
    const attempts = data.attempts || [];
    const statCard = (label, value, hint) => `<div class="stat"><div class="stat-label">${esc(label)}</div><div class="stat-value">${value}</div>${hint ? `<div class="stat-hint">${esc(hint)}</div>` : ''}</div>`;
    const rows = attempts.length
      ? attempts.map((a) => `<a class="card qz-row" href="#/history/${encodeURIComponent(a.sessionId)}" data-attempt="${esc(a.sessionId)}">
          <div class="grow">
            <div class="qz-title">${esc(a.title)}</div>
            <div class="qz-meta muted small">${esc(fmtDateTime(a.endedAt))} · ${fmtNum(a.correctCount)} / ${fmtNum(a.totalQuestions)} correct · ${fmtNum(a.answeredCount)} answered</div>
          </div>
          <div class="right">
            <div class="bold" style="font-size:1.15rem">${fmtNum(a.score)} <span class="small muted">pts</span></div>
            <div class="muted small">Rank ${a.rank != null ? `#${fmtNum(a.rank)}` : '—'} of ${fmtNum(a.totalParticipants)}</div>
          </div>
        </a>`).join('')
      : `${emptyBox(icons.history, 'No quiz attempts yet', 'Play a live quiz and your full attempt history will appear here.')}
         <div class="center mt-16"><a class="btn btn-primary" href="#/play">${icons.play}<span>Go to live quiz</span></a></div>`;
    setView(`
      ${pageHead('My quiz history', 'Every quiz you have played, with your rank and score.')}
      <div class="grid grid-4">
        ${statCard('Quizzes played', fmtNum(st.quizzesPlayed || 0))}
        ${statCard('Total score', fmtNum(st.totalScore || 0), 'All quizzes combined')}
        ${statCard('Best score', fmtNum(st.bestScore || 0), 'Single quiz best')}
        ${statCard('Wins', fmtNum(st.wins || 0), st.bestRank ? `Best rank #${fmtNum(st.bestRank)}` : 'Rank #1 finishes')}
      </div>
      <div class="stack mt-24">
        <div class="card-head"><div class="card-title">${icons.history}<span>Past attempts</span></div><span class="pill">${fmtNum(attempts.length)} attempt${attempts.length === 1 ? '' : 's'}</span></div>
        ${rows}
      </div>`);
  }

  async function renderHistoryDetail(seq, sessionId) {
    let id;
    try { id = decodeURIComponent(sessionId || ''); } catch { id = sessionId || ''; }
    if (!id) { go('/history'); return; }
    setView(spinnerBox('Loading your result…'));
    let data;
    try {
      data = await api.get(`/api/me/history/${encodeURIComponent(id)}`);
    } catch (e) {
      if (seq !== state.renderSeq) return;
      setView(`${emptyBox(icons.warn, 'Result not found', e.message || 'This quiz attempt could not be loaded.')}
        <div class="center mt-16"><a class="btn btn-primary" href="#/history">Back to history</a></div>`);
      return;
    }
    if (seq !== state.renderSeq) return;
    const a = data.attempt || {};
    const questions = data.questions || [];
    const correctChoices = (q) => new Set(q.correctOptionIds || []);
    const qHtml = questions.map((q) => {
      const ya = q.yourAnswer;
      const isCorrect = ya && ya.submitted && !ya.unanswered && ya.correct;
      const skipped = !ya || ya.unanswered || !ya.submitted;
      const tag = skipped
        ? `<span class="review-tag skip">Not answered</span>`
        : isCorrect ? `<span class="review-tag ok">Correct · +${fmtNum(ya.points)}</span>` : `<span class="review-tag bad">Incorrect · +${fmtNum(ya.points || 0)}</span>`;
      const cSet = correctChoices(q);
      const mine = new Set((ya && ya.selectedOptionIds) || []);
      let body;
      if (q.type === 'text') {
        body = `<div class="checkline muted small">Correct answer: <span class="bold">${esc(q.correctText || '—')}</span></div>
          ${ya && ya.submitted && !ya.unanswered ? `<div class="checkline muted small">Your answer: <span class="bold">${esc(ya.textAnswer || '—')}</span></div>` : ''}`;
      } else {
        body = `<div class="options" style="margin-top:10px">
          ${(q.options || []).map((o) => {
            const right = cSet.has(o.id);
            const picked = mine.has(o.id) && ya && ya.submitted && !ya.unanswered;
            const cls = ['option'];
            if (right) cls.push('correct');
            if (picked && !right) cls.push('wrong');
            return `<div class="${cls.join(' ')}"><span class="option-text">${esc(o.text)}</span>${picked ? '<span class="pill pill-violet">Your pick</span>' : ''}</div>`;
          }).join('')}
        </div>`;
      }
      return `<div class="review-q">
        <div class="between gap-8">
          <div class="row gap-8"><span class="q-index">Q${fmtNum(q.index + 1)}</span><span class="pill pill-violet">${esc(typeLabel(q.type))}</span><span class="pill">${fmtNum(q.points)} pts</span></div>
          ${tag}
        </div>
        <div class="q-preview-text bold mt-8" style="font-size:1.02rem">${esc(q.text)}</div>
        ${body}
        <div class="muted tiny mt-8">${ya && ya.submitted && !ya.unanswered ? `Answered in ${esc(fmtResponseMs(ya.elapsedMs))}` : 'No answer recorded'}${ya && ya.fraction ? ` · ${Math.round(ya.fraction * 100)}% credit` : ''}</div>
      </div>`;
    }).join('');

    const board = data.leaderboard || [];
    setView(`
      ${pageHead(a.title || 'Quiz result', `${fmtDateTime(a.endedAt)} · ${fmtNum(a.totalParticipants || 0)} participants`, `<a class="btn btn-ghost" href="#/history">${icons.history}<span>All attempts</span></a>`)}
      <div class="grid grid-4">
        <div class="stat"><div class="stat-label">Your score</div><div class="stat-value">${fmtNum(a.score)}</div><div class="stat-hint">${fmtNum(a.correctCount)} of ${fmtNum(a.totalQuestions)} correct</div></div>
        <div class="stat"><div class="stat-label">Rank</div><div class="stat-value">${a.rank != null ? `#${fmtNum(a.rank)}` : '—'}</div><div class="stat-hint">of ${fmtNum(a.totalParticipants || 0)} players</div></div>
        <div class="stat"><div class="stat-label">Answered</div><div class="stat-value">${fmtNum(a.answeredCount)}<span class="small muted"> / ${fmtNum(a.totalQuestions)}</span></div><div class="stat-hint">questions attempted</div></div>
        <div class="stat"><div class="stat-label">Total time</div><div class="stat-value">${esc(fmtResponseMs(a.totalResponseMs || 0))}</div><div class="stat-hint">across answered questions</div></div>
      </div>
      ${data.podium && data.podium.length ? `<div class="card elevated mt-24"><div class="card-head"><div class="card-title">${icons.trophy}<span>Winners</span></div><span class="pill pill-violet">Top ${fmtNum(data.podium.length)}</span></div>${podiumHtml(data.podium)}</div>` : ''}
      <div class="card elevated mt-24">
        <div class="card-head"><div class="card-title">${icons.list}<span>Question review</span></div><span class="pill">${fmtNum(questions.length)} questions</span></div>
        ${qHtml}
      </div>
      <div class="card elevated mt-24">
        <div class="card-head"><div class="card-title">${icons.trophy}<span>Final leaderboard</span></div><span class="pill">${fmtNum(board.length)} players</span></div>
        <div class="lb">${board.map((r) => lbRowHtml(r)).join('')}</div>
      </div>`);
  }

  /* ---------------------------------- profile ---------------------------------- */
  async function renderProfile(seq) {
    setView(spinnerBox('Loading your profile…'));
    let me;
    try {
      me = await api.get('/api/me');
    } catch (e) {
      if (seq !== state.renderSeq) return;
      setView(`${emptyBox(icons.warn, 'Could not load your profile', e.message || 'Please try again.')}
        <div class="center mt-16"><button class="btn btn-primary" type="button" data-retry>Try again</button></div>`);
      const b = view().querySelector('[data-retry]');
      if (b) b.addEventListener('click', () => renderView());
      return;
    }
    if (seq !== state.renderSeq) return;
    state.me = me;
    state.user = me.user;
    setCachedUser(me.user);
    const u = me.user;
    const st = me.stats || {};
    const active = me.activeSession;
    const tList = tehsils();
    const options = tList.map((t) => `<option value="${esc(t)}"${t === u.tehsil ? ' selected' : ''}>${esc(t)}</option>`).join('');
    setView(`
      ${pageHead('My profile', 'Your details, quiz record and account options.')}
      <div class="grid grid-2" style="align-items:start">
        <div class="card elevated">
          <div class="row gap-16">
            <span class="avatar lg">${initials(u.name, u.surname)}</span>
            <div class="grow">
              <div class="bold" style="font-size:1.25rem">${esc(fullName(u))}</div>
              <div class="muted small mono">${esc(prettyMobile(u.mobile))}</div>
              <div class="muted small">${esc(prettyTehsil(u.tehsil))} · joined ${esc(fmtDate(u.createdAt))}</div>
            </div>
          </div>
          <div class="grid grid-2 mt-24">
            <div class="stat"><div class="stat-label">Quizzes played</div><div class="stat-value">${fmtNum(st.quizzesPlayed || 0)}</div></div>
            <div class="stat"><div class="stat-label">Total score</div><div class="stat-value">${fmtNum(st.totalScore || 0)}</div></div>
            <div class="stat"><div class="stat-label">Best score</div><div class="stat-value">${fmtNum(st.bestScore || 0)}</div></div>
            <div class="stat"><div class="stat-label">Wins</div><div class="stat-value">${fmtNum(st.wins || 0)}</div><div class="stat-hint">${st.bestRank ? `Best rank #${fmtNum(st.bestRank)}` : 'No podium yet'}</div></div>
            <div class="stat"><div class="stat-label">Correct answers</div><div class="stat-value">${fmtNum(st.totalCorrect || 0)}</div><div class="stat-hint">of ${fmtNum(st.totalAnswered || 0)} attempted</div></div>
            <div class="stat"><div class="stat-label">Rank</div><div class="stat-value">${st.bestRank ? `#${fmtNum(st.bestRank)}` : '—'}</div><div class="stat-hint">best finish</div></div>
          </div>
          <div class="action-row mt-24">
            <a class="btn btn-ghost" href="#/history">${icons.history}<span>My history</span></a>
            ${active ? `<a class="btn btn-primary" href="#/play">${icons.play}<span>${active.joined ? 'Open live quiz' : 'Join live quiz'}</span></a>` : ''}
          </div>
        </div>
        <div class="stack">
          <div class="card elevated">
            <div class="card-title">${icons.edit}<span>Edit details</span></div>
            <form class="form mt-8" data-profile-form novalidate>
              <div class="grid grid-2">
                <div class="field"><label class="field-label" for="p-name">First name</label><input id="p-name" class="input" type="text" maxlength="40" value="${esc(u.name || '')}" /></div>
                <div class="field"><label class="field-label" for="p-surname">Surname</label><input id="p-surname" class="input" type="text" maxlength="40" value="${esc(u.surname || '')}" /></div>
              </div>
              <div class="field"><label class="field-label" for="p-tehsil">Tehsil</label><select id="p-tehsil" class="input">${options}</select></div>
              <div class="field"><label class="field-label">Mobile</label><div class="row gap-8"><span class="pill mono">${esc(prettyMobile(u.mobile))}</span><span class="muted small">Verified — mobile number cannot be changed.</span></div></div>
              <div class="form-error"></div>
              <button class="btn btn-primary" type="submit">${icons.check}<span>Save changes</span></button>
            </form>
          </div>
          <div class="card">
            <div class="card-title">${icons.shield}<span>Account</span></div>
            <p class="muted small">Signed in on this device with your mobile number and OTP. Sign out to remove the session from this browser.</p>
            <button class="btn btn-danger" type="button" data-profile-logout>${icons.logout}<span>Sign out</span></button>
          </div>
        </div>
      </div>`);
    const v = view();
    const form = v.querySelector('[data-profile-form]');
    const errBox = form.querySelector('.form-error');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      showErr(errBox, '');
      const name = form.querySelector('#p-name').value.trim().replace(/\s+/g, ' ');
      const surname = form.querySelector('#p-surname').value.trim().replace(/\s+/g, ' ');
      const tehsil = form.querySelector('#p-tehsil').value;
      if (name.length < 2) { showErr(errBox, 'Enter your first name (at least 2 characters).'); return; }
      if (surname.length < 2) { showErr(errBox, 'Enter your surname (at least 2 characters).'); return; }
      if (!tehsil) { showErr(errBox, 'Select your tehsil.'); return; }
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const res = await api.patch('/api/me', { name, surname, tehsil });
        state.user = res.user;
        setCachedUser(res.user);
        state.shellDirty = true;
        toast('Profile updated.', 'success');
        render();
      } catch (err2) {
        btn.disabled = false;
        showErr(errBox, err2.message || 'Could not save your changes.');
      }
    });
    v.querySelector('[data-profile-logout]').addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Sign out?', message: 'You will need your mobile OTP again to log back in.', confirmLabel: 'Sign out', danger: true });
      if (ok) doLogout(false);
    });
  }

  /* ---------------------------------- lifecycle ---------------------------------- */
  return {
    mount() {
      window.addEventListener('hashchange', this._onHash = () => { render(); });
      startTicker();
      if (state.token) connectStream();
      render(true);
      // Pull a fresh live state when the tab regains focus.
      this._onVis = () => {
        if (document.visibilityState === 'visible' && state.token && !state.destroyed) refreshLive();
      };
      document.addEventListener('visibilitychange', this._onVis);
    },
    render() { render(); },
    destroy() {
      state.destroyed = true;
      if (this._onHash) window.removeEventListener('hashchange', this._onHash);
      if (this._onVis) document.removeEventListener('visibilitychange', this._onVis);
      if (state.stream) { try { state.stream.close(); } catch { /* ignore */ } }
      if (state.tickTimer) clearInterval(state.tickTimer);
      if (state.publicTimer) clearInterval(state.publicTimer);
      state.stream = null;
      state.tickTimer = null;
      state.publicTimer = null;
    }
  };
}
