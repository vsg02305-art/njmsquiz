import { newId } from './store.js';

export class QuizError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'QuizError';
    this.status = status;
  }
}

export const QUESTION_TYPES = ['single', 'multiple', 'truefalse', 'image', 'video', 'text'];
export const CHOICE_TYPES = new Set(['single', 'multiple', 'truefalse', 'image', 'video']);
export const SINGLE_CORRECT_TYPES = new Set(['single', 'truefalse', 'image', 'video']);
export const TYPE_LABELS = {
  single: 'Single choice',
  multiple: 'Multiple select',
  truefalse: 'True / False',
  image: 'Photo question',
  video: 'Video question',
  text: 'Typed answer'
};
export const DEFAULT_TIMER_SECONDS = 15;
export const DEFAULT_COUNTDOWN_SECONDS = 10;
export const PRE_QUESTION_SECONDS = 5;
export const DEFAULT_POINTS = 1000;

export function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function defaultPoints(question) {
  const n = Number(question?.points);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : DEFAULT_POINTS;
}

export function questionTimerSeconds(session, question) {
  const own = Number(question?.timerSeconds);
  if (Number.isFinite(own) && own > 0) return clampInt(own, 5, 300, DEFAULT_TIMER_SECONDS);
  return clampInt(session?.defaultTimerSeconds, 5, 300, DEFAULT_TIMER_SECONDS);
}

export function isSafeMediaUrl(value) {
  if (typeof value !== 'string') return false;
  const url = value.trim();
  if (!url || url.length > 2000) return false;
  if (/^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(url)) return true;
  if (/^https?:\/\/[^\s"'<>]+$/i.test(url)) return true;
  return false;
}

export function normalizeText(value) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Validate and normalize admin question input into a storable question object.
 * Returns { errors, question }.
 */
export function buildQuestion(input, { id } = {}) {
  const errors = [];
  const type = input?.type;
  if (!QUESTION_TYPES.includes(type)) {
    errors.push(`Question type must be one of: ${QUESTION_TYPES.join(', ')}.`);
  }
  const text = typeof input?.text === 'string' ? input.text.trim() : '';
  if (!text) errors.push('Question text is required.');
  else if (text.length > 600) errors.push('Question text must be 600 characters or fewer.');

  const sameType = QUESTION_TYPES.includes(type);
  let options = [];
  let correctOptionIds = [];
  let correctText = '';
  let acceptedAnswers = [];
  let mediaUrl = null;

  if (sameType && type === 'text') {
    correctText = typeof input?.correctText === 'string' ? input.correctText.trim() : '';
    if (!correctText) errors.push('Correct answer text is required for a typed-answer question.');
    else if (correctText.length > 200) errors.push('Correct answer must be 200 characters or fewer.');
    if (Array.isArray(input?.acceptedAnswers)) {
      acceptedAnswers = [...new Set(input.acceptedAnswers
        .map((a) => (typeof a === 'string' ? a.trim() : ''))
        .filter((a) => a && a.length <= 200 && normalizeText(a) !== normalizeText(correctText)))]
        .slice(0, 6);
    }
  } else if (sameType) {
    const rawOptions = type === 'truefalse' && (!Array.isArray(input?.options) || input.options.length === 0)
      ? [{ text: 'True' }, { text: 'False' }]
      : input?.options;
    if (!Array.isArray(rawOptions) || rawOptions.length < 2) {
      errors.push('At least two answer options are required.');
    } else if (rawOptions.length > 8) {
      errors.push('A question can have at most 8 answer options.');
    } else {
      const seenIds = new Set();
      options = rawOptions.map((opt, index) => {
        const optText = typeof opt === 'string' ? opt.trim() : String(opt?.text ?? '').trim();
        if (!optText) errors.push(`Option ${index + 1} text is required.`);
        else if (optText.length > 200) errors.push(`Option ${index + 1} text must be 200 characters or fewer.`);
        let optId = typeof opt?.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(opt.id) ? opt.id : '';
        if (!optId || seenIds.has(optId)) optId = `o_${newId(4)}`;
        seenIds.add(optId);
        return { id: optId, text: optText };
      });
      const rawCorrect = Array.isArray(input?.correctOptionIds) ? input.correctOptionIds.map(String) : [];
      correctOptionIds = [...new Set(rawCorrect)].filter((cid) => seenIds.has(cid));
      if (SINGLE_CORRECT_TYPES.has(type)) {
        if (correctOptionIds.length !== 1) errors.push('Select exactly one correct option.');
      } else if (type === 'multiple') {
        if (correctOptionIds.length < 1) errors.push('Select at least one correct option for a multiple-select question.');
      }
    }
    if (type === 'image' || type === 'video') {
      mediaUrl = typeof input?.mediaUrl === 'string' ? input.mediaUrl.trim() : '';
      if (!mediaUrl) {
        errors.push(type === 'image' ? 'Upload an image or enter an image URL for a photo question.' : 'Upload a video or enter a video URL for a video question.');
      } else if (!isSafeMediaUrl(mediaUrl)) {
        errors.push('Media URL must be an uploaded file or a valid http(s) URL.');
      }
    } else if (typeof input?.mediaUrl === 'string' && input.mediaUrl.trim()) {
      if (!isSafeMediaUrl(input.mediaUrl)) errors.push('Media URL must be an uploaded file or a valid http(s) URL.');
      else mediaUrl = input.mediaUrl.trim();
    }
  }

  const points = clampInt(input?.points ?? DEFAULT_POINTS, 1, 100000, DEFAULT_POINTS);
  let timerSeconds = null;
  if (input?.timerSeconds !== null && input?.timerSeconds !== undefined && input?.timerSeconds !== '') {
    const t = Number(input.timerSeconds);
    if (!Number.isFinite(t) || t < 5 || t > 300) errors.push('Question timer must be between 5 and 300 seconds.');
    else timerSeconds = Math.round(t);
  }

  const question = {
    id: id || `q_${newId(6)}`,
    type,
    text,
    options,
    correctOptionIds,
    correctText,
    acceptedAnswers,
    mediaUrl,
    mediaType: type === 'image' || type === 'video' ? type : (mediaUrl ? (/\.(mp4|webm|ogg|mov)(\?|$)/i.test(mediaUrl) ? 'video' : 'image') : null),
    points,
    timerSeconds,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  return { errors, question };
}

export function cloneQuestions(questions) {
  return (questions || []).map((q, i) => ({
    id: q.id || `q_${newId(6)}`,
    type: q.type,
    text: q.text,
    mediaUrl: q.mediaUrl || null,
    mediaType: q.mediaType || null,
    options: (q.options || []).map((o) => ({ id: o.id, text: o.text })),
    correctOptionIds: [...(q.correctOptionIds || [])],
    correctText: q.correctText || '',
    acceptedAnswers: [...(q.acceptedAnswers || [])],
    points: defaultPoints(q),
    timerSeconds: Number.isFinite(Number(q.timerSeconds)) && Number(q.timerSeconds) > 0 ? Number(q.timerSeconds) : null,
    order: i
  }));
}

export function publicQuestion(question, { revealed = false } = {}) {
  const payload = {
    id: question.id,
    type: question.type,
    text: question.text,
    mediaUrl: question.mediaUrl || null,
    mediaType: question.mediaType || (question.type === 'image' || question.type === 'video' ? question.type : null),
    options: (question.options || []).map((o) => ({ id: o.id, text: o.text })),
    points: defaultPoints(question),
    revealed
  };
  if (revealed) {
    if (question.type === 'text') {
      payload.correctText = question.correctText || '';
      payload.acceptedAnswers = question.acceptedAnswers || [];
    } else {
      payload.correctOptionIds = [...(question.correctOptionIds || [])];
    }
  }
  return payload;
}

/**
 * Score one response. Points = base * fraction * speedFactor,
 * where speedFactor falls linearly from 1.0 (instant) to 0.4 (at the buzzer).
 */
export function scoreResponse(question, response, elapsedMs, timerSeconds) {
  const base = defaultPoints(question);
  const timerMs = Math.max(1, timerSeconds) * 1000;
  const elapsed = Math.max(0, Number(elapsedMs) || 0);
  if (elapsed > timerMs) return { fraction: 0, correct: false, points: 0, elapsedMs: elapsed };
  const ratio = Math.min(1, elapsed / timerMs);
  const speed = 0.4 + 0.6 * (1 - ratio);
  let fraction = 0;

  if (question.type === 'text') {
    const given = normalizeText(response?.textAnswer);
    const accepted = [question.correctText, ...(question.acceptedAnswers || [])].map(normalizeText).filter(Boolean);
    if (given && accepted.includes(given)) fraction = 1;
  } else if (question.type === 'multiple') {
    const correctSet = new Set(question.correctOptionIds || []);
    const selected = new Set((response?.selectedOptionIds || []).map(String));
    let hits = 0;
    let wrong = 0;
    for (const pick of selected) {
      if (correctSet.has(pick)) hits += 1;
      else wrong += 1;
    }
    fraction = correctSet.size > 0 ? Math.max(0, hits - wrong) / correctSet.size : 0;
  } else {
    const correctSet = new Set(question.correctOptionIds || []);
    const selected = (response?.selectedOptionIds || []).map(String);
    fraction = selected.length === 1 && correctSet.has(selected[0]) ? 1 : 0;
  }

  fraction = Math.max(0, Math.min(1, fraction));
  const points = Math.round(base * fraction * speed);
  return { fraction, correct: fraction >= 1, points, elapsedMs: elapsed };
}

// How long the leaderboard stays on screen before the next question opens automatically.
const AUTO_LEADERBOARD_MS = 6000;

export function buildDefaultTimeline(questions = []) {
  return questions.map((q) => ({
    id: `seg_q_${q.id}`,
    type: 'question',
    questionId: q.id,
    title: q.text || 'Quiz question',
    durationSeconds: null
  }));
}

export function ensureTimeline(session) {
  if (!Array.isArray(session.timeline) || !session.timeline.length) {
    session.timeline = buildDefaultTimeline(session.questions || []);
  }
  return session.timeline;
}

export function normalizeTimeline(session, items) {
  const raw = Array.isArray(items) ? items : [];
  const questions = session.questions || [];
  const byId = new Map(questions.map((q) => [q.id, q]));
  const seenQuestions = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || !item.type) continue;
    if (item.type === 'question') {
      const q = byId.get(String(item.questionId || ''));
      if (!q || seenQuestions.has(q.id)) continue;
      seenQuestions.add(q.id);
      out.push({
        id: `seg_q_${q.id}`,
        type: 'question',
        questionId: q.id,
        title: q.text || 'Quiz question',
        durationSeconds: null
      });
    } else if (item.type === 'video') {
      const url = String(item.url || '').trim();
      if (!url || !isSafeMediaUrl(url)) {
        throw new QuizError('Each video segment needs a valid uploaded video or http(s) URL.', 400);
      }
      const title = String(item.title || 'Video segment').trim().slice(0, 120) || 'Video segment';
      const durationSeconds = clampInt(item.durationSeconds, 3, 600, 15);
      out.push({
        id: item.id && String(item.id).startsWith('seg_') ? String(item.id).slice(0, 48) : `seg_v_${newId(8)}`,
        type: 'video',
        title,
        url,
        durationSeconds
      });
    }
    if (out.length >= 40) break;
  }
  if (!out.length) throw new QuizError('Add at least one video or quiz question to the timeline.', 400);
  return out;
}

export function normalizeBackgroundMusic(input = {}, existing = {}) {
  const src = input || {};
  const ex = existing || {};
  const url = src.url !== undefined ? String(src.url || '').trim() : String(ex.url || '').trim();
  if (url && !isSafeMediaUrl(url)) {
    throw new QuizError('Enter a valid uploaded audio file or http(s) URL for background music.', 400);
  }
  const volumeNumber = Number(src.volume !== undefined ? src.volume : ex.volume !== undefined ? ex.volume : 0.35);
  const volume = Number.isFinite(volumeNumber) ? Math.max(0, Math.min(1, volumeNumber)) : 0.35;
  return {
    url,
    title: String(src.title !== undefined ? src.title : ex.title || 'Background music').trim().slice(0, 120) || 'Background music',
    playing: Boolean(src.playing !== undefined ? src.playing : ex.playing),
    loop: src.loop !== undefined ? Boolean(src.loop) : ex.loop !== undefined ? Boolean(ex.loop) : true,
    volume
  };
}

export function createSession(quiz, now = Date.now()) {
  const questions = cloneQuestions(quiz.questions);
  return {
    id: `s_${newId(8)}`,
    quizId: quiz.id,
    title: quiz.title,
    description: quiz.description || '',
    status: 'lobby',
    autoAdvance: true,
    stoppedRemainingMs: null,
    currentQuestionIndex: -1,
    currentTimelineIndex: -1,
    phaseStartedAt: null,
    phaseEndsAt: null,
    defaultTimerSeconds: clampInt(quiz.defaultTimerSeconds, 5, 300, DEFAULT_TIMER_SECONDS),
    countdownSeconds: clampInt(quiz.countdownSeconds, 0, 120, DEFAULT_COUNTDOWN_SECONDS),
    questions,
    timeline: buildDefaultTimeline(questions),
    backgroundMusic: normalizeBackgroundMusic(),
    musicStartedAt: null,
    stoppedAt: null,
    stoppedFromStatus: null,
    videoUrl: null,
    participants: [],
    answers: {},
    questionResults: {},
    finalLeaderboard: null,
    createdAt: now,
    startedAt: null,
    endedAt: null
  };
}

export function markOnline(session, userId, online) {
  const p = (session.participants || []).find((x) => x.userId === userId);
  if (p) p.online = Boolean(online);
}

export function addParticipant(session, user, now = Date.now()) {
  const existing = session.participants.find((p) => p.userId === user.id);
  if (existing) {
    existing.name = user.name;
    existing.surname = user.surname;
    existing.tehsil = user.tehsil;
    existing.mobile = user.mobile;
    return { participant: existing, joinedNow: false };
  }
  if (session.status === 'ended') throw new QuizError('This quiz has already ended.', 409);
  const participant = {
    userId: user.id,
    name: user.name,
    surname: user.surname,
    tehsil: user.tehsil,
    mobile: user.mobile,
    joinedAt: now,
    score: 0,
    correctCount: 0,
    answeredCount: 0,
    totalResponseMs: 0,
    online: true
  };
  session.participants.push(participant);
  return { participant, joinedNow: true };
}

function beginQuestion(session, index, now) {
  const q = session.questions[index];
  if (!q) throw new QuizError('No question available.', 400);
  const timeline = ensureTimeline(session);
  const timelineIndex = timeline.findIndex((seg) => seg.type === 'question' && seg.questionId === q.id);
  if (timelineIndex >= 0) session.currentTimelineIndex = timelineIndex;
  session.currentQuestionIndex = index;
  session.videoUrl = null;
  session.status = 'question';
  session.phaseStartedAt = now;
  session.phaseEndsAt = now + questionTimerSeconds(session, q) * 1000;
}

function beginPreQuestion(session, qIndex, now) {
  const q = session.questions[qIndex];
  if (!q) return false;
  const timeline = ensureTimeline(session);
  const timelineIndex = timeline.findIndex((seg) => seg.type === 'question' && seg.questionId === q.id);
  if (timelineIndex >= 0) session.currentTimelineIndex = timelineIndex;
  session.currentQuestionIndex = qIndex;
  session.videoUrl = null;
  session.status = 'prequestion';
  session.phaseStartedAt = now;
  session.phaseEndsAt = now + PRE_QUESTION_SECONDS * 1000;
  return true;
}

function beginTimelineSegment(session, index, now) {
  const timeline = ensureTimeline(session);
  const seg = timeline[index];
  if (!seg) return false;
  session.currentTimelineIndex = index;
  if (seg.type === 'question') {
    const qIndex = session.questions.findIndex((q) => q.id === seg.questionId);
    if (qIndex < 0) return advanceTimeline(session, index + 1, now);
    beginPreQuestion(session, qIndex, now);
    return true;
  }
  session.status = 'video';
  session.currentQuestionIndex = -1;
  session.videoUrl = seg.url;
  session.phaseStartedAt = now;
  session.phaseEndsAt = now + clampInt(seg.durationSeconds, 3, 600, 15) * 1000;
  session.currentVideoTitle = seg.title || 'Video segment';
  return true;
}

function advanceTimeline(session, fromIndex, now) {
  const timeline = ensureTimeline(session);
  for (let i = fromIndex; i < timeline.length; i += 1) {
    if (beginTimelineSegment(session, i, now)) return true;
  }
  return false;
}

export function startSession(session, now = Date.now()) {
  if (session.status !== 'lobby' && session.status !== 'stopped') {
    throw new QuizError('The quiz session has already been started.', 409);
  }
  const timeline = ensureTimeline(session);
  if (!timeline.length) throw new QuizError('Add at least one question or video segment before starting the quiz.', 400);
  const resumed = session.status === 'stopped';
  const resumeStatus = session.stoppedFromStatus;
  session.startedAt = session.startedAt || now;
  session.endedAt = null;
  session.stoppedAt = null;
  session.stoppedFromStatus = null;
  session.phaseStartedAt = now;
  if (resumed && resumeStatus && ['question', 'leaderboard', 'video', 'countdown', 'prequestion'].includes(resumeStatus)) {
    session.status = resumeStatus;
    const remaining = Math.max(0, session.stoppedRemainingMs ?? 0);
    session.stoppedRemainingMs = null;
    session.phaseEndsAt = now + (resumeStatus === 'leaderboard' && remaining <= 0 && session.autoAdvance !== false ? AUTO_LEADERBOARD_MS : remaining);
  } else if (resumed && resumeStatus === 'leaderboard' && session.currentTimelineIndex >= 0) {
    session.status = 'leaderboard';
    session.phaseEndsAt = session.autoAdvance !== false ? now + AUTO_LEADERBOARD_MS : null;
  } else if (!resumed && session.countdownSeconds > 0) {
    session.status = 'countdown';
    session.phaseEndsAt = now + session.countdownSeconds * 1000;
  } else if (resumed && session.currentTimelineIndex >= 0) {
    beginTimelineSegment(session, session.currentTimelineIndex, now);
  } else {
    beginTimelineSegment(session, 0, now);
  }
  if (session.backgroundMusic?.url) {
    session.backgroundMusic.playing = true;
    session.musicStartedAt = now;
  }
  return session;
}

export function stopSession(session, now = Date.now()) {
  if (!session || session.status === 'ended') return session;
  if (session.status === 'stopped') return session;
  if (session.status !== 'lobby') {
    session.stoppedFromStatus = session.status;
    session.stoppedRemainingMs = session.phaseEndsAt ? Math.max(0, session.phaseEndsAt - now) : null;
    session.stoppedAt = now;
    session.status = 'stopped';
    session.phaseEndsAt = null;
    if (session.backgroundMusic) session.backgroundMusic.playing = false;
  }
  return session;
}

export function allAnswered(session) {
  if (!session) return false;
  const q = session.questions[session.currentQuestionIndex];
  if (!q || !session.participants.length) return false;
  const answers = session.answers?.[q.id] || {};
  return session.participants.every((p) => answers[p.userId] && !answers[p.userId].unanswered);
}

export function tickSession(session, now = Date.now()) {
  if (!session || session.status === 'ended' || session.status === 'stopped') return false;
  // Everyone has answered: reveal automatically without waiting for the timer.
  if (session.status === 'question' && session.autoAdvance !== false && allAnswered(session)) {
    revealCurrentQuestion(session, now);
    return true;
  }
  if (!session.phaseEndsAt) return false;
  if (now < session.phaseEndsAt) return false;
  if (session.status === 'countdown') {
    if (!advanceTimeline(session, 0, now)) endSession(session, now);
    return true;
  }
  if (session.status === 'prequestion') {
    beginQuestion(session, session.currentQuestionIndex, now);
    return true;
  }
  if (session.status === 'question') {
    revealCurrentQuestion(session, now);
    return true;
  }
  if (session.status === 'leaderboard') {
    const nextIndex = (session.currentTimelineIndex ?? -1) + 1;
    if (!advanceTimeline(session, nextIndex, now)) endSession(session, now);
    return true;
  }
  if (session.status === 'video') {
    const nextIndex = (session.currentTimelineIndex ?? -1) + 1;
    if (!advanceTimeline(session, nextIndex, now)) endSession(session, now);
    return true;
  }
  return false;
}

export function submitAnswer(session, userId, payload, now = Date.now()) {
  if (!session) throw new QuizError('No live quiz session.', 404);
  if (session.status !== 'question') throw new QuizError('There is no active question right now.', 409);
  const participant = session.participants.find((p) => p.userId === userId);
  if (!participant) throw new QuizError('Join the live quiz before answering.', 403);
  const q = session.questions[session.currentQuestionIndex];
  if (!q) throw new QuizError('No active question right now.', 409);
  if (payload?.questionId && payload.questionId !== q.id) {
    throw new QuizError('This question is no longer active.', 409);
  }
  if (now > session.phaseEndsAt) throw new QuizError('Time is up for this question.', 409);

  session.answers[q.id] = session.answers[q.id] || {};
  if (session.answers[q.id][userId]) throw new QuizError('You have already answered this question.', 409);

  let response;
  if (q.type === 'text') {
    const textAnswer = typeof payload?.textAnswer === 'string' ? payload.textAnswer.trim() : '';
    if (!textAnswer) throw new QuizError('Enter your answer before submitting.', 400);
    if (textAnswer.length > 120) throw new QuizError('Answer must be 120 characters or fewer.', 400);
    response = { selectedOptionIds: [], textAnswer };
  } else {
    const raw = Array.isArray(payload?.selectedOptionIds) ? payload.selectedOptionIds.map(String) : [];
    const unique = [...new Set(raw)];
    const validIds = new Set((q.options || []).map((o) => o.id));
    if (!unique.length) throw new QuizError('Select an answer before submitting.', 400);
    if (unique.some((x) => !validIds.has(x))) throw new QuizError('Invalid answer option.', 400);
    if (q.type === 'multiple') {
      if (unique.length > validIds.size) throw new QuizError('Invalid answer option.', 400);
    } else if (unique.length !== 1) {
      throw new QuizError('Select one answer only.', 400);
    }
    response = { selectedOptionIds: unique, textAnswer: '' };
  }

  const timerSeconds = questionTimerSeconds(session, q);
  const timerMs = timerSeconds * 1000;
  const elapsedMs = Math.min(timerMs, Math.max(0, now - session.phaseStartedAt));
  const score = scoreResponse(q, response, elapsedMs, timerSeconds);
  const record = {
    userId,
    selectedOptionIds: response.selectedOptionIds,
    textAnswer: response.textAnswer,
    submittedAt: now,
    elapsedMs: score.elapsedMs,
    fraction: score.fraction,
    correct: score.correct,
    points: score.points,
    unanswered: false
  };
  session.answers[q.id][userId] = record;
  if (session.autoAdvance !== false && allAnswered(session)) {
    revealCurrentQuestion(session, now);
  }
  return { answer: record, question: q };
}

function rankParticipants(session) {
  const rows = session.participants.map((p) => ({
    userId: p.userId,
    name: p.name,
    surname: p.surname,
    tehsil: p.tehsil,
    score: p.score || 0,
    correctCount: p.correctCount || 0,
    answeredCount: p.answeredCount || 0,
    totalResponseMs: p.totalResponseMs || 0,
    joinedAt: p.joinedAt || 0
  }));
  rows.sort((a, b) =>
    b.score - a.score ||
    a.totalResponseMs - b.totalResponseMs ||
    a.joinedAt - b.joinedAt ||
    a.userId.localeCompare(b.userId));
  return rows.map((row, index) => ({ ...row, rank: index + 1 }));
}

export function buildLeaderboard(session) {
  return rankParticipants(session);
}

export function revealCurrentQuestion(session, now = Date.now()) {
  if (session.status !== 'question') return false;
  const q = session.questions[session.currentQuestionIndex];
  if (!q) return false;
  const answers = session.answers[q.id] || {};
  for (const p of session.participants) {
    if (!answers[p.userId]) {
      answers[p.userId] = {
        userId: p.userId,
        selectedOptionIds: [],
        textAnswer: '',
        submittedAt: null,
        elapsedMs: null,
        fraction: 0,
        correct: false,
        points: 0,
        unanswered: true
      };
    }
  }
  session.answers[q.id] = answers;

  for (const p of session.participants) {
    const a = answers[p.userId];
    p.score = (p.score || 0) + (a.points || 0);
    if (!a.unanswered) {
      p.answeredCount = (p.answeredCount || 0) + 1;
      p.totalResponseMs = (p.totalResponseMs || 0) + (a.elapsedMs || 0);
    }
    if (a.correct) p.correctCount = (p.correctCount || 0) + 1;
  }

  const leaderboard = rankParticipants(session);
  const perQuestionLeaderboard = session.participants
    .map((p) => {
      const a = answers[p.userId];
      return {
        userId: p.userId,
        name: p.name,
        surname: p.surname,
        tehsil: p.tehsil,
        points: a.points || 0,
        correct: Boolean(a.correct),
        unanswered: Boolean(a.unanswered),
        elapsedMs: a.elapsedMs,
        cumulativeScore: p.score || 0
      };
    })
    .sort((a, b) =>
      b.points - a.points ||
      (a.elapsedMs ?? Infinity) - (b.elapsedMs ?? Infinity) ||
      a.name.localeCompare(b.name))
    .map((row, index) => ({ ...row, rank: index + 1 }));

  session.questionResults[q.id] = {
    questionId: q.id,
    index: session.currentQuestionIndex,
    text: q.text,
    type: q.type,
    options: (q.options || []).map((o) => ({ id: o.id, text: o.text })),
    correctOptionIds: [...(q.correctOptionIds || [])],
    correctText: q.correctText || '',
    acceptedAnswers: [...(q.acceptedAnswers || [])],
    answeredCount: Object.values(answers).filter((a) => !a.unanswered).length,
    correctCount: Object.values(answers).filter((a) => a.correct).length,
    totalParticipants: session.participants.length,
    perQuestionLeaderboard,
    cumulativeLeaderboard: leaderboard,
    finishedAt: now
  };
  session.status = 'leaderboard';
  session.phaseStartedAt = now;
  session.phaseEndsAt = session.autoAdvance !== false ? now + AUTO_LEADERBOARD_MS : null;
  return true;
}

export function nextQuestion(session, now = Date.now()) {
  if (session.status === 'video') {
    const nextIndex = (session.currentTimelineIndex ?? -1) + 1;
    if (!advanceTimeline(session, nextIndex, now)) {
      throw new QuizError('There is no next timeline segment.', 409);
    }
    return session;
  }
  if (session.status === 'question') revealCurrentQuestion(session, now);
  if (session.status !== 'leaderboard') throw new QuizError('Reveal the current question before moving on.', 409);
  const timeline = ensureTimeline(session);
  const nextIndex = (session.currentTimelineIndex ?? -1) + 1;
  if (!advanceTimeline(session, nextIndex, now)) {
    throw new QuizError('This was the final question. Finish the quiz to show the podium.', 409);
  }
  return session;
}

export function endSession(session, now = Date.now()) {
  if (session.status === 'ended') return session;
  if (session.status === 'question') revealCurrentQuestion(session, now);
  if (session.status === 'countdown' || session.status === 'lobby' || session.status === 'stopped') {
    session.startedAt = session.startedAt || now;
  }
  session.status = 'ended';
  session.endedAt = now;
  session.phaseEndsAt = null;
  if (session.backgroundMusic) session.backgroundMusic.playing = false;
  session.finalLeaderboard = rankParticipants(session);
  session.podium = session.finalLeaderboard.slice(0, 10);
  return session;
}

export function findAnswer(session, questionId, userId) {
  return session.answers?.[questionId]?.[userId] || null;
}
