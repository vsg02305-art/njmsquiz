import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { store, UPLOADS_DIR, newId, DEFAULT_LOGO_URL } from './store.js';
import { adminToken, adminCredentials, checkAdminCredentials } from './auth.js';
import { ApiError, wrap, requireAdmin, streamAdminAuth, rateLimit } from './http.js';
import {
  adminLiveState,
  adminSessionDetail,
  schedulePush,
  pushBroadcast,
  pushAdminEvent,
  pushNotifications,
  publicNotification,
  activeSession,
  currentSession
} from './live.js';
import {
  buildQuestion,
  DEFAULT_TIMER_SECONDS,
  DEFAULT_COUNTDOWN_SECONDS,
  clampInt,
  isSafeMediaUrl,
  TYPE_LABELS,
  QUESTION_TYPES,
  normalizeText,
  createSession,
  startSession,
  stopSession,
  tickSession,
  revealCurrentQuestion,
  nextQuestion,
  endSession,
  normalizeTimeline,
  normalizeBackgroundMusic,
  ensureTimeline,
  buildLeaderboard,
  QuizError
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
const AUDIO_TYPES = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/ogg': 'ogg',
  'audio/aac': 'aac'
};

function removeLogoFile(url) {
  if (typeof url !== 'string' || !url.startsWith('/uploads/logo_')) return;
  const name = path.basename(url);
  if (!name.startsWith('logo_')) return;
  try { fs.unlinkSync(path.join(UPLOADS_DIR, name)); } catch { /* ignore missing file */ }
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
  const rawSchedule =
    src.scheduledAt !== undefined ? src.scheduledAt : existing ? existing.scheduledAt : null;
  let scheduledAt = null;
  if (rawSchedule !== null && rawSchedule !== undefined && rawSchedule !== '') {
    const parsed = typeof rawSchedule === 'number' ? rawSchedule : Date.parse(String(rawSchedule));
    if (!Number.isFinite(parsed)) {
      throw new ApiError('Upcoming quiz date & time is not valid.', 400);
    }
    scheduledAt = Math.round(parsed);
  }
  return {
    title,
    description,
    defaultTimerSeconds: Math.round(timerNumber),
    countdownSeconds: Math.round(countdownNumber),
    scheduledAt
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
  const rawMedia = String(
    body?.mediaUrl ?? body?.videoUrl ?? body?.imageUrl ??
      existing?.mediaUrl ?? existing?.videoUrl ?? existing?.imageUrl ?? ''
  ).trim();
  let mediaType = String(body?.mediaType ?? '').toLowerCase();
  if (mediaType !== 'image' && mediaType !== 'video') mediaType = existing?.mediaType || '';
  if (!mediaType) {
    if (body?.videoUrl && !body?.imageUrl) mediaType = 'video';
    else mediaType = /\.(mp4|webm|mov|ogv|ogg)(\?|#|$)/i.test(rawMedia) ? 'video' : 'image';
  }
  if (!rawMedia) throw new ApiError('Upload an ad image or video, or enter a media URL.', 400);
  if (!isSafeMediaUrl(rawMedia)) throw new ApiError('Ad media must be an uploaded file or a valid http(s) URL.', 400);
  const rawDuration = body?.durationSeconds ?? existing?.durationSeconds ?? 8;
  const durationSeconds = clampInt(rawDuration, 3, 120, 8);
  const active = body?.active === undefined ? (existing ? existing.active !== false : true) : Boolean(body.active);
  return {
    title,
    mediaUrl: rawMedia,
    mediaType,
    imageUrl: mediaType === 'image' ? rawMedia : '',
    videoUrl: mediaType === 'video' ? rawMedia : '',
    durationSeconds,
    active
  };
}

function endedSessions(db) {
  return db.sessions
    .filter((s) => s.status === 'ended')
    .sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0));
}

function buildDetailCsv(session) {
  const header = [
    'Rank',
    'Name',
    'Surname',
    'Mobile',
    'Tehsil',
    'Question No',
    'Question',
    'Question Type',
    'Selected Answer',
    'Correct Answer',
    'Is Correct',
    'Points',
    'Response Time (s)',
    'Unanswered'
  ];
  const lines = [header.map(csvCell).join(',')];
  const board = session.finalLeaderboard || buildLeaderboard(session);
  const rankMap = new Map(board.map((r) => [r.userId, r.rank]));
  for (const p of session.participants) {
    session.questions.forEach((q, i) => {
      const a = session.answers?.[q.id]?.[p.userId] || null;
      const optionText = (ids) =>
        (ids || []).map((id) => q.options?.find((o) => o.id === id)?.text || id).join(' | ');
      const correct = q.type === 'text' ? q.correctText || '' : optionText(q.correctOptionIds);
      lines.push(
        [
          rankMap.get(p.userId) || '',
          p.name,
          p.surname,
          p.mobile,
          p.tehsil,
          i + 1,
          q.text,
          TYPE_LABELS[q.type] || q.type,
          a ? a.textAnswer || optionText(a.selectedOptionIds) : '',
          correct,
          a && !a.unanswered ? (a.correct ? 'Yes' : 'No') : '',
          a && !a.unanswered ? a.points || 0 : 0,
          a ? ((a.elapsedMs || 0) / 1000).toFixed(2) : '',
          !a || a.unanswered ? 'Yes' : 'No'
        ]
          .map(csvCell)
          .join(',')
      );
    });
  }
  return lines.join('\r\n');
}

function buildAllResultsCsv(db) {
  const header = [
    'Session ID',
    'Quiz',
    'Ended At',
    'Rank',
    'Name',
    'Surname',
    'Mobile',
    'Tehsil',
    'Score',
    'Correct Answers',
    'Answered Questions',
    'Total Questions',
    'Total Response Time (s)'
  ];
  const lines = [header.map(csvCell).join(',')];
  for (const session of endedSessions(db)) {
    const board = session.finalLeaderboard || buildLeaderboard(session);
    for (const row of board) {
      const p = session.participants.find((x) => x.userId === row.userId) || {};
      lines.push(
        [
          session.id,
          session.title,
          new Date(session.endedAt || session.createdAt || Date.now()).toISOString(),
          row.rank,
          row.name,
          row.surname,
          p.mobile || '',
          row.tehsil,
          row.score,
          row.correctCount,
          row.answeredCount,
          session.questions.length,
          ((p.totalResponseMs || 0) / 1000).toFixed(2)
        ]
          .map(csvCell)
          .join(',')
      );
    }
  }
  return lines.join('\r\n');
}

function buildAllResultsJson(db) {
  return {
    exportedAt: new Date().toISOString(),
    sessions: endedSessions(db).map((session) => adminSessionDetail(session, db))
  };
}

// ---------- Bulk question upload helpers ----------
const BULK_TYPE_ALIASES = {
  single: 'single',
  singlechoice: 'single',
  singlecorrect: 'single',
  mcq: 'single',
  radio: 'single',
  multiple: 'multiple',
  multi: 'multiple',
  multicast: 'multiple',
  multiply: 'multiple',
  multiselect: 'multiple',
  multiplechoice: 'multiple',
  multiplecorrect: 'multiple',
  truefalse: 'truefalse',
  tf: 'truefalse',
  boolean: 'truefalse',
  trueorfalse: 'truefalse',
  image: 'image',
  photo: 'image',
  picture: 'image',
  video: 'video',
  text: 'text',
  typed: 'text',
  short: 'text',
  shortanswer: 'text',
  fill: 'text',
  fillintheblank: 'text'
};

const CSV_COLUMN_ALIASES = {
  type: ['type', 'questiontype', 'qtype'],
  text: ['question', 'questiontext', 'text', 'q'],
  correct: ['correct', 'correctanswer', 'correctanswers', 'answer', 'correctoption', 'correctoptionid', 'correctoptionids'],
  points: ['points', 'marks', 'score'],
  timerSeconds: ['timer', 'timerseconds', 'time', 'seconds'],
  mediaUrl: ['mediaurl', 'media', 'image', 'imageurl', 'video', 'videourl', 'url'],
  acceptedAnswers: ['acceptedanswers', 'accepted', 'alternatives', 'otheranswers', 'acceptedanswer'],
  options: ['options', 'choices']
};

function normalizeBulkType(raw) {
  const key = String(raw ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (!key) return '';
  return BULK_TYPE_ALIASES[key] || key;
}

function splitBulkTokens(value) {
  return String(value ?? '')
    .split(/[|;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function resolveCorrectTokens(tokens, options) {
  const ids = [];
  for (const raw of tokens) {
    const tok = String(raw).trim().replace(/^["']|["']$/g, '');
    if (!tok) continue;
    const up = tok.toUpperCase();
    if (/^[A-J]$/.test(up)) {
      const idx = up.charCodeAt(0) - 65;
      if (options[idx]) {
        ids.push(options[idx].id);
        continue;
      }
    }
    if (/^\d{1,2}$/.test(tok)) {
      const n = Number(tok);
      if (n >= 1 && n <= options.length) {
        ids.push(options[n - 1].id);
        continue;
      }
    }
    const norm = normalizeText(tok);
    let match = options.find((o) => normalizeText(o.text) === norm);
    if (!match && (norm === 'true' || norm === 't')) match = options.find((o) => normalizeText(o.text) === 'true');
    if (!match && (norm === 'false' || norm === 'f')) match = options.find((o) => normalizeText(o.text) === 'false');
    if (match) {
      ids.push(match.id);
      continue;
    }
    return {
      error: `Correct answer “${tok}” does not match any option (${options
        .map((o) => `${o.id}=${o.text}`)
        .join(', ')}).`
    };
  }
  const unique = [...new Set(ids)];
  if (!unique.length) return { error: 'Correct answer is missing.' };
  return { ids: unique };
}

function normalizeBulkQuestion(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Each question must be an object.' };
  }
  const typeIn = raw.type ?? raw.qtype ?? raw.questionType;
  const type = normalizeBulkType(typeIn) || 'single';
  if (!QUESTION_TYPES.includes(type)) {
    return { error: `Unknown question type “${typeIn ?? ''}”. Use one of: ${QUESTION_TYPES.join(', ')}.` };
  }
  const text = String(raw.text ?? raw.question ?? raw.q ?? '').trim();
  if (!text) return { error: 'Question text is required.' };

  const input = { type, text };
  if (raw.points !== undefined && raw.points !== '') input.points = Number(raw.points);
  const timerVal = raw.timerSeconds ?? raw.timer ?? raw.time;
  if (timerVal !== undefined && timerVal !== '' && timerVal !== null) input.timerSeconds = Number(timerVal);
  const media = raw.mediaUrl ?? raw.media ?? raw.imageUrl ?? raw.videoUrl ?? raw.url;
  if (media !== undefined && media !== null && String(media).trim() !== '') input.mediaUrl = String(media).trim();

  if (type === 'text') {
    const correctRaw = raw.correctText ?? raw.correct ?? raw.correctAnswer ?? raw.answer ?? '';
    input.correctText = String(Array.isArray(correctRaw) ? correctRaw[0] ?? '' : correctRaw ?? '').trim();
    const acceptedRaw = raw.acceptedAnswers ?? raw.accepted ?? raw.alternatives ?? '';
    input.acceptedAnswers = Array.isArray(acceptedRaw) ? acceptedRaw.map(String) : splitBulkTokens(acceptedRaw);
    return { input };
  }

  let optionTexts = [];
  if (Array.isArray(raw.options)) {
    optionTexts = raw.options
      .map((o) => (o && typeof o === 'object' ? String(o.text ?? o.label ?? o.value ?? '') : String(o ?? '')))
      .map((s) => s.trim())
      .filter(Boolean);
  } else if (typeof raw.options === 'string' && raw.options.trim()) {
    optionTexts = splitBulkTokens(raw.options);
  }
  let options = optionTexts.map((t, i) => ({ id: String.fromCharCode(65 + i), text: t }));
  if (!options.length && type === 'truefalse') {
    options = [{ id: 'A', text: 'True' }, { id: 'B', text: 'False' }];
  }
  input.options = options;

  const correctRaw = raw.correct ?? raw.correctOptionIds ?? raw.correctOptionId ?? raw.correctAnswer ?? raw.correctAnswers ?? raw.answer ?? '';
  const tokens = Array.isArray(correctRaw) ? correctRaw.map(String) : splitBulkTokens(correctRaw);
  if (!tokens.length) {
    return { error: 'Correct answer is missing. Use letters (A, B…), numbers (1, 2…) or the exact option text.' };
  }
  if (!options.length) return { error: 'At least two answer options are required.' };
  const resolved = resolveCorrectTokens(tokens, options);
  if (resolved.error) return { error: resolved.error };
  if (type !== 'multiple' && resolved.ids.length !== 1) {
    return { error: 'This question type needs exactly one correct option.' };
  }
  input.correctOptionIds = resolved.ids;
  return { input };
}

function parseCsvText(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let inQuotes = false;
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n') {
      row.push(cur);
      cur = '';
      rows.push(row);
      row = [];
    } else if (ch === '\r') {
      if (src[i + 1] !== '\n') {
        row.push(cur);
        cur = '';
        rows.push(row);
        row = [];
      }
    } else cur += ch;
  }
  if (cur.length || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

function csvRowToBulkQuestion(row, header) {
  const get = (aliases) => {
    for (const a of aliases) {
      const idx = header.indexOf(a);
      if (idx >= 0) return String(row[idx] ?? '').trim();
    }
    return '';
  };
  const q = {
    type: get(CSV_COLUMN_ALIASES.type) || 'single',
    text: get(CSV_COLUMN_ALIASES.text),
    correct: get(CSV_COLUMN_ALIASES.correct),
    points: get(CSV_COLUMN_ALIASES.points),
    timerSeconds: get(CSV_COLUMN_ALIASES.timerSeconds),
    mediaUrl: get(CSV_COLUMN_ALIASES.mediaUrl),
    acceptedAnswers: splitBulkTokens(get(CSV_COLUMN_ALIASES.acceptedAnswers))
  };
  const opts = [];
  for (let n = 1; n <= 8; n++) {
    const v = get([`option${n}`, `opt${n}`, `choice${n}`, `answer${n}`]);
    if (v) opts.push(v);
  }
  if (!opts.length) {
    const joined = get(CSV_COLUMN_ALIASES.options);
    if (joined) opts.push(...splitBulkTokens(joined));
  }
  if (opts.length) q.options = opts;
  return q;
}

function parseQuestionsFromCsvText(csvText) {
  const rows = parseCsvText(csvText);
  if (rows.length < 2) throw new ApiError('CSV must include a header row and at least one question row.', 400);
  const header = rows[0].map((h) => String(h).trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
  if (!CSV_COLUMN_ALIASES.text.some((h) => header.includes(h))) {
    throw new ApiError('CSV header must include a Question column. Download the template for the expected format.', 400);
  }
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    out.push({ line: i + 1, raw: csvRowToBulkQuestion(rows[i], header) });
  }
  return out;
}

const BULK_TEMPLATE_EXAMPLES = [
  {
    type: 'single',
    text: 'Which city is the headquarters of Nagpur district?',
    options: ['Nagpur', 'Mumbai', 'Pune', 'Delhi'],
    correct: ['A'],
    points: 1000,
    timerSeconds: 20
  },
  {
    type: 'multiple',
    text: 'Select the colours of the Indian national flag.',
    options: ['Saffron', 'White', 'Green', 'Blue'],
    correct: ['A', 'B', 'C'],
    points: 1000,
    timerSeconds: 20
  },
  {
    type: 'truefalse',
    text: 'Nagpur is in the state of Maharashtra.',
    correct: ['True'],
    points: 500,
    timerSeconds: 15
  },
  {
    type: 'text',
    text: 'Which river flows through the centre of Nagpur city?',
    correctText: 'Nag',
    acceptedAnswers: ['Nag River', 'Nag Nadi'],
    points: 500,
    timerSeconds: 20
  },
  {
    type: 'image',
    text: 'Look at the photo and identify the festival.',
    options: ['Diwali', 'Holi', 'Eid', 'Onam'],
    correct: ['A'],
    mediaUrl: '/uploads/example.jpg',
    points: 1000,
    timerSeconds: 20
  },
  {
    type: 'video',
    text: 'Watch the clip and choose the correct answer.',
    options: ['Option A', 'Option B', 'Option C', 'Option D'],
    correct: ['B'],
    mediaUrl: '/uploads/example.mp4',
    points: 1000,
    timerSeconds: 20
  }
];

function buildQuestionTemplateCsv() {
  const header = ['Type', 'Question', 'Option1', 'Option2', 'Option3', 'Option4', 'Correct', 'Points', 'Timer', 'MediaUrl', 'AcceptedAnswers'];
  const lines = [header.map(csvCell).join(',')];
  const rows = [
    ['single', 'Which city is the headquarters of Nagpur district?', 'Nagpur', 'Mumbai', 'Pune', 'Delhi', 'A', 1000, 20, '', ''],
    ['multiple', 'Select the colours of the Indian national flag.', 'Saffron', 'White', 'Green', 'Blue', 'A|B|C', 1000, 20, '', ''],
    ['truefalse', 'Nagpur is in the state of Maharashtra.', '', '', '', '', 'True', 500, 15, '', ''],
    ['text', 'Which river flows through the centre of Nagpur city?', '', '', '', '', 'Nag', 500, 20, '', 'Nag River|Nag Nadi'],
    ['image', 'Look at the photo and identify the festival.', 'Diwali', 'Holi', 'Eid', 'Onam', 'A', 1000, 20, '/uploads/example.jpg', ''],
    ['video', 'Watch the clip and choose the correct answer.', 'Option A', 'Option B', 'Option C', 'Option D', 'B', 1000, 20, '/uploads/example.mp4', '']
  ];
  for (const r of rows) lines.push(r.map(csvCell).join(','));
  return lines.join('\r\n');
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

  app.get(
    '/api/admin/database',
    requireAdmin,
    wrap(async (req, res) => {
      res.json({ database: store.databaseStatus(), serverTime: Date.now() });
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
          scheduledAt: q.scheduledAt || null,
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
      schedulePush();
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
      schedulePush();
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

  app.post(
    '/api/admin/quizzes/:id/questions/bulk',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const quiz = requireQuiz(db, req.params.id);
      const body = req.body;
      let entries = [];
      if (Array.isArray(body)) {
        entries = body.map((raw, i) => ({ line: null, index: i + 1, raw }));
      } else if (Array.isArray(body?.questions)) {
        entries = body.questions.map((raw, i) => ({ line: null, index: i + 1, raw }));
      } else if (typeof body?.csv === 'string' && body.csv.trim()) {
        entries = parseQuestionsFromCsvText(body.csv).map((e) => ({ ...e, index: e.line }));
      } else if (typeof body === 'string' && body.trim()) {
        entries = parseQuestionsFromCsvText(body).map((e) => ({ ...e, index: e.line }));
      }
      if (!entries.length) throw new ApiError('Provide questions as a JSON array or CSV text.', 400);
      if (entries.length > 100) throw new ApiError('You can upload at most 100 questions at once.', 400);
      if (quiz.questions.length + entries.length > 100) {
        throw new ApiError(
          `This quiz already has ${quiz.questions.length} question${quiz.questions.length === 1 ? '' : 's'}. A quiz can have at most 100.`,
          400
        );
      }
      const errors = [];
      const built = [];
      entries.forEach((entry) => {
        const label = entry.line != null ? `Row ${entry.line}` : `Question ${entry.index}`;
        const normalized = normalizeBulkQuestion(entry.raw);
        if (normalized.error) {
          errors.push(`${label}: ${normalized.error}`);
          return;
        }
        const result = buildQuestion(normalized.input);
        if (result.errors.length) {
          errors.push(`${label}: ${result.errors.join(' ')}`);
          return;
        }
        built.push(result.question);
      });
      if (errors.length) {
        const preview = errors.slice(0, 3).join(' | ');
        throw new ApiError(
          `Bulk upload failed: ${preview}${errors.length > 3 ? ` (+${errors.length - 3} more)` : ''}`,
          400,
          { errors }
        );
      }
      if (!built.length) throw new ApiError('No questions were found in the upload.', 400);
      quiz.questions.push(...built);
      quiz.updatedAt = Date.now();
      store.markDirty();
      res.status(201).json({ added: built.length, questions: built, quiz });
    })
  );

  app.get(
    '/api/admin/questions/template',
    requireAdmin,
    wrap(async (req, res) => {
      const format = String(req.query.format || 'csv').toLowerCase();
      res.setHeader('Cache-Control', 'no-store');
      if (format === 'json') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="njms-question-template.json"');
        res.send(JSON.stringify(BULK_TEMPLATE_EXAMPLES, null, 2));
        return;
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="njms-question-template.csv"');
      res.send(buildQuestionTemplateCsv());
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

  app.put(
    '/api/admin/sessions/:id/timeline',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const session = requireSession(db, req.params.id);
      if (!['lobby', 'stopped'].includes(session.status)) {
        throw new ApiError('Stop the quiz control before editing the timeline.', 409);
      }
      session.timeline = normalizeTimeline(session, req.body?.items);
      if (session.status === 'lobby') {
        session.currentTimelineIndex = -1;
        session.currentQuestionIndex = -1;
      }
      store.markDirty();
      schedulePush();
      res.json({ session: adminSessionDetail(session, db) });
    })
  );

  app.put(
    '/api/admin/sessions/:id/music',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const session = requireSession(db, req.params.id);
      session.backgroundMusic = normalizeBackgroundMusic(req.body || {}, session.backgroundMusic || {});
      if (session.backgroundMusic.playing && !session.backgroundMusic.url) {
        throw new ApiError('Upload or paste a background music file first.', 400);
      }
      session.musicStartedAt = session.backgroundMusic.playing ? Date.now() : null;
      store.markDirty();
      schedulePush();
      res.json({ session: adminSessionDetail(session, db) });
    })
  );

  app.post(
    '/api/admin/sessions/:id/stop',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const session = requireSession(db, req.params.id);
      stopSession(session, Date.now());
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
      if (session.status === 'leaderboard') {
        // Already revealed automatically (all answered or timer ended): stay on the leaderboard.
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

  app.get(
    '/api/admin/sessions/:id/export-questions.csv',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const session = requireSession(db, req.params.id);
      const csv = buildDetailCsv(session);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="njms-results-by-question-${session.id}.csv"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(csv);
    })
  );

  app.get(
    '/api/admin/sessions/:id/export.json',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const session = requireSession(db, req.params.id);
      tickSession(session, Date.now());
      const payload = {
        exportedAt: new Date().toISOString(),
        session: adminSessionDetail(session, db),
        answers: auditAnswers(session)
      };
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="njms-results-${session.id}.json"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(JSON.stringify(payload, null, 2));
    })
  );

  app.get(
    '/api/admin/results/export.csv',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const csv = buildAllResultsCsv(db);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="njms-all-results.csv"');
      res.setHeader('Cache-Control', 'no-store');
      res.send(csv);
    })
  );

  app.get(
    '/api/admin/results/export.json',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const payload = buildAllResultsJson(db);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="njms-all-results.json"');
      res.setHeader('Cache-Control', 'no-store');
      res.send(JSON.stringify(payload, null, 2));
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

  // ---------- In-app notifications (quiz-start timer + text messages) ----------
  app.get(
    '/api/admin/notifications',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const now = Date.now();
      const notifications = [...(db.notifications || [])]
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, 40)
        .map((n) => ({
          ...publicNotification(n),
          active: n.active !== false && (n.endsAt || 0) > now
        }));
      res.json({ notifications, serverTime: now });
    })
  );

  app.post(
    '/api/admin/notifications',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const body = req.body || {};
      const kind = body.kind === 'quiz-timer' ? 'quiz-timer' : 'message';
      const title = String(body.title ?? '').trim();
      const message = String(body.message ?? '').trim();
      if (title.length > 80) throw new ApiError('Notification title must be 80 characters or fewer.', 400);
      if (message.length > 300) throw new ApiError('Notification message must be 300 characters or fewer.', 400);
      if (!title && !message) {
        throw new ApiError('Write a title or message to show on participants’ screens.', 400);
      }
      const type = ['info', 'success', 'warning', 'danger'].includes(body.type)
        ? body.type
        : kind === 'quiz-timer'
          ? 'warning'
          : 'info';
      const now = Date.now();
      let countdownSeconds = 0;
      let targetAt = null;
      let endsAt;
      if (kind === 'quiz-timer') {
        countdownSeconds = clampInt(body.countdownSeconds ?? 60, 5, 24 * 60 * 60, 60);
        targetAt = now + countdownSeconds * 1000;
        const linger = clampInt(body.durationSeconds ?? 15, 0, 600, 15);
        endsAt = targetAt + linger * 1000;
      } else {
        const durationSeconds = clampInt(body.durationSeconds ?? 30, 3, 3600, 30);
        endsAt = now + durationSeconds * 1000;
      }
      const notification = {
        id: `n_${newId(6)}`,
        kind,
        title,
        message,
        type,
        countdownSeconds,
        targetAt,
        createdAt: now,
        endsAt,
        active: true
      };
      if (!Array.isArray(db.notifications)) db.notifications = [];
      db.notifications.push(notification);
      if (db.notifications.length > 60) db.notifications = db.notifications.slice(-60);
      store.markDirty();
      pushNotifications();
      res.status(201).json({ notification: publicNotification(notification) });
    })
  );

  app.post(
    '/api/admin/notifications/:id/stop',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const n = (db.notifications || []).find((x) => x.id === req.params.id);
      if (!n) throw new ApiError('Notification not found.', 404);
      n.active = false;
      n.stoppedAt = Date.now();
      n.endsAt = Math.min(n.endsAt || Date.now(), Date.now());
      store.markDirty();
      pushNotifications();
      res.json({ ok: true, id: n.id });
    })
  );

  app.delete(
    '/api/admin/notifications/:id',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const exists = (db.notifications || []).some((x) => x.id === req.params.id);
      if (!exists) throw new ApiError('Notification not found.', 404);
      db.notifications = db.notifications.filter((x) => x.id !== req.params.id);
      store.markDirty();
      pushNotifications();
      res.json({ ok: true });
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
      if (db.config.activeAdId === ad.id) {
        db.config.activeAdId = null;
        db.config.activeAdStartedAt = null;
      }
      store.markDirty();
      schedulePush();
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/admin/ads/:id/start',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const ad = db.ads.find((a) => a.id === req.params.id);
      if (!ad) throw new ApiError('Ad not found.', 404);
      const now = Date.now();
      ad.active = true;
      ad.startedAt = now;
      ad.updatedAt = now;
      db.config.activeAdId = ad.id;
      db.config.activeAdStartedAt = now;
      store.markDirty();
      schedulePush();
      res.json({ ad, activeAdId: ad.id, adStartedAt: now });
    })
  );

  app.post(
    '/api/admin/ads/:id/stop',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      const ad = db.ads.find((a) => a.id === req.params.id);
      if (!ad) throw new ApiError('Ad not found.', 404);
      ad.active = false;
      ad.updatedAt = Date.now();
      if (db.config.activeAdId === ad.id) {
        db.config.activeAdId = null;
        db.config.activeAdStartedAt = null;
      }
      store.markDirty();
      schedulePush();
      res.json({ ad, activeAdId: db.config.activeAdId || null });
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
      } else if (AUDIO_TYPES[mime]) {
        kind = 'audio';
        ext = AUDIO_TYPES[mime];
      } else {
        throw new ApiError(
          'Unsupported file type. Upload an image (JPG, PNG, WEBP, GIF), video (MP4, WEBM, MOV, OGV) or audio (MP3, WAV, M4A, OGG, AAC).',
          400
        );
      }
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
      const filename = `${kind}_${newId(10)}.${ext}`;
      fs.writeFileSync(path.join(UPLOADS_DIR, filename), req.file.buffer);
      res.status(201).json({ url: `/uploads/${filename}`, kind, size: req.file.size });
    })
  );

  // ---------- Custom logo ----------
  app.post(
    '/api/admin/logo',
    requireAdmin,
    upload.single('file'),
    wrap(async (req, res) => {
      if (!req.file) throw new ApiError('Choose a logo image to upload.', 400);
      const mime = String(req.file.mimetype || '').toLowerCase();
      const ext = IMAGE_TYPES[mime];
      if (!ext) {
        throw new ApiError('Logo must be an image (PNG, JPG, WEBP or GIF).', 400);
      }
      const db = store.db();
      const previous = db.config.logoUrl || '';
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
      const filename = `logo_${newId(10)}.${ext}`;
      fs.writeFileSync(path.join(UPLOADS_DIR, filename), req.file.buffer);
      db.config.logoUrl = `/uploads/${filename}`;
      removeLogoFile(previous);
      store.markDirty();
      schedulePush();
      res.status(201).json({ logoUrl: db.config.logoUrl });
    })
  );

  app.delete(
    '/api/admin/logo',
    requireAdmin,
    wrap(async (req, res) => {
      const db = store.db();
      removeLogoFile(db.config.logoUrl || '');
      db.config.logoUrl = DEFAULT_LOGO_URL;
      store.markDirty();
      schedulePush();
      res.json({ logoUrl: DEFAULT_LOGO_URL });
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
      res.json({ winnersCount: db.config.winnersCount, logoUrl: db.config.logoUrl || '', activeSessionId: db.config.activeSessionId || null });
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
      res.json({ winnersCount: db.config.winnersCount, logoUrl: db.config.logoUrl || '', activeSessionId: db.config.activeSessionId || null });
    })
  );
}

export { currentSession };
