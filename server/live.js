import { store } from './store.js';
import {
  clampInt,
  buildLeaderboard,
  publicQuestion,
  questionTimerSeconds,
  findAnswer,
  tickSession
} from './quiz.js';
import { isOnline, userClientEntries, adminClientsList, safeWrite } from './hub.js';

let pushTimer = null;
let tickTimer = null;

export function activeSession(db = store.db()) {
  return db.sessions.find((s) => s.id === db.config.activeSessionId) || null;
}

export function currentSession(db = store.db()) {
  const active = activeSession(db);
  if (active) return active;
  const ended = db.sessions
    .filter((s) => s.status === 'ended')
    .sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0))[0];
  return ended || null;
}

export function activeAds(db = store.db()) {
  return db.ads.filter((a) => a.active !== false);
}

export function serializeAd(a, { featured = false } = {}) {
  const mediaUrl = a.mediaUrl || a.videoUrl || a.imageUrl || '';
  const mediaType =
    a.mediaType || (/\.(mp4|webm|mov|ogv|ogg)(\?|#|$)/i.test(mediaUrl) ? 'video' : 'image');
  return {
    id: a.id,
    title: a.title || '',
    mediaType,
    mediaUrl,
    imageUrl: a.imageUrl || (mediaType === 'image' ? mediaUrl : ''),
    videoUrl: a.videoUrl || (mediaType === 'video' ? mediaUrl : ''),
    durationSeconds: a.durationSeconds || 8,
    startedAt: a.startedAt || null,
    isFeatured: featured
  };
}

function serializeAds(db) {
  const list = activeAds(db);
  const featuredId = db.config.activeAdId || null;
  const featured = featuredId ? list.find((a) => a.id === featuredId) : null;
  const rest = featured ? list.filter((a) => a.id !== featured.id) : list;
  return (featured ? [serializeAd(featured, { featured: true }), ...rest.map((a) => serializeAd(a))] : rest.map((a) => serializeAd(a)));
}

export function activeNotifications(db = store.db()) {
  const now = Date.now();
  return (db.notifications || [])
    .filter((n) => n.active !== false && (n.endsAt || 0) > now)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

export function publicNotification(n) {
  return {
    id: n.id,
    kind: n.kind || 'message',
    title: n.title || '',
    message: n.message || '',
    type: n.type || 'info',
    countdownSeconds: n.countdownSeconds || 0,
    targetAt: n.targetAt || null,
    createdAt: n.createdAt,
    endsAt: n.endsAt,
    active: n.active !== false
  };
}

export function adminSessionDetail(session, db = store.db()) {
  if (!session) return null;
  const q = session.currentQuestionIndex >= 0 ? session.questions[session.currentQuestionIndex] : null;
  const participants = session.participants.map((p) => {
    const a = q ? session.answers?.[q.id]?.[p.userId] : null;
    return {
      ...p,
      online: isOnline(p.userId),
      answeredCurrent: Boolean(a && !a.unanswered),
      currentPoints: a && !a.unanswered ? a.points : null
    };
  });
  const answersForQ = q ? session.answers?.[q.id] || {} : {};
  const answeredCount = Object.values(answersForQ).filter((a) => !a.unanswered).length;
  const revealed = session.status === 'leaderboard' || session.status === 'ended';
  const baseQuestion = q ? publicQuestion(q, { revealed }) : null;
  const currentQuestion = q
    ? {
        ...baseQuestion,
        index: session.currentQuestionIndex,
        total: session.questions.length,
        timerSeconds: questionTimerSeconds(session, q),
        correctOptionIds: [...(q.correctOptionIds || [])],
        correctText: q.correctText || '',
        acceptedAnswers: [...(q.acceptedAnswers || [])],
        answeredCount,
        totalParticipants: session.participants.length
      }
    : null;
  const leaderboard = session.status === 'ended' && session.finalLeaderboard
    ? session.finalLeaderboard
    : buildLeaderboard(session);
  const timeline = Array.isArray(session.timeline) && session.timeline.length ? session.timeline : [];
  const currentTimelineSegment = session.currentTimelineIndex >= 0 ? timeline[session.currentTimelineIndex] || null : null;
  return {
    id: session.id,
    quizId: session.quizId,
    title: session.title,
    description: session.description,
    status: session.status,
    currentQuestionIndex: session.currentQuestionIndex,
    totalQuestions: session.questions.length,
    defaultTimerSeconds: session.defaultTimerSeconds,
    countdownSeconds: session.countdownSeconds,
    phaseStartedAt: session.phaseStartedAt,
    phaseEndsAt: session.phaseEndsAt,
    videoUrl: session.videoUrl || null,
    currentTimelineIndex: session.currentTimelineIndex ?? -1,
    currentTimelineSegment,
    timeline,
    backgroundMusic: session.backgroundMusic || { url: '', title: 'Background music', playing: false, loop: true, volume: 0.35 },
    musicStartedAt: session.musicStartedAt || null,
    autoAdvance: session.autoAdvance !== false,
    stoppedRemainingMs: session.stoppedRemainingMs ?? null,
    stoppedAt: session.stoppedAt || null,
    stoppedFromStatus: session.stoppedFromStatus || null,
    createdAt: session.createdAt,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    participantCount: participants.length,
    onlineCount: participants.filter((p) => p.online).length,
    answeredCount,
    participants: participants.sort((a, b) => (b.score || 0) - (a.score || 0) || a.joinedAt - b.joinedAt),
    currentQuestion,
    questions: session.questions.map((x, i) => ({
      id: x.id,
      index: i,
      type: x.type,
      text: x.text,
      points: x.points,
      timerSeconds: x.timerSeconds
    })),
    hasNextQuestion: session.currentQuestionIndex + 1 < session.questions.length,
    hasNextTimeline: (session.currentTimelineIndex ?? -1) + 1 < timeline.length,
    leaderboard,
    finalLeaderboard: session.finalLeaderboard || null,
    questionResult: q ? session.questionResults?.[q.id] || null : null
  };
}

export function adminLiveState() {
  const db = store.db();
  const session = currentSession(db);
  return {
    serverTime: Date.now(),
    winnersCount: db.config.winnersCount,
    logoUrl: db.config.logoUrl || '',
    activeSession: adminSessionDetail(session, db),
    counts: {
      users: db.users.length,
      quizzes: db.quizzes.length,
      sessions: db.sessions.length,
      ads: db.ads.length,
      notifications: activeNotifications(db).length,
      broadcasts: db.broadcasts.length
    },
    activeAdId: db.config.activeAdId || null,
    adStartedAt: db.config.activeAdStartedAt || null,
    notifications: activeNotifications(db).map(publicNotification)
  };
}

export function userLiveState(userId) {
  const db = store.db();
  const now = Date.now();
  const session = currentSession(db);
  const winnersCount = clampInt(db.config.winnersCount, 1, 10, 5);
  const base = {
    serverTime: now,
    winnersCount,
    logoUrl: db.config.logoUrl || '',
    upcoming: upcomingQuizzes(db),
    ads: serializeAds(db),
    activeAdId: db.config.activeAdId || null,
    adStartedAt: db.config.activeAdStartedAt || null,
    notifications: activeNotifications(db).map(publicNotification)
  };
  if (!session) return { ...base, phase: 'idle', session: null, ads: base.ads };

  const joinedParticipant = userId ? session.participants.find((p) => p.userId === userId) || null : null;
  const joined = Boolean(joinedParticipant);
  const isEnded = session.status === 'ended';
  const rawBoard = isEnded && session.finalLeaderboard ? session.finalLeaderboard : buildLeaderboard(session);
  const q = session.currentQuestionIndex >= 0 ? session.questions[session.currentQuestionIndex] : null;
  const revealed = session.status === 'leaderboard' || session.status === 'ended';

  let phase;
  if (isEnded) phase = 'ended';
  else if (session.status === 'lobby') phase = joined ? 'lobby' : 'join';
  else if (session.status === 'prequestion') phase = joined ? 'prequestion' : 'join';
  else if (session.status === 'question') phase = joined ? 'question' : 'join';
  else if (session.status === 'leaderboard') phase = joined ? 'leaderboard' : 'join';
  else if (session.status === 'video') phase = joined ? 'video' : 'join';
  else if (session.status === 'stopped') phase = joined ? 'stopped' : 'join';
  else phase = joined ? 'countdown' : 'join';

  if (phase === 'join') {
    return {
      ...base,
      phase,
      joined: false,
      my: null,
      session: {
        id: session.id,
        title: session.title,
        description: session.description,
        status: session.status,
        participantCount: session.participants.length,
        onlineCount: session.participants.filter((p) => isOnline(p.userId)).length,
        totalQuestions: session.questions.length,
        currentQuestionIndex: session.currentQuestionIndex,
        currentTimelineIndex: session.currentTimelineIndex ?? -1,
        phaseEndsAt: session.phaseEndsAt,
        timerSeconds: q ? questionTimerSeconds(session, q) : session.defaultTimerSeconds,
        countdownSeconds: session.countdownSeconds,
        isActiveLive: true
      },
      question: null,
      myAnswer: null,
      questionResult: null,
      leaderboard: [],
      podium: []
    };
  }

  const leaderboard = rawBoard.map((row) => ({
    rank: row.rank,
    userId: row.userId,
    name: row.name,
    surname: row.surname,
    tehsil: row.tehsil,
    score: row.score,
    correctCount: row.correctCount,
    answeredCount: row.answeredCount,
    isMe: Boolean(userId) && row.userId === userId
  }));

  const myRow = leaderboard.find((r) => r.isMe) || null;

  let question = null;
  if (q && (session.status === 'question' || session.status === 'leaderboard')) {
    question = {
      ...publicQuestion(q, { revealed }),
      index: session.currentQuestionIndex,
      total: session.questions.length,
      timerSeconds: questionTimerSeconds(session, q),
      startedAt: session.phaseStartedAt,
      endsAt: session.phaseEndsAt
    };
  }

  const answerRow = q && userId ? findAnswer(session, q.id, userId) : null;
  let myAnswer = null;
  if (answerRow) {
    myAnswer = revealed
      ? {
          submitted: true,
          selectedOptionIds: answerRow.selectedOptionIds || [],
          textAnswer: answerRow.textAnswer || '',
          elapsedMs: answerRow.elapsedMs,
          points: answerRow.points || 0,
          correct: Boolean(answerRow.correct),
          fraction: answerRow.fraction || 0,
          unanswered: Boolean(answerRow.unanswered)
        }
      : {
          submitted: true,
          selectedOptionIds: answerRow.selectedOptionIds || [],
          textAnswer: answerRow.textAnswer || ''
        };
  } else if (joined && session.status === 'question') {
    myAnswer = { submitted: false };
  }

  const qResultRaw = q && revealed ? session.questionResults?.[q.id] || null : null;
  const questionResult = qResultRaw
    ? {
        questionId: qResultRaw.questionId,
        index: qResultRaw.index,
        text: qResultRaw.text,
        correctOptionIds: qResultRaw.correctOptionIds || [],
        correctText: qResultRaw.correctText || '',
        acceptedAnswers: qResultRaw.acceptedAnswers || [],
        answeredCount: qResultRaw.answeredCount,
        correctCount: qResultRaw.correctCount,
        totalParticipants: qResultRaw.totalParticipants,
        perQuestionLeaderboard: (qResultRaw.perQuestionLeaderboard || []).map((r) => ({
          ...r,
          isMe: Boolean(userId) && r.userId === userId
        }))
      }
    : null;

  return {
    ...base,
    phase,
    joined,
    my: joinedParticipant
      ? {
          score: joinedParticipant.score || 0,
          rank: myRow ? myRow.rank : null,
          correctCount: joinedParticipant.correctCount || 0,
          answeredCount: joinedParticipant.answeredCount || 0,
          totalResponseMs: joinedParticipant.totalResponseMs || 0
        }
      : null,
    session: {
      id: session.id,
      title: session.title,
      description: session.description,
      status: session.status,
      participantCount: session.participants.length,
      onlineCount: session.participants.filter((p) => isOnline(p.userId)).length,
      totalQuestions: session.questions.length,
      currentQuestionIndex: session.currentQuestionIndex,
      currentTimelineIndex: session.currentTimelineIndex ?? -1,
      currentTimelineSegment: session.currentTimelineIndex >= 0 ? (session.timeline || [])[session.currentTimelineIndex] || null : null,
      phaseStartedAt: session.phaseStartedAt,
      phaseEndsAt: session.phaseEndsAt,
      timerSeconds: q ? questionTimerSeconds(session, q) : session.defaultTimerSeconds,
      countdownSeconds: session.countdownSeconds,
      videoUrl: session.videoUrl || null,
      backgroundMusic: session.backgroundMusic || null,
      musicStartedAt: session.musicStartedAt || null,
      autoAdvance: session.autoAdvance !== false,
      stoppedAt: session.stoppedAt || null,
      stoppedFromStatus: session.stoppedFromStatus || null,
      endedAt: session.endedAt || null,
      isActiveLive: !isEnded
    },
    question,
    myAnswer,
    myAnswerSubmitted: Boolean(answerRow),
    questionResult,
    leaderboard,
    podium: isEnded ? leaderboard.slice(0, winnersCount) : [],
    hasNextQuestion: session.currentQuestionIndex + 1 < session.questions.length
  };
}

export function upcomingQuizzes(db = store.db()) {
  const now = Date.now();
  return (db.quizzes || [])
    .filter((q) => Number.isFinite(q.scheduledAt) && q.scheduledAt > now)
    .sort((a, b) => a.scheduledAt - b.scheduledAt)
    .slice(0, 6)
    .map((q) => ({
      id: q.id,
      theme: q.title,
      description: q.description || '',
      scheduledAt: q.scheduledAt,
      questionCount: (q.questions || []).length
    }));
}

export function publicLiveSummary() {
  const db = store.db();
  const session = currentSession(db);
  const now = Date.now();
  const upcoming = upcomingQuizzes(db);
  const logoUrl = db.config.logoUrl || '';
  if (!session) return { live: false, phase: 'idle', upcoming, logoUrl, serverTime: now };
  const isEnded = session.status === 'ended';
  const board = isEnded && session.finalLeaderboard ? session.finalLeaderboard : buildLeaderboard(session);
  const leaderboard = (board || []).map((row) => ({
    rank: row.rank,
    userId: row.userId,
    name: row.name,
    surname: row.surname,
    tehsil: row.tehsil,
    score: row.score,
    correctCount: row.correctCount,
    answeredCount: row.answeredCount,
    isMe: false
  }));
  const winnersCount = clampInt(db.config.winnersCount, 1, 10, 5);
  return {
    live: !isEnded,
    phase: isEnded ? 'ended' : session.status,
    logoUrl,
    title: session.title,
    description: session.description || '',
    participantCount: session.participants.length,
    questionCount: session.questions.length,
    endedAt: session.endedAt || null,
    joined: false,
    session: {
      id: session.id,
      title: session.title,
      description: session.description || '',
      status: session.status,
      participantCount: session.participants.length,
      totalQuestions: session.questions.length,
      currentQuestionIndex: session.currentQuestionIndex,
      isActiveLive: !isEnded,
      endedAt: session.endedAt || null
    },
    leaderboard,
    podium: isEnded ? leaderboard.slice(0, winnersCount) : [],
    upcoming,
    serverTime: now
  };
}

export function pushNow() {
  const db = store.db();
  for (const [userId, set] of userClientEntries()) {
    const state = userLiveState(userId);
    for (const res of set) safeWrite(res, 'state', state);
  }
  const admin = adminClientsList();
  if (admin.size) {
    const state = adminLiveState();
    for (const res of admin) safeWrite(res, 'admin-state', state);
  }
  void db;
}

export function schedulePush() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    pushNow();
  }, 50);
  if (typeof pushTimer.unref === 'function') pushTimer.unref();
}

export function pushBroadcast(broadcast) {
  for (const [, set] of userClientEntries()) {
    for (const res of set) safeWrite(res, 'broadcast', broadcast);
  }
}

export function pushAdminEvent(event, data) {
  const admin = adminClientsList();
  for (const res of admin) safeWrite(res, event, data);
}

export function pushNotifications() {
  const payload = { notifications: activeNotifications().map(publicNotification), serverTime: Date.now() };
  for (const [, set] of userClientEntries()) {
    for (const res of set) safeWrite(res, 'notifications', payload);
  }
  const admin = adminClientsList();
  for (const res of admin) safeWrite(res, 'notifications', payload);
}

export function tickOnce(now = Date.now()) {
  const db = store.db();
  let changed = false;
  for (const session of db.sessions) {
    if (session.status === 'ended' || session.status === 'lobby' || session.status === 'stopped') continue;
    if (tickSession(session, now)) changed = true;
  }
  if (changed) {
    store.markDirty();
    schedulePush();
  }
  return changed;
}

export function startTickLoop(intervalMs = 200) {
  if (tickTimer) return;
  tickTimer = setInterval(() => {
    try {
      tickOnce();
    } catch (err) {
      console.error('[njms-quiz] tick error:', err);
    }
  }, intervalMs);
  if (typeof tickTimer.unref === 'function') tickTimer.unref();
}

export function stopTickLoop() {
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = null;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = null;
}
