import { createHash } from 'node:crypto';
import { db } from '../client.js';
import { normalizeUtcIso } from '../../utils/time.js';

export type AcademicEventCategory = 'fee' | 'result' | 'scholarship' | 'exam' | 'registration' | 'calendar' | 'announcement' | 'assignment' | 'quiz';
export interface AcademicEventInput {
  source: string; externalId: string; category: AcademicEventCategory; title: string;
  details?: string | null; sourceUrl?: string | null; publishedAt?: string | null;
  effectiveAt?: string | null; dueAt?: string | null; observedAt: string;
  verification: 'verified' | 'reported' | 'uncertain'; state?: 'active' | 'cancelled';
}
export interface AcademicEvent extends Required<Omit<AcademicEventInput, 'details' | 'sourceUrl' | 'publishedAt' | 'effectiveAt' | 'dueAt' | 'state'>> {
  id: number; details: string | null; sourceUrl: string | null; publishedAt: string | null;
  effectiveAt: string | null; dueAt: string | null; state: 'active' | 'cancelled'; revisionHash: string;
}
const critical = new Set<AcademicEventCategory>(['fee', 'registration', 'exam', 'assignment', 'quiz']);
const timestamp = (value: string | null | undefined) => value == null ? null : normalizeUtcIso(value);
const now = () => new Date().toISOString();
const taskType = (category: AcademicEventCategory) => category === 'assignment' ? 'assignment' : category === 'quiz' ? 'quiz' : category === 'exam' ? 'exam' : 'other';

function syncActionableTask(input: AcademicEventInput): void {
  const source = `academic-event:${input.source}`;
  const existing = db.prepare<[string, string], { taskId: number }>('SELECT task_id AS taskId FROM source_tasks WHERE source = ? AND external_id = ?').get(source, input.externalId);
  if (input.state === 'cancelled' && existing) {
    db.prepare(`UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'open'`).run(now(), existing.taskId);
    return;
  }
  if (!eventIsCritical(input.category) || input.verification !== 'verified' || !input.dueAt || input.state === 'cancelled') return;
  const dueAt = normalizeUtcIso(input.dueAt);
  if (!existing) {
    const result = db.prepare(`INSERT INTO tasks (source_msg_id, last_msg_id, subject, type, title, details, due_at, due_precision)
      VALUES (NULL, NULL, NULL, ?, ?, ?, ?, 'time')`).run(taskType(input.category), input.title.slice(0, 500), input.details?.slice(0, 8000) ?? null, dueAt);
    db.prepare('INSERT INTO source_tasks (source, external_id, task_id) VALUES (?, ?, ?)').run(source, input.externalId, Number(result.lastInsertRowid));
    return;
  }
  db.prepare(`UPDATE tasks SET type=?, title=?, details=?, reminded_evening=CASE WHEN due_at IS NOT ? THEN 0 ELSE reminded_evening END,
    reminded_morning=CASE WHEN due_at IS NOT ? THEN 0 ELSE reminded_morning END, due_at=?, updated_at=? WHERE id=? AND status='open'`)
    .run(taskType(input.category), input.title.slice(0, 500), input.details?.slice(0, 8000) ?? null, dueAt, dueAt, dueAt, now(), existing.taskId);
}

function revision(input: AcademicEventInput): string {
  return createHash('sha256').update(JSON.stringify({ category: input.category, title: input.title, details: input.details ?? null,
    sourceUrl: input.sourceUrl ?? null, effectiveAt: input.effectiveAt ?? null, dueAt: input.dueAt ?? null, state: input.state ?? 'active' })).digest('hex');
}

function applyAcademicEvent(input: AcademicEventInput): { id: number; changed: boolean } {
  if (!input.source.trim() || !input.externalId.trim() || !input.title.trim()) throw new RangeError('Academic event identity and title are required');
  const observedAt = normalizeUtcIso(input.observedAt); const hash = revision(input); const existing = db.prepare<[string, string], { id: number; revisionHash: string }>(
    'SELECT id, revision_hash AS revisionHash FROM academic_events WHERE source = ? AND external_id = ?',
  ).get(input.source, input.externalId);
  const values = [input.category, input.title.slice(0, 500), input.details?.slice(0, 8000) ?? null, input.sourceUrl ?? null,
    timestamp(input.publishedAt), timestamp(input.effectiveAt), timestamp(input.dueAt), observedAt, input.verification, hash, input.state ?? 'active'];
  if (!existing) {
    const result = db.prepare(`INSERT INTO academic_events (source, external_id, category, title, details, source_url, published_at, effective_at, due_at, observed_at, verification, revision_hash, state, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(input.source, input.externalId, ...values, now(), now());
    const id = Number(result.lastInsertRowid);
    syncActionableTask(input);
    return { id, changed: true };
  }
  db.prepare(`UPDATE academic_events SET category=?, title=?, details=?, source_url=?, published_at=?, effective_at=?, due_at=?, observed_at=?, verification=?, revision_hash=?, state=?, updated_at=? WHERE id=?`)
    .run(...values, now(), existing.id);
  if (existing.revisionHash !== hash) syncActionableTask(input);
  return { id: existing.id, changed: existing.revisionHash !== hash };
}

/** Event revision, linked task update, and cancellation are one durable operation. */
export function upsertAcademicEvent(input: AcademicEventInput): { id: number; changed: boolean } {
  return db.transaction(() => applyAcademicEvent(input))();
}

export function setAcademicEventPreference(category: AcademicEventCategory, enabled: boolean): void {
  db.prepare(`INSERT INTO academic_event_preferences (category, enabled, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(category) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at`).run(category, enabled ? 1 : 0, now());
}

export function notificationCandidates(limit = 10): AcademicEvent[] {
  return db.prepare<[number], AcademicEvent>(`SELECT id, source, external_id AS externalId, category, title, details, source_url AS sourceUrl,
    published_at AS publishedAt, effective_at AS effectiveAt, due_at AS dueAt, observed_at AS observedAt, verification, state, revision_hash AS revisionHash
    FROM academic_events e WHERE state = 'active' AND verification = 'verified'
    AND NOT EXISTS (SELECT 1 FROM academic_event_notifications n WHERE n.event_id=e.id AND n.revision_hash=e.revision_hash)
    AND (e.category IN ('fee','registration','exam','assignment','quiz') OR COALESCE((SELECT enabled FROM academic_event_preferences p WHERE p.category=e.category), 0) = 1)
    ORDER BY e.due_at IS NULL, e.due_at, e.id LIMIT ?`).all(limit);
}
export function markAcademicEventNotified(event: AcademicEvent): boolean {
  return db.prepare('INSERT OR IGNORE INTO academic_event_notifications (event_id, revision_hash, sent_at) VALUES (?, ?, ?)').run(event.id, event.revisionHash, now()).changes === 1;
}
export function eventIsCritical(category: AcademicEventCategory): boolean { return critical.has(category); }
