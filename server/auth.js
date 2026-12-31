import crypto from 'node:crypto';
import { store, newId } from './store.js';

export const TEHSILS = [
  'Nagpur Urban',
  'Nagpur Rural',
  'Kamptee',
  'Hingna',
  'Katol',
  'Narkhed',
  'Kalmeshwar',
  'Savner',
  'Parseoni',
  'Ramtek',
  'Mouda',
  'Umred',
  'Kuhi',
  'Bhiwapur'
];

const USER_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ADMIN_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
export const OTP_TTL_SECONDS = Math.max(30, Number(process.env.OTP_TTL_SECONDS) || 300);
export const OTP_RESEND_SECONDS = Math.max(10, Number(process.env.OTP_RESEND_SECONDS) || 30);
const OTP_MAX_ATTEMPTS = 5;

function secret() {
  return store.db().secret;
}

export function signToken(payload, ttlMs) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlMs })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyToken(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const expected = crypto.createHmac('sha256', secret()).update(parts[0]).digest('base64url');
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function userToken(user) {
  return signToken({ role: 'user', sub: user.id }, USER_TOKEN_TTL_MS);
}

export function adminToken(username) {
  return signToken({ role: 'admin', sub: username }, ADMIN_TOKEN_TTL_MS);
}

export function adminCredentials() {
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || 'njms-admin';
  const usingDefault = !process.env.ADMIN_PASSWORD;
  return { username, password, usingDefault };
}

export function checkAdminCredentials(username, password) {
  const creds = adminCredentials();
  const u1 = Buffer.from(String(username ?? ''));
  const u2 = Buffer.from(creds.username);
  const p1 = Buffer.from(String(password ?? ''));
  const p2 = Buffer.from(creds.password);
  const userOk = u1.length === u2.length && crypto.timingSafeEqual(u1, u2);
  const passOk = p1.length === p2.length && crypto.timingSafeEqual(p1, p2);
  return userOk && passOk;
}

export function normalizeMobile(input) {
  let digits = String(input ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(digits)) return null;
  return digits;
}

export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    surname: user.surname,
    mobile: user.mobile,
    tehsil: user.tehsil,
    createdAt: user.createdAt
  };
}

function hashCode(otpId, code) {
  return crypto.createHmac('sha256', secret()).update(`${otpId}:${code}`).digest('hex');
}

export function pruneOtps(now = Date.now()) {
  const db = store.db();
  const before = db.otps.length;
  db.otps = db.otps.filter((o) => o.expiresAt + 60_000 > now);
  return before !== db.otps.length;
}

export function createOtp({ mobile, purpose, pending }) {
  const db = store.db();
  const now = Date.now();
  pruneOtps(now);
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const otp = {
    id: `otp_${newId(10)}`,
    mobile,
    purpose,
    pending: pending || null,
    codeHash: '',
    expiresAt: now + OTP_TTL_SECONDS * 1000,
    resendAt: now + OTP_RESEND_SECONDS * 1000,
    attempts: 0,
    consumed: false,
    createdAt: now
  };
  otp.codeHash = hashCode(otp.id, code);
  db.otps.push(otp);
  store.markDirty();
  return { otp, code };
}

export function findOtp(otpId) {
  return store.db().otps.find((o) => o.id === otpId) || null;
}

/** Issue a fresh code for an existing OTP session (used by resend). */
export function refreshOtpCode(otp) {
  const now = Date.now();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  otp.codeHash = hashCode(otp.id, code);
  otp.expiresAt = now + OTP_TTL_SECONDS * 1000;
  otp.resendAt = now + OTP_RESEND_SECONDS * 1000;
  otp.attempts = 0;
  otp.createdAt = now;
  store.markDirty();
  return code;
}

/**
 * Verify an OTP. Returns { ok, error } where error is one of
 * 'not_found' | 'expired' | 'locked' | 'invalid' | 'used'.
 */
export function verifyOtp(otpId, code, now = Date.now()) {
  const otp = findOtp(otpId);
  if (!otp) return { ok: false, error: 'not_found' };
  if (otp.consumed) return { ok: false, error: 'used' };
  if (otp.expiresAt < now) return { ok: false, error: 'expired' };
  if (otp.attempts >= OTP_MAX_ATTEMPTS) return { ok: false, error: 'locked' };
  const given = String(code ?? '').replace(/\D/g, '');
  const expected = otp.codeHash;
  const actual = hashCode(otp.id, given);
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    otp.attempts += 1;
    store.markDirty();
    return { ok: false, error: 'invalid', attemptsLeft: OTP_MAX_ATTEMPTS - otp.attempts };
  }
  otp.consumed = true;
  store.markDirty();
  return { ok: true, otp };
}
