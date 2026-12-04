import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test';
process.env.BOT_MODE = 'separate';
process.env.OWNER_JID = '923001234567@s.whatsapp.net';
process.env.DATABASE_PATH = ':memory:';

const { db } = await import('../src/db/client.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { createTask, expirePastDueTasks, openTasks } = await import('../src/db/repos/tasks.ts');
const { handleOwnerText } = await import('../src/features/commands.ts');
const { answerDiscussedTaskReference, clearCompletionContext, noteDiscussedTasks } = await import('../src/features/natural-done.ts');
const { recordOwnerReplyRef } = await import('../src/features/context.ts');
const { ask: askQuestion } = await import('../src/features/ask.ts');

migrate();
after(() => db.close());

const replies = [];
const questions = [];
const send = async (text) => { replies.push(text); return true; };
const ask = async (text) => { questions.push(text); };

test('only open task can be completed naturally in English', async () => {
  clearCompletionContext();
  const id = createTask({ type: 'quiz', title: 'Chapter 1 quiz' });
  await handleOwnerText("I've done it", send, ask);
  assert.match(replies.at(-1), /ticked off Chapter 1 quiz/);
  assert.equal(openTasks().some((task) => task.id === id), false);
  assert.deepEqual(db.prepare(`SELECT source, observed_status AS status, evidence_kind AS evidenceKind
    FROM task_observations WHERE task_id = ? ORDER BY id DESC LIMIT 1`).get(id), {
    source: 'owner-report', status: 'reported_complete', evidenceKind: 'owner_report',
  });
  assert.deepEqual(questions, []);
});

test('ambiguous Roman Urdu completion asks by name, then accepts a name', async () => {
  clearCompletionContext();
  const quiz = createTask({ type: 'quiz', title: 'Math quiz' });
  createTask({ type: 'assignment', title: 'Essay' });
  await handleOwnerText('ho gaya', send, ask);
  assert.match(replies.at(-1), /Kaunsa task complete hua/);
  assert.match(replies.at(-1), /Math quiz/);
  assert.match(replies.at(-1), /Essay/);
  assert.doesNotMatch(replies.at(-1), /#\d|done \d/);
  await handleOwnerText('Is it Math quiz?', send, ask);
  assert.equal(openTasks().some((task) => task.id === quiz), true);
  assert.equal(questions.at(-1), 'Is it Math quiz?');
  await handleOwnerText('ho gaya', send, ask);
  await handleOwnerText('Math quiz', send, ask);
  assert.match(replies.at(-1), /Math quiz complete kar diya/);
  assert.equal(openTasks().some((task) => task.id === quiz), false);
  assert.deepEqual(questions, ['Is it Math quiz?']);
});

test('ambiguous Urdu completion asks for a safe task name', async () => {
  clearCompletionContext();
  db.prepare("UPDATE tasks SET status = 'done' WHERE status = 'open'").run();
  const first = createTask({ type: 'quiz', title: 'Urdu quiz one' });
  const second = createTask({ type: 'assignment', title: 'Urdu assignment two' });
  await handleOwnerText('ہو گیا', send, ask);
  assert.match(replies.at(-1), /کون سا کام مکمل ہوا/);
  assert.ok(openTasks().some(({ id }) => id === first));
  assert.ok(openTasks().some(({ id }) => id === second));
  db.prepare("UPDATE tasks SET status = 'done' WHERE id IN (?, ?)").run(first, second);
  db.prepare("UPDATE tasks SET status = 'open' WHERE title = 'Essay'").run();
});

test('recently discussed task wins when several tasks are open', async () => {
  clearCompletionContext();
  createTask({ type: 'quiz', title: 'Science quiz' });
  await askQuestion('What about Essay?', async () => 'Your Essay is due tomorrow.', send, async (work) => work());
  await handleOwnerText('ہو گیا', send, ask);
  assert.match(replies.at(-1), /Essay مکمل کر دیا/);
  assert.deepEqual(openTasks().map((task) => task.title), ['Science quiz']);
});

test('done number still uses the explicit command and small talk reaches ask', async () => {
  clearCompletionContext();
  const id = createTask({ type: 'quiz', title: 'Physics quiz' });
  await handleOwnerText(`done ${id}`, send, ask);
  assert.match(replies.at(-1), /ticked off Physics quiz/);
  await handleOwnerText('hi', send, ask);
  assert.equal(questions.at(-1), 'hi');
});

test('a one-task list establishes a safe reference for a later completion', async () => {
  clearCompletionContext();
  db.prepare("UPDATE tasks SET status = 'done' WHERE status = 'open'").run();
  const id = createTask({ type: 'assignment', subject: 'CS301', title: 'Single listed assignment' });
  await handleOwnerText('tasks', send, ask);
  await handleOwnerText("I've done it", send, ask);
  assert.match(replies.at(-1), /Single listed assignment/);
  assert.equal(openTasks().some((task) => task.id === id), false);
});

test('empty completion wording never matches every task, and ordinal references stay ordered', async () => {
  clearCompletionContext();
  db.prepare("UPDATE tasks SET status = 'done' WHERE status = 'open'").run();
  const first = createTask({ type: 'quiz', subject: 'CS301', title: 'First CS quiz' });
  const second = createTask({ type: 'assignment', subject: 'MTH404', title: 'Second assignment' });
  await handleOwnerText('Done today', send, ask);
  assert.match(replies.at(-1), /which task|couldn't tell/i);
  assert.ok(openTasks().some(({ id }) => id === first));
  assert.ok(openTasks().some(({ id }) => id === second));
  await handleOwnerText('tasks', send, ask);
  await handleOwnerText('What about the second one?', send, ask);
  assert.match(replies.at(-1), /Second assignment/);
  await handleOwnerText('I completed the first one', send, ask);
  assert.equal(openTasks().some(({ id }) => id === first), false);
  assert.equal(openTasks().some(({ id }) => id === second), true);
});

test('a quoted Maya task list selects only the matching short-lived list', () => {
  clearCompletionContext();
  db.prepare("UPDATE tasks SET status = 'done' WHERE status = 'open'").run();
  const first = createTask({ type: 'quiz', title: 'Quoted first' });
  const second = createTask({ type: 'assignment', title: 'Quoted second' });
  const text = 'Here are your tasks';
  recordOwnerReplyRef(text, 'maya-list-message');
  noteDiscussedTasks([{ id: first }, { id: second }], text);
  assert.match(answerDiscussedTaskReference('Tell me its deadline', 'maya-list-message')?.text ?? '', /Which task/i);
  assert.match(answerDiscussedTaskReference('What about the second one?', 'maya-list-message')?.text ?? '', /Quoted second/);
  assert.equal(answerDiscussedTaskReference('What about the second one?', 'other-message'), null);
});

test('ambiguous course abbreviation asks instead of completing a task', async () => {
  clearCompletionContext();
  db.prepare("UPDATE tasks SET status = 'done' WHERE status = 'open'").run();
  const cs101 = createTask({ type: 'quiz', subject: 'CS101', title: 'Quiz' });
  const cs301 = createTask({ type: 'quiz', subject: 'CS301', title: 'Quiz' });
  await handleOwnerText('Done today CS quiz', send, ask);
  assert.match(replies.at(-1), /Which one|CS101|CS301/i);
  assert.ok(openTasks().some(({ id }) => id === cs101));
  assert.ok(openTasks().some(({ id }) => id === cs301));
});

test('duplicate quiz titles are distinguished by course and a short numbered follow-up', async () => {
  clearCompletionContext();
  const first = createTask({ type: 'quiz', subject: 'MTH1304', title: 'Quiz 1' });
  const second = createTask({ type: 'quiz', subject: 'CS101', title: 'Quiz 1' });
  await handleOwnerText("I've done Quiz 1", send, ask);
  assert.match(replies.at(-1), /MTH1304 — Quiz 1/);
  assert.match(replies.at(-1), /CS101 — Quiz 1/);
  await handleOwnerText('Quiz 1', send, ask);
  assert.match(replies.at(-1), /1\. MTH1304/);
  await handleOwnerText('1', send, ask);
  assert.match(replies.at(-1), /MTH1304 — Quiz 1/);
  assert.equal(openTasks().some((task) => task.id === first), false);
  assert.equal(openTasks().some((task) => task.id === second), true);
});

test('a named course completion works without task IDs', async () => {
  clearCompletionContext();
  const target = createTask({ type: 'quiz', subject: 'MTH1304', title: 'Jumble Match Quiz' });
  await handleOwnerText('Jumble Match quiz 1304 is done', send, ask);
  assert.match(replies.at(-1), /MTH1304 — Jumble Match Quiz/);
  assert.equal(openTasks().some((task) => task.id === target), false);
});

test('done followed by a task name is natural completion in separate mode', async () => {
  clearCompletionContext();
  const id = createTask({ type: 'quiz', subject: 'CS201', title: 'Quiz 2' });
  await handleOwnerText('done CS201 Quiz 2', send, ask);
  assert.match(replies.at(-1), /CS201 — Quiz 2/);
  assert.equal(db.prepare('SELECT status FROM tasks WHERE id = ?').get(id).status, 'done');
});

test('owner can finish an expired task by name or exact number', async () => {
  clearCompletionContext();
  const named = createTask({ type: 'quiz', subject: 'MTH1304', title: 'Overdue quiz',
    dueAt: '2026-01-01T09:00:00.000Z' });
  const numbered = createTask({ type: 'assignment', subject: 'CS101', title: 'Old assignment',
    dueAt: '2026-01-01T09:00:00.000Z' });
  expirePastDueTasks();
  await handleOwnerText('I finished MTH1304 Overdue quiz', send, ask);
  assert.equal(db.prepare('SELECT status FROM tasks WHERE id = ?').get(named).status, 'done');
  await handleOwnerText(`done ${numbered}`, send, ask);
  assert.match(replies.at(-1), /CS101 — Old assignment/);
  assert.equal(db.prepare('SELECT status FROM tasks WHERE id = ?').get(numbered).status, 'done');
});
