import { randomUUID } from 'node:crypto';
import { db } from '../client.js';

export type ProcessingJobState =
  | 'received' | 'validated' | 'queued' | 'processing' | 'waiting_integration'
  | 'retrying' | 'completed' | 'failed' | 'cancelled';
export type ProcessingErrorCategory =
  | 'auth' | 'timeout' | 'rate_limit' | 'malformed' | 'permission' | 'unsupported'
  | 'oversized' | 'unknown';

export interface ProcessingJob {
  id: number;
  idempotencyKey: string;
  correlationId: string;
  kind: 'group_media';
  state: ProcessingJobState;
  attempts: number;
  availableAt: string;
  leaseUntil: string | null;
  errorCategory: ProcessingErrorCategory | null;
}

type JobRow = Omit<ProcessingJob, 'idempotencyKey' | 'correlationId' | 'availableAt' | 'leaseUntil' | 'errorCategory'> & {
  idempotency_key: string;
  correlation_id: string;
  available_at: string;
  lease_until: string | null;
  error_category: ProcessingErrorCategory | null;
};

function map(row: JobRow): ProcessingJob {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    correlationId: row.correlation_id,
    kind: row.kind,
    state: row.state,
    attempts: row.attempts,
    availableAt: row.available_at,
    leaseUntil: row.lease_until,
    errorCategory: row.error_category,
  };
}

function iso(now: Date): string {
  if (Number.isNaN(now.getTime())) throw new RangeError('Invalid processing-job time');
  return now.toISOString();
}

export function ensureProcessingJob(
  idempotencyKey: string,
  kind: 'group_media',
  now = new Date(),
): ProcessingJob {
  if (!idempotencyKey) throw new RangeError('Processing job idempotency key is required');
  const at = iso(now);
  db.prepare(`INSERT INTO processing_jobs
    (idempotency_key, correlation_id, kind, state, attempts, available_at, created_at, updated_at)
    VALUES (?, ?, ?, 'queued', 0, ?, ?, ?)
    ON CONFLICT(idempotency_key) DO NOTHING`)
    .run(idempotencyKey, randomUUID(), kind, at, at, at);
  const row = db.prepare<[string], JobRow>('SELECT * FROM processing_jobs WHERE idempotency_key = ?').get(idempotencyKey);
  if (!row) throw new Error('Processing job was not created');
  return map(row);
}

export function recoverExpiredProcessingLeases(now = new Date()): number {
  const at = iso(now);
  return db.prepare(`UPDATE processing_jobs
    SET state = 'retrying', lease_until = NULL, available_at = ?, updated_at = ?, error_category = 'unknown'
    WHERE state IN ('processing', 'waiting_integration') AND lease_until IS NOT NULL AND lease_until <= ?`)
    .run(at, at, at).changes;
}

export function claimProcessingJob(id: number, now = new Date(), leaseMs = 5 * 60_000): ProcessingJob | null {
  if (!Number.isSafeInteger(id) || id <= 0) throw new RangeError('Invalid processing job ID');
  if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0) throw new RangeError('Invalid processing job lease');
  const at = iso(now);
  const leaseUntil = iso(new Date(now.getTime() + leaseMs));
  const changed = db.prepare(`UPDATE processing_jobs SET state = 'processing', lease_until = ?, updated_at = ?
    WHERE id = ? AND state IN ('queued', 'retrying') AND available_at <= ?`).run(leaseUntil, at, id, at).changes;
  if (changed !== 1) return null;
  const row = db.prepare<[number], JobRow>('SELECT * FROM processing_jobs WHERE id = ?').get(id);
  return row ? map(row) : null;
}

export function completeProcessingJob(id: number, now = new Date()): void {
  const at = iso(now);
  const changed = db.prepare(`UPDATE processing_jobs
    SET state = 'completed', lease_until = NULL, completed_at = ?, updated_at = ?, error_category = NULL
    WHERE id = ? AND state IN ('processing', 'waiting_integration')`).run(at, at, id).changes;
  if (changed !== 1) throw new Error('Processing job cannot be completed from its current state');
}

export function retryProcessingJob(
  id: number,
  attempts: number,
  category: ProcessingErrorCategory,
  now = new Date(),
): 'retrying' | 'failed' {
  if (!Number.isSafeInteger(attempts) || attempts <= 0) throw new RangeError('Invalid processing-job attempt count');
  const at = iso(now);
  if (attempts >= 3) {
    const changed = db.prepare(`UPDATE processing_jobs
      SET state = 'failed', attempts = ?, lease_until = NULL, completed_at = ?, updated_at = ?, error_category = ?
      WHERE id = ? AND state IN ('processing', 'waiting_integration')`).run(attempts, at, at, category, id).changes;
    if (changed !== 1) throw new Error('Processing job cannot be failed from its current state');
    return 'failed';
  }
  const delayMs = [60_000, 5 * 60_000][attempts - 1] ?? 30 * 60_000;
  const availableAt = iso(new Date(now.getTime() + delayMs));
  const changed = db.prepare(`UPDATE processing_jobs
    SET state = 'retrying', attempts = ?, lease_until = NULL, available_at = ?, updated_at = ?, error_category = ?
    WHERE id = ? AND state IN ('processing', 'waiting_integration')`)
    .run(attempts, availableAt, at, category, id).changes;
  if (changed !== 1) throw new Error('Processing job cannot be retried from its current state');
  return 'retrying';
}

export function processingJob(id: number): ProcessingJob | null {
  const row = db.prepare<[number], JobRow>('SELECT * FROM processing_jobs WHERE id = ?').get(id);
  return row ? map(row) : null;
}
