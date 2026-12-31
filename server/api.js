import { store, newId } from './store.js';
import {
  TEHSILS,
  OTP_TTL_SECONDS,
  OTP_RESEND_SECONDS,
  normalizeMobile,
  publicUser,
  userToken,
  adminCredentials,
  createOtp,
  findOtp,
  verifyOtp,
  refreshOtpCode,
  pruneOtps
} from './auth.js';
import { smsProvider, isDemoOtpMode, sendOtpSms } from './sms.js';
import { ApiError, wrap, requireUser, streamUserAuth, rateLimit } from './http.js';
import {
  userLiveState,
  publicLiveSummary,
  schedulePush,
  activeSession
} from './live.js';
import { addParticipant, submitAnswer, clampInt } from './quiz.js';
import { addUserClient, safeWrite } from './hub.js';

const NAME_RE = /^[A-Za-z\u0900-\u097F][A-Za-z\u0900-\u097F .'-]{1,39}$/u;

function cleanName(value, label) {
  const s = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (s.length < 2) throw new ApiError(`${label} must be at least 2 characters.`, 400);
  if (s.length > 40) throw new ApiError(`${label} must be 40 characters or fewer.`, 400);
  if (!NAME_RE.test(s)) {
    throw new ApiError(`${label} can contain letters, spaces, dot, hyphen and apostrophe only.`, 400);
  }
  return s;
}

function cleanTehsil(value) {
  const tehsil = String(value ?? '').trim();
  if (!TEHSILS.includes(tehsil)) throw new ApiError('Select your tehsil.', 400);
  return tehsil;
}

export function userStats(userId) {
  const db = store.db();
  const sessions = db.sessions.filter(
    (s) => s.status === 'ended' && s.participants.some((p) => p.userId === userId)
  );
  let totalScore = 0;
  let bestScore = 0;
  let wins = 0;
  let totalCorrect = 0;
  let totalAnswered = 0;
  let bestRank = null;
  for (const s of sessions) {
    const p = s.participants.find((x) => x.userId === userId);
    if (!p) continue;
    const row = (s.finalLeaderboard || []).find((r) => r.userId === userId);
    const score = p.score || 0;
    totalScore += score;
    if (score > bestScore) bestScore = score;
    if (row) {
      if (row.rank === 1) wins += 1;
      if (bestRank == null || row.rank < bestRank) bestRank = row.rank;
    }
    totalCorrect += p.correctCount || 0;
    totalAnswered += p.answeredCount || 0;
  }
  return {
    quizzesPlayed: sessions.length,
    totalScore,
    bestScore,
    wins,
    bestRank,
    totalCorrect,
    totalAnswered
  };
}

function historySummary(session, userId) {
  const p = session.participants.find((x) => x.userId === userId);
  const row = (session.finalLeaderboard || []).find((r) => r.userId === userId);
  return {
    sessionId: session.id,
    quizId: session.quizId,
    title: session.title,
    endedAt: session.endedAt,
    score: p?.score || 0,
    rank: row ? row.rank : null,
    totalParticipants: session.participants.length,
    correctCount: p?.correctCount || 0,
    answeredCount: p?.answeredCount || 0,
    totalQuestions: session.questions.length,
    totalResponseMs: p?.totalResponseMs || 0
  };
}

function historyDetail(session, userId, winnersCount) {
  const summary = historySummary(session, userId);
  const board = (session.finalLeaderboard || buildFallbackBoard(session)).map((row) => ({
    rank: row.rank,
    userId: row.userId,
    name: row.name,
    surname: row.surname,
    tehsil: row.tehsil,
    score: row.score,
    correctCount: row.correctCount,
    answeredCount: row.answeredCount,
    isMe: row.userId === userId
  }));
  const questions = session.questions.map((q, index) => {
    const a = session.answers?.[q.id]?.[userId] || null;
    return {
      questionId: q.id,
      index,
      type: q.type,
      text: q.text,
      imageUrl: q.imageUrl || null,
      videoUrl: q.videoUrl || null,
      options: (q.options || []).map((o) => ({ id: o.id, text: o.text })),
      correctOptionIds: q.correctOptionIds || [],
      correctText: q.correctText || '',
      acceptedAnswers: q.acceptedAnswers || [],
      points: q.points || 1000,
      timerSeconds: q.timerSeconds ?? session.defaultTimerSeconds,
      yourAnswer: a
        ? {
            submitted: !a.unanswered,
            selectedOptionIds: a.selectedOptionIds || [],
            textAnswer: a.textAnswer || '',
            elapsedMs: a.elapsedMs,
            points: a.points || 0,
            correct: Boolean(a.correct),
            fraction: a.fraction || 0,
            unanswered: Boolean(a.unanswered)
          }
        : null
    };
  });
  return {
    attempt: summary,
    podium: board.slice(0, clampInt(winnersCount, 1, 10, 5)),
    leaderboard: board,
    questions
  };
}

function buildFallbackBoard(session) {
  const rows = session.participants
    .map((p) => ({
      userId: p.userId,
      name: p.name,
      surname: p.surname,
      tehsil: p.tehsil,
      score: p.score || 0,
      correctCount: p.correctCount || 0,
      answeredCount: p.answeredCount || 0
    }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return rows.map((row, i) => ({ ...row, rank: i + 1 }));
}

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
      /* connection closing */
    }
  }, 15000);
  if (typeof ping.unref === 'function') ping.unref();
  return ping;
}

function otpResponse(otp, sms) {
  return {
    otpSessionId: otp.id,
    mobile: otp.mobile,
    purpose: otp.purpose,
    expiresInSeconds: OTP_TTL_SECONDS,
    resendAfterSeconds: OTP_RESEND_SECONDS,
    provider: sms.provider,
    demo: Boolean(sms.demo),
    demoCode: sms.demoCode || null
  };
}

export function registerApi(app) {
  app.get('/api/health', (req, res) => {
    res.json({ ok: true, app: 'NJMS Quiz Up', uptimeSeconds: Math.round(process.uptime()) });
  });

  app.get('/api/meta', (req, res) => {
    const creds = adminCredentials();
    pruneOtps();
    res.json({
      appName: 'NJMS Quiz Up',
      logoUrl: store.db().config.logoUrl || '',
      tehsils: TEHSILS,
      smsProvider: smsProvider(),
      demoOtp: isDemoOtpMode(),
      adminDefaultCredentials: creds.usingDefault,
      otpTtlSeconds: OTP_TTL_SECONDS,
      otpResendSeconds: OTP_RESEND_SECONDS
    });
  });

  // ---------- Auth: OTP request ----------
  app.post(
    '/api/auth/otp/request',
    wrap(async (req, res) => {
      const body = req.body || {};
      const purpose = body.purpose === 'register' ? 'register' : body.purpose === 'login' ? 'login' : null;
      if (!purpose) throw new ApiError('Invalid request.', 400);
      const mobile = normalizeMobile(body.mobile);
      if (!mobile) throw new ApiError('Enter a valid 10-digit Indian mobile number.', 400);
      const db = store.db();

      let pending = null;
      if (purpose === 'register') {
        const name = cleanName(body.name, 'First name');
        const surname = cleanName(body.surname, 'Surname');
        const tehsil = cleanTehsil(body.tehsil);
        if (db.users.some((u) => u.mobile === mobile)) {
          throw new ApiError('This mobile number is already registered. Please log in instead.', 409);
        }
        pending = { name, surname, tehsil };
      } else if (!db.users.some((u) => u.mobile === mobile)) {
        throw new ApiError('This mobile number is not registered yet. Please register first.', 404);
      }

      if (!rateLimit('otp', mobile, 6, 10 * 60 * 1000)) {
        throw new ApiError('Too many OTP requests for this mobile number. Please try again later.', 429);
      }

      const { otp, code } = createOtp({ mobile, purpose, pending });
      let sms;
      try {
        sms = await sendOtpSms(mobile, code);
      } catch (err) {
        console.error('[njms-quiz] OTP send failed:', err?.message || err);
        db.otps = db.otps.filter((o) => o.id !== otp.id);
        store.markDirty();
        throw new ApiError('Could not send the OTP SMS right now. Please try again in a moment.', 502);
      }
      res.json(otpResponse(otp, sms));
    })
  );

  // ---------- Auth: OTP resend ----------
  app.post(
    '/api/auth/otp/resend',
    wrap(async (req, res) => {
      const otp = findOtp(String(req.body?.otpSessionId || ''));
      if (!otp || otp.consumed) {
        throw new ApiError('This verification session has expired. Please request a new OTP.', 410);
      }
      const now = Date.now();
      if (otp.expiresAt < now) throw new ApiError('OTP has expired. Please request a new one.', 410);
      if (now < otp.resendAt) {
        const waitSeconds = Math.max(1, Math.ceil((otp.resendAt - now) / 1000));
        throw new ApiError(`Please wait ${waitSeconds} seconds before requesting a new OTP.`, 429, { waitSeconds });
      }
      if (!rateLimit('otp-resend', otp.mobile, 12, 15 * 60 * 1000)) {
        throw new ApiError('Too many OTP requests for this mobile number. Please try again later.', 429);
      }
      if (otp.purpose === 'login' && !store.db().users.some((u) => u.mobile === otp.mobile)) {
        throw new ApiError('This mobile number is not registered yet. Please register first.', 404);
      }
      const code = refreshOtpCode(otp);
      let sms;
      try {
        sms = await sendOtpSms(otp.mobile, code);
      } catch (err) {
        console.error('[njms-quiz] OTP resend failed:', err?.message || err);
        throw new ApiError('Could not send the OTP SMS right now. Please try again in a moment.', 502);
      }
      res.json(otpResponse(otp, sms));
    })
  );

  // ---------- Auth: OTP verify ----------
  app.post(
    '/api/auth/otp/verify',
    wrap(async (req, res) => {
      const otpId = String(req.body?.otpSessionId || '');
      const code = String(req.body?.code || '');
      if (!/^\d{6}$/.test(code)) throw new ApiError('Enter the 6-digit OTP.', 400);
      const result = verifyOtp(otpId, code);
      if (!result.ok) {
        if (result.error === 'expired') throw new ApiError('OTP has expired. Please request a new one.', 410);
        if (result.error === 'locked') throw new ApiError('Too many invalid attempts. Please request a new OTP.', 429);
        if (result.error === 'not_found' || result.error === 'used') {
          throw new ApiError('This verification session has expired. Please request a new OTP.', 410);
        }
        const extra = typeof result.attemptsLeft === 'number' ? { attemptsLeft: result.attemptsLeft } : null;
        throw new ApiError(
          extra && extra.attemptsLeft > 0
            ? `Incorrect OTP. ${extra.attemptsLeft} attempt${extra.attemptsLeft === 1 ? '' : 's'} left.`
            : 'Incorrect OTP. Please try again.',
          400,
          extra
        );
      }
      const otp = result.otp;
      const db = store.db();
      let user;
      if (otp.purpose === 'register') {
        if (db.users.some((u) => u.mobile === otp.mobile)) {
          throw new ApiError('This mobile number is already registered. Please log in instead.', 409);
        }
        const now = Date.now();
        user = {
          id: `u_${newId(8)}`,
          name: otp.pending?.name || '',
          surname: otp.pending?.surname || '',
          mobile: otp.mobile,
          tehsil: otp.pending?.tehsil || '',
          createdAt: now,
          updatedAt: now
        };
        db.users.push(user);
      } else {
        user = db.users.find((u) => u.mobile === otp.mobile);
        if (!user) throw new ApiError('This mobile number is not registered yet. Please register first.', 404);
      }
      store.markDirty();
      res.json({ token: userToken(user), user: publicUser(user) });
    })
  );

  // ---------- User profile ----------
  app.get(
    '/api/me',
    requireUser,
    wrap(async (req, res) => {
      const db = store.db();
      const session = activeSession(db);
      res.json({
        user: publicUser(req.user),
        stats: userStats(req.user.id),
        activeSession: session && session.status !== 'ended'
          ? { id: session.id, title: session.title, status: session.status, joined: session.participants.some((p) => p.userId === req.user.id) }
          : null
      });
    })
  );

  app.patch(
    '/api/me',
    requireUser,
    wrap(async (req, res) => {
      const body = req.body || {};
      const user = req.user;
      const next = {};
      if (body.name !== undefined) next.name = cleanName(body.name, 'First name');
      if (body.surname !== undefined) next.surname = cleanName(body.surname, 'Surname');
      if (body.tehsil !== undefined) next.tehsil = cleanTehsil(body.tehsil);
      if (!Object.keys(next).length) throw new ApiError('No profile changes submitted.', 400);
      Object.assign(user, next, { updatedAt: Date.now() });
      const db = store.db();
      for (const s of db.sessions) {
        const p = s.participants.find((x) => x.userId === user.id);
        if (p) {
          p.name = user.name;
          p.surname = user.surname;
          p.tehsil = user.tehsil;
        }
        if (s.finalLeaderboard) {
          for (const row of s.finalLeaderboard) {
            if (row.userId === user.id) {
              row.name = user.name;
              row.surname = user.surname;
              row.tehsil = user.tehsil;
            }
          }
        }
      }
      store.markDirty();
      schedulePush();
      res.json({ user: publicUser(user) });
    })
  );

  // ---------- User quiz history ----------
  app.get(
    '/api/me/history',
    requireUser,
    wrap(async (req, res) => {
      const db = store.db();
      const attempts = db.sessions
        .filter((s) => s.status === 'ended' && s.participants.some((p) => p.userId === req.user.id))
        .sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0))
        .map((s) => historySummary(s, req.user.id));
      res.json({ attempts, stats: userStats(req.user.id) });
    })
  );

  app.get(
    '/api/me/history/:sessionId',
    requireUser,
    wrap(async (req, res) => {
      const db = store.db();
      const session = db.sessions.find((s) => s.id === req.params.sessionId);
      if (!session || session.status !== 'ended' || !session.participants.some((p) => p.userId === req.user.id)) {
        throw new ApiError('Quiz attempt not found.', 404);
      }
      res.json(historyDetail(session, req.user.id, db.config.winnersCount));
    })
  );

  // ---------- Live state ----------
  app.get('/api/live/public', (req, res) => {
    res.json(publicLiveSummary());
  });

  app.get(
    '/api/live/state',
    requireUser,
    wrap(async (req, res) => {
      res.json(userLiveState(req.user.id));
    })
  );

  app.get('/api/live/stream', streamUserAuth, (req, res) => {
    const ping = openSse(res, 'state', () => userLiveState(req.user.id));
    const remove = addUserClient(req.user.id, res);
    schedulePush();
    req.on('close', () => {
      clearInterval(ping);
      remove();
      schedulePush();
    });
  });

  app.post(
    '/api/live/join',
    requireUser,
    wrap(async (req, res) => {
      const db = store.db();
      const session = activeSession(db);
      if (!session || session.status === 'ended') throw new ApiError('There is no live quiz to join right now.', 409);
      const { joinedNow } = addParticipant(session, req.user, Date.now());
      store.markDirty();
      schedulePush();
      res.json({ ok: true, joined: true, joinedNow, sessionId: session.id });
    })
  );

  app.post(
    '/api/live/leave',
    requireUser,
    wrap(async (req, res) => {
      const db = store.db();
      const session = activeSession(db);
      if (!session) throw new ApiError('There is no live quiz to leave.', 409);
      const idx = session.participants.findIndex((p) => p.userId === req.user.id);
      if (idx === -1) {
        res.json({ ok: true, left: false });
        return;
      }
      const hasAnswers = Object.values(session.answers || {}).some(
        (map) => map && map[req.user.id] && !map[req.user.id].unanswered
      );
      if (hasAnswers || session.status === 'question' || session.status === 'leaderboard') {
        throw new ApiError('You have already taken part in this quiz and cannot leave it now.', 409);
      }
      session.participants.splice(idx, 1);
      store.markDirty();
      schedulePush();
      res.json({ ok: true, left: true });
    })
  );

  app.post(
    '/api/live/answer',
    requireUser,
    wrap(async (req, res) => {
      const db = store.db();
      const session = activeSession(db);
      if (!session || session.status === 'ended') throw new ApiError('There is no live quiz running right now.', 409);
      const { answer, question } = submitAnswer(session, req.user.id, req.body || {}, Date.now());
      store.markDirty();
      schedulePush();
      res.json({
        ok: true,
        submitted: true,
        questionId: question.id,
        elapsedMs: answer.elapsedMs
      });
    })
  );
}
