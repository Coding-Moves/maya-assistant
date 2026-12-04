import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test';
process.env.BOT_MODE = 'separate';
process.env.OWNER_JID = '123@s.whatsapp.net';
process.env.DATABASE_PATH = ':memory:';

const { db } = await import('../src/db/client.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { parseVuAcademicCalendar, VU_ACADEMIC_CALENDAR_URL } = await import('../src/sources/vu/academic-calendar.ts');
const { syncVuAcademicCalendar } = await import('../src/features/vu-calendar.ts');
const { setUniversityCheckingPaused } = await import('../src/db/repos/source-controls.ts');
migrate();
after(() => db.close());

const calendar = `
  <table><tr><th>Activity</th><th>Date</th></tr>
  <tr><td>Course Selection for Spring 2027</td><td>January 25, 2027</td></tr>
  <tr><td>Last Date to Apply for Need Based Scholarship</td><td>30-Oct-26</td></tr>
  <tr><td>Final Term Examination</td><td>January 25, 2027</td></tr>
  <tr><td>Result Announcement</td><td>25-Feb-27</td></tr>
  <tr><td>Library Week</td><td>January 10, 2027</td></tr>
  <tr><td>Registration</td><td>whenever convenient</td></tr></table>`;

test('VU public calendar accepts only recognised, dated academic rows', () => {
  const items = parseVuAcademicCalendar(calendar);
  assert.deepEqual(items.map(({ category, title, dueAt }) => ({ category, title, dueAt: Boolean(dueAt) })), [
    { category: 'registration', title: 'Course Selection for Spring 2027', dueAt: false },
    { category: 'scholarship', title: 'Last Date to Apply for Need Based Scholarship', dueAt: true },
    { category: 'exam', title: 'Final Term Examination', dueAt: false },
    { category: 'result', title: 'Result Announcement', dueAt: false },
  ]);
  assert.ok(items.every(({ sourceUrl, verification }) => sourceUrl === VU_ACADEMIC_CALENDAR_URL && verification === 'verified'));
  assert.match(items[1].dueAt, /^2026-10-30T18:59:00\.000Z$/);
});

test('public calendar sync persists a durable source state and never fetches while paused', async () => {
  const first = await syncVuAcademicCalendar(async () => parseVuAcademicCalendar(calendar));
  assert.deepEqual(first, { created: 4, updated: 0, unchanged: 0 });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM academic_events WHERE source='vu-academic-calendar'").get().count, 4);
  const second = await syncVuAcademicCalendar(async () => parseVuAcademicCalendar(calendar));
  assert.deepEqual(second, { created: 0, updated: 0, unchanged: 4 });
  assert.ok(db.prepare("SELECT last_success_at FROM source_sync_state WHERE source='vu-academic-calendar'").get().last_success_at);
  setUniversityCheckingPaused('vu-academic-calendar', true);
  await assert.doesNotReject(syncVuAcademicCalendar(async () => { throw new Error('must not fetch while paused'); }));
  setUniversityCheckingPaused('vu-academic-calendar', false);
});

test('public calendar sync records a failure without treating it as success', async () => {
  await assert.rejects(syncVuAcademicCalendar(async () => { throw new Error('public site unavailable'); }));
  const state = db.prepare("SELECT last_failure_at FROM source_sync_state WHERE source='vu-academic-calendar'").get();
  assert.ok(state.last_failure_at);
});
