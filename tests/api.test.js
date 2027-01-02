import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'njms-api-'));
process.env.ADMIN_USERNAME = 'host';
process.env.ADMIN_PASSWORD = 'secret-host-pass';

const { startServer } = await import('../server/index.js');
const { stopTickLoop } = await import('../server/live.js');
const { store, DATABASE_FILE } = await import('../server/store.js');
const { QuizDatabase } = await import('../server/database.js');

const { server } = startServer({ port: 0, host: '127.0.0.1' });
await new Promise((resolve) => (server.listening ? resolve() : server.once('listening', resolve)));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

async function call(pathname, { method = 'GET', body, token } = {}) {
  const headers = {};
  let payload;
  if (body !== undefined) {
    if (body instanceof FormData) {
      payload = body;
    } else {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + pathname, { method, headers, body: payload });
  const ct = res.headers.get('content-type') || '';
  let json = null;
  let text = '';
  if (ct.includes('application/json')) json = await res.json();
  else text = await res.text();
  return { status: res.status, json, text, headers: res.headers };
}

async function waitForLiveQuestion(token, index, timeoutMs = 9000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await call('/api/live/state', { token });
    if (last.json && last.json.phase === 'question' && (index == null || last.json.question.index === index)) {
      return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for question ${index}: ${JSON.stringify(last && last.json)}`);
}

async function waitForLivePhase(token, phase, timeoutMs = 9000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await call('/api/live/state', { token });
    if (last.json && last.json.phase === phase) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for phase ${phase}: ${JSON.stringify(last && last.json)}`);
}

async function registerUser({ name, surname, tehsil, mobile }) {
  const request = await call('/api/auth/otp/request', {
    method: 'POST',
    body: { purpose: 'register', name, surname, tehsil, mobile }
  });
  assert.equal(request.status, 200, JSON.stringify(request.json));
  assert.equal(request.json.demo, true);
  assert.match(request.json.demoCode, /^\d{6}$/);
  const verify = await call('/api/auth/otp/verify', {
    method: 'POST',
    body: { otpSessionId: request.json.otpSessionId, code: request.json.demoCode }
  });
  assert.equal(verify.status, 200, JSON.stringify(verify.json));
  return verify.json;
}

async function loginAdmin() {
  const res = await call('/api/admin/login', {
    method: 'POST',
    body: { username: 'host', password: 'secret-host-pass' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.json.token;
}

const ctx = {};

test('meta, participant registration, OTP verify, login and profile', async () => {
  const health = await call('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.app, 'NJMS Quiz Up');
  assert.equal(typeof health.json.uptimeSeconds, 'number');

  const meta = await call('/api/meta');
  assert.equal(meta.status, 200);
  assert.equal(meta.json.demoOtp, true);
  assert.equal(meta.json.adminDefaultCredentials, false);
  assert.ok(meta.json.tehsils.includes('Nagpur Urban'));

  // invalid registration inputs
  let r = await call('/api/auth/otp/request', {
    method: 'POST',
    body: { purpose: 'register', name: 'Aarav', surname: 'Deshmukh', tehsil: 'Nagpur Urban', mobile: '12345' }
  });
  assert.equal(r.status, 400);
  r = await call('/api/auth/otp/request', {
    method: 'POST',
    body: { purpose: 'register', name: 'A', surname: 'Deshmukh', tehsil: 'Nagpur Urban', mobile: '9876543210' }
  });
  assert.equal(r.status, 400);
  r = await call('/api/auth/otp/request', {
    method: 'POST',
    body: { purpose: 'register', name: 'Aarav', surname: 'Deshmukh', tehsil: 'Atlantis', mobile: '9876543210' }
  });
  assert.equal(r.status, 400);

  // valid registration OTP
  const reg = await call('/api/auth/otp/request', {
    method: 'POST',
    body: { purpose: 'register', name: 'Aarav', surname: 'Deshmukh', tehsil: 'Nagpur Urban', mobile: '9876543210' }
  });
  assert.equal(reg.status, 200);
  assert.match(reg.json.demoCode, /^\d{6}$/);
  assert.equal(reg.json.provider, 'demo');

  // wrong code then good code
  const wrong = reg.json.demoCode === '000000' ? '111111' : '000000';
  r = await call('/api/auth/otp/verify', {
    method: 'POST',
    body: { otpSessionId: reg.json.otpSessionId, code: wrong }
  });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Incorrect OTP/);
  assert.equal(r.json.attemptsLeft, 4);

  r = await call('/api/auth/otp/verify', { method: 'POST', body: { otpSessionId: reg.json.otpSessionId, code: '123' } });
  assert.equal(r.status, 400);

  const verified = await call('/api/auth/otp/verify', {
    method: 'POST',
    body: { otpSessionId: reg.json.otpSessionId, code: reg.json.demoCode }
  });
  assert.equal(verified.status, 200);
  assert.ok(verified.json.token);
  assert.equal(verified.json.user.name, 'Aarav');
  assert.equal(verified.json.user.mobile, '9876543210');
  assert.equal(verified.json.user.passwordHash, undefined);
  ctx.userA = { token: verified.json.token, id: verified.json.user.id };

  // duplicate registration rejected once the mobile is registered
  r = await call('/api/auth/otp/request', {
    method: 'POST',
    body: { purpose: 'register', name: 'Aarav', surname: 'Deshmukh', tehsil: 'Nagpur Urban', mobile: '9876543210' }
  });
  assert.equal(r.status, 409);

  // OTP session cannot be reused
  r = await call('/api/auth/otp/verify', {
    method: 'POST',
    body: { otpSessionId: reg.json.otpSessionId, code: reg.json.demoCode }
  });
  assert.equal(r.status, 410);

  // profile
  r = await call('/api/me', { token: ctx.userA.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.name, 'Aarav');
  assert.equal(r.json.stats.quizzesPlayed, 0);
  assert.equal(r.json.activeSession, null);
  assert.equal((await call('/api/me')).status, 401);
  assert.equal((await call('/api/me', { token: 'bad.token' })).status, 401);
  assert.equal((await call('/api/admin/quizzes', { token: ctx.userA.token })).status, 401);

  r = await call('/api/me', { method: 'PATCH', token: ctx.userA.token, body: { name: 'Aaravkumar', tehsil: 'Katol' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.name, 'Aaravkumar');
  assert.equal(r.json.user.tehsil, 'Katol');
  r = await call('/api/me', { method: 'PATCH', token: ctx.userA.token, body: { tehsil: 'Nowhere' } });
  assert.equal(r.status, 400);
  r = await call('/api/me', { method: 'PATCH', token: ctx.userA.token, body: {} });
  assert.equal(r.status, 400);

  // login: unregistered number
  r = await call('/api/auth/otp/request', {
    method: 'POST',
    body: { purpose: 'login', mobile: '9000000000' }
  });
  assert.equal(r.status, 404);

  // login with resend
  const loginReq = await call('/api/auth/otp/request', {
    method: 'POST',
    body: { purpose: 'login', mobile: '9876543210' }
  });
  assert.equal(loginReq.status, 200);
  r = await call('/api/auth/otp/resend', { method: 'POST', body: { otpSessionId: loginReq.json.otpSessionId } });
  assert.equal(r.status, 429);
  assert.ok(r.json.waitSeconds >= 1);

  // simulate cooldown elapsed, then successful resend
  const otpRow = store.db().otps.find((o) => o.id === loginReq.json.otpSessionId);
  otpRow.resendAt = Date.now() - 1;
  const resent = await call('/api/auth/otp/resend', { method: 'POST', body: { otpSessionId: loginReq.json.otpSessionId } });
  assert.equal(resent.status, 200);
  assert.match(resent.json.demoCode, /^\d{6}$/);
  if (resent.json.demoCode !== loginReq.json.demoCode) {
    r = await call('/api/auth/otp/verify', {
      method: 'POST',
      body: { otpSessionId: loginReq.json.otpSessionId, code: loginReq.json.demoCode }
    });
    assert.equal(r.status, 400);
  }
  const login = await call('/api/auth/otp/verify', {
    method: 'POST',
    body: { otpSessionId: loginReq.json.otpSessionId, code: resent.json.demoCode }
  });
  assert.equal(login.status, 200);
  r = await call('/api/me', { token: login.json.token });
  assert.equal(r.json.user.name, 'Aaravkumar');
  assert.equal(r.json.user.id, ctx.userA.id);
});

test('admin login, quiz setup, question types and validation', async () => {
  let r = await call('/api/admin/login', { method: 'POST', body: { username: 'host', password: 'wrong' } });
  assert.equal(r.status, 401);
  ctx.adminToken = await loginAdmin();

  r = await call('/api/admin/me', { token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.username, 'host');
  assert.equal(r.json.usingDefaultPassword, false);
  assert.equal((await call('/api/admin/me')).status, 401);

  r = await call('/api/admin/quizzes', { method: 'POST', token: ctx.adminToken, body: { title: 'No' } });
  assert.equal(r.status, 400);

  r = await call('/api/admin/quizzes', {
    method: 'POST',
    token: ctx.adminToken,
    body: { title: 'Nagpur Gyan Utsav', description: 'Live quiz on Nagpur heritage', defaultTimerSeconds: 20, countdownSeconds: 0 }
  });
  assert.equal(r.status, 201);
  ctx.quizId = r.json.quiz.id;

  r = await call(`/api/admin/quizzes/${ctx.quizId}`, {
    method: 'PUT',
    token: ctx.adminToken,
    body: { title: 'Nagpur Gyan Utsav 2025', description: 'Live quiz on Nagpur heritage' }
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.quiz.title, 'Nagpur Gyan Utsav 2025');

  const addQuestion = async (body) => {
    const res = await call(`/api/admin/quizzes/${ctx.quizId}/questions`, { method: 'POST', token: ctx.adminToken, body });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    return res.json.question;
  };

  // invalid question (single with no correct answer)
  r = await call(`/api/admin/quizzes/${ctx.quizId}/questions`, {
    method: 'POST',
    token: ctx.adminToken,
    body: { type: 'single', text: 'Broken?', options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], correctOptionIds: [] }
  });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /exactly one correct/i);

  r = await call(`/api/admin/quizzes/${ctx.quizId}/questions`, {
    method: 'POST',
    token: ctx.adminToken,
    body: {
      type: 'image',
      text: 'Unsafe?',
      options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }],
      correctOptionIds: ['a'],
      mediaUrl: 'javascript:alert(1)'
    }
  });
  assert.equal(r.status, 400);

  const q1 = await addQuestion({
    type: 'single',
    text: 'Which river flows through Nagpur?',
    options: [{ id: 'a', text: 'Nag River' }, { id: 'b', text: 'Pench River' }, { id: 'c', text: 'Godavari River' }],
    correctOptionIds: ['a'],
    timerSeconds: 5,
    points: 1000
  });
  const q2 = await addQuestion({
    type: 'multiple',
    text: 'Which of these cities are in Maharashtra?',
    options: [{ id: 'm1', text: 'Nagpur' }, { id: 'm2', text: 'Amravati' }, { id: 'm3', text: 'Surat' }],
    correctOptionIds: ['m1', 'm2'],
    timerSeconds: 5,
    points: 1000
  });
  const q3 = await addQuestion({
    type: 'truefalse',
    text: 'Nagpur is the winter capital of Maharashtra.',
    options: [{ id: 't', text: 'True' }, { id: 'f', text: 'False' }],
    correctOptionIds: ['f'],
    timerSeconds: 5,
    points: 1000
  });
  const q4 = await addQuestion({
    type: 'text',
    text: 'Name the famous orange city of Vidarbha.',
    correctText: 'Nagpur',
    acceptedAnswers: ['Orange City'],
    timerSeconds: 5,
    points: 1000
  });
  const q5 = await addQuestion({
    type: 'image',
    text: 'Which landmark is shown in the picture?',
    options: [{ id: 'x', text: 'Deekshabhoomi' }, { id: 'y', text: 'Sitabuldi Fort' }],
    correctOptionIds: ['x'],
    mediaUrl: '/uploads/image_demo.png',
    timerSeconds: 5,
    points: 1000
  });
  ctx.q = { q1, q2, q3, q4, q5 };

  r = await call(`/api/admin/quizzes/${ctx.quizId}`, { token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.quiz.questions.length, 5);
  assert.deepEqual(
    r.json.quiz.questions.map((q) => q.type),
    ['single', 'multiple', 'truefalse', 'text', 'image']
  );

  // reorder
  const ids = r.json.quiz.questions.map((q) => q.id);
  r = await call(`/api/admin/quizzes/${ctx.quizId}/questions/reorder`, {
    method: 'POST',
    token: ctx.adminToken,
    body: { order: [...ids].reverse() }
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.quiz.questions.map((q) => q.id), [...ids].reverse());
  r = await call(`/api/admin/quizzes/${ctx.quizId}/questions/reorder`, {
    method: 'POST',
    token: ctx.adminToken,
    body: { order: ids }
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.quiz.questions.map((q) => q.id), ids);
  r = await call(`/api/admin/quizzes/${ctx.quizId}/questions/reorder`, {
    method: 'POST',
    token: ctx.adminToken,
    body: { order: ['bogus'] }
  });
  assert.equal(r.status, 400);

  // update + temp add/delete
  r = await call(`/api/admin/quizzes/${ctx.quizId}/questions/${q4.id}`, {
    method: 'PUT',
    token: ctx.adminToken,
    body: { ...q4, text: 'Name the orange city of Vidarbha.' }
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.question.text, 'Name the orange city of Vidarbha.');
  const tmp = await addQuestion({ type: 'truefalse', text: 'Temp question?', options: [{ id: 't', text: 'True' }, { id: 'f', text: 'False' }], correctOptionIds: ['t'] });
  r = await call(`/api/admin/quizzes/${ctx.quizId}/questions/${tmp.id}`, { method: 'DELETE', token: ctx.adminToken });
  assert.equal(r.status, 200);
  r = await call(`/api/admin/quizzes/${ctx.quizId}/questions/q_missing`, { method: 'DELETE', token: ctx.adminToken });
  assert.equal(r.status, 404);

  r = await call('/api/admin/quizzes', { token: ctx.adminToken });
  assert.equal(r.status, 200);
  const summary = r.json.quizzes.find((q) => q.id === ctx.quizId);
  assert.equal(summary.questionCount, 5);
  assert.equal(summary.totalPoints, 5000);

  // second participant
  ctx.userB = await registerUser({ name: 'Bhavna', surname: 'Patil', tehsil: 'Nagpur Urban', mobile: '9876543211' });
});

test('live session: join, questions, answers, live leaderboard, final podium and history', async () => {
  // cannot create live session for missing quiz
  let r = await call('/api/admin/sessions', { method: 'POST', token: ctx.adminToken, body: { quizId: 'qz_missing' } });
  assert.equal(r.status, 404);

  r = await call('/api/admin/sessions', { method: 'POST', token: ctx.adminToken, body: { quizId: ctx.quizId } });
  assert.equal(r.status, 201);
  ctx.sessionId = r.json.session.id;
  assert.equal(r.json.session.status, 'lobby');
  assert.equal(r.json.session.totalQuestions, 5);

  r = await call('/api/admin/sessions', { method: 'POST', token: ctx.adminToken, body: { quizId: ctx.quizId } });
  assert.equal(r.status, 409);

  r = await call('/api/admin/sessions', { token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.sessions.length, 1);
  assert.equal(r.json.sessions[0].isCurrent, true);

  // before joining: user sees join phase
  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.phase, 'join');
  assert.equal(r.json.session.title, 'Nagpur Gyan Utsav 2025');
  assert.equal(r.json.question, null);
  assert.ok(Array.isArray(r.json.ads));

  r = await call('/api/live/join', { method: 'POST', token: ctx.userA.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.joinedNow, true);
  r = await call('/api/live/join', { method: 'POST', token: ctx.userA.token });
  assert.equal(r.json.joinedNow, false);
  r = await call('/api/live/join', { method: 'POST', token: ctx.userB.token });
  assert.equal(r.status, 200);

  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.phase, 'lobby');
  assert.equal(r.json.session.participantCount, 2);
  assert.equal(r.json.my.score, 0);

  // answer before start is rejected
  r = await call('/api/live/answer', { method: 'POST', token: ctx.userA.token, body: { selectedOptionIds: ['a'] } });
  assert.equal(r.status, 409);

  // start: countdown is 0, then Q1 opens after the 5-second pre-question countdown
  const adminSetStart = await call(`/api/admin/sessions/${ctx.sessionId}/start`, { method: 'POST', token: ctx.adminToken });
  assert.equal(adminSetStart.status, 200);
  assert.equal(adminSetStart.json.session.status, 'prequestion');
  assert.equal(adminSetStart.json.session.currentQuestionIndex, 0);
  const adminQ1 = await call(`/api/admin/sessions/${ctx.sessionId}`, { token: ctx.adminToken });
  assert.equal(adminQ1.json.session.status, 'prequestion');
  assert.deepEqual(adminQ1.json.session.currentQuestion.correctOptionIds, ['a']);

  // users see question 1 WITHOUT answers
  r = await waitForLiveQuestion(ctx.userA.token, 0);
  assert.equal(r.json.phase, 'question');
  assert.equal(r.json.question.index, 0);
  assert.equal(r.json.question.text, 'Which river flows through Nagpur?');
  assert.deepEqual(r.json.question.options.map((o) => o.text), ['Nag River', 'Pench River', 'Godavari River']);
  assert.equal(r.json.question.correctOptionIds, undefined);
  assert.equal(r.json.question.timerSeconds, 5);
  assert.equal(r.json.myAnswer.submitted, false);
  ctx.q1Id = r.json.question.id;

  // answers
  r = await call('/api/live/answer', { method: 'POST', token: ctx.userA.token, body: { questionId: ctx.q1Id, selectedOptionIds: ['a'] } });
  assert.equal(r.status, 200);
  assert.equal(r.json.submitted, true);
  assert.ok(r.json.elapsedMs >= 0);
  r = await call('/api/live/answer', { method: 'POST', token: ctx.userA.token, body: { questionId: ctx.q1Id, selectedOptionIds: ['a'] } });
  assert.equal(r.status, 409);
  r = await call('/api/live/answer', { method: 'POST', token: ctx.userB.token, body: { questionId: ctx.q1Id } });
  assert.equal(r.status, 400);
  r = await call('/api/live/answer', { method: 'POST', token: ctx.userB.token, body: { questionId: ctx.q1Id, selectedOptionIds: ['b'] } });
  assert.equal(r.status, 200);

  r = await call(`/api/admin/sessions/${ctx.sessionId}`, { token: ctx.adminToken });
  assert.equal(r.json.session.status, 'question');
  assert.equal(r.json.session.currentQuestion.answeredCount, 2);
  assert.equal(r.json.session.currentQuestion.totalParticipants, 2);
  assert.equal(r.json.session.leaderboard.length, 2);

  // answering everyone does not reveal early; host reveal is rejected until the timer finishes
  r = await call(`/api/admin/sessions/${ctx.sessionId}/reveal`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /timer ends/i);
  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.phase, 'question');
  assert.equal(r.json.question.correctOptionIds, undefined);

  // timer expiry -> per-question leaderboard pushed live automatically
  r = await waitForLivePhase(ctx.userA.token, 'leaderboard');
  assert.deepEqual(r.json.questionResult.correctOptionIds, ['a']);
  r = await call(`/api/admin/sessions/${ctx.sessionId}`, { token: ctx.adminToken });
  assert.equal(r.json.session.status, 'leaderboard');
  assert.equal(r.json.session.questionResult.correctCount, 1);
  assert.equal(r.json.session.questionResult.answeredCount, 2);
  assert.deepEqual(r.json.session.currentQuestion.correctOptionIds, ['a']);

  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.phase, 'leaderboard');
  assert.equal(r.json.myAnswer.correct, true);
  assert.ok(r.json.myAnswer.points > 0);
  assert.equal(r.json.my.rank, 1);
  assert.equal(r.json.leaderboard[0].isMe, true);
  assert.equal(r.json.leaderboard[1].isMe, false);
  assert.equal(r.json.podium.length, 0);
  assert.equal(r.json.questionResult.perQuestionLeaderboard[0].isMe, true);
  assert.equal(r.json.questionResult.correctOptionIds[0], 'a');

  r = await call('/api/live/state', { token: ctx.userB.token });
  assert.equal(r.json.my.rank, 2);
  assert.equal(r.json.myAnswer.correct, false);
  assert.equal(r.json.myAnswer.points, 0);
  assert.equal(r.json.leaderboard[0].isMe, false);
  ctx.scoreA1 = r.json.leaderboard[0].score;

  // Q2 multiple select
  r = await call(`/api/admin/sessions/${ctx.sessionId}/next`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.session.currentQuestionIndex, 1);
  assert.equal(r.json.session.status, 'prequestion');
  r = await waitForLiveQuestion(ctx.userA.token, 1);
  assert.equal(r.json.phase, 'question');
  assert.equal(r.json.question.type, 'multiple');
  const q2Id = r.json.question.id;
  r = await call('/api/live/answer', { method: 'POST', token: ctx.userA.token, body: { questionId: q2Id, selectedOptionIds: ['m1', 'm2'] } });
  assert.equal(r.status, 200);
  r = await call('/api/live/answer', { method: 'POST', token: ctx.userB.token, body: { questionId: q2Id, selectedOptionIds: ['m1', 'm3'] } });
  assert.equal(r.status, 200);

  // next while the timer is still running: rejected, then Q2 reveals on timer expiry
  r = await call(`/api/admin/sessions/${ctx.sessionId}/next`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 409);
  await waitForLivePhase(ctx.userA.token, 'leaderboard');
  r = await call(`/api/admin/sessions/${ctx.sessionId}/next`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.session.currentQuestionIndex, 2);
  assert.equal(r.json.session.status, 'prequestion');

  // Q3 true/false: only A answers
  r = await waitForLiveQuestion(ctx.userA.token, 2);
  const q3Id = r.json.question.id;
  r = await call('/api/live/answer', { method: 'POST', token: ctx.userA.token, body: { questionId: q3Id, selectedOptionIds: ['f'] } });
  assert.equal(r.status, 200);
  r = await call(`/api/admin/sessions/${ctx.sessionId}/reveal`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 409);
  await waitForLivePhase(ctx.userA.token, 'leaderboard');
  r = await call(`/api/admin/sessions/${ctx.sessionId}`, { token: ctx.adminToken });
  assert.equal(r.json.session.questionResult.answeredCount, 1);
  r = await call('/api/live/state', { token: ctx.userB.token });
  assert.equal(r.json.myAnswer.unanswered, true);
  assert.equal(r.json.myAnswer.correct, false);
  assert.equal(r.json.my.answeredCount, 2); // B submitted Q1 and Q2, did not answer Q3

  // Q4 text answer with accepted alternate
  r = await call(`/api/admin/sessions/${ctx.sessionId}/next`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.json.session.currentQuestionIndex, 3);
  r = await waitForLiveQuestion(ctx.userA.token, 3);
  assert.equal(r.json.question.type, 'text');
  const q4Id = r.json.question.id;
  r = await call('/api/live/answer', { method: 'POST', token: ctx.userA.token, body: { questionId: q4Id, textAnswer: 'nagpur' } });
  assert.equal(r.status, 200);
  r = await call('/api/live/answer', { method: 'POST', token: ctx.userB.token, body: { questionId: q4Id, textAnswer: 'Orange City' } });
  assert.equal(r.status, 200);
  r = await call('/api/live/answer', { method: 'POST', token: ctx.userB.token, body: { questionId: q4Id, textAnswer: 'Orange City' } });
  assert.equal(r.status, 409);

  // Q4 stays open until its timer expires; then move to Q5
  r = await call(`/api/admin/sessions/${ctx.sessionId}/next`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 409);
  await waitForLivePhase(ctx.userA.token, 'leaderboard');
  r = await call(`/api/admin/sessions/${ctx.sessionId}/next`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.json.session.currentQuestionIndex, 4);
  r = await waitForLiveQuestion(ctx.userA.token, 4);
  assert.equal(r.json.question.type, 'image');
  assert.equal(r.json.question.mediaUrl, '/uploads/image_demo.png');
  const q5Id = r.json.question.id;
  await call('/api/live/answer', { method: 'POST', token: ctx.userA.token, body: { questionId: q5Id, selectedOptionIds: ['x'] } });
  await call('/api/live/answer', { method: 'POST', token: ctx.userB.token, body: { questionId: q5Id, selectedOptionIds: ['y'] } });

  // final question reveals only after its timer ends, then keeps leaderboard for host to finish
  r = await call(`/api/admin/sessions/${ctx.sessionId}/next`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 409);
  await waitForLivePhase(ctx.userA.token, 'leaderboard');
  r = await call(`/api/admin/sessions/${ctx.sessionId}/next`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.session.status, 'leaderboard');
  assert.match(r.json.message, /Final question revealed/i);
  r = await call(`/api/admin/sessions/${ctx.sessionId}/next`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.session.status, 'leaderboard');

  // end -> final leaderboard + podium
  r = await call(`/api/admin/sessions/${ctx.sessionId}/end`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.session.status, 'ended');
  assert.equal(r.json.session.finalLeaderboard[0].userId, ctx.userA.id);

  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.phase, 'ended');
  assert.equal(r.json.session.isActiveLive, false);
  assert.equal(r.json.podium.length, 2);
  assert.equal(r.json.podium[0].isMe, true);
  assert.equal(r.json.my.rank, 1);
  assert.equal(r.json.my.correctCount, 5);
  assert.equal(r.json.leaderboard[0].score > ctx.scoreA1, true);

  r = await call('/api/live/state', { token: ctx.userB.token });
  assert.equal(r.json.my.rank, 2);
  assert.equal(r.json.podium[0].isMe, false);
  assert.equal(r.json.my.correctCount, 1); // B got only Q4 (Orange City) right; Q2 partial is not a correct answer

  // actions after end
  assert.equal((await call('/api/live/join', { method: 'POST', token: ctx.userA.token })).status, 409);
  assert.equal((await call('/api/live/answer', { method: 'POST', token: ctx.userA.token, body: { selectedOptionIds: ['x'] } })).status, 409);
  assert.equal((await call(`/api/admin/sessions/${ctx.sessionId}/reveal`, { method: 'POST', token: ctx.adminToken })).status, 409);
  assert.equal((await call(`/api/admin/sessions/${ctx.sessionId}/next`, { method: 'POST', token: ctx.adminToken })).status, 409);
  assert.equal((await call(`/api/admin/sessions/${ctx.sessionId}/start`, { method: 'POST', token: ctx.adminToken })).status, 409);

  // history
  r = await call('/api/me/history', { token: ctx.userA.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.attempts.length, 1);
  assert.equal(r.json.attempts[0].sessionId, ctx.sessionId);
  assert.equal(r.json.attempts[0].rank, 1);
  assert.equal(r.json.attempts[0].totalQuestions, 5);
  assert.equal(r.json.stats.quizzesPlayed, 1);
  assert.equal(r.json.stats.wins, 1);
  assert.equal(r.json.stats.bestRank, 1);
  assert.equal(r.json.stats.totalCorrect, 5);

  r = await call(`/api/me/history/${ctx.sessionId}`, { token: ctx.userA.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.attempt.rank, 1);
  assert.equal(r.json.questions.length, 5);
  assert.equal(r.json.questions[0].yourAnswer.correct, true);
  assert.deepEqual(r.json.questions[0].correctOptionIds, ['a']);
  assert.equal(r.json.questions[2].yourAnswer.correct, true);
  assert.equal(r.json.questions[3].yourAnswer.textAnswer, 'nagpur');
  assert.equal(r.json.leaderboard.find((x) => x.isMe).rank, 1);
  assert.equal(r.json.podium.length, 2);
  assert.equal((await call('/api/me/history/s_missing', { token: ctx.userA.token })).status, 404);

  r = await call(`/api/me/history/${ctx.sessionId}`, { token: ctx.userB.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.questions[2].yourAnswer.unanswered, true);
  assert.equal(r.json.questions[3].yourAnswer.correct, true);
  assert.equal(r.json.attempt.rank, 2);

  // admin session detail + answer audit
  r = await call(`/api/admin/sessions/${ctx.sessionId}`, { token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.answers[ctx.q.q1.id].length, 2);
  assert.equal(r.json.answers[ctx.q.q1.id].find((a) => a.userId === ctx.userA.id).correct, true);
  assert.equal(r.json.session.participants.length, 2);

  // CSV export
  r = await call(`/api/admin/sessions/${ctx.sessionId}/export.csv`, { token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.match(r.headers.get('content-disposition'), /njms-leaderboard-/);
  const lines = r.text.split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /"Rank","Name","Surname","Mobile","Tehsil","Score"/);
  assert.match(lines[1], /"Aaravkumar","Deshmukh","9876543210","Katol"/);
  assert.equal((await call(`/api/admin/sessions/${ctx.sessionId}/export.csv`)).status, 401);

  // admin users list search / filter
  r = await call('/api/admin/users?search=bhavna', { token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.users.length, 1);
  assert.equal(r.json.users[0].name, 'Bhavna');
  r = await call('/api/admin/users?tehsil=Katol', { token: ctx.adminToken });
  assert.equal(r.json.users.length, 1);
  assert.equal(r.json.users[0].wins, 1);
  assert.equal(r.json.total, 2);

  // config winnersCount
  r = await call('/api/admin/config', { method: 'PUT', token: ctx.adminToken, body: { winnersCount: 11 } });
  assert.equal(r.status, 400);
  r = await call('/api/admin/config', { method: 'PUT', token: ctx.adminToken, body: { winnersCount: 1 } });
  assert.equal(r.status, 200);
  assert.equal(r.json.winnersCount, 1);
  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.winnersCount, 1);
  assert.equal(r.json.podium.length, 1);
  r = await call('/api/admin/config', { method: 'PUT', token: ctx.adminToken, body: { winnersCount: 5 } });
  assert.equal(r.json.winnersCount, 5);

  // deleting a quiz used by an ended session is allowed; live one blocked earlier
  r = await call(`/api/admin/quizzes/${ctx.quizId}`, { method: 'DELETE', token: ctx.adminToken });
  assert.equal(r.status, 200);
  r = await call('/api/admin/quizzes', { token: ctx.adminToken });
  assert.equal(r.json.quizzes.length, 0);
});

test('broadcasts, ads with image upload and live public summary', async () => {
  let r = await call('/api/live/public');
  assert.equal(r.status, 200);
  assert.equal(r.json.live, false);
  assert.equal(r.json.title, 'Nagpur Gyan Utsav 2025');

  // broadcasts
  r = await call('/api/admin/broadcasts', { method: 'POST', token: ctx.adminToken, body: { message: ' ' } });
  assert.equal(r.status, 400);
  r = await call('/api/admin/broadcasts', {
    method: 'POST',
    token: ctx.adminToken,
    body: { message: 'Quiz starts in 5 minutes. Best of luck!', type: 'info' }
  });
  assert.equal(r.status, 201);
  ctx.broadcast = r.json.broadcast;
  r = await call('/api/admin/broadcasts', { token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.broadcasts.length, 1);
  assert.equal(r.json.broadcasts[0].message, 'Quiz starts in 5 minutes. Best of luck!');
  assert.equal((await call('/api/admin/broadcasts')).status, 401);

  // ads validation
  r = await call('/api/admin/ads', { method: 'POST', token: ctx.adminToken, body: { title: 'No image' } });
  assert.equal(r.status, 400);
  r = await call('/api/admin/ads', {
    method: 'POST',
    token: ctx.adminToken,
    body: { title: 'Bad url', imageUrl: 'javascript:alert(1)' }
  });
  assert.equal(r.status, 400);
  r = await call('/api/admin/ads', {
    method: 'POST',
    token: ctx.adminToken,
    body: { title: 'External', imageUrl: 'https://example.com/banner.png', durationSeconds: 5 }
  });
  assert.equal(r.status, 201);
  ctx.externalAd = r.json.ad;

  // upload image
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const fd = new FormData();
  fd.append('file', new Blob([png], { type: 'image/png' }), 'banner.png');
  r = await call('/api/admin/upload', { method: 'POST', token: ctx.adminToken, body: fd });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.match(r.json.url, /^\/uploads\/image_[A-Za-z0-9_-]+\.png$/);
  assert.equal(r.json.kind, 'image');
  const uploadedUrl = r.json.url;

  const badFd = new FormData();
  badFd.append('file', new Blob(['hello'], { type: 'text/plain' }), 'note.txt');
  r = await call('/api/admin/upload', { method: 'POST', token: ctx.adminToken, body: badFd });
  assert.equal(r.status, 400);

  // uploaded file is served
  const fileRes = await fetch(base + uploadedUrl);
  assert.equal(fileRes.status, 200);
  assert.match(fileRes.headers.get('content-type'), /image\/png/);

  r = await call('/api/admin/ads', {
    method: 'POST',
    token: ctx.adminToken,
    body: { title: 'NJMS Banner', imageUrl: uploadedUrl, durationSeconds: 7 }
  });
  assert.equal(r.status, 201);
  ctx.ad = r.json.ad;
  assert.equal(ctx.ad.durationSeconds, 7);

  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.ads.length, 2);
  assert.ok(r.json.ads.some((a) => a.imageUrl === uploadedUrl && a.durationSeconds === 7));

  // deactivate ad
  r = await call(`/api/admin/ads/${ctx.ad.id}`, { method: 'PUT', token: ctx.adminToken, body: { active: false } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ad.active, false);
  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.ads.length, 1);
  assert.equal(r.json.ads[0].id, ctx.externalAd.id);

  // delete ads
  r = await call(`/api/admin/ads/${ctx.ad.id}`, { method: 'DELETE', token: ctx.adminToken });
  assert.equal(r.status, 200);
  r = await call(`/api/admin/ads/${ctx.externalAd.id}`, { method: 'DELETE', token: ctx.adminToken });
  assert.equal(r.status, 200);
  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.ads.length, 0);
  assert.equal((await call(`/api/admin/ads/ad_missing`, { method: 'DELETE', token: ctx.adminToken })).status, 404);

  // admin state snapshot
  r = await call('/api/admin/state', { token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.activeSession.id, ctx.sessionId);
  assert.equal(r.json.winnersCount, 5);
  assert.equal(r.json.counts.users, 2);
});

test('default NJMS Quiz Up logo, custom portal logo upload, exposure in meta/live state and removal', async () => {
  const defaultLogoUrl = '/assets/njms-quiz-up-logo.png';
  let r = await call('/api/meta');
  assert.equal(r.json.logoUrl, defaultLogoUrl);
  const defaultLogo = await fetch(base + defaultLogoUrl);
  assert.equal(defaultLogo.status, 200);
  assert.match(defaultLogo.headers.get('content-type'), /image\/png/);
  const eventBadge = await fetch(base + '/assets/njms-quiz-up-event-badge.jpg');
  assert.equal(eventBadge.status, 200);
  assert.match(eventBadge.headers.get('content-type'), /image\/jpeg/);
  const oldBadge = await fetch(base + '/assets/njms-quiz-up-badge.png');
  assert.equal(oldBadge.status, 404);
  assert.doesNotMatch(oldBadge.headers.get('content-type'), /image\/png/);

  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const fd = new FormData();
  fd.append('file', new Blob([png], { type: 'image/png' }), 'logo.png');
  assert.equal((await call('/api/admin/logo', { method: 'POST', body: fd })).status, 401);

  r = await call('/api/admin/logo', { method: 'POST', token: ctx.adminToken, body: fd });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.match(r.json.logoUrl, /^\/uploads\/logo_[A-Za-z0-9_-]+\.png$/);
  const logoUrl = r.json.logoUrl;

  const fileRes = await fetch(base + logoUrl);
  assert.equal(fileRes.status, 200);
  assert.match(fileRes.headers.get('content-type'), /image\/png/);

  r = await call('/api/meta');
  assert.equal(r.json.logoUrl, logoUrl);
  r = await call('/api/live/public');
  assert.equal(r.json.logoUrl, logoUrl);
  r = await call('/api/admin/state', { token: ctx.adminToken });
  assert.equal(r.json.logoUrl, logoUrl);
  r = await call('/api/admin/config', { token: ctx.adminToken });
  assert.equal(r.json.logoUrl, logoUrl);
  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.logoUrl, logoUrl);

  const badFd = new FormData();
  badFd.append('file', new Blob(['hello'], { type: 'text/plain' }), 'note.txt');
  r = await call('/api/admin/logo', { method: 'POST', token: ctx.adminToken, body: badFd });
  assert.equal(r.status, 400);

  r = await call('/api/admin/logo', { method: 'DELETE', token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.logoUrl, defaultLogoUrl);
  r = await call('/api/meta');
  assert.equal(r.json.logoUrl, defaultLogoUrl);
  const restored = await fetch(base + defaultLogoUrl);
  assert.equal(restored.status, 200);
  const gone = await fetch(base + logoUrl);
  assert.equal(gone.status, 404);
});

test('upcoming quiz schedule is published on the public page; history, profile require login', async () => {
  const future = Date.now() + 3 * 24 * 60 * 60 * 1000;
  let r = await call('/api/admin/quizzes', {
    method: 'POST',
    token: ctx.adminToken,
    body: { title: 'Republic Day Special Quiz', description: 'Theme: Indian civics', scheduledAt: future }
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.quiz.scheduledAt, future);
  const quizId = r.json.quiz.id;

  r = await call('/api/admin/quizzes', {
    method: 'POST',
    token: ctx.adminToken,
    body: { title: 'Bad schedule', scheduledAt: 'not-a-date' }
  });
  assert.equal(r.status, 400);

  // Public (unauthenticated) summary lists the upcoming quiz with its theme and date & time.
  r = await call('/api/live/public');
  assert.equal(r.status, 200);
  const entry = r.json.upcoming.find((u) => u.id === quizId);
  assert.ok(entry, 'scheduled quiz missing from public upcoming list');
  assert.equal(entry.theme, 'Republic Day Special Quiz');
  assert.equal(entry.scheduledAt, future);

  // Admin quiz list exposes the schedule for the editor.
  r = await call('/api/admin/quizzes', { token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.quizzes.find((q) => q.id === quizId).scheduledAt, future);

  // A past date & time is not shown as upcoming.
  r = await call(`/api/admin/quizzes/${quizId}`, {
    method: 'PUT',
    token: ctx.adminToken,
    body: { title: 'Republic Day Special Quiz', scheduledAt: Date.now() - 60000 }
  });
  assert.equal(r.status, 200);
  r = await call('/api/live/public');
  assert.ok(!r.json.upcoming.some((u) => u.id === quizId));

  // History and profile remain login-only.
  assert.equal((await call('/api/me/history')).status, 401);
  assert.equal((await call('/api/me')).status, 401);

  // Clearing the schedule removes it from upcoming.
  r = await call(`/api/admin/quizzes/${quizId}`, {
    method: 'PUT',
    token: ctx.adminToken,
    body: { title: 'Republic Day Special Quiz', scheduledAt: null }
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.quiz.scheduledAt, null);

  // Clean up the extra quiz so other suites are unaffected.
  r = await call(`/api/admin/quizzes/${quizId}`, { method: 'DELETE', token: ctx.adminToken });
  assert.equal(r.status, 200);
});

test('database tables persist quizzes, users, live sessions and session backups', async () => {
  assert.equal((await call('/api/admin/database')).status, 401);

  // Create a dedicated quiz with a question so its normalized rows can be verified.
  let r = await call('/api/admin/quizzes', {
    method: 'POST',
    token: ctx.adminToken,
    body: { title: 'Database Persistence Quiz', description: 'Stored in SQLite tables' }
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const persistedQuizId = r.json.quiz.id;
  r = await call(`/api/admin/quizzes/${persistedQuizId}/questions`, {
    method: 'POST',
    token: ctx.adminToken,
    body: {
      type: 'single',
      text: 'Which city hosts NJMS Quiz Up?',
      options: [{ id: 'a', text: 'Nagpur' }, { id: 'b', text: 'Mumbai' }],
      correctOptionIds: ['a']
    }
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  store.flush();

  r = await call('/api/admin/database', { token: ctx.adminToken });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const status = r.json.database;
  assert.equal(status.engine, 'SQLite');
  assert.equal(status.file, 'quiz.sqlite');
  assert.ok(status.tables.users >= 2);
  assert.ok(status.tables.quizzes >= 1);
  assert.ok(status.tables.quiz_questions >= 1);
  assert.ok(status.tables.live_sessions >= 1);
  assert.ok(status.tables.session_questions >= 1);
  assert.ok(status.tables.session_participants >= 2);
  assert.ok(status.tables.session_answers >= 1);
  assert.ok(status.tables.session_question_results >= 1);
  assert.ok(status.tables.session_backups >= 3);
  assert.ok(status.backups.sessionsWithBackups >= 1);
  assert.ok(status.backups.lastBackupAt > 0);

  // Re-read the SQLite file from disk through a fresh connection.
  const reopened = new QuizDatabase(DATABASE_FILE).open();
  const persisted = reopened.loadState();
  assert.ok(persisted, 'database state should reload from quiz.sqlite');
  assert.ok(persisted.users.some((u) => u.id === ctx.userA.id));
  const storedQuiz = persisted.quizzes.find((q) => q.id === persistedQuizId);
  assert.ok(storedQuiz, 'created quiz must persist');
  assert.equal(storedQuiz.title, 'Database Persistence Quiz');
  assert.equal(storedQuiz.questions.length, 1);
  assert.equal(storedQuiz.questions[0].text, 'Which city hosts NJMS Quiz Up?');
  const storedSession = persisted.sessions.find((s) => s.id === ctx.sessionId);
  assert.ok(storedSession, 'completed live session must persist even after its quiz is deleted');
  assert.equal(storedSession.participants.length, 2);
  assert.ok(Object.keys(storedSession.answers || {}).length >= 1);

  const quizQuestions = reopened.all(
    'SELECT quiz_id, question_id, text FROM quiz_questions WHERE quiz_id = ?',
    [persistedQuizId]
  );
  assert.equal(quizQuestions.length, 1);
  const backups = reopened.all(
    'SELECT reason, status, participant_count, answer_count, snapshot_json FROM session_backups WHERE session_id = ? ORDER BY id',
    [ctx.sessionId]
  );
  assert.ok(backups.length >= 3);
  assert.ok(backups.some((b) => b.reason === 'created'));
  assert.ok(backups.some((b) => b.reason === 'ended' && b.status === 'ended'));
  for (const backup of backups) {
    const snapshot = JSON.parse(backup.snapshot_json);
    assert.equal(snapshot.id, ctx.sessionId);
  }
  reopened.close();
});

test('auto quiz flow: timer-gated auto reveal, automatic leaderboard, auto next, pause/resume and live ad display', async () => {
  // create a fresh two-question quiz
  let r = await call('/api/admin/quizzes', {
    method: 'POST',
    token: ctx.adminToken,
    body: { title: 'Auto Flow Quiz', defaultTimerSeconds: 5, countdownSeconds: 0 }
  });
  assert.equal(r.status, 201);
  const quizId = r.json.quiz.id;
  const addQuestion = async (body) => {
    const res = await call(`/api/admin/quizzes/${quizId}/questions`, { method: 'POST', token: ctx.adminToken, body });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    return res.json.question;
  };
  await addQuestion({
    type: 'single',
    text: 'Auto Q1?',
    options: [{ id: 'a', text: 'Yes' }, { id: 'b', text: 'No' }],
    correctOptionIds: ['a'],
    timerSeconds: 5,
    points: 1000
  });
  await addQuestion({
    type: 'single',
    text: 'Auto Q2?',
    options: [{ id: 'a', text: 'One' }, { id: 'b', text: 'Two' }],
    correctOptionIds: ['b'],
    timerSeconds: 5,
    points: 1000
  });

  r = await call('/api/admin/sessions', { method: 'POST', token: ctx.adminToken, body: { quizId } });
  assert.equal(r.status, 201);
  const sessionId = r.json.session.id;
  assert.equal(r.json.session.autoAdvance, true);

  assert.equal((await call('/api/live/join', { method: 'POST', token: ctx.userA.token })).status, 200);
  assert.equal((await call('/api/live/join', { method: 'POST', token: ctx.userB.token })).status, 200);
  r = await call(`/api/admin/sessions/${sessionId}/start`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.session.status, 'prequestion');

  r = await waitForLiveQuestion(ctx.userA.token, 0);
  const q1Id = r.json.question.id;
  assert.equal(r.json.question.correctOptionIds, undefined);

  // one of two answered: question stays open, nothing revealed yet
  await call('/api/live/answer', { method: 'POST', token: ctx.userA.token, body: { questionId: q1Id, selectedOptionIds: ['a'] } });
  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.phase, 'question');
  assert.equal(r.json.question.correctOptionIds, undefined);

  // last answer in: question stays open until its full timer ends, then reveals automatically without a host action
  await call('/api/live/answer', { method: 'POST', token: ctx.userB.token, body: { questionId: q1Id, selectedOptionIds: ['b'] } });
  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.phase, 'question');
  assert.equal(r.json.question.correctOptionIds, undefined);
  r = await waitForLivePhase(ctx.userA.token, 'leaderboard');
  assert.deepEqual(r.json.questionResult.correctOptionIds, ['a']);
  assert.equal(r.json.questionResult.correctCount, 1);
  assert.equal(r.json.leaderboard.length, 2);
  assert.ok(r.json.session.phaseEndsAt > 0);

  // leaderboard holds briefly, then the next question's pre-question countdown starts on its own
  await new Promise((resolve) => setTimeout(resolve, 6600));
  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.phase, 'prequestion');
  r = await waitForLiveQuestion(ctx.userA.token, 1);
  assert.equal(r.json.question.index, 1);
  assert.equal(r.json.question.text, 'Auto Q2?');
  const q2Id = r.json.question.id;

  // pause: timer freezes, answers are rejected, participants see the paused phase
  r = await call(`/api/admin/sessions/${sessionId}`, { token: ctx.adminToken });
  const originalEndsAt = r.json.session.phaseEndsAt;
  assert.ok(originalEndsAt > 0);
  r = await call(`/api/admin/sessions/${sessionId}/stop`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.session.status, 'stopped');
  assert.equal(r.json.session.stoppedFromStatus, 'question');
  const pausedRemainingMs = r.json.session.stoppedRemainingMs;
  assert.ok(pausedRemainingMs > 0);
  assert.ok(pausedRemainingMs < 5000, 'the paused timer should keep the remaining time, not the full timer');
  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.phase, 'stopped');
  r = await call('/api/live/answer', { method: 'POST', token: ctx.userA.token, body: { questionId: q2Id, selectedOptionIds: ['b'] } });
  assert.equal(r.status, 409);

  // resume: continues from the same moment with the remaining time preserved
  await new Promise((resolve) => setTimeout(resolve, 400));
  r = await call(`/api/admin/sessions/${sessionId}/start`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.json.session.status, 'question');
  assert.equal(r.json.session.currentQuestionIndex, 1);
  assert.ok(r.json.session.phaseEndsAt > 0);
  const resumedRemainingMs = r.json.session.phaseEndsAt - Date.now();
  assert.ok(Math.abs(resumedRemainingMs - pausedRemainingMs) < 1200, 'resume must continue from the paused remaining time');
  assert.ok(originalEndsAt > 0);

  // host can show a live advertisement (image or video) on participants' screens and hide it again
  r = await call('/api/admin/ads', {
    method: 'POST',
    token: ctx.adminToken,
    body: { title: 'Live Show Banner', imageUrl: 'https://example.com/live-banner.png', durationSeconds: 10 }
  });
  assert.equal(r.status, 201);
  const adId = r.json.ad.id;
  r = await call(`/api/admin/ads/${adId}/start`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 200);
  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.activeAdId, adId);
  assert.ok(r.json.ads.some((a) => a.id === adId && a.imageUrl === 'https://example.com/live-banner.png'));
  r = await call('/api/admin/state', { token: ctx.adminToken });
  assert.equal(r.json.activeAdId, adId);
  r = await call(`/api/admin/ads/${adId}/stop`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 200);
  r = await call('/api/live/state', { token: ctx.userA.token });
  assert.equal(r.json.activeAdId, null);

  // cleanup so later tests start from a clean state
  r = await call(`/api/admin/sessions/${sessionId}/end`, { method: 'POST', token: ctx.adminToken });
  assert.equal(r.status, 200);
  assert.equal((await call(`/api/admin/ads/${adId}`, { method: 'DELETE', token: ctx.adminToken })).status, 200);
  assert.equal((await call(`/api/admin/quizzes/${quizId}`, { method: 'DELETE', token: ctx.adminToken })).status, 200);
});

test.after(async () => {
  stopTickLoop();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
});
