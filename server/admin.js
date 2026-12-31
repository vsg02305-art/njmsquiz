import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { store, UPLOADS_DIR, newId } from './store.js';
import { adminToken, adminCredentials, checkAdminCredentials } from './auth.js';
import { ApiError, wrap, requireAdmin, streamAdminAuth, rateLimit } from './http.js';
import {
  adminLiveState,
  adminSessionDetail,
  schedulePush,
  pushBroadcast,
  pushAdminEvent,
  activeSession,
  currentSession
} from './live.js';
import {
  buildQuestion,
  DEFAULT_TIMER_SECONDS,
  DEFAULT_COUNTDOWN_SECONDS,
  clampInt,
  isSafeMediaUrl,
  createSession,
  startSession,
  tickSession,
  revealCurrentQuestion,
  nextQuestion,
  endSession,
  buildLeaderboard
} from './quiz.js';
import { addAdminClient, safeWrite } from './hub.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 }
});

const IMAGE_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif'
};
const VIDEO_TYPES = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/ogg': 'ogv'
};

function openSse(res, eventName, buildState) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  res.write('retry: 2000\n\n');
  safeWrite(res, eventName, buildState());
  const ping = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      /* closing */
    }
  }, 15000);
  if (typeof ping.unref === 'function') ping.unref();
  return ping;
}

function requireQuiz(db, id) {
  const quiz = db.quizzes.find((q) => q.id === id);
  if (!quiz) throw new ApiError('Quiz not found.', 404);
  return quiz;
}

function requireSession(db, id) {
  const session = db.sessions.find((s) => s.id === id);
  if (!session) throw new ApiError('Quiz session not found.', 404);
  return session;
}

function parseQuizFields(body, existing = null) {
  const src = body || {};
  const rawTitle = src.title !== undefined ? src.title : existing?.title;
  const title = String(rawTitle ?? '').trim().replace(/\s+/g, ' ');
  if (title.length < 3 || title.length > 120) throw new ApiError('Quiz title must be 3 to 120 characters.', 400);
  const rawDesc = src.description !== undefined ? src.description : existing?.description || '';
  const description = String(rawDesc).trim();
  if (description.length > 500) throw new ApiError('Description must be 500 characters or fewer.', 400);
  const rawTimer =
    src.defaultTimerSeconds !== undefined
      ? src.defaultTimerSeconds
      : existing
        ? existing.defaultTimerSeconds
        : DEFAULT_TIMER_SECONDS;
  const timerNumber = Number(rawTimer);
  if (!Number.isFinite(timerNumber) || timerNumber < 5 || timerNumber > 300) {
    throw new ApiError('Default timer must be between 5 and 300 seconds.', 400);
  }
  const rawCountdown =
    src.countdownSeconds !== undefined
      ? src.countdownSeconds
      : existing
        ? existing.countdownSeconds
        : DEFAULT_COUNTDOWN_SECONDS;
  const countdownNumber = Number(rawCountdown);
  if (!Number.isFinite(countdownNumber) || countdownNumber < 0 || countdownNumber > 120) {
    throw new ApiError('Pre-quiz countdown must be between 0 and 120 seconds.', 400);
  }
  return {
    title,
    description,
    defaultTimerSeconds: Math.round(timerNumber),
    countdownSeconds: Math.round(countdownNumber)
  };
}

function sessionSummary(session, db) {
  const board = session.finalLeaderboard || buildLeaderboard(session);
  const winner = board[0] || null;
  return {
    id: session.id,
    quizId: session.quizId,
    title: session.title,
    status: session.status,
    createdAt: session.createdAt,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    participantCount: session.participants.length,
    questionCount: session.questions.length,
    currentQuestionIndex: session.currentQuestionIndex,
    winner: winner ? `${winner.name} ${winner.surname}` : null,
    topScore: winner ? winner.score : 0,
    isCurrent: db.config.activeSessionId === session.id
  };
}

function auditAnswers(session) {
  const out = {};
  for (const q of session.questions) {
    const map = session.answers?.[q.id];
    if (!map) continue;
    out[q.id] = Object.values(map).map((a) => {
      const p = session.participants.find((x) => x.userId === a.userId);
      return {
        userId: a.userId,
        name: p?.name || '',
        surname: p?.surname || '',
        tehsil: p?.tehsil || '',
        selectedOptionIds: a.selectedOptionIds || [],
        textAnswer: a.textAnswer || '',
        elapsedMs: a.elapsedMs,
        fraction: a.fraction || 0,
        correct: Boolean(a.correct),
        points: a.points || 0,
        unanswered: Boolean(a.unanswered)
      };
    });
  }
  return out;
}

function csvCell(value) {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function buildCsv(session) {
  const board = session.finalLeaderboard || buildLeaderboard(session);
  const header = [
    'Rank',
    'Name',
    'Surname',
    'Mobile',
    'Tehsil',
    'Score',
    'Correct Answers',
    'Answered Questions',
    'Total Response Time (s)'
  ];
  const lines = [header.map(csvCell).join(',')];
  for (const row of board) {
    const p = session.participants.find((x) => x.userId === row.userId);
    lines.push(
      [
        row.rank,
        row.name,
        row.surname,
        p?.mobile || '',
        row.tehsil,
        row.score,
        row.correctCount,
        row.answeredCount,
        ((p?.totalResponseMs || 0) / 1000).toFixed(2)
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return lines.join('\r\n');
}

function parseAd(body, existing = null) {
  const title = String(body?.title ?? existing?.title ?? '').trim();
  if (title.length > 80) throw new ApiError('Ad title must be 80 characters or fewer.', 400);
  const imageUrl = String(body?.imageUrl ?? existing?.imageUrl ?? '').trim();
  if (!imageUrl) throw new ApiError('Upload an ad image or enter an image URL.', 400);
  if (!isSafeMediaUrl(imageUrl)) throw new ApiError('Ad image must be an uploaded file or a valid http(s) URL.', 400);
  const rawDuration = body?.durationSeconds ?? existing?.durationSeconds ?? 8;
  const durationSeconds = clampInt(rawDuration, 3, 120, 8);
  const active = body?.active === undefined ? (existing ? existing.active !== false : true) : Boolean(body.active);
  return { title, imageUrl, durationSeconds, active };
}

export function registerAdminApi(app) {
  // ---------- Admin auth ----------
  app.post(
    '/api/admin/login',
    wrap(async (req, res) => {
      const key = req.ip || 'unknown';
      if (!rateLimit('admin-login', key, 25, 10 * 60 * 1000)) {
        throw new ApiError('Too many login attempts. Please wait a few minutes and try again.', 429);
      }
      const { username, password } = req.body || {};
      if (!checkAdminCredentials(username, password)) {
        throw new ApiError('Invalid admin username or password.', 401);
      }
      const creds = adminCredentials();
      res.json({
        token: adminToken(creds.username),
        username: creds.username,
        usingDefaultPassword: creds.usingDefault
      });
    })
  );

  app.get(
    '/api/admin/me',
    requireAdmin,
    wrap(async (req, res) => {
      const creds = adminCredentials();
      res.json({ username: req.admin.sub, usingDefaultPassword: creds.usingDefault });
    })
  );

  app.get(
    '/api/admin/state',
    requireAdmin,
    wrap(async (req, res) => {
      res.json(adminLiveState());
    })
  );

  app.get('/api/admin/stream', streamAdminAuth, (req, res) => {
    const ping = openSse(res, 'admin-state', () => adminLiveState());
    const remove = addAdminClient(res);
    schedulePush();
    req.on('close', () => {
      clearInterval(ping);
      remove();
      schedulePush();
    });
  });

  // ---------- Quizzes ----------
  app.get(
    '/api/admin/quizzes',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const quizzes = [...db.quizzes]
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .map((q) => ({
          id: q.id,
          title: q.title,
          description: q.description || '',
          defaultTimerSeconds: q.defaultTimerSeconds,
          countdownSeconds: q.countdownSeconds,
          questionCount: q.questions.length,
          totalPoints: q.questions.reduce((sum, x) => sum + (x.points || 0), 0),
          createdAt: q.createdAt,
          updatedAt: q.updatedAt
        }));
      res.json({ quizzes });
    })
  );

  app.post(
    '/api/admin/quizzes',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const fields = parseQuizFields(req.body || {});
      const now = Date.now();
      const quiz = {
        id: `qz_${newId(8)}`,
        ...fields,
        questions: [],
        createdAt: now,
        updatedAt: now
      };
      db.quizzes.push(quiz);
      store.markDirty();
      res.status(201).json({ quiz });
    })
  );

  app.get(
    '/api/admin/quizzes/:id',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      res.json({ quiz: requireQuiz(db, req.params.id) });
    })
  );

  app.put(
    '/api/admin/quizzes/:id',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const quiz = requireQuiz(db, req.params.id);
      const fields = parseQuizFields(req.body || {}, quiz);
      Object.assign(quiz, fields, { updatedAt: Date.now() });
      store.markDirty();
      res.json({ quiz });
    })
  );

  app.delete(
    '/api/admin/quizzes/:id',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const quiz = requireQuiz(db, req.params.id);
      const active = activeSession(db);
      if (active && active.quizId === quiz.id && active.status !== 'ended') {
        throw new ApiError('This quiz is part of a live session. End the session before deleting the quiz.', 409);
      }
      db.quizzes = db.quizzes.filter((q) => q.id !== quiz.id);
      store.markDirty();
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/admin/quizzes/:id/questions',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const quiz = requireQuiz(db, req.params.id);
      if (quiz.questions.length >= 100) throw new ApiError('A quiz can have at most 100 questions.', 400);
      const { errors, question } = buildQuestion(req.body || {});
      if (errors.length) throw new ApiError(errors[0], 400, { errors });
      quiz.questions.push(question);
      quiz.updatedAt = Date.now();
      store.markDirty();
      res.status(201).json({ question, quiz });
    })
  );

  app.put(
    '/api/admin/quizzes/:id/questions/:qid',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const quiz = requireQuiz(db, req.params.id);
      const index = quiz.questions.findIndex((q) => q.id === req.params.qid);
      if (index === -1) throw new ApiError('Question not found.', 404);
      const existing = quiz.questions[index];
      const { errors, question } = buildQuestion(req.body || {}, { id: existing.id });
      if (errors.length) throw new ApiError(errors[0], 400, { errors });
      question.createdAt = existing.createdAt || Date.now();
      question.updatedAt = Date.now();
      quiz.questions[index] = question;
      quiz.updatedAt = Date.now();
      store.markDirty();
      res.json({ question, quiz });
    })
  );

  app.delete(
    '/api/admin/quizzes/:id/questions/:qid',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const quiz = requireQuiz(db, req.params.id);
      const index = quiz.questions.findIndex((q) => q.id === req.params.qid);
      if (index === -1) throw new ApiError('Question not found.', 404);
      quiz.questions.splice(index, 1);
      quiz.updatedAt = Date.now();
      store.markDirty();
      res.json({ ok: true, quiz });
    })
  );

  app.post(
    '/api/admin/quizzes/:id/questions/reorder',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const quiz = requireQuiz(db, req.params.id);
      const order = Array.isArray(req.body?.order) ? req.body.order.map(String) : [];
      const currentIds = quiz.questions.map((q) => q.id);
      if (
        order.length !== currentIds.length ||
        new Set(order).size !== order.length ||
        !order.every((id) => currentIds.includes(id))
      ) {
        throw new ApiError('Question order is invalid. Reload the quiz and try again.', 400);
      }
      const map = new Map(quiz.questions.map((q) => [q.id, q]));
      quiz.questions = order.map((id) => map.get(id));
      quiz.updatedAt = Date.now();
      store.markDirty();
      res.json({ quiz });
    })
  );

  // ---------- Live sessions ----------
  app.get(
    '/api/admin/sessions',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const sessions = [...db.sessions]
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .map((s) => sessionSummary(s, db));
      res.json({ sessions });
    })
  );

  app.post(
    '/api/admin/sessions',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const quiz = requireQuiz(db, String(req.body?.quizId || ''));
      if (!quiz.questions.length) {
        throw new ApiError('Add at least one question to this quiz before starting a live session.', 400);
      }
      const existing = activeSession(db);
      if (existing && existing.status !== 'ended') {
        throw new ApiError('A live quiz session is already running. End it before creating a new one.', 409);
      }
      const session = createSession(quiz, Date.now());
      db.sessions.push(session);
      db.config.activeSessionId = session.id;
      store.markDirty();
      schedulePush();
      res.status(201).json({ session: adminSessionDetail(session, db) });
    })
  );

  app.get(
    '/api/admin/sessions/:id',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const session = requireSession(db, req.params.id);
      tickSession(session, Date.now());
      res.json({ session: adminSessionDetail(session, db), answers: auditAnswers(session) });
    })
  );

  app.post(
    '/api/admin/sessions/:id/start',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const session = requireSession(db, req.params.id);
      const other = activeSession(db);
      if (other && other.id !== session.id && other.status !== 'ended') {
        throw new ApiError('Another live quiz session is already running. End it first.', 409);
      }
      startSession(session, Date.now());
      db.config.activeSessionId = session.id;
      store.markDirty();
      schedulePush();
      res.json({ session: adminSessionDetail(session, db) });
    })
  );

  app.post(
    '/api/admin/sessions/:id/reveal',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const session = requireSession(db, req.params.id);
      const now = Date.now();
      if (tickSession(session, now)) {
        store.markDirty();
        schedulePush();
        res.json({ session: adminSessionDetail(session, db) });
        return;
      }
      if (!revealCurrentQuestion(session, now)) {
        throw new ApiError('Revealing answers is only available while a question is open.', 409);
      }
      store.markDirty();
      schedulePush();
      res.json({ session: adminSessionDetail(session, db) });
    })
  );

  app.post(
    '/api/admin/sessions/:id/next',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const session = requireSession(db, req.params.id);
      const now = Date.now();
      if (session.status === 'countdown') tickSession(session, now);
      if (session.status === 'question') {
        // Question still open: reveal it first (scores and leaderboard) then advance.
        revealCurrentQuestion(session, now);
      }
      if (session.status === 'leaderboard' && session.currentQuestionIndex + 1 >= session.questions.length) {
        // Final question: keep the leaderboard on screen so the host can finish the quiz.
        store.markDirty();
        schedulePush();
        res.json({
          session: adminSessionDetail(session, db),
          message: 'Final question revealed. Finish the quiz to show the final podium.'
        });
        return;
      }
      nextQuestion(session, now);
      store.markDirty();
      schedulePush();
      res.json({ session: adminSessionDetail(session, db) });
    })
  );

  app.post(
    '/api/admin/sessions/:id/end',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const session = requireSession(db, req.params.id);
      endSession(session, Date.now());
      store.markDirty();
      schedulePush();
      res.json({ session: adminSessionDetail(session, db) });
    })
  );

  app.post(
    '/api/admin/sessions/:id/video',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const session = requireSession(db, req.params.id);
      const url = String(req.body?.url ?? '').trim();
      if (url && !isSafeMediaUrl(url)) {
        throw new ApiError('Enter a valid http(s) video URL or upload a video first.', 400);
      }
      session.videoUrl = url || null;
      store.markDirty();
      schedulePush();
      res.json({ session: adminSessionDetail(session, db) });
    })
  );

  app.get(
    '/api/admin/sessions/:id/export.csv',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const session = requireSession(db, req.params.id);
      const csv = buildCsv(session);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="njms-leaderboard-${session.id}.csv"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(csv);
    })
  );

  // ---------- Broadcasts ----------
  app.get(
    '/api/admin/broadcasts',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const broadcasts = [...db.broadcasts]
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, 100);
      res.json({ broadcasts });
    })
  );

  app.post(
    '/api/admin/broadcasts',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const message = String(req.body?.message ?? '').trim();
      if (message.length < 2) throw new ApiError('Broadcast message must be at least 2 characters.', 400);
      if (message.length > 500) throw new ApiError('Broadcast message must be 500 characters or fewer.', 400);
      const type = ['info', 'success', 'warning', 'danger'].includes(req.body?.type) ? req.body.type : 'info';
      const broadcast = { id: `b_${newId(6)}`, message, type, createdAt: Date.now() };
      db.broadcasts.push(broadcast);
      if (db.broadcasts.length > 200) db.broadcasts = db.broadcasts.slice(-200);
      store.markDirty();
      pushBroadcast(broadcast);
      pushAdminEvent('broadcast', broadcast);
      res.status(201).json({ broadcast });
    })
  );

  // ---------- Ads ----------
  app.get(
    '/api/admin/ads',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const ads = [...db.ads].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      res.json({ ads });
    })
  );

  app.post(
    '/api/admin/ads',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const fields = parseAd(req.body || {});
      const ad = { id: `ad_${newId(6)}`, ...fields, createdAt: Date.now() };
      db.ads.push(ad);
      store.markDirty();
      schedulePush();
      res.status(201).json({ ad });
    })
  );

  app.put(
    '/api/admin/ads/:id',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const ad = db.ads.find((a) => a.id === req.params.id);
      if (!ad) throw new ApiError('Ad not found.', 404);
      const fields = parseAd(req.body || {}, ad);
      Object.assign(ad, fields, { updatedAt: Date.now() });
      store.markDirty();
      schedulePush();
      res.json({ ad });
    })
  );

  app.delete(
    '/api/admin/ads/:id',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const ad = db.ads.find((a) => a.id === req.params.id);
      if (!ad) throw new ApiError('Ad not found.', 404);
      db.ads = db.ads.filter((a) => a.id !== ad.id);
      store.markDirty();
      schedulePush();
      res.json({ ok: true });
    })
  );

  // ---------- Uploads ----------
  app.post(
    '/api/admin/upload',
    requireAdmin,
    upload.single('file'),
    wrap(async (req, res) => {
      if (!req.file) throw new ApiError('Choose a file to upload.', 400);
      const mime = String(req.file.mimetype || '').toLowerCase();
      let kind;
      let ext;
      if (IMAGE_TYPES[mime]) {
        kind = 'image';
        ext = IMAGE_TYPES[mime];
      } else if (VIDEO_TYPES[mime]) {
        kind = 'video';
        ext = VIDEO_TYPES[mime];
      } else {
        throw new ApiError(
          'Unsupported file type. Upload an image (JPG, PNG, WEBP, GIF) or a video (MP4, WEBM, MOV, OGV).',
          400
        );
      }
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
      const filename = `${kind}_${newId(10)}.${ext}`;
      fs.writeFileSync(path.join(UPLOADS_DIR, filename), req.file.buffer);
      res.status(201).json({ url: `/uploads/${filename}`, kind, size: req.file.size });
    })
  );

  // ---------- Users ----------
  app.get(
    '/api/admin/users',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const search = String(req.query.search || '').trim().toLowerCase();
      const tehsil = String(req.query.tehsil || '').trim();
      const rows = db.users.map((u) => {
        const ended = db.sessions.filter(
          (s) => s.status === 'ended' && s.participants.some((p) => p.userId === u.id)
        );
        let totalScore = 0;
        let bestScore = 0;
        let wins = 0;
        for (const s of ended) {
          const p = s.participants.find((x) => x.userId === u.id);
          const row = (s.finalLeaderboard || []).find((r) => r.userId === u.id);
          totalScore += p?.score || 0;
          bestScore = Math.max(bestScore, p?.score || 0);
          if (row && row.rank === 1) wins += 1;
        }
        return {
          id: u.id,
          name: u.name,
          surname: u.surname,
          mobile: u.mobile,
          tehsil: u.tehsil,
          createdAt: u.createdAt,
          quizzesPlayed: ended.length,
          totalScore,
          bestScore,
          wins
        };
      });
      const filtered = rows
        .filter((r) => (tehsil ? r.tehsil === tehsil : true))
        .filter((r) =>
          search
            ? `${r.name} ${r.surname} ${r.mobile} ${r.tehsil}`.toLowerCase().includes(search)
            : true
        )
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      res.json({ users: filtered, total: rows.length });
    })
  );

  // ---------- Config ----------
  app.get(
    '/api/admin/config',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      res.json({ winnersCount: db.config.winnersCount, activeSessionId: db.config.activeSessionId || null });
    })
  );

  app.put(
    '/api/admin/config',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const winnersCount = Number(req.body?.winnersCount);
      if (!Number.isInteger(winnersCount) || winnersCount < 1 || winnersCount > 10) {
        throw new ApiError('Winners count must be a whole number between 1 and 10.', 400);
      }
      db.config.winnersCount = winnersCount;
      store.markDirty();
      schedulePush();
      res.json({ winnersCount: db.config.winnersCount, activeSessionId: db.config.activeSessionId || null });
    })
  );
}

export { currentSession };
