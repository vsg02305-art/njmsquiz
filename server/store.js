import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { QuizDatabase } from './database.js';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const DATABASE_FILE = path.join(DATA_DIR, 'quiz.sqlite');
export const DEFAULT_LOGO_URL = '/assets/njms-quiz-up-logo.png';
export const LEGACY_LOGO_URL = '/assets/njms-quiz-up-badge.png';
export const LEGACY_DEFAULT_LOGO_URL = '/assets/njms-quiz-up-logo.svg';
const LEGACY_DB_FILE = path.join(DATA_DIR, 'db.json');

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

export class Store {
  constructor() {
    this.data = null;
    this.timer = null;
    this.database = null;
  }

  ensureDatabase() {
    if (!this.database) this.database = new QuizDatabase(DATABASE_FILE).open();
    return this.database;
  }

  load() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    const database = this.ensureDatabase();
    let loaded = database.loadState();
    let migratedFromJson = false;
    if (!loaded && fs.existsSync(LEGACY_DB_FILE)) {
      try {
        loaded = JSON.parse(fs.readFileSync(LEGACY_DB_FILE, 'utf8'));
        migratedFromJson = Boolean(loaded);
      } catch {
        loaded = null;
      }
    }
    const base = defaults();
    this.data = { ...base, ...(loaded || {}) };
    this.data.config = { ...base.config, ...(this.data.config || {}) };
    if (!this.data.config.logoUrl || this.data.config.logoUrl === LEGACY_LOGO_URL || this.data.config.logoUrl === LEGACY_DEFAULT_LOGO_URL) this.data.config.logoUrl = DEFAULT_LOGO_URL;
    for (const key of ['users', 'quizzes', 'sessions', 'broadcasts', 'ads', 'notifications', 'otps']) {
      if (!Array.isArray(this.data[key])) this.data[key] = [];
    }
    if (!this.data.secret) this.data.secret = crypto.randomBytes(32).toString('hex');
    this.saveNow();
    if (migratedFromJson) {
      console.log(`[db] migrated legacy data/db.json into ${path.basename(DATABASE_FILE)}`);
    }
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
    this.ensureDatabase().saveState(this.data);
  }

  databaseStatus() {
    return this.ensureDatabase().status();
  }
}

export const store = new Store();

export function newId(bytes = 8) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function nowMs() {
  return Date.now();
}
