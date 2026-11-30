import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test';
process.env.BOT_MODE = 'separate';
process.env.OWNER_JID = '123@s.whatsapp.net';
process.env.DATABASE_PATH = ':memory:';

const { db } = await import('../src/db/client.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { parseNfcNewsIndex, parseNfcNewsArticle, NFC_NEWS_URL } = await import('../src/sources/nfc/public-news.ts');
const { syncNfcPublicNews } = await import('../src/features/nfc-public-news.ts');
const { setUniversityCheckingPaused } = await import('../src/db/repos/source-controls.ts');
migrate();
after(() => db.close());

const index = `<div class="blog__card"><a class="blog__thumb--image" href="https://nfciet.edu.pk/news/scholarship-2027/"><img></a><em class="b_date">Jan 10, 2027</em><h3 class="blog__card--title"><a href="#">Scholarship Programme 2027</a></h3></div>
<div class="blog__card"><a class="blog__thumb--image" href="https://nfciet.edu.pk/news/exams-2027/"><img></a><em class="b_date">Jan 11, 2027</em><h3 class="blog__card--title"><a href="#">Mid-Term Exams Schedule</a></h3></div>
<div class="blog__card"><a class="blog__thumb--image" href="https://nfciet.edu.pk/news/culture/ "><img></a><em class="b_date">Jan 12, 2027</em><h3 class="blog__card--title"><a href="#">Culture Fest</a></h3></div>`;
const scholarship = `<div class="blog-content dynamic-content"><p>Application Deadline: 09 November 2027.</p><p>Official scholarship details.</p><div class="react-sidebar">`;
const exams = `<div class="blog-content dynamic-content"><p>Examinations commence on January 25, 2027.</p><div class="react-sidebar">`;

test('NFC public News index keeps only official academic notices', () => {
  const cards = parseNfcNewsIndex(index);
  assert.deepEqual(cards.map(({ title, category }) => ({ title, category })), [
    { title: 'Scholarship Programme 2027', category: 'scholarship' },
    { title: 'Mid-Term Exams Schedule', category: 'exam' },
  ]);
  assert.ok(cards.every(({ url }) => url.startsWith(NFC_NEWS_URL)));
});

test('NFC public News sync preserves official provenance, changes, and pause state', async () => {
  const items = [{
    externalId: 'scholarship-2027', category: 'scholarship', title: 'Scholarship Programme 2027', details: 'Official scholarship details.',
    sourceUrl: 'https://nfciet.edu.pk/news/scholarship-2027/', publishedAt: '2027-01-10T19:00:00.000Z',
    effectiveAt: '2027-11-08T19:00:00.000Z', dueAt: '2027-11-09T18:59:00.000Z', verification: 'verified',
  }];
  assert.deepEqual(await syncNfcPublicNews(async () => items), { created: 1, updated: 0, unchanged: 0 });
  assert.deepEqual(db.prepare("SELECT source, category, source_url AS sourceUrl FROM academic_events WHERE source='nfc-public-news'").get(), {
    source: 'nfc-public-news', category: 'scholarship', sourceUrl: items[0].sourceUrl,
  });
  assert.deepEqual(await syncNfcPublicNews(async () => items), { created: 0, updated: 0, unchanged: 1 });

  const correctedDeadline = [{ ...items[0], externalId: items[0].externalId, dueAt: '2027-11-10T18:59:00.000Z' }];
  assert.deepEqual(await syncNfcPublicNews(async () => correctedDeadline), { created: 0, updated: 1, unchanged: 0 });
  assert.deepEqual(db.prepare("SELECT COUNT(*) AS count, due_at AS dueAt FROM academic_events WHERE source='nfc-public-news'").get(), {
    count: 1, dueAt: correctedDeadline[0].dueAt,
  });
  setUniversityCheckingPaused('nfc-public-news', true);
  await assert.doesNotReject(syncNfcPublicNews(async () => { throw new Error('must not fetch while paused'); }));
  setUniversityCheckingPaused('nfc-public-news', false);
});

test('NFC public News extracts only explicit scholarship deadlines and examination dates', () => {
  const [scholarshipCard, examCard] = parseNfcNewsIndex(index);
  const scholarshipItem = parseNfcNewsArticle(scholarshipCard, scholarship);
  const examItem = parseNfcNewsArticle(examCard, exams);
  assert.equal(scholarshipItem.dueAt, '2027-11-09T18:59:00.000Z');
  assert.equal(examItem.dueAt, null);
  assert.equal(examItem.effectiveAt, '2027-01-24T19:00:00.000Z');

  const correctedScholarship = parseNfcNewsArticle(scholarshipCard,
    `<div class="blog-content dynamic-content"><p>Application Deadline: 10 November 2027.</p><div class="react-sidebar">`);
  assert.equal(correctedScholarship.externalId, scholarshipItem.externalId);
  assert.notEqual(correctedScholarship.dueAt, scholarshipItem.dueAt);
  assert.throws(() => parseNfcNewsArticle(scholarshipCard, '<html>layout changed</html>'), /layout changed/);
});
