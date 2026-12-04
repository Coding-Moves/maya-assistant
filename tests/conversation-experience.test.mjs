import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test';
process.env.BOT_MODE = 'separate';
process.env.OWNER_JID = '123@s.whatsapp.net';
process.env.TIMEZONE = 'Asia/Karachi';
process.env.DATABASE_PATH = ':memory:';

const { db } = await import('../src/db/client.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { createTask, openTasks } = await import('../src/db/repos/tasks.ts');
const { answerAcademicQuestion } = await import('../src/features/academic-answers.ts');
const { handleOwnerText } = await import('../src/features/commands.ts');
const { clearCompletionContext } = await import('../src/features/natural-done.ts');
const { localDateInTimezone } = await import('../src/utils/time.ts');
migrate();
after(() => db.close());

test('natural task wording uses the same Asia/Karachi day and never invents a date-only time', () => {
  const now = new Date('2026-12-01T18:30:00.000Z'); // 23:30 in Karachi
  const today = createTask({ type: 'quiz', subject: 'CS301', title: 'Quiz 2', dueAt: '2026-12-01T18:59:00.000Z', duePrecision: 'date' });
  createTask({ type: 'assignment', subject: 'MTH404', title: 'Assignment 1', dueAt: '2026-12-02T05:00:00.000Z' });
  const phrasings = ['Any task for today?', 'What tasks do I have today?', 'Do I have anything to complete today?', 'Tell me today’s deadlines.', 'What should I focus on today?', 'Anything important for today?', 'What is on my plate today?', 'Do I have anything scheduled today?', 'What should I do today?', "What's happening academically today?", 'Aaj kya zaroori kaam hai?', 'آج کون سا کام ضروری ہے؟'];
  for (const question of phrasings) {
    const answer = answerAcademicQuestion(question, now);
    assert.ok(answer);
    assert.equal(answer.tasks.map(({ id }) => id).join(','), String(today));
    assert.match(answer.text, /CS301 — Quiz 2/);
    assert.doesNotMatch(answer.text, /11:59|at 11:/);
    assert.doesNotMatch(answer.text, /\(WhatsApp\)|\[|\]/);
    assert.match(answer.text, /\n {2}Due /);
  }
});

test('tomorrow, upcoming and expired task answers stay distinct', () => {
  const now = new Date('2026-12-01T18:30:00.000Z');
  const tomorrow = answerAcademicQuestion('Any assignment due tomorrow?', now);
  assert.ok(tomorrow);
  assert.match(tomorrow.text, /MTH404 — Assignment 1/);
  const expiredId = createTask({ type: 'quiz', subject: 'CS301', title: 'Old quiz', dueAt: '2026-12-01T10:00:00.000Z' });
  db.prepare("UPDATE tasks SET status='expired' WHERE id=?").run(expiredId);
  const doneId = createTask({ type: 'assignment', subject: 'MTH404', title: 'Finished work', dueAt: '2026-12-01T11:00:00.000Z' });
  db.prepare("UPDATE tasks SET status='done' WHERE id=?").run(doneId);
  const upcoming = answerAcademicQuestion('Any upcoming academic work?', now);
  assert.ok(upcoming);
  assert.doesNotMatch(upcoming.text, /Old quiz/);
  const completed = answerAcademicQuestion('What completed tasks do I have this week?', now);
  assert.ok(completed);
  assert.match(completed.text, /Finished work/);
  assert.match(completed.text, /Completed:/);
  assert.doesNotMatch(completed.text, /Old quiz/);
  const expired = answerAcademicQuestion('Which work is overdue?', now);
  assert.ok(expired);
  assert.match(expired.text, /Old quiz/);
  assert.doesNotMatch(expired.text, /Finished work/);
});

test('pending, completed, expired, and summary intents do not confuse complete wording', () => {
  const now = new Date('2026-12-01T08:00:00.000Z');
  const pending = createTask({ type: 'assignment', subject: 'CS301', title: 'Pending work', dueAt: '2026-12-01T12:00:00.000Z' });
  const finished = createTask({ type: 'quiz', subject: 'CS301', title: 'Finished work', dueAt: '2026-12-01T10:00:00.000Z' });
  const overdue = createTask({ type: 'quiz', subject: 'CS301', title: 'Overdue work', dueAt: '2026-11-30T10:00:00.000Z' });
  db.prepare("UPDATE tasks SET status='done' WHERE id=?").run(finished);
  db.prepare("UPDATE tasks SET status='expired' WHERE id=?").run(overdue);

  const needs = answerAcademicQuestion('What do I need to complete today?', now);
  assert.ok(needs);
  assert.match(needs.text, /Pending work/);
  assert.doesNotMatch(needs.text, /Finished work/);
  const completed = answerAcademicQuestion('What did I complete today?', now);
  assert.ok(completed);
  assert.match(completed.text, /Finished work/);
  assert.doesNotMatch(completed.text, /Pending work/);
  const expired = answerAcademicQuestion('What is overdue?', now);
  assert.ok(expired);
  assert.match(expired.text, /Overdue work/);
  const summary = answerAcademicQuestion('Give me an overview of all tasks', now);
  assert.ok(summary);
  assert.match(summary.text, /Pending work/);
  assert.match(summary.text, /Finished work/);
  assert.match(summary.text, /Overdue work/);
  assert.ok(openTasks().some(({ id }) => id === pending));
});

test('Done today CS quiz resolves an unambiguous CS301 course shorthand without an AI call', async () => {
  clearCompletionContext();
  db.prepare("UPDATE tasks SET status='done' WHERE status IN ('open', 'expired')").run();
  const id = createTask({ type: 'quiz', subject: 'CS301', title: 'Quiz 3' });
  let reply = '';
  let asked = false;
  await handleOwnerText('Done today CS quiz', async (text) => { reply = text; return true; }, async () => { asked = true; });
  assert.match(reply, /CS301 — Quiz 3/);
  assert.equal(asked, false);
  assert.equal(openTasks().some((task) => task.id === id), false);
});

test('a deadline question uses saved tasks without calling the task-update or chat model', async () => {
  const now = new Date();
  const localToday = localDateInTimezone(now);
  const dueAt = new Date(`${localToday}T12:00:00+05:00`).toISOString();
  createTask({ type: 'quiz', subject: 'CS401', title: 'Today quiz', dueAt });
  let reply = '';
  let asked = false;
  await handleOwnerText('Any deadline for today?', async (text) => { reply = text; return true; }, async () => {
    asked = true;
    throw new Error('The chat model must not run for a deadline question');
  });
  assert.match(reply, /CS401 — Today quiz/);
  assert.equal(asked, false);
});

test('headlines ask a useful clarification instead of being mistaken for group history', async () => {
  let reply = '';
  let asked = false;
  await handleOwnerText('Give me a headline for today', async (text) => { reply = text; return true; }, async () => { asked = true; });
  assert.match(reply, /short summary of your day or recent group updates/i);
  assert.match(reply, /don’t have live news access/i);
  assert.equal(asked, false);
});

test('processing outcomes explicitly distinguish final replies from clarifications', async () => {
  let reply = '';
  const clarification = await handleOwnerText('Give me a headline for today', async (text) => { reply = text; return true; }, async () => true);
  assert.equal(clarification, 'clarification');
  assert.match(reply, /summary of your day/i);
  const final = await handleOwnerText('tasks', async () => true, async () => true);
  assert.equal(final, 'handled');
});
