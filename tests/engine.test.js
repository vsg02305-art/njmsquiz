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
  // option ids that do not match any option are dropped and rejected for single-correct types
  const generated = buildQuestion({
    type: 'single',
    text: 'Capital of Maharashtra?',
    options: [{ text: 'Mumbai' }, { text: 'Nagpur' }, { text: 'Pune' }],
    correctOptionIds: ['missing-id']
  });
  assert.equal(generated.question.options.length, 3);
  assert.match(generated.question.options[0].id, /^o_/);
  assert.equal(generated.question.correctOptionIds.length, 0);
  assert.ok(generated.errors.some((e) => /exactly one correct/i.test(e)));

  // a well-formed single-choice question validates cleanly
  const valid = makeQuestion({
    type: 'single',
    text: 'Capital of Maharashtra?',
    options: [{ id: 'o1', text: 'Mumbai' }, { id: 'o2', text: 'Nagpur' }],
    correctOptionIds: ['o1']
  });
  assert.deepEqual(valid.correctOptionIds, ['o1']);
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
  // true/false without options gets built-in True/False options; a correct id is still required
  const tfDefault = buildQuestion({ type: 'truefalse', text: 'Nagpur is in Maharashtra' });
  assert.equal(tfDefault.question.options.length, 2);
  assert.equal(tfDefault.question.options[0].text, 'True');
  assert.equal(tfDefault.question.options[1].text, 'False');
  assert.ok(tfDefault.errors.some((e) => /exactly one correct/i.test(e)));

  const tf = makeQuestion({
    type: 'truefalse',
    text: 'Nagpur is in Maharashtra',
    options: [{ id: 't', text: 'True' }, { id: 'f', text: 'False' }],
    correctOptionIds: ['t']
  });
  assert.equal(tf.options.length, 2);
  assert.equal(tf.options[0].text, 'True');
  assert.equal(tf.options[1].text, 'False');

  // options without explicit ids receive generated ids and default points apply
  const multiDraft = buildQuestion({
    type: 'multiple',
    text: 'Which are Vidarbha cities?',
    options: [{ text: 'Nagpur' }, { text: 'Amravati' }, { text: 'Surat' }],
    points: 500
  });
  assert.equal(multiDraft.question.options.length, 3);
  assert.match(multiDraft.question.options[0].id, /^o_/);
  assert.equal(multiDraft.question.points, 500);
  assert.ok(multiDraft.errors.some((e) => /at least one correct/i.test(e)));
  const multi = makeQuestion({
    type: 'multiple',
    text: 'Which are Vidarbha cities?',
    options: [{ id: 'm1', text: 'Nagpur' }, { id: 'm2', text: 'Amravati' }, { id: 'm3', text: 'Surat' }],
    correctOptionIds: ['m1', 'm2'],
    points: 500
  });
  assert.deepEqual([...multi.correctOptionIds].sort(), ['m1', 'm2']);
  assert.equal(multi.points, 500);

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
  assert.equal(fast.points, 970); // 1000 * 1 * (0.4 + 0.6*(1 - 1000/20000))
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

  // countdown expiry opens the 5-second pre-question countdown, then the question opens automatically
  assert.equal(tickSession(session, 7000), true);
  assert.equal(session.status, 'prequestion');
  assert.equal(session.currentQuestionIndex, 0);
  assert.equal(session.phaseEndsAt, 12000);
  assert.equal(tickSession(session, 11999), false);
  assert.equal(tickSession(session, 12000), true);
  assert.equal(session.status, 'question');
  assert.equal(session.currentQuestionIndex, 0);
  assert.equal(session.phaseEndsAt, 32000);

  // question payload hides answers until reveal
  const pub = publicQuestion(session.questions[0], { revealed: false });
  assert.equal(pub.correctOptionIds, undefined);

  // user A answers right, duplicate and non-participant submissions are rejected while the question is open
  submitAnswer(session, 'ua', { questionId: session.questions[0].id, selectedOptionIds: ['d'] }, 17000);
  assert.throws(
    () => submitAnswer(session, 'ua', { selectedOptionIds: ['d'] }, 17500),
    /already answered/i
  );
  assert.throws(() => submitAnswer(session, 'ux', { selectedOptionIds: ['d'] }, 17500), /Join the live quiz/i);

  // the last participant's answer does NOT end the question early; reveal waits for the full timer
  submitAnswer(session, 'ub', { questionId: session.questions[0].id, selectedOptionIds: ['n'] }, 18000);
  assert.equal(session.status, 'question');
  assert.equal(revealCurrentQuestion(session, 31999), false);
  assert.equal(tickSession(session, 31999), false);
  assert.equal(session.status, 'question');
  assert.equal(tickSession(session, 32000), true);
  assert.equal(session.status, 'leaderboard');
  assert.equal(session.phaseEndsAt, 38000);
  const board1 = session.questionResults[session.questions[0].id].cumulativeLeaderboard;
  assert.equal(board1[0].userId, 'ua');
  assert.equal(board1[0].score > 0, true);
  assert.equal(board1[1].userId, 'ub');
  assert.equal(board1[1].score, 0);
  // non-answerer would get an unanswered record
  assert.equal(session.questionResults[session.questions[0].id].answeredCount, 2);
  assert.equal(session.questionResults[session.questions[0].id].correctCount, 1);

  // leaderboard holds briefly, then the next question's 5-second pre-question countdown starts automatically
  assert.equal(tickSession(session, 37999), false);
  assert.equal(tickSession(session, 38000), true);
  assert.equal(session.status, 'prequestion');
  assert.equal(session.currentQuestionIndex, 1);
  assert.equal(session.phaseEndsAt, 43000);
  assert.equal(tickSession(session, 42999), false);
  assert.equal(tickSession(session, 43000), true);
  assert.equal(session.status, 'question');
  assert.equal(session.phaseEndsAt, 63000);

  // late submissions are rejected
  assert.throws(
    () => submitAnswer(session, 'ub', { questionId: session.questions[1].id, textAnswer: 'Nag' }, 63001),
    /Time is up/i
  );

  submitAnswer(session, 'ua', { questionId: session.questions[1].id, textAnswer: 'nag' }, 45000);
  submitAnswer(session, 'ub', { questionId: session.questions[1].id, textAnswer: 'Nag River' }, 46000);

  // even after both players answer, the final question stays open until its timer ends
  assert.equal(session.status, 'question');
  assert.equal(revealCurrentQuestion(session, 62999), false);
  assert.equal(tickSession(session, 63000), true);
  assert.equal(session.status, 'leaderboard');
  assert.equal(session.phaseEndsAt, 69000);
  assert.throws(() => nextQuestion(session, 63100), /final question/i);

  // once the final leaderboard window ends, the session ends on its own with the podium
  assert.equal(tickSession(session, 68999), false);
  assert.equal(tickSession(session, 69000), true);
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
  assert.equal(session.status, 'prequestion');
  assert.equal(tickSession(session, 5200), true);
  assert.equal(session.status, 'question');
  assert.equal(session.phaseEndsAt, 20200);
  submitAnswer(session, 'ua', { selectedOptionIds: ['f'] }, 6000);
  // deadline auto-reveals even when a participant never answered
  assert.equal(tickSession(session, 20200), true);
  assert.equal(session.status, 'leaderboard');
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
  assert.equal(session.status, 'prequestion');
  assert.equal(tickSession(session, 5200), true);
  assert.equal(session.status, 'question');

  assert.throws(() => submitAnswer(session, 'ua', { textAnswer: '   ' }, 6000), /Enter your answer/i);
  assert.throws(
    () => submitAnswer(session, 'ua', { textAnswer: 'x'.repeat(130) }, 6000),
    /120 characters/i
  );
  assert.throws(
    () => submitAnswer(session, 'ua', { questionId: 'wrong-id', textAnswer: 'Nagpur' }, 6000),
    /no longer active/i
  );
  submitAnswer(session, 'ua', { textAnswer: 'Nagpur' }, 6000);
  assert.equal(revealCurrentQuestion(session, 6000), false);
  assert.equal(revealCurrentQuestion(session, 20200), true);
  nextQuestion(session, 20300);
  assert.equal(session.status, 'prequestion');
  assert.equal(tickSession(session, 25300), true);
  assert.equal(session.status, 'question');

  assert.throws(() => submitAnswer(session, 'ua', { selectedOptionIds: [] }, 26000), /Select an answer/i);
  assert.throws(() => submitAnswer(session, 'ua', { selectedOptionIds: ['a', 'b'] }, 26000), /one answer/i);
  assert.throws(() => submitAnswer(session, 'ua', { selectedOptionIds: ['zzz'] }, 26000), /Invalid answer/i);
  submitAnswer(session, 'ua', { selectedOptionIds: ['a'] }, 26000);
});
