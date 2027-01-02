// Thin fetch wrapper for the NJMS Quiz Up API.
const USER_TOKEN_KEY = 'njms.user.token';
const ADMIN_TOKEN_KEY = 'njms.admin.token';
const USER_KEY = 'njms.user';

function readStorage(key) {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}
function writeStorage(key, value) {
  try {
    if (value == null || value === '') localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* storage unavailable */ }
}

export function getUserToken() { return readStorage(USER_TOKEN_KEY); }
export function setUserToken(token) { writeStorage(USER_TOKEN_KEY, token); }
export function clearUserToken() { writeStorage(USER_TOKEN_KEY, ''); writeStorage(USER_KEY, ''); }
export function getCachedUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
export function setCachedUser(user) {
  writeStorage(USER_KEY, user ? JSON.stringify(user) : '');
}

export function getAdminToken() { return readStorage(ADMIN_TOKEN_KEY); }
export function setAdminToken(token) { writeStorage(ADMIN_TOKEN_KEY, token); }
export function clearAdminToken() { writeStorage(ADMIN_TOKEN_KEY, ''); }

export class ApiError extends Error {
  constructor(message, status = 0, data = null) {
    super(message || 'Request failed.');
    this.name = 'ApiError';
    this.status = status;
    this.data = data || {};
  }
}

let onUnauthorized = null;
export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }

// Server clock offset estimate, latency-compensated using the midpoint of each request.
let serverClockOffset = 0;
export function getServerClockOffset() { return serverClockOffset; }
export function serverNow() { return Date.now() + serverClockOffset; }
function sampleServerClock(data, startedAt, receivedAt) {
  const st = Number(data && data.serverTime);
  if (!Number.isFinite(st) || st <= 0) return;
  const rtt = Math.max(0, receivedAt - startedAt);
  const midpoint = startedAt + rtt / 2;
  serverClockOffset = st - midpoint;
}

function buildUrl(path, query) {
  if (!query) return path;
  const parts = [];
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  }
  return parts.length ? `${path}?${parts.join('&')}` : path;
}

async function request(path, { method = 'GET', body, query, admin = false, token, form = false } = {}) {
  const authToken = token !== undefined ? token : (admin ? getAdminToken() : getUserToken());
  const headers = { Accept: 'application/json' };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  let payload;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  const startedAt = Date.now();
  try {
    res = await fetch(buildUrl(path, query), { method, headers, body: payload, credentials: 'same-origin' });
  } catch (err) {
    throw new ApiError('Network problem — could not reach the quiz server. Check your connection and try again.', 0);
  }
  const receivedAt = Date.now();
  const ct = res.headers.get('content-type') || '';
  let data = null;
  if (ct.includes('application/json')) {
    try { data = await res.json(); } catch { data = null; }
  } else if (!res.ok) {
    try { data = await res.text(); } catch { data = null; }
  }
  if (data && typeof data === 'object') sampleServerClock(data, startedAt, receivedAt);
  if (!res.ok) {
    const message = (data && typeof data === 'object' && data.error) || `Request failed (${res.status}).`;
    if (res.status === 401 && typeof onUnauthorized === 'function') {
      try { onUnauthorized({ admin, path }); } catch { /* ignore */ }
    }
    throw new ApiError(message, res.status, data && typeof data === 'object' ? data : {});
  }
  return data;
}

export const api = {
  get: (path, opts = {}) => request(path, { ...opts, method: 'GET' }),
  post: (path, body, opts = {}) => request(path, { ...opts, method: 'POST', body: body === undefined ? {} : body }),
  put: (path, body, opts = {}) => request(path, { ...opts, method: 'PUT', body: body === undefined ? {} : body }),
  patch: (path, body, opts = {}) => request(path, { ...opts, method: 'PATCH', body: body === undefined ? {} : body }),
  del: (path, opts = {}) => request(path, { ...opts, method: 'DELETE' }),
  upload: (path, file, opts = {}) => {
    const fd = new FormData();
    fd.append('file', file);
    return request(path, { ...opts, method: 'POST', body: fd });
  },
  streamUrl: (path, admin = false) => {
    const token = admin ? getAdminToken() : getUserToken();
    return buildUrl(path, { token });
  }
};

/**
 * Open an SSE stream authenticated with the bearer token as a query parameter.
 * `events` maps named SSE events (e.g. { state: fn, broadcast: fn }) to handlers.
 */
export function openStream(path, { admin = false, token, events = {}, onEvent, onStatus } = {}) {
  const authToken = token !== undefined ? token : (admin ? getAdminToken() : getUserToken());
  if (!authToken || typeof EventSource === 'undefined') return null;
  const url = buildUrl(path, { token: authToken });
  const es = new EventSource(url, { withCredentials: true });
  es.onopen = () => { if (onStatus) onStatus('open'); };
  es.onerror = () => { if (onStatus) onStatus('error'); };
  const parse = (ev) => {
    try { return JSON.parse(ev.data); } catch { return null; }
  };
  if (onEvent) {
    es.onmessage = (ev) => {
      const data = parse(ev);
      if (data !== null) onEvent(data, ev.type || 'message');
    };
  }
  for (const [name, handler] of Object.entries(events)) {
    if (typeof handler !== 'function') continue;
    es.addEventListener(name, (ev) => {
      const data = parse(ev);
      if (data !== null) handler(data, name);
    });
  }
  return es;
}
