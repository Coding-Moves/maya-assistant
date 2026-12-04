import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test';
process.env.DATABASE_PATH = ':memory:';
process.env.VU_LMS_SYNC = 'true';
process.env.VU_STUDENT_ID = 'test-student';
process.env.VU_PASSWORD = 'test-password';

const { db } = await import('../src/db/client.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { installedCapability } = await import('../src/universities/builtins.ts');

migrate();
after(() => db.close());

test('a newer portal failure is reported as failed even when old saved data exists', () => {
  db.prepare(`INSERT INTO source_sync_state (source, last_success_at, last_failure_at)
    VALUES ('vu-classic-todo', ?, ?)`)
    .run('2026-12-04T01:00:00.000Z', '2026-12-04T02:00:00.000Z');
  const status = installedCapability('vu', 'assignments');
  assert.equal(status.state, 'failed');
  assert.equal(status.lastSuccessAt, '2026-12-04T01:00:00.000Z');
  assert.equal(status.lastFailureAt, '2026-12-04T02:00:00.000Z');
});
