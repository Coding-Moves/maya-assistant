import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test';
process.env.DATABASE_PATH = ':memory:';

const { db } = await import('../src/db/client.ts');
const { migrate } = await import('../src/db/migrate.ts');
const {
  claimProcessingJob,
  completeProcessingJob,
  ensureProcessingJob,
  processingJob,
  recoverExpiredProcessingLeases,
  retryProcessingJob,
} = await import('../src/db/repos/processing-jobs.ts');

migrate();
after(() => db.close());

test('one idempotency key creates one logical processing job', () => {
  const at = new Date('2026-12-04T00:00:00.000Z');
  const first = ensureProcessingJob('whatsapp:group:message-1', 'group_media', at);
  const duplicate = ensureProcessingJob('whatsapp:group:message-1', 'group_media', new Date(at.getTime() + 1_000));
  assert.equal(duplicate.id, first.id);
  assert.equal(duplicate.correlationId, first.correlationId);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM processing_jobs').get().count, 1);
});

test('a job lease prevents duplicate workers and expired leases recover', () => {
  const at = new Date('2026-12-04T01:00:00.000Z');
  const job = ensureProcessingJob('whatsapp:group:message-2', 'group_media', at);
  assert.equal(claimProcessingJob(job.id, at)?.state, 'processing');
  assert.equal(claimProcessingJob(job.id, at), null);
  assert.equal(recoverExpiredProcessingLeases(new Date(at.getTime() + 5 * 60_001)), 1);
  assert.equal(processingJob(job.id)?.state, 'retrying');
  assert.equal(claimProcessingJob(job.id, new Date(at.getTime() + 5 * 60_001))?.state, 'processing');
  completeProcessingJob(job.id, new Date(at.getTime() + 5 * 60_002));
  assert.equal(processingJob(job.id)?.state, 'completed');
});

test('transient failures back off, then enter one terminal failed state', () => {
  const at = new Date('2026-12-04T02:00:00.000Z');
  const job = ensureProcessingJob('whatsapp:group:message-3', 'group_media', at);
  claimProcessingJob(job.id, at);
  assert.equal(retryProcessingJob(job.id, 1, 'timeout', at), 'retrying');
  assert.equal(processingJob(job.id)?.availableAt, '2026-12-04T02:01:00.000Z');
  claimProcessingJob(job.id, new Date('2026-12-04T02:01:00.000Z'));
  assert.equal(retryProcessingJob(job.id, 2, 'rate_limit', new Date('2026-12-04T02:01:00.000Z')), 'retrying');
  assert.equal(processingJob(job.id)?.availableAt, '2026-12-04T02:06:00.000Z');
  claimProcessingJob(job.id, new Date('2026-12-04T02:06:00.000Z'));
  assert.equal(retryProcessingJob(job.id, 3, 'unknown', new Date('2026-12-04T02:06:00.000Z')), 'failed');
  assert.equal(processingJob(job.id)?.state, 'failed');
});
