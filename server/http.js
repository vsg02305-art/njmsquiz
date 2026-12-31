import { store } from './store.js';
import { verifyToken } from './auth.js';
import { QuizError } from './quiz.js';

export class ApiError extends Error {
  constructor(message, status = 400, extra = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.extra = extra;
  }
}

export function wrap(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

export function bearerToken(req) {
  const header = req.get('authorization') || '';
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return '';
}

export function requireUser(req, res, next) {
  const payload = verifyToken(bearerToken(req));
  if (!payload || payload.role !== 'user') return next(new ApiError('Please log in to continue.', 401));
  const user = store.db().users.find((u) => u.id === payload.sub);
  if (!user) return next(new ApiError('Your account was not found. Please log in again.', 401));
  req.user = user;
  return next();
}

export function requireAdmin(req, res, next) {
  const payload = verifyToken(bearerToken(req));
  if (!payload || payload.role !== 'admin') return next(new ApiError('Admin login required.', 401));
  req.admin = payload;
  return next();
}

export function streamUserAuth(req, res, next) {
  const payload = verifyToken(String(req.query.token || ''));
  if (!payload || payload.role !== 'user') return next(new ApiError('Please log in to continue.', 401));
  const user = store.db().users.find((u) => u.id === payload.sub);
  if (!user) return next(new ApiError('Your account was not found. Please log in again.', 401));
  req.user = user;
  return next();
}

export function streamAdminAuth(req, res, next) {
  const payload = verifyToken(String(req.query.token || ''));
  if (!payload || payload.role !== 'admin') return next(new ApiError('Admin login required.', 401));
  req.admin = payload;
  return next();
}

const buckets = new Map();

export function rateLimit(name, key, max, windowMs) {
  const now = Date.now();
  const id = `${name}:${key}`;
  let entry = buckets.get(id);
  if (!entry || entry.resetAt < now) {
    entry = { count: 0, resetAt: now + windowMs };
    buckets.set(id, entry);
  }
  entry.count += 1;
  return entry.count <= max;
}

export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  if (err instanceof ApiError || err instanceof QuizError) {
    const payload = { error: err.message };
    if (err.extra) Object.assign(payload, err.extra);
    return res.status(err.status || 400).json(payload);
  }
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body.' });
  if (err?.name === 'MulterError') {
    return res.status(400).json({
      error: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large. Maximum allowed size is 25 MB.' : 'File upload failed. Please try again.'
    });
  }
  if (err?.status === 404 || err?.statusCode === 404) return res.status(404).json({ error: 'Not found.' });
  console.error('[njms-quiz] Unhandled error:', err);
  return res.status(500).json({ error: 'Something went wrong. Please try again.' });
}
