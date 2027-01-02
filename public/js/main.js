// Entry point: routes between the participant app and the host admin panel.
import { createUserApp } from './app.js';
import { createAdminApp } from './admin.js';

// Keep the quiz window locked against pinch / double-tap / ctrl+wheel zoom.
const stopZoom = (e) => { if (e.cancelable) e.preventDefault(); };
document.addEventListener('gesturestart', stopZoom, { passive: false });
document.addEventListener('gesturechange', stopZoom, { passive: false });
document.addEventListener('touchmove', (e) => { if (e.touches && e.touches.length > 1) stopZoom(e); }, { passive: false });
let lastTouchEnd = 0;
document.addEventListener('touchend', (e) => {
  const t = Date.now();
  if (t - lastTouchEnd <= 320 && e.cancelable) e.preventDefault();
  lastTouchEnd = t;
}, { passive: false });
window.addEventListener('wheel', (e) => { if (e.ctrlKey) stopZoom(e); }, { passive: false });

const root = document.getElementById('root');
let active = null; // { kind: 'user'|'admin', app }

function isAdminHash() {
  const h = location.hash || '';
  return h === '#/admin' || h.startsWith('#/admin/') || h.startsWith('#/admin?');
}

function mount() {
  const wantAdmin = isAdminHash();
  const kind = wantAdmin ? 'admin' : 'user';
  if (active && active.kind !== kind) {
    try { if (typeof active.app.destroy === 'function') active.app.destroy(); } catch { /* ignore */ }
    active = null;
    root.innerHTML = '';
  }
  if (!active) {
    active = { kind, mounted: false, app: kind === 'admin' ? createAdminApp(root) : createUserApp(root) };
  }
  try {
    if (!active.mounted && typeof active.app.mount === 'function') {
      active.mounted = true;
      active.app.mount();
    } else {
      active.app.render();
    }
  } catch (err) {
    console.error('[njms-quiz] render error:', err);
    root.innerHTML = '<div class="page narrow"><div class="card"><h2>Something went wrong</h2><p class="muted">Please reload the page and try again.</p></div></div>';
  }
}

window.addEventListener('hashchange', mount);
mount();
