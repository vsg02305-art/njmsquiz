// Shared UI helpers: escaping, icons, toasts, modals, formatters.
const ESC_RE = /[&<>"']/g;
const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function esc(value) {
  return String(value ?? '').replace(ESC_RE, (c) => ESC_MAP[c]);
}
export function attr(value) { return esc(value); }

// NJMS Quiz Up game-show logo (quiz buzzer / magnifier Q badge with marquee dots).
export const quizLogo = `<svg class="logo-svg" viewBox="0 0 64 64" role="img" aria-label="NJMS Quiz Up logo">
  <defs>
    <linearGradient id="njmsLogoGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#d9ff00"/>
      <stop offset="1" stop-color="#f59f0a"/>
    </linearGradient>
  </defs>
  <rect x="3" y="3" width="58" height="58" rx="15" fill="url(#njmsLogoGrad)"/>
  <rect x="7.5" y="7.5" width="49" height="49" rx="11" fill="none" stroke="rgba(0,0,0,0.35)" stroke-width="1.8" stroke-dasharray="4 4"/>
  <circle cx="32" cy="29" r="15.5" fill="#121212"/>
  <circle cx="32" cy="29" r="15.5" fill="none" stroke="#d9ff00" stroke-width="2.6"/>
  <text x="32" y="36.5" text-anchor="middle" font-family="Inter, Arial, Helvetica, sans-serif" font-size="20" font-weight="900" fill="#d9ff00">Q</text>
  <path d="M41.5 38.5 L49 46" stroke="#d9ff00" stroke-width="4.6" stroke-linecap="round"/>
  <circle cx="14" cy="52" r="2.4" fill="#121212"/>
  <circle cx="32" cy="52" r="2.4" fill="#121212"/>
  <circle cx="50" cy="52" r="2.4" fill="#121212"/>
</svg>`;

// Custom logo uploaded from the admin panel, falling back to the built-in badge.
export function brandLogo(logoUrl) {
  const src = String(logoUrl || '').trim();
  if (!src) return quizLogo;
  return `<img class="logo-svg logo-img" src="${esc(src)}" alt="NJMS Quiz Up logo" />`;
}

const P = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
export const icons = {
  play: `<svg class="icon" viewBox="0 0 24 24" ${P}><polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none"/></svg>`,
  trophy: `<svg class="icon" viewBox="0 0 24 24" ${P}><path d="M8 21h8"/><path d="M12 17v4"/><path d="M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M7 6H4a2 2 0 0 0 0 4h3"/><path d="M17 6h3a2 2 0 0 1 0 4h-3"/></svg>`,
  history: `<svg class="icon" viewBox="0 0 24 24" ${P}><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v4h4"/><path d="M12 7v5l3 2"/></svg>`,
  user: `<svg class="icon" viewBox="0 0 24 24" ${P}><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>`,
  users: `<svg class="icon" viewBox="0 0 24 24" ${P}><circle cx="9" cy="8" r="3.5"/><path d="M2 20a7 7 0 0 1 14 0"/><path d="M16 5a3.5 3.5 0 0 1 0 7"/><path d="M18 14a6 6 0 0 1 4 6"/></svg>`,
  list: `<svg class="icon" viewBox="0 0 24 24" ${P}><path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1" fill="currentColor"/><circle cx="3.5" cy="12" r="1" fill="currentColor"/><circle cx="3.5" cy="18" r="1" fill="currentColor"/></svg>`,
  live: `<svg class="icon" viewBox="0 0 24 24" ${P}><circle cx="12" cy="12" r="2.5" fill="currentColor"/><path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9"/><path d="M4.5 4.5a10.6 10.6 0 0 0 0 15M19.5 4.5a10.6 10.6 0 0 1 0 15"/></svg>`,
  megaphone: `<svg class="icon" viewBox="0 0 24 24" ${P}><path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z"/><path d="M15 8.5a5 5 0 0 1 0 7"/><path d="M18 6a8.5 8.5 0 0 1 0 12"/></svg>`,
  image: `<svg class="icon" viewBox="0 0 24 24" ${P}><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M4 17l5-5 3.5 3.5L16 12l4 4.5"/></svg>`,
  settings: `<svg class="icon" viewBox="0 0 24 24" ${P}><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>`,
  logout: `<svg class="icon" viewBox="0 0 24 24" ${P}><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>`,
  plus: `<svg class="icon" viewBox="0 0 24 24" ${P}><path d="M12 5v14M5 12h14"/></svg>`,
  trash: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><path d="M4 7h16"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="M6 7l1 13h10l1-13"/></svg>`,
  edit: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><path d="M4 20h4l10-10-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>`,
  up: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><path d="M6 15l6-6 6 6"/></svg>`,
  down: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><path d="M6 9l6 6 6-6"/></svg>`,
  check: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><path d="M4 12.5l5 5L20 6.5"/></svg>`,
  x: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><path d="M6 6l12 12M18 6L6 18"/></svg>`,
  info: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.5" r="0.8" fill="currentColor"/></svg>`,
  warn: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><path d="M12 3l10 18H2L12 3z"/><path d="M12 10v4"/><circle cx="12" cy="17.5" r="0.8" fill="currentColor"/></svg>`,
  clock: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
  send: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><path d="M21 3L10 14"/><path d="M21 3l-7 18-4-7-7-4 18-7z"/></svg>`,
  download: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><path d="M12 4v11"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/></svg>`,
  upload: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><path d="M12 16V5"/><path d="M7 9l5-5 5 5"/><path d="M4 20h16"/></svg>`,
  eye: `<svg class="icon sm" viewBox="0 0 24 24" ${P}><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>`,
  bolt: `<svg class="icon" viewBox="0 0 24 24" ${P}><path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z"/></svg>`,
  shield: `<svg class="icon" viewBox="0 0 24 24" ${P}><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>`
};

export function initials(name, surname) {
  const a = String(name || '').trim().charAt(0);
  const b = String(surname || '').trim().charAt(0);
  return esc((a + b).toUpperCase() || '?');
}

export function fullName(p) {
  return [p?.name, p?.surname].filter(Boolean).join(' ').trim() || 'Participant';
}

export function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-IN');
}

export function fmtDate(ts) {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch { return '—'; }
}

export function fmtDateTime(ts) {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch { return '—'; }
}

export function fmtResponseMs(ms) {
  if (ms == null) return '—';
  const n = Number(ms);
  if (!Number.isFinite(n)) return '—';
  return n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${Math.round(n)}ms`;
}

/* ---------- toasts ---------- */
let toastWrap = null;
function ensureToastWrap() {
  if (!toastWrap || !document.body.contains(toastWrap)) {
    toastWrap = document.createElement('div');
    toastWrap.className = 'toast-wrap';
    document.body.appendChild(toastWrap);
  }
  return toastWrap;
}
export function toast(message, type = 'info', timeout = 4500) {
  const wrap = ensureToastWrap();
  const node = document.createElement('div');
  node.className = `toast toast-${type}`;
  const ico = type === 'success' ? icons.check : type === 'danger' ? icons.warn : type === 'warning' ? icons.warn : icons.info;
  node.innerHTML = `<span class="toast-icon">${ico}</span><div class="toast-body"></div><button class="toast-close" type="button" aria-label="Dismiss">&times;</button>`;
  node.querySelector('.toast-body').textContent = message;
  const remove = () => {
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 220);
  };
  node.querySelector('.toast-close').addEventListener('click', remove);
  wrap.appendChild(node);
  if (timeout > 0) setTimeout(remove, timeout);
  return remove;
}

/* ---------- modals ---------- */
export function openModal(html, { wide = false } = {}) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(); });
  backdrop.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  document.body.appendChild(backdrop);
  const first = backdrop.querySelector('input, select, textarea, button:not([data-close])');
  if (first) setTimeout(() => { try { first.focus(); } catch { /* ignore */ } }, 30);
  return { backdrop, root: backdrop.querySelector('.modal'), close };
}

export function confirmDialog({ title = 'Are you sure?', message = '', confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const dlg = openModal(`
      <div class="modal-head">
        <h3 class="modal-title">${esc(title)}</h3>
        <button class="icon-btn" data-close type="button" aria-label="Close">${icons.x}</button>
      </div>
      <p class="muted" style="margin:0">${esc(message)}</p>
      <div class="modal-foot">
        <button class="btn btn-ghost" data-close type="button">Cancel</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok type="button">${esc(confirmLabel)}</button>
      </div>`);
    let done = false;
    const finish = (val) => { if (done) return; done = true; dlg.close(); resolve(val); };
    dlg.root.querySelector('[data-ok]').addEventListener('click', () => finish(true));
    dlg.backdrop.addEventListener('mousedown', (e) => { if (e.target === dlg.backdrop) finish(false); });
    dlg.root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => finish(false)));
  });
}

export function spinnerBox(text = 'Loading…') {
  return `<div class="loading-box"><div class="spinner"></div><div>${esc(text)}</div></div>`;
}

export function emptyBox(icon, title, text) {
  return `<div class="empty"><div class="empty-icon">${icon}</div><div class="empty-title">${esc(title)}</div><div>${esc(text)}</div></div>`;
}

/** Helper to show/hide a form error box inside a container. */
export function setFormError(container, message) {
  const box = container.querySelector('.form-error');
  if (!box) return;
  if (message) { box.textContent = message; box.classList.add('show'); }
  else { box.textContent = ''; box.classList.remove('show'); }
}
export function setFormSuccess(container, message) {
  const box = container.querySelector('.form-success');
  if (!box) return;
  if (message) { box.textContent = message; box.classList.add('show'); }
  else { box.textContent = ''; box.classList.remove('show'); }
}

/** Disable a button while an async action runs. */
export async function withBusy(button, fn) {
  if (!button) return fn();
  const original = button.innerHTML;
  button.disabled = true;
  button.innerHTML = `<span class="spinner sm"></span><span>Please wait…</span>`;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.innerHTML = original;
  }
}

export function typeLabel(type) {
  return ({
    single: 'Single choice', multiple: 'Multiple select', truefalse: 'True / False',
    image: 'Photo question', video: 'Video question', text: 'Typed answer'
  })[type] || type;
}
