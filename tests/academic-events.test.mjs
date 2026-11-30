import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test';
process.env.DATABASE_PATH = ':memory:';

const { db } = await import('../src/db/client.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { upsertAcademicEvent, setAcademicEventPreference, setAcademicEventProfile, notificationCandidates } = await import('../src/db/repos/academic-events.ts');
const { sendAcademicEventNotifications } = await import('../src/features/academic-events.ts');
const { openTasks } = await import('../src/db/repos/tasks.ts');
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

test('a past effective date is retained as evidence but never notified', () => {
  upsertAcademicEvent({ source: 'test', externalId: 'past-result', category: 'result', title: 'Past result announcement',
    effectiveAt: '2020-01-01T00:00:00.000Z', observedAt, verification: 'verified' });
  assert.equal(notificationCandidates().some(({ title }) => title === 'Past result announcement'), false);
});

test('audience relevance filters notices by the configured academic profile', () => {
  setAcademicEventProfile({ universities: ['NFC-IET'], programs: ['BS AI'], semesters: ['5'] });
  upsertAcademicEvent({ source: 'test', externalId: 'matching', category: 'exam', title: 'BS AI exam', observedAt, verification: 'verified', audience: { universities: ['NFC-IET'], programs: ['BS AI'], semesters: ['5'] } });
  upsertAcademicEvent({ source: 'test', externalId: 'other-program', category: 'exam', title: 'Civil exam', observedAt, verification: 'verified', audience: { universities: ['NFC-IET'], programs: ['Civil'] } });
  assert.equal(notificationCandidates().some(({ title }) => title === 'BS AI exam'), true);
  assert.equal(notificationCandidates().some(({ title }) => title === 'Civil exam'), false);
});

test('irrelevant events cannot starve a later relevant notification', () => {
  for (let index = 0; index < 55; index++) upsertAcademicEvent({ source: 'test', externalId: `irrelevant-${index}`, category: 'exam', title: `Civil event ${index}`, observedAt, verification: 'verified', audience: { programs: ['Civil'] } });
  upsertAcademicEvent({ source: 'test', externalId: 'later-relevant', category: 'exam', title: 'Later BS AI event', observedAt, verification: 'verified', audience: { programs: ['BS AI'] } });
  assert.equal(notificationCandidates(100).some(({ title }) => title === 'Later BS AI event'), true);
});

test('irrelevant and already-past actionable events neither notify nor create tasks', () => {
  upsertAcademicEvent({ source: 'test', externalId: 'wrong-program-task', category: 'assignment', title: 'Civil assignment', dueAt: '2026-12-20T00:00:00.000Z', observedAt, verification: 'verified', audience: { programs: ['Civil'] } });
  upsertAcademicEvent({ source: 'test', externalId: 'past-fee', category: 'fee', title: 'Past fee challan', dueAt: '2020-01-01T00:00:00.000Z', observedAt, verification: 'verified' });
  assert.equal(openTasks().some(({ title }) => title === 'Civil assignment'), false);
  assert.equal(notificationCandidates().some(({ title }) => title === 'Past fee challan'), false);
});

test('verified actionable events create, revise, and cancel a linked task', () => {
  const event = { source: 'test', externalId: 'registration-1', category: 'registration', title: 'Spring registration', dueAt: '2026-12-10T00:00:00.000Z', observedAt, verification: 'verified' };
  upsertAcademicEvent(event);
  assert.equal(openTasks().some(({ title }) => title === 'Spring registration'), true);
  upsertAcademicEvent({ ...event, title: 'Spring registration extended', dueAt: '2026-12-12T00:00:00.000Z' });
  assert.equal(openTasks().some(({ title, dueAt }) => title === 'Spring registration extended' && dueAt === '2026-12-12T00:00:00.000Z'), true);
  upsertAcademicEvent({ ...event, title: 'Spring registration extended', dueAt: '2026-12-12T00:00:00.000Z', state: 'cancelled' });
  assert.equal(openTasks().some(({ title }) => title === 'Spring registration extended'), false);
  upsertAcademicEvent({ ...event, title: 'Spring registration reopened', dueAt: '2026-12-15T00:00:00.000Z' });
  assert.equal(openTasks().some(({ title }) => title === 'Spring registration reopened'), true);
});
