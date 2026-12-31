import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const DEFAULT_LOGO_URL = '/assets/njms-quiz-up-logo.png';
export const LEGACY_LOGO_URL = '/assets/njms-quiz-up-badge.png';
export const LEGACY_DEFAULT_LOGO_URL = '/assets/njms-quiz-up-logo.svg';
const DB_FILE = path.join(DATA_DIR, 'db.json');

function defaults() {
  return {
    users: [],
    quizzes: [],
    sessions: [],
    broadcasts: [],
    ads: [],
    notifications: [],
    otps: [],
    config: { winnersCount: 5, logoUrl: DEFAULT_LOGO_URL, activeSessionId: null, activeAdId: null, activeAdStartedAt: null },
    secret: null
  };
}

class Store {
  constructor() {
    this.data = null;
    this.timer = null;
  }

  load() {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    let parsed = null;
    if (fs.existsSync(DB_FILE)) {
      try {
        parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      } catch {
        parsed = null;
      }
    }
    const base = defaults();
    this.data = { ...base, ...(parsed || {}) };
    this.data.config = { ...base.config, ...(this.data.config || {}) };
    if (!this.data.config.logoUrl || this.data.config.logoUrl === LEGACY_LOGO_URL || this.data.config.logoUrl === LEGACY_DEFAULT_LOGO_URL) this.data.config.logoUrl = DEFAULT_LOGO_URL;
    for (const key of ['users', 'quizzes', 'sessions', 'broadcasts', 'ads', 'notifications', 'otps']) {
      if (!Array.isArray(this.data[key])) this.data[key] = [];
    }
    if (!this.data.secret) this.data.secret = crypto.randomBytes(32).toString('hex');
    this.saveNow();
    return this.data;
  }

  db() {
    if (!this.data) this.load();
    return this.data;
  }

  markDirty() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 40);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.data) this.saveNow();
  }

  saveNow() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    const tmp = `${DB_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, DB_FILE);
  }
}

export const store = new Store();

export function newId(bytes = 8) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function nowMs() {
  return Date.now();
}
