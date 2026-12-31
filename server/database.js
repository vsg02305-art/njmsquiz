import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import initSqlJs from 'sql.js';

const require = createRequire(import.meta.url);
const sqlJsDir = path.dirname(require.resolve('sql.js'));
const SQL = await initSqlJs({ locateFile: (file) => path.join(sqlJsDir, file) });

const SESSION_BACKUP_INTERVAL_MS = Math.max(
  500,
  Number(process.env.SESSION_BACKUP_INTERVAL_MS) || 15000
);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS app_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  winners_count INTEGER,
  logo_url TEXT,
  active_session_id TEXT,
  active_ad_id TEXT,
  active_ad_started_at INTEGER,
  config_json TEXT NOT NULL,
  secret TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT,
  surname TEXT,
  mobile TEXT,
  tehsil TEXT,
  created_at INTEGER,
  updated_at INTEGER,
  data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_mobile ON users(mobile);

CREATE TABLE IF NOT EXISTS quizzes (
  id TEXT PRIMARY KEY,
  title TEXT,
  description TEXT,
  default_timer_seconds INTEGER,
  countdown_seconds INTEGER,
  scheduled_at INTEGER,
  question_count INTEGER,
  total_points INTEGER,
  created_at INTEGER,
  updated_at INTEGER,
  data_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quiz_questions (
  quiz_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  type TEXT,
  text TEXT,
  points INTEGER,
  timer_seconds INTEGER,
  data_json TEXT NOT NULL,
  PRIMARY KEY (quiz_id, question_id),
  FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_quiz_questions_quiz ON quiz_questions(quiz_id, position);

CREATE TABLE IF NOT EXISTS live_sessions (
  id TEXT PRIMARY KEY,
  quiz_id TEXT,
  title TEXT,
  description TEXT,
  status TEXT,
  current_question_index INTEGER,
  question_count INTEGER,
  default_timer_seconds INTEGER,
  countdown_seconds INTEGER,
  created_at INTEGER,
  started_at INTEGER,
  ended_at INTEGER,
  updated_at INTEGER,
  data_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_questions (
  session_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  type TEXT,
  text TEXT,
  points INTEGER,
  timer_seconds INTEGER,
  data_json TEXT NOT NULL,
  PRIMARY KEY (session_id, question_id),
  FOREIGN KEY (session_id) REFERENCES live_sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS session_participants (
  session_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT,
  surname TEXT,
  tehsil TEXT,
  mobile TEXT,
  score INTEGER DEFAULT 0,
  correct_count INTEGER DEFAULT 0,
  answered_count INTEGER DEFAULT 0,
  joined_at INTEGER,
  online INTEGER DEFAULT 0,
  data_json TEXT NOT NULL,
  PRIMARY KEY (session_id, user_id),
  FOREIGN KEY (session_id) REFERENCES live_sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS session_answers (
  session_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  points INTEGER DEFAULT 0,
  fraction REAL DEFAULT 0,
  correct INTEGER DEFAULT 0,
  unanswered INTEGER DEFAULT 0,
  elapsed_ms INTEGER,
  text_answer TEXT,
  selected_option_ids_json TEXT,
  answered_at INTEGER,
  data_json TEXT NOT NULL,
  PRIMARY KEY (session_id, question_id, user_id),
  FOREIGN KEY (session_id) REFERENCES live_sessions(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_session_answers_question ON session_answers(session_id, question_id);

CREATE TABLE IF NOT EXISTS session_question_results (
  session_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  position INTEGER,
  answered_count INTEGER,
  correct_count INTEGER,
  data_json TEXT NOT NULL,
  PRIMARY KEY (session_id, question_id),
  FOREIGN KEY (session_id) REFERENCES live_sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS session_leaderboard (
  session_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  rank INTEGER,
  score INTEGER,
  data_json TEXT NOT NULL,
  PRIMARY KEY (session_id, user_id),
  FOREIGN KEY (session_id) REFERENCES live_sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS session_backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  quiz_id TEXT,
  title TEXT,
  status TEXT,
  current_question_index INTEGER,
  participant_count INTEGER,
  answer_count INTEGER,
  structural_key TEXT NOT NULL,
  state_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  snapshot_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_backups_session ON session_backups(session_id, id DESC);

CREATE TABLE IF NOT EXISTS broadcasts (
  id TEXT PRIMARY KEY,
  message TEXT,
  type TEXT,
  created_at INTEGER,
  data_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  kind TEXT,
  title TEXT,
  message TEXT,
  active INTEGER DEFAULT 1,
  created_at INTEGER,
  ends_at INTEGER,
  data_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ads (
  id TEXT PRIMARY KEY,
  title TEXT,
  active INTEGER DEFAULT 0,
  created_at INTEGER,
  updated_at INTEGER,
  data_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS otps (
  id TEXT PRIMARY KEY,
  mobile TEXT,
  purpose TEXT,
  consumed INTEGER DEFAULT 0,
  expires_at INTEGER,
  created_at INTEGER,
  data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_otps_mobile ON otps(mobile, created_at);
`;

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function num(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function sessionBackupCounts(session) {
  const participants = Array.isArray(session?.participants) ? session.participants.length : 0;
  let answers = 0;
  if (session?.answers && typeof session.answers === 'object') {
    for (const byUser of Object.values(session.answers)) {
      if (byUser && typeof byUser === 'object') answers += Object.keys(byUser).length;
    }
  }
  return { participants, answers };
}

export class QuizDatabase {
  constructor(file) {
    this.file = file;
    this.db = null;
    this.backupState = new Map();
  }

  open() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    if (fs.existsSync(this.file)) {
      try {
        const bytes = fs.readFileSync(this.file);
        this.db = new SQL.Database(new Uint8Array(bytes));
      } catch {
        const corrupt = `${this.file}.corrupt-${Date.now()}`;
        try {
          fs.renameSync(this.file, corrupt);
        } catch {
          // Ignore rename errors; create a fresh database below.
        }
        this.db = new SQL.Database();
      }
    } else {
      this.db = new SQL.Database();
    }
    this.db.exec(SCHEMA);
    this.db.run('PRAGMA foreign_keys = ON');
    this.loadBackupState();
    return this;
  }

  close() {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  all(sql, params = []) {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  }

  get(sql, params = []) {
    return this.all(sql, params)[0] || null;
  }

  run(sql, params = []) {
    this.db.run(sql, params);
  }

  loadBackupState() {
    this.backupState = new Map();
    try {
      const rows = this.all(`
        SELECT b.session_id, b.structural_key, b.state_key, b.created_at, b.status
        FROM session_backups b
        JOIN (
          SELECT session_id, MAX(id) AS max_id
          FROM session_backups
          GROUP BY session_id
        ) latest ON latest.max_id = b.id
      `);
      for (const row of rows) {
        this.backupState.set(row.session_id, {
          structuralKey: row.structural_key,
          stateKey: row.state_key,
          createdAt: row.created_at,
          status: row.status
        });
      }
    } catch {
      // A fresh/incomplete database has no backup table rows yet.
    }
  }

  hasState() {
    const row = this.get('SELECT COUNT(*) AS n FROM app_config WHERE id = 1');
    return Boolean(row && row.n > 0);
  }

  loadState() {
    if (!this.hasState()) return null;

    const configRow = this.get('SELECT config_json, secret FROM app_config WHERE id = 1');
    const config = configRow ? parseJson(configRow.config_json, {}) : {};
    const secret = configRow?.secret || null;

    const users = this.all('SELECT data_json FROM users ORDER BY rowid').map((row) =>
      parseJson(row.data_json, {})
    );

    const quizzes = this.all('SELECT data_json FROM quizzes ORDER BY rowid').map((row) => {
      const quiz = parseJson(row.data_json, {});
      quiz.questions = [];
      return quiz;
    });
    const quizById = new Map(quizzes.map((quiz) => [quiz.id, quiz]));
    for (const row of this.all('SELECT quiz_id, data_json FROM quiz_questions ORDER BY quiz_id, position')) {
      const question = parseJson(row.data_json, {});
      const quiz = quizById.get(row.quiz_id);
      if (quiz) quiz.questions.push(question);
    }

    const sessions = this.all('SELECT data_json FROM live_sessions ORDER BY rowid').map((row) => {
      const session = parseJson(row.data_json, {});
      session.questions = [];
      session.participants = [];
      session.answers = {};
      session.questionResults = {};
      return session;
    });
    const sessionById = new Map(sessions.map((session) => [session.id, session]));

    for (const row of this.all('SELECT session_id, data_json FROM session_questions ORDER BY session_id, position')) {
      const session = sessionById.get(row.session_id);
      if (session) session.questions.push(parseJson(row.data_json, {}));
    }

    for (const row of this.all('SELECT session_id, data_json FROM session_participants ORDER BY session_id, rowid')) {
      const session = sessionById.get(row.session_id);
      if (session) session.participants.push(parseJson(row.data_json, {}));
    }

    for (const row of this.all('SELECT session_id, question_id, user_id, data_json FROM session_answers ORDER BY session_id, rowid')) {
      const session = sessionById.get(row.session_id);
      if (!session) continue;
      if (!session.answers[row.question_id]) session.answers[row.question_id] = {};
      session.answers[row.question_id][row.user_id] = parseJson(row.data_json, {});
    }

    for (const row of this.all('SELECT session_id, question_id, data_json FROM session_question_results ORDER BY session_id, position')) {
      const session = sessionById.get(row.session_id);
      if (!session) continue;
      const result = parseJson(row.data_json, {});
      session.questionResults[row.question_id] = result;
    }

    const leaderboards = new Map();
    for (const row of this.all('SELECT session_id, data_json FROM session_leaderboard ORDER BY session_id, rank')) {
      const list = leaderboards.get(row.session_id) || [];
      list.push(parseJson(row.data_json, {}));
      leaderboards.set(row.session_id, list);
    }
    for (const session of sessions) {
      if (leaderboards.has(session.id)) {
        session.finalLeaderboard = leaderboards.get(session.id);
      } else if (!Array.isArray(session.finalLeaderboard)) {
        session.finalLeaderboard = null;
      }
    }

    const broadcasts = this.all('SELECT data_json FROM broadcasts ORDER BY rowid').map((row) =>
      parseJson(row.data_json, {})
    );
    const ads = this.all('SELECT data_json FROM ads ORDER BY rowid').map((row) =>
      parseJson(row.data_json, {})
    );
    const notifications = this.all('SELECT data_json FROM notifications ORDER BY rowid').map((row) =>
      parseJson(row.data_json, {})
    );
    const otps = this.all('SELECT data_json FROM otps ORDER BY rowid').map((row) =>
      parseJson(row.data_json, {})
    );

    return {
      users,
      quizzes,
      sessions,
      broadcasts,
      ads,
      notifications,
      otps,
      config,
      secret
    };
  }

  saveState(data) {
    const now = Date.now();
    const users = Array.isArray(data.users) ? data.users : [];
    const quizzes = Array.isArray(data.quizzes) ? data.quizzes : [];
    const sessions = Array.isArray(data.sessions) ? data.sessions : [];
    const broadcasts = Array.isArray(data.broadcasts) ? data.broadcasts : [];
    const ads = Array.isArray(data.ads) ? data.ads : [];
    const notifications = Array.isArray(data.notifications) ? data.notifications : [];
    const otps = Array.isArray(data.otps) ? data.otps : [];
    const config = data.config || {};
    const secret = data.secret || null;

    this.db.run('BEGIN');
    try {
      this.run('DELETE FROM session_leaderboard');
      this.run('DELETE FROM session_question_results');
      this.run('DELETE FROM session_answers');
      this.run('DELETE FROM session_participants');
      this.run('DELETE FROM session_questions');
      this.run('DELETE FROM live_sessions');
      this.run('DELETE FROM quiz_questions');
      this.run('DELETE FROM quizzes');
      this.run('DELETE FROM users');
      this.run('DELETE FROM broadcasts');
      this.run('DELETE FROM notifications');
      this.run('DELETE FROM ads');
      this.run('DELETE FROM otps');
      this.run('DELETE FROM app_config');
      this.run('DELETE FROM app_meta');

      this.run(
        `INSERT INTO app_config
          (id, winners_count, logo_url, active_session_id, active_ad_id, active_ad_started_at, config_json, secret, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          config.winnersCount ?? null,
          config.logoUrl ?? null,
          config.activeSessionId ?? null,
          config.activeAdId ?? null,
          config.activeAdStartedAt ?? null,
          JSON.stringify(config),
          secret,
          now
        ]
      );
      this.run('INSERT INTO app_meta (key, value) VALUES (?, ?)', ['schema_version', '1']);
      this.run('INSERT INTO app_meta (key, value) VALUES (?, ?)', ['last_saved_at', String(now)]);

      for (const user of users) {
        if (!user || !user.id) continue;
        this.run(
          `INSERT INTO users (id, name, surname, mobile, tehsil, created_at, updated_at, data_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            String(user.id),
            user.name ?? null,
            user.surname ?? null,
            user.mobile ?? null,
            user.tehsil ?? null,
            user.createdAt ?? null,
            user.updatedAt ?? user.createdAt ?? null,
            JSON.stringify(user)
          ]
        );
      }

      for (const quiz of quizzes) {
        if (!quiz || !quiz.id) continue;
        const questions = Array.isArray(quiz.questions) ? quiz.questions : [];
        const totalPoints = questions.reduce((sum, q) => sum + num(q?.points, 0), 0);
        this.run(
          `INSERT INTO quizzes
            (id, title, description, default_timer_seconds, countdown_seconds, scheduled_at,
             question_count, total_points, created_at, updated_at, data_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            String(quiz.id),
            quiz.title ?? null,
            quiz.description ?? null,
            quiz.defaultTimerSeconds ?? null,
            quiz.countdownSeconds ?? null,
            quiz.scheduledAt ?? null,
            questions.length,
            totalPoints,
            quiz.createdAt ?? null,
            quiz.updatedAt ?? quiz.createdAt ?? null,
            JSON.stringify(quiz)
          ]
        );
        questions.forEach((question, position) => {
          if (!question) return;
          const questionId = String(question.id || `q_${position + 1}`);
          this.run(
            `INSERT OR REPLACE INTO quiz_questions
              (quiz_id, question_id, position, type, text, points, timer_seconds, data_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              String(quiz.id),
              questionId,
              position,
              question.type ?? null,
              question.text ?? null,
              question.points ?? null,
              question.timerSeconds ?? null,
              JSON.stringify(question)
            ]
          );
        });
      }

      for (const session of sessions) {
        if (!session || !session.id) continue;
        const questions = Array.isArray(session.questions) ? session.questions : [];
        const participants = Array.isArray(session.participants) ? session.participants : [];
        this.run(
          `INSERT INTO live_sessions
            (id, quiz_id, title, description, status, current_question_index, question_count,
             default_timer_seconds, countdown_seconds, created_at, started_at, ended_at, updated_at, data_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            String(session.id),
            session.quizId ?? null,
            session.title ?? null,
            session.description ?? null,
            session.status ?? null,
            session.currentQuestionIndex ?? null,
            questions.length,
            session.defaultTimerSeconds ?? null,
            session.countdownSeconds ?? null,
            session.createdAt ?? null,
            session.startedAt ?? null,
            session.endedAt ?? null,
            session.updatedAt ?? now,
            JSON.stringify(session)
          ]
        );

        questions.forEach((question, position) => {
          if (!question) return;
          const questionId = String(question.id || `q_${position + 1}`);
          this.run(
            `INSERT OR REPLACE INTO session_questions
              (session_id, question_id, position, type, text, points, timer_seconds, data_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              String(session.id),
              questionId,
              position,
              question.type ?? null,
              question.text ?? null,
              question.points ?? null,
              question.timerSeconds ?? null,
              JSON.stringify(question)
            ]
          );
        });

        for (const participant of participants) {
          if (!participant || !participant.userId) continue;
          this.run(
            `INSERT OR REPLACE INTO session_participants
              (session_id, user_id, name, surname, tehsil, mobile, score, correct_count,
               answered_count, joined_at, online, data_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              String(session.id),
              String(participant.userId),
              participant.name ?? null,
              participant.surname ?? null,
              participant.tehsil ?? null,
              participant.mobile ?? null,
              num(participant.score, 0),
              num(participant.correctCount, 0),
              num(participant.answeredCount, 0),
              participant.joinedAt ?? null,
              participant.online ? 1 : 0,
              JSON.stringify(participant)
            ]
          );
        }

        const answers = session.answers && typeof session.answers === 'object' ? session.answers : {};
        for (const [questionId, byUser] of Object.entries(answers)) {
          if (!byUser || typeof byUser !== 'object') continue;
          for (const [userId, answer] of Object.entries(byUser)) {
            if (!answer || typeof answer !== 'object') continue;
            this.run(
              `INSERT OR REPLACE INTO session_answers
                (session_id, question_id, user_id, points, fraction, correct, unanswered,
                 elapsed_ms, text_answer, selected_option_ids_json, answered_at, data_json)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                String(session.id),
                String(questionId),
                String(userId),
                num(answer.points, 0),
                num(answer.fraction, 0),
                answer.correct ? 1 : 0,
                answer.unanswered ? 1 : 0,
                answer.elapsedMs ?? null,
                answer.textAnswer ?? null,
                JSON.stringify(Array.isArray(answer.selectedOptionIds) ? answer.selectedOptionIds : []),
                answer.answeredAt ?? null,
                JSON.stringify(answer)
              ]
            );
          }
        }

        const questionResults =
          session.questionResults && typeof session.questionResults === 'object'
            ? session.questionResults
            : {};
        for (const [questionId, result] of Object.entries(questionResults)) {
          if (!result || typeof result !== 'object') continue;
          this.run(
            `INSERT OR REPLACE INTO session_question_results
              (session_id, question_id, position, answered_count, correct_count, data_json)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
              String(session.id),
              String(questionId),
              result.index ?? result.position ?? null,
              num(result.answeredCount, 0),
              num(result.correctCount, 0),
              JSON.stringify(result)
            ]
          );
        }

        const leaderboard = Array.isArray(session.finalLeaderboard) ? session.finalLeaderboard : [];
        leaderboard.forEach((entry, index) => {
          if (!entry || typeof entry !== 'object') return;
          const userId = String(entry.userId || `rank_${index + 1}`);
          this.run(
            `INSERT OR REPLACE INTO session_leaderboard
              (session_id, user_id, rank, score, data_json)
             VALUES (?, ?, ?, ?, ?)`,
            [
              String(session.id),
              userId,
              entry.rank ?? index + 1,
              num(entry.score ?? entry.cumulativeScore, 0),
              JSON.stringify(entry)
            ]
          );
        });
      }

      this.recordSessionBackups(sessions, now);

      for (const broadcast of broadcasts) {
        if (!broadcast || !broadcast.id) continue;
        this.run(
          'INSERT INTO broadcasts (id, message, type, created_at, data_json) VALUES (?, ?, ?, ?, ?)',
          [
            String(broadcast.id),
            broadcast.message ?? null,
            broadcast.type ?? null,
            broadcast.createdAt ?? null,
            JSON.stringify(broadcast)
          ]
        );
      }

      for (const ad of ads) {
        if (!ad || !ad.id) continue;
        this.run(
          `INSERT INTO ads (id, title, active, created_at, updated_at, data_json)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            String(ad.id),
            ad.title ?? ad.headline ?? null,
            ad.active ? 1 : 0,
            ad.createdAt ?? null,
            ad.updatedAt ?? null,
            JSON.stringify(ad)
          ]
        );
      }

      for (const notification of notifications) {
        if (!notification || !notification.id) continue;
        this.run(
          `INSERT INTO notifications
            (id, kind, title, message, active, created_at, ends_at, data_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            String(notification.id),
            notification.kind ?? null,
            notification.title ?? null,
            notification.message ?? null,
            notification.active === false ? 0 : 1,
            notification.createdAt ?? null,
            notification.endsAt ?? null,
            JSON.stringify(notification)
          ]
        );
      }

      for (const otp of otps) {
        if (!otp || !otp.id) continue;
        this.run(
          `INSERT INTO otps (id, mobile, purpose, consumed, expires_at, created_at, data_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            String(otp.id),
            otp.mobile ?? null,
            otp.purpose ?? null,
            otp.consumed ? 1 : 0,
            otp.expiresAt ?? null,
            otp.createdAt ?? null,
            JSON.stringify(otp)
          ]
        );
      }

      this.db.run('COMMIT');
    } catch (err) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // Ignore rollback errors; rethrow the original failure below.
      }
      throw err;
    }

    this.writeFile();
  }

  recordSessionBackups(sessions, now) {
    for (const session of sessions) {
      if (!session || !session.id) continue;
      const counts = sessionBackupCounts(session);
      const currentQuestion = Array.isArray(session.questions)
        ? session.questions[session.currentQuestionIndex]
        : null;
      const structuralKey = [
        session.status || '',
        session.currentQuestionIndex ?? -1,
        currentQuestion?.id || '',
        counts.participants,
        session.endedAt || ''
      ].join('|');
      const stateKey = `${structuralKey}|answers:${counts.answers}`;
      const prev = this.backupState.get(session.id);
      const structuralChanged = !prev || prev.structuralKey !== structuralKey;
      const answersChanged = !prev || prev.stateKey !== stateKey;
      const periodicDue = Boolean(
        prev && answersChanged && now - prev.createdAt >= SESSION_BACKUP_INTERVAL_MS
      );
      if (!structuralChanged && !periodicDue) continue;

      const reason = !prev
        ? session.status === 'ended'
          ? 'ended'
          : 'created'
        : session.status === 'ended' && prev.status !== 'ended'
          ? 'ended'
          : structuralChanged
            ? 'state_change'
            : 'answers_checkpoint';

      const snapshot = JSON.stringify(session);
      const snapshotSha = crypto.createHash('sha256').update(snapshot).digest('hex');
      this.run(
        `INSERT INTO session_backups
          (session_id, quiz_id, title, status, current_question_index, participant_count,
           answer_count, structural_key, state_key, reason, snapshot_json, snapshot_sha256, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          String(session.id),
          session.quizId ?? null,
          session.title ?? null,
          session.status ?? null,
          session.currentQuestionIndex ?? null,
          counts.participants,
          counts.answers,
          structuralKey,
          stateKey,
          reason,
          snapshot,
          snapshotSha,
          now
        ]
      );
      this.backupState.set(session.id, {
        structuralKey,
        stateKey,
        createdAt: now,
        status: session.status || null
      });
    }
  }

  writeFile() {
    const bytes = this.db.export();
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, Buffer.from(bytes));
    fs.renameSync(tmp, this.file);
  }

  status() {
    const names = [
      'users',
      'quizzes',
      'quiz_questions',
      'live_sessions',
      'session_questions',
      'session_participants',
      'session_answers',
      'session_question_results',
      'session_leaderboard',
      'session_backups',
      'broadcasts',
      'notifications',
      'ads',
      'otps',
      'app_config',
      'app_meta'
    ];
    const tables = {};
    for (const name of names) {
      const row = this.get(`SELECT COUNT(*) AS n FROM ${name}`);
      tables[name] = row ? row.n : 0;
    }
    const sessionsWithBackups = this.get(
      'SELECT COUNT(DISTINCT session_id) AS n FROM session_backups'
    );
    const latest = this.all(
      `SELECT session_id, quiz_id, title, status, current_question_index, participant_count,
              answer_count, reason, snapshot_sha256, length(snapshot_json) AS snapshot_bytes, created_at
       FROM session_backups ORDER BY id DESC LIMIT 5`
    ).map((row) => ({
      sessionId: row.session_id,
      quizId: row.quiz_id,
      title: row.title,
      status: row.status,
      currentQuestionIndex: row.current_question_index,
      participantCount: row.participant_count,
      answerCount: row.answer_count,
      reason: row.reason,
      snapshotSha256: row.snapshot_sha256,
      snapshotBytes: row.snapshot_bytes,
      createdAt: row.created_at
    }));
    return {
      engine: 'SQLite',
      driver: 'sql.js',
      file: path.basename(this.file),
      tables,
      backups: {
        totalSnapshots: tables.session_backups,
        sessionsWithBackups: sessionsWithBackups ? sessionsWithBackups.n : 0,
        lastBackupAt: latest[0]?.createdAt ?? null,
        latest
      }
    };
  }
}
