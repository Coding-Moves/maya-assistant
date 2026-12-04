import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test';
process.env.DATABASE_PATH = ':memory:';

const { db } = await import('../src/db/client.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { claimIncomingReceipt, completeIncomingReceipt, retryIncomingReceipt } =
  await import('../src/db/repos/incoming-receipts.ts');

migrate();
after(() => db.close());

test('an undelivered owner reply is reclaimable but a delivered one is not repeated', () => {
  const at = new Date('2026-12-04T00:00:00.000Z');
  assert.equal(claimIncomingReceipt('whatsapp:owner:retry', at), 'claimed');
  retryIncomingReceipt('whatsapp:owner:retry', 'unknown', at);
  assert.equal(claimIncomingReceipt('whatsapp:owner:retry', new Date(at.getTime() + 1)), 'claimed');
  completeIncomingReceipt('whatsapp:owner:retry', new Date(at.getTime() + 2));
  assert.equal(claimIncomingReceipt('whatsapp:owner:retry', new Date(at.getTime() + 3)), 'completed');
});
