import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test';
process.env.DATABASE_PATH = ':memory:';

const { db } = await import('../src/db/client.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { upsertAcademicEvent, setAcademicEventPreference, notificationCandidates } = await import('../src/db/repos/academic-events.ts');
const { sendAcademicEventNotifications } = await import('../src/features/academic-events.ts');
migrate();
after(() => db.close());

const observedAt = '2026-11-30T08:00:00.000Z';
test('critical fee events notify once even without a routine preference', async () => {
  upsertAcademicEvent({ source: 'test', externalId: 'fee-1', category: 'fee', title: 'Spring fee challan', dueAt: '2026-12-05T00:00:00.000Z', observedAt, verification: 'verified' });
  const sent = [];
  assert.equal(await sendAcademicEventNotifications(async (text) => { sent.push(text); return true; }), 1);
  assert.match(sent[0], /Spring fee challan/);
  assert.equal(await sendAcademicEventNotifications(async () => true), 0);
});

test('routine notifications require an explicit owner preference and revisions notify again', async () => {
  const event = { source: 'test', externalId: 'notice-1', category: 'announcement', title: 'Library hours', observedAt, verification: 'verified' };
  upsertAcademicEvent(event);
  assert.equal(notificationCandidates().some(({ title }) => title === 'Library hours'), false);
  setAcademicEventPreference('announcement', true);
  assert.equal(notificationCandidates().some(({ title }) => title === 'Library hours'), true);
  assert.equal(await sendAcademicEventNotifications(async () => true), 1);
  assert.equal(upsertAcademicEvent({ ...event, title: 'Library hours revised' }).changed, true);
  assert.equal(await sendAcademicEventNotifications(async () => true), 1);
});

test('unverified and cancelled events do not notify', () => {
  upsertAcademicEvent({ source: 'test', externalId: 'uncertain', category: 'exam', title: 'Rumoured exam', observedAt, verification: 'uncertain' });
  upsertAcademicEvent({ source: 'test', externalId: 'cancelled', category: 'exam', title: 'Cancelled exam', observedAt, verification: 'verified', state: 'cancelled' });
  assert.equal(notificationCandidates().some(({ title }) => /exam/i.test(title)), false);
});
