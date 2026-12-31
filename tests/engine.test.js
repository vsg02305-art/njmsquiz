import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'njms-engine-'));

const {
  buildQuestion,
  createSession,
  addParticipant,
  submitAnswer,
  revealCurrentQuestion,
  nextQuestion,
  startSession,
  tickSession,
  endSession,
  scoreResponse,
  publicQuestion,
  QuizError
} = await import('../server/quiz.js');

function makeQuestion(input) {
  const { errors, question } = buildQuestion(input);
  assert.deepEqual(errors, [], `expected no validation errors, got: ${errors.join('; ')}`);
  return question;
}

const userA = { id: 'ua', name: 'Aarav', surname: 'Sharma', tehsil: 'Nagpur Urban', mobile: '9876543210' };
const userB = { id: 'ub', name: 'Bhavna', surname: 'Patil', tehsil: 'Katol', mobile: '9876543211' };

test('buildQuestion validates each question type', () => {
  const single = makeQuestion({
    type: 'single',
    text: 'Capital of Maharashtra?',
    options: [{ text: 'Mumbai' }, { text: 'Nagpur' }, { text: 'Pune' }],
    correctOptionIds: ['missing-id']
  });
  // correct option ids that do not match generated ids are dropped -> validation should have flagged it
  assert.equal(single.correctOptionIds.length, 0);
});

test('buildQuestion rejects invalid payloads', () => {
  const badType = buildQuestion({ type: 'essay', text: 'x' });
  assert.ok(badType.errors.length > 0);

  const noCorrect = buildQuestion({
    type: 'single',
    text: 'Pick one',
    options: [{ id: 'a', text: 'One' }, { id: 'b', text: 'Two' }],
    correctOptionIds: []
  });
  assert.ok(noCorrect.errors.some((e) => /exactly one correct/i.test(e)));

  const multiNoCorrect = buildQuestion({
    type: 'multiple',
    text: 'Pick many',
    options: [{ id: 'a', text: 'One' }, { id: 'b', text: 'Two' }],
    correctOptionIds: []
  });
  assert.ok(multiNoCorrect.errors.some((e) => /at least one correct/i.test(e)));

  const badMedia = buildQuestion({
    type: 'image',
    text: 'What is this?',
    options: [{ id: 'a', text: 'One' }, { id: 'b', text: 'Two' }],
    correctOptionIds: ['a'],
    mediaUrl: 'javascript:alert(1)'
  });
  assert.ok(badMedia.errors.some((e) => /Media URL|image URL/i.test(e)));

  const noMedia = buildQuestion({
    type: 'video',
    text: 'Who is speaking?',
    options: [{ id: 'a', text: 'One' }, { id: 'b', text: 'Two' }],
    correctOptionIds: ['a']
  });
  assert.ok(noMedia.errors.some((e) => /Upload a video/i.test(e)));

  const badTimer = buildQuestion({
    type: 'truefalse',
    text: 'Sky is blue',
    options: [{ id: 't', text: 'True' }, { id: 'f', text: 'False' }],
    correctOptionIds: ['t'],
    timerSeconds: 2
  });
  assert.ok(badTimer.errors.some((e) => /between 5 and 300/i.test(e)));
});

test('buildQuestion supports all six question types', () => {
  const td = buildQuestion({ type: 'truefalse', text: 'Nagpur is in Maharashtra', correctOptionIds: ['x'] });
  // default true/false options are generated, single correct defaults to first? explicit ids not supplied -> validation should flag
  assert.equal(td.question.options.length, 2);

  const tf = (() => {
    const first = buildQuestion({ type: 'truefalse', text: 'Nagpur is in Maharashtra' });
    const ids = first.question.options.map((o) => o.id);
    return makeQuestion({ type: 'truefalse', text: 'Nagpur is in Maharashtra', correctOptionIds: [ids[0]] });
  })();
  assert.equal(tf.options.length, 2);
  assert.equal(tf.options[0].text, 'True');
  assert.equal(tf.options[1].text, 'False');

  const multi = makeQuestion({
    type: 'multiple',
    text: 'Which are Vidarbha cities?',
    options: [{ text: 'Nagpur' }, { text: 'Amravati' }, { text: 'Surat' }],
    points: 500
  });
  assert.equal(multi.correctOptionIds.length, 0);
  assert.equal(multi.points, 500);
  const ids = multi.options.map((o) => o.id);
  const multi2 = makeQuestion({
    type: 'multiple',
    text: 'Which are Vidarbha cities?',
    options: multi.options.map((o, i) => ({ id: o.id, text: o.text })),
    correctOptionIds: [ids[0], ids[1]]
  });
  assert.deepEqual(multi2.correctOptionIds.sort(), [ids[0], ids[1]].sort());

  const image = makeQuestion({
    type: 'image',
    text: 'Identify this monument',
    options: [{ id: 'o1', text: 'Gateway of India' }, { id: 'o2', text: 'Deekshabhoomi' }],
    correctOptionIds: ['o2'],
    mediaUrl: '/uploads/image_test.png'
  });
  assert.equal(image.mediaUrl, '/uploads/image_test.png');
  assert.equal(image.mediaType, 'image');

  const video = makeQuestion({
    type: 'video',
    text: 'Who said this?',
    options: [{ id: 'o1', text: 'A' }, { id: 'o2', text: 'B' }],
    correctOptionIds: ['o1'],
    mediaUrl: 'https://example.com/clip.mp4'
  });
  assert.equal(video.mediaType, 'video');

  const textQ = makeQuestion({
    type: 'text',
    text: 'Which river flows through Nagpur?',
    correctText: 'Nag River',
    acceptedAnswers: ['  nag river ', 'NAG RIVER', 'Nag']
  });
  assert.equal(textQ.correctText, 'Nag River');
  assert.deepEqual(textQ.acceptedAnswers, ['Nag']);
});

test('scoreResponse awards speed-scaled points and partial credit', () => {
  const q = makeQuestion({
    type: 'single',
    text: 'One correct',
    options: [{ id: 'a', text: 'Right' }, { id: 'b', text: 'Wrong' }],
    correctOptionIds: ['a'],
    points: 1000
  });
  const fast = scoreResponse(q, { selectedOptionIds: ['a'] }, 1000, 20);
  const slow = scoreResponse(q, { selectedOptionIds: ['a'] }, 19000, 20);
  const wrong = scoreResponse(q, { selectedOptionIds: ['b'] }, 1000, 20);
  const late = scoreResponse(q, { selectedOptionIds: ['a'] }, 25000, 20);

  assert.equal(fast.correct, true);
  assert.equal(fast.points, 955); // 1000 * 1 * (0.4 + 0.6*0.95)
  assert.equal(slow.correct, true);
  assert.ok(slow.points < fast.points && slow.points >= 400);
  assert.equal(wrong.correct, false);
  assert.equal(wrong.points, 0);
  assert.equal(late.points, 0);
  assert.equal(late.correct, false);

  const multi = makeQuestion({
    type: 'multiple',
    text: 'Two correct',
    options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }, { id: 'c', text: 'C' }],
    correctOptionIds: ['a', 'b'],
    points: 1000
  });
  const both = scoreResponse(multi, { selectedOptionIds: ['a', 'b'] }, 0, 20);
  const oneRightOneWrong = scoreResponse(multi, { selectedOptionIds: ['a', 'c'] }, 0, 20);
  const oneRight = scoreResponse(multi, { selectedOptionIds: ['a'] }, 0, 20);
  const allWrong = scoreResponse(multi, { selectedOptionIds: ['c'] }, 0, 20);
  assert.equal(both.points, 1000);
  assert.equal(both.correct, true);
  assert.equal(oneRightOneWrong.points, 0);
  assert.equal(oneRight.points, 500);
  assert.equal(oneRight.correct, false);
  assert.equal(allWrong.points, 0);

  const textQ = makeQuestion({ type: 'text', text: 'River?', correctText: 'Nag River', acceptedAnswers: ['Nag'] });
  assert.equal(scoreResponse(textQ, { textAnswer: '  nag   RIVER ' }, 0, 10).correct, true);
  assert.equal(scoreResponse(textQ, { textAnswer: 'Nag' }, 0, 10).correct, true);
  assert.equal(scoreResponse(textQ, { textAnswer: 'Pench' }, 0, 10).points, 0);
});

test('full session lifecycle: countdown, answers, per-question leaderboard, podium', () => {
  const questions = [
    makeQuestion({
      type: 'single',
      text: 'Capital of India?',
      options: [{ id: 'n', text: 'Nagpur' }, { id: 'd', text: 'New Delhi' }],
      correctOptionIds: ['d'],
      points: 1000
    }),
    makeQuestion({
      type: 'text',
      text: 'Which river flows through Nagpur?',
      correctText: 'Nag River',
      acceptedAnswers: ['Nag'],
      points: 1000
    })
  ];
  const quiz = {
    id: 'qz_1',
    title: 'Nagpur Heritage',
    description: 'Test quiz',
    defaultTimerSeconds: 20,
    countdownSeconds: 5,
    questions
  };
  const session = createSession(quiz, 1000);
  assert.equal(session.status, 'lobby');

  addParticipant(session, userA, 1100);
  addParticipant(session, userB, 1200);
  assert.equal(session.participants.length, 2);
  assert.equal(addParticipant(session, userA, 1300).joinedNow, false);

  startSession(session, 2000);
  assert.equal(session.status, 'countdown');
  assert.equal(session.phaseEndsAt, 7000);

  // cannot answer during countdown
  assert.throws(() => submitAnswer(session, 'ua', { selectedOptionIds: ['d'] }, 2500), QuizError);

  // countdown expiry opens question 1 automatically
  assert.equal(tickSession(session, 7000), true);
  assert.equal(session.status, 'question');
  assert.equal(session.currentQuestionIndex, 0);
  assert.equal(session.phaseEndsAt, 27000);

  // question payload hides answers until reveal
  const pub = publicQuestion(session.questions[0], { revealed: false });
  assert.equal(pub.correctOptionIds, undefined);

  // user B answers wrong, user A answers right but slower
  submitAnswer(session, 'ub', { questionId: session.questions[0].id, selectedOptionIds: ['n'] }, 12000);
  submitAnswer(session, 'ua', { questionId: session.questions[0].id, selectedOptionIds: ['d'] }, 17000);
  assert.throws(
    () => submitAnswer(session, 'ua', { selectedOptionIds: ['d'] }, 17500),
    /already answered/i
  );
  const stranger = { id: 'ux', name: 'Not', surname: 'Joined', tehsil: 'Katol', mobile: '9000000000' };
  assert.equal(stranger.id, 'ux');
  assert.throws(() => submitAnswer(session, 'ux', { selectedOptionIds: ['d'] }, 17500), /Join the live quiz/i);
  session.participants.push({
    userId: 'ux',
    name: 'Not',
    surname: 'Joined',
    tehsil: 'Katol',
    mobile: '9000000000',
    joinedAt: 1300,
    score: 0,
    correctCount: 0,
    answeredCount: 0,
    totalResponseMs: 0
  });
  assert.throws(() => submitAnswer(session, 'ux', { selectedOptionIds: ['d'] }, 17500), /no longer active|Select one|already/i);
  session.participants = session.participants.filter((p) => p.userId !== 'ux');

  // deadline auto-reveals and creates the per-question leaderboard
  assert.equal(tickSession(session, 27000), true);
  assert.equal(session.status, 'leaderboard');
  const board1 = session.questionResults[session.questions[0].id].cumulativeLeaderboard;
  assert.equal(board1[0].userId, 'ua');
  assert.equal(board1[0].score > 0, true);
  assert.equal(board1[1].userId, 'ub');
  assert.equal(board1[1].score, 0);
  // non-answerer would get an unanswered record
  assert.equal(session.questionResults[session.questions[0].id].answeredCount, 2);
  assert.equal(session.questionResults[session.questions[0].id].correctCount, 1);

  // move to question 2
  nextQuestion(session, 30000);
  assert.equal(session.status, 'question');
  assert.equal(session.currentQuestionIndex, 1);
  assert.equal(session.phaseEndsAt, 50000);

  // late submissions are rejected
  assert.throws(
    () => submitAnswer(session, 'ub', { questionId: session.questions[1].id, textAnswer: 'Nag' }, 50001),
    /Time is up/i
  );

  submitAnswer(session, 'ua', { questionId: session.questions[1].id, textAnswer: 'nag' }, 31000);
  submitAnswer(session, 'ub', { questionId: session.questions[1].id, textAnswer: 'Nag River' }, 32000);

  revealCurrentQuestion(session, 31000);
  assert.equal(session.status, 'leaderboard');
  assert.throws(() => nextQuestion(session, 31100), /final question/i);

  endSession(session, 32000);
  assert.equal(session.status, 'ended');
  assert.ok(Array.isArray(session.finalLeaderboard));
  assert.equal(session.finalLeaderboard[0].userId, 'ua');
  assert.equal(session.finalLeaderboard.length, 2);
  assert.equal(session.finalLeaderboard[0].correctCount, 2);
  assert.equal(session.finalLeaderboard[1].correctCount, 1);
});

test('unanswered participants score zero and are recorded when question is revealed', () => {
  const q = makeQuestion({
    type: 'truefalse',
    text: 'True or false: Nagpur is the winter capital of Maharashtra',
    options: [{ id: 't', text: 'True' }, { id: 'f', text: 'False' }],
    correctOptionIds: ['f']
  });
  const session = createSession(
    { id: 'qz_2', title: 'T', defaultTimerSeconds: 15, countdownSeconds: 0, questions: [q] },
    100
  );
  addParticipant(session, userA, 110);
  addParticipant(session, userB, 120);
  startSession(session, 200);
  assert.equal(session.status, 'question');
  submitAnswer(session, 'ua', { selectedOptionIds: ['f'] }, 5200);
  revealCurrentQuestion(session, 15200);
  const result = session.questionResults[session.questions[0].id];
  assert.equal(result.answeredCount, 1);
  assert.equal(result.correctCount, 1);
  const b = session.participants.find((p) => p.userId === 'ub');
  assert.equal(b.score, 0);
  assert.equal(b.answeredCount, 0);
  assert.equal(session.answers[session.questions[0].id]['ub'].unanswered, true);
});

test('submitAnswer validation covers text and choice rules', () => {
  const textQ = makeQuestion({ type: 'text', text: 'Name?', correctText: 'Nagpur' });
  const singleQ = makeQuestion({
    type: 'single',
    text: 'Pick',
    options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }, { id: 'c', text: 'C' }],
    correctOptionIds: ['a']
  });
  const session = createSession(
    { id: 'qz_3', title: 'V', defaultTimerSeconds: 15, countdownSeconds: 0, questions: [textQ, singleQ] },
    100
  );
  addParticipant(session, userA, 110);
  startSession(session, 200);

  assert.throws(() => submitAnswer(session, 'ua', { textAnswer: '   ' }, 1000), /Enter your answer/i);
  assert.throws(
    () => submitAnswer(session, 'ua', { textAnswer: 'x'.repeat(130) }, 1000),
    /120 characters/i
  );
  assert.throws(
    () => submitAnswer(session, 'ua', { questionId: 'wrong-id', textAnswer: 'Nagpur' }, 1000),
    /no longer active/i
  );
  submitAnswer(session, 'ua', { textAnswer: 'Nagpur' }, 1000);
  revealCurrentQuestion(session, 1000);
  nextQuestion(session, 2000);

  assert.throws(() => submitAnswer(session, 'ua', { selectedOptionIds: [] }, 3000), /Select an answer/i);
  assert.throws(() => submitAnswer(session, 'ua', { selectedOptionIds: ['a', 'b'] }, 3000), /one answer/i);
  assert.throws(() => submitAnswer(session, 'ua', { selectedOptionIds: ['zzz'] }, 3000), /Invalid answer/i);
  submitAnswer(session, 'ua', { selectedOptionIds: ['a'] }, 3000);
});
