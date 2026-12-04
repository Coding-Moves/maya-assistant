import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test';
process.env.DATABASE_PATH = ':memory:';

const { db } = await import('../src/db/client.ts');
const { migrate } = await import('../src/db/migrate.ts');
after(() => db.close());

test('upgrades the legacy reaction constraint without losing acknowledgement claims', () => {
  db.exec(`
    CREATE TABLE owner_message_reactions (
      message_id TEXT PRIMARY KEY,
      emoji TEXT NOT NULL CHECK (emoji IN ('👍', '❤️')),
      state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'unknown')),
      reacted_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO owner_message_reactions (message_id, emoji, state, reacted_at, updated_at)
      VALUES ('old-heart', '❤️', 'sent', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    PRAGMA user_version = 7;
  `);

  migrate();

  assert.equal(db.prepare("SELECT emoji FROM owner_message_reactions WHERE message_id = 'old-heart'").get().emoji, '❤️');
  assert.doesNotThrow(() => {
    db.prepare("INSERT INTO owner_message_reactions (message_id, emoji, state, reacted_at, updated_at) VALUES ('new-affection', '🫶', 'sent', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')").run();
  });
  assert.equal(db.pragma('user_version', { simple: true }), 10);
});
