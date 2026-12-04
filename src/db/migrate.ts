import { readFileSync } from 'node:fs';
import { db } from './client.js';

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export function migrate(): void {
  db.transaction(() => {
    const version = Number(db.pragma('user_version', { simple: true }));
    if (version > 10) throw new Error(`Database schema version ${version} is newer than this Maya build`);
    const hadMessageFts = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts'").get());
    const hadOwnerDialogueFts = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'owner_dialogue_fts'").get());
    db.exec(schema);
    const mediaJobColumns = db.prepare('PRAGMA table_info(media_jobs)').all() as { name: string }[];
    if (mediaJobColumns.length > 0 && !mediaJobColumns.some(({ name }) => name === 'processing_job_id')) {
      db.exec('ALTER TABLE media_jobs ADD COLUMN processing_job_id INTEGER REFERENCES processing_jobs(id) ON DELETE CASCADE');
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_media_jobs_processing_job ON media_jobs(processing_job_id)');
    }
    if (!hadMessageFts) db.exec("INSERT INTO messages_fts(messages_fts) VALUES ('rebuild')");
    if (!hadOwnerDialogueFts) db.exec("INSERT INTO owner_dialogue_fts(owner_dialogue_fts) VALUES ('rebuild')");
    const columns = db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[];
    if (!columns.some(({ name }) => name === 'calendar_event_id')) {
      db.exec('ALTER TABLE tasks ADD COLUMN calendar_event_id TEXT');
      db.exec("INSERT OR IGNORE INTO calendar_jobs (task_id) SELECT id FROM tasks WHERE due_at IS NOT NULL AND status = 'open'");
    }
    if (!columns.some(({ name }) => name === 'due_precision')) {
      db.exec("ALTER TABLE tasks ADD COLUMN due_precision TEXT NOT NULL DEFAULT 'time'");
    }
    const dialogueColumns = db.prepare('PRAGMA table_info(owner_dialogue)').all() as { name: string }[];
    if (dialogueColumns.length > 0 && !dialogueColumns.some(({ name }) => name === 'answer_ref')) {
      db.exec('ALTER TABLE owner_dialogue ADD COLUMN answer_ref TEXT');
    }
    const eventColumns = db.prepare('PRAGMA table_info(academic_events)').all() as { name: string }[];
    if (eventColumns.length > 0 && !eventColumns.some(({ name }) => name === 'audience_json')) {
      db.exec("ALTER TABLE academic_events ADD COLUMN audience_json TEXT NOT NULL DEFAULT '{}'");
    }
    const reactionColumns = db.prepare('PRAGMA table_info(owner_message_reactions)').all() as { name: string }[];
    if (reactionColumns.length > 0 && !reactionColumns.some(({ name }) => name === 'state')) {
      db.exec("ALTER TABLE owner_message_reactions ADD COLUMN state TEXT NOT NULL DEFAULT 'unknown'");
    }
    if (reactionColumns.length > 0 && !reactionColumns.some(({ name }) => name === 'updated_at')) {
      db.exec('ALTER TABLE owner_message_reactions ADD COLUMN updated_at TEXT');
      db.exec('UPDATE owner_message_reactions SET updated_at = reacted_at WHERE updated_at IS NULL');
    }
    const reactionTable = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'owner_message_reactions'")
      .get() as { sql: string } | undefined;
    if (reactionTable?.sql && !reactionTable.sql.includes("'🫶'")) {
      db.exec(`
        CREATE TABLE owner_message_reactions_replacement (
          message_id TEXT PRIMARY KEY,
          emoji TEXT NOT NULL CHECK (emoji IN ('👍', '❤️', '🫶', '💐', '🌷', '🤍', '✅', '🙌', '💪', '🎉', '🏆', '🌟', '✨', '🥳', '🎊', '😂', '🤣', '😄', '😹', '😮', '🤯', '🫢', '😢', '🫂', '💙', '🙏', '🤲', '🌙', '💝', '🌱', '🍀', '🪄')),
          state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'unknown')),
          reacted_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO owner_message_reactions_replacement (message_id, emoji, state, reacted_at, updated_at)
          SELECT message_id, emoji, state, reacted_at, updated_at FROM owner_message_reactions;
        DROP TABLE owner_message_reactions;
        ALTER TABLE owner_message_reactions_replacement RENAME TO owner_message_reactions;
      `);
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_owner_message_reactions_retention ON owner_message_reactions(updated_at)');
    if (version < 10) db.pragma('user_version = 10');
  })();
}
