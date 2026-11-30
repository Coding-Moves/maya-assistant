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
migrate();
after(() => db.close());

test('natural task wording uses the same Asia/Karachi day and never invents a date-only time', () => {
  const now = new Date('2026-12-01T18:30:00.000Z'); // 23:30 in Karachi
  const today = createTask({ type: 'quiz', subject: 'CS301', title: 'Quiz 2', dueAt: '2026-12-01T18:59:00.000Z', duePrecision: 'date' });
  createTask({ type: 'assignment', subject: 'MTH404', title: 'Assignment 1', dueAt: '2026-12-02T05:00:00.000Z' });
  const phrasings = ['Any task for today?', 'What tasks do I have today?', 'Do I have anything to complete today?', 'Tell me today’s deadlines.', 'What should I focus on today?'];
  for (const question of phrasings) {
    const answer = answerAcademicQuestion(question, now);
    assert.ok(answer);
    assert.equal(answer.tasks.map(({ id }) => id).join(','), String(today));
    assert.match(answer.text, /CS301 — Quiz 2/);
    assert.doesNotMatch(answer.text, /11:59|at 11:/);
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
  assert.match(completed.text, /Old quiz/);
  assert.match(completed.text, /expired/);
});

test('Done today CS quiz resolves an unambiguous course shorthand without an AI call', async () => {
  clearCompletionContext();
  const id = createTask({ type: 'quiz', subject: 'AI301', title: 'Quiz 3' });
  let reply = '';
  let asked = false;
  await handleOwnerText('Done today AI quiz', async (text) => { reply = text; return true; }, async () => { asked = true; });
  assert.match(reply, /AI301 — Quiz 3/);
  assert.equal(asked, false);
  assert.equal(openTasks().some((task) => task.id === id), false);
});

test('headlines ask a useful clarification instead of being mistaken for group history', async () => {
  let reply = '';
  let asked = false;
  await handleOwnerText('Give me a headline for today', async (text) => { reply = text; return true; }, async () => { asked = true; });
  assert.match(reply, /short summary of your day or recent group updates/i);
  assert.match(reply, /don’t have live news access/i);
  assert.equal(asked, false);
});
