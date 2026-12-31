// Entry point: routes between the participant app and the host admin panel.
import { createUserApp } from './app.js';
import { createAdminApp } from './admin.js';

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
    active = { kind, app: kind === 'admin' ? createAdminApp(root) : createUserApp(root) };
  }
  try {
    active.app.render();
  } catch (err) {
    console.error('[njms-quiz] render error:', err);
    root.innerHTML = '<div class="page narrow"><div class="card"><h2>Something went wrong</h2><p class="muted">Please reload the page and try again.</p></div></div>';
  }
}

window.addEventListener('hashchange', mount);
mount();
