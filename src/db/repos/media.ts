import { db } from '../client.js';
import { config } from '../../config/env.js';
import {
  claimProcessingJob,
  completeProcessingJob,
  ensureProcessingJob,
  recoverExpiredProcessingLeases,
  retryProcessingJob,
  type ProcessingErrorCategory,
} from './processing-jobs.js';

export interface MediaJob {
  messageId: number;
  processingJobId: number;
  correlationId: string;
  payload: Buffer;
  mimeType: string;
  caption: string | null;
  attempts: number;
}

function checkedId(id: number): number {
  if (!Number.isSafeInteger(id) || id <= 0) throw new RangeError('Invalid media message ID');
  return id;
}

export function enqueueMediaJob(
  messageId: number,
  payload: Buffer,
  mimeType: string,
  caption: string | null,
  idempotencyKey = `group-media:${messageId}`,
): void {
  db.transaction(() => {
    const processing = ensureProcessingJob(idempotencyKey, 'group_media');
    db.prepare('INSERT INTO media_jobs (message_id, processing_job_id, payload, mime_type, caption) VALUES (?, ?, ?, ?, ?) ON CONFLICT(message_id) DO NOTHING')
      .run(checkedId(messageId), processing.id, payload, mimeType, caption);
  })();
}

export function pendingMediaJobs(limit: number, now = new Date()): MediaJob[] {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError('Invalid media batch size');
  const at = now.toISOString();
  return db.prepare<[string, number], MediaJob>(
    `SELECT media_jobs.message_id AS messageId, media_jobs.processing_job_id AS processingJobId,
       p.correlation_id AS correlationId, payload, mime_type AS mimeType, caption, media_jobs.attempts
     FROM media_jobs JOIN messages m ON m.id = media_jobs.message_id
     JOIN processing_jobs p ON p.id = media_jobs.processing_job_id
     WHERE ${config.BOT_MODE === 'separate' ? `m.chat_id IN (SELECT id FROM groups WHERE active = 1)
       AND NOT EXISTS (SELECT 1 FROM group_policies p WHERE p.group_id = m.chat_id
         AND (p.ingest_enabled = 0 OR p.media_enabled = 0 OR p.paused_until > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))` : '1 = 1'}
       AND p.state IN ('queued', 'retrying') AND p.available_at <= ?
     ORDER BY media_jobs.message_id LIMIT ?`,
  ).all(at, limit);
}

export function claimPendingMediaJobs(limit: number, now = new Date()): MediaJob[] {
  recoverExpiredProcessingLeases(now);
  const candidates = pendingMediaJobs(limit * 2, now);
  const claimed: MediaJob[] = [];
  for (const candidate of candidates) {
    if (claimed.length >= limit) break;
    if (claimProcessingJob(candidate.processingJobId, now)) claimed.push(candidate);
  }
  return claimed;
}

export function completeMediaJob(messageId: number, text: string): void {
  const content = text.trim();
  if (!content) throw new Error('Media text is empty');
  db.transaction(() => {
    const updated = db.prepare('UPDATE messages SET text = ? WHERE id = ? AND processed = 0')
      .run(content, checkedId(messageId)).changes;
    if (updated !== 1) throw new Error('Pending media message is unavailable');
    const processing = db.prepare<[number], { processing_job_id: number }>('SELECT processing_job_id FROM media_jobs WHERE message_id = ?').get(messageId);
    if (!processing) throw new Error('Pending media job is unavailable');
    completeProcessingJob(processing.processing_job_id);
    db.prepare('DELETE FROM media_jobs WHERE message_id = ?').run(messageId);
  })();
}

export function skipMediaJob(messageId: number): void {
  db.transaction(() => {
    const updated = db.prepare("UPDATE messages SET text = '', processed = 1 WHERE id = ? AND processed = 0")
      .run(checkedId(messageId)).changes;
    if (updated !== 1) throw new Error('Pending media message is unavailable');
    const processing = db.prepare<[number], { processing_job_id: number }>('SELECT processing_job_id FROM media_jobs WHERE message_id = ?').get(messageId);
    if (!processing) throw new Error('Pending media job is unavailable');
    completeProcessingJob(processing.processing_job_id);
    db.prepare('DELETE FROM media_jobs WHERE message_id = ?').run(messageId);
  })();
}

export function failMediaJob(messageId: number, category: ProcessingErrorCategory = 'unknown', now = new Date()): boolean {
  return db.transaction(() => {
    const result = db.prepare('UPDATE media_jobs SET attempts = attempts + 1 WHERE message_id = ?')
      .run(checkedId(messageId));
    if (result.changes !== 1) return false;
    const job = db.prepare<[number], { attempts: number }>(
      'SELECT attempts FROM media_jobs WHERE message_id = ?',
    ).get(messageId);
    const processing = db.prepare<[number], { processing_job_id: number }>('SELECT processing_job_id FROM media_jobs WHERE message_id = ?').get(messageId);
    if (!job || !processing) return false;
    const outcome = retryProcessingJob(processing.processing_job_id, job.attempts, category, now);
    if (outcome === 'retrying') return false;
    const failureBatchId = Number(db.prepare('INSERT INTO extraction_failures DEFAULT VALUES').run().lastInsertRowid);
    const updated = db.prepare("UPDATE messages SET text = '', processed = -1, failure_batch_id = ? WHERE id = ? AND processed = 0")
      .run(failureBatchId, messageId).changes;
    if (updated !== 1) throw new Error('Pending media message is unavailable');
    db.prepare('DELETE FROM media_jobs WHERE message_id = ?').run(messageId);
    return true;
  })();
}

export function pruneInactiveMediaJobs(limit = 100): number {
  const ids = db.prepare<[number], { message_id: number; processing_job_id: number }>(`SELECT j.message_id, j.processing_job_id FROM media_jobs j
    JOIN messages m ON m.id = j.message_id LEFT JOIN groups g ON g.id = m.chat_id
    WHERE g.id IS NULL OR g.active = 0 ORDER BY j.message_id LIMIT ?`).all(limit);
  for (const { message_id, processing_job_id } of ids) {
    if (claimProcessingJob(processing_job_id)) skipMediaJob(message_id);
  }
  return ids.length;
}
