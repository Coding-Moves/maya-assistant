import { createHash } from 'node:crypto';
import { db } from '../client.js';
import { normalizeUtcIso } from '../../utils/time.js';

export type AcademicEventCategory = 'fee' | 'result' | 'scholarship' | 'exam' | 'registration' | 'calendar' | 'announcement' | 'assignment' | 'quiz';
export interface AcademicAudience { universities?: string[]; programs?: string[]; semesters?: string[]; courses?: string[]; campuses?: string[]; }
export interface AcademicEventInput {
  source: string; externalId: string; category: AcademicEventCategory; title: string;
  details?: string | null; sourceUrl?: string | null; publishedAt?: string | null;
  effectiveAt?: string | null; dueAt?: string | null; observedAt: string;
  verification: 'verified' | 'reported' | 'uncertain'; state?: 'active' | 'cancelled'; audience?: AcademicAudience;
}
export interface AcademicEvent extends Required<Omit<AcademicEventInput, 'details' | 'sourceUrl' | 'publishedAt' | 'effectiveAt' | 'dueAt' | 'state'>> {
  id: number; details: string | null; sourceUrl: string | null; publishedAt: string | null;
  effectiveAt: string | null; dueAt: string | null; state: 'active' | 'cancelled'; revisionHash: string;
  audience: AcademicAudience;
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
  if (!relevantAudience(input.audience ?? {})) return;
  if (!eventIsCritical(input.category) || input.verification !== 'verified' || !input.dueAt || input.state === 'cancelled') return;
  const dueAt = normalizeUtcIso(input.dueAt);
  if (!existing) {
    const result = db.prepare(`INSERT INTO tasks (source_msg_id, last_msg_id, subject, type, title, details, due_at, due_precision)
      VALUES (NULL, NULL, NULL, ?, ?, ?, ?, 'time')`).run(taskType(input.category), input.title.slice(0, 500), input.details?.slice(0, 8000) ?? null, dueAt);
    db.prepare('INSERT INTO source_tasks (source, external_id, task_id) VALUES (?, ?, ?)').run(source, input.externalId, Number(result.lastInsertRowid));
    return;
  }
  db.prepare(`UPDATE tasks SET type=?, title=?, details=?, reminded_evening=CASE WHEN due_at IS NOT ? THEN 0 ELSE reminded_evening END,
    reminded_morning=CASE WHEN due_at IS NOT ? THEN 0 ELSE reminded_morning END, due_at=?, status=CASE WHEN status='cancelled' THEN 'open' ELSE status END, updated_at=? WHERE id=? AND status IN ('open', 'cancelled')`)
    .run(taskType(input.category), input.title.slice(0, 500), input.details?.slice(0, 8000) ?? null, dueAt, dueAt, dueAt, now(), existing.taskId);
}

function revision(input: AcademicEventInput): string {
  return createHash('sha256').update(JSON.stringify({ category: input.category, title: input.title, details: input.details ?? null,
    sourceUrl: input.sourceUrl ?? null, effectiveAt: input.effectiveAt ?? null, dueAt: input.dueAt ?? null, state: input.state ?? 'active', audience: input.audience ?? {} })).digest('hex');
}
const normalizeAudience = (audience: AcademicAudience | undefined) => JSON.stringify(Object.fromEntries(
  (Object.entries(audience ?? {}) as [keyof AcademicAudience, string[] | undefined][])
    .map(([key, values]) => [key, [...new Set((values ?? []).map((value: string) => value.trim().toLowerCase()).filter(Boolean))].sort()]),
));
const parseAudience = (value: string): AcademicAudience => JSON.parse(value) as AcademicAudience;
const overlap = (left: string[] | undefined, right: string[]) => !left?.length || left.some((value) => right.includes(value.toLowerCase()));

function applyAcademicEvent(input: AcademicEventInput): { id: number; changed: boolean } {
  if (!input.source.trim() || !input.externalId.trim() || !input.title.trim()) throw new RangeError('Academic event identity and title are required');
  const observedAt = normalizeUtcIso(input.observedAt); const hash = revision(input); const existing = db.prepare<[string, string], { id: number; revisionHash: string }>(
    'SELECT id, revision_hash AS revisionHash FROM academic_events WHERE source = ? AND external_id = ?',
  ).get(input.source, input.externalId);
  const values = [input.category, input.title.slice(0, 500), input.details?.slice(0, 8000) ?? null, input.sourceUrl ?? null, normalizeAudience(input.audience),
    timestamp(input.publishedAt), timestamp(input.effectiveAt), timestamp(input.dueAt), observedAt, input.verification, hash, input.state ?? 'active'];
  if (!existing) {
    const result = db.prepare(`INSERT INTO academic_events (source, external_id, category, title, details, source_url, audience_json, published_at, effective_at, due_at, observed_at, verification, revision_hash, state, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(input.source, input.externalId, ...values, now(), now());
    const id = Number(result.lastInsertRowid);
    syncActionableTask(input);
    return { id, changed: true };
  }
  db.prepare(`UPDATE academic_events SET category=?, title=?, details=?, source_url=?, audience_json=?, published_at=?, effective_at=?, due_at=?, observed_at=?, verification=?, revision_hash=?, state=?, updated_at=? WHERE id=?`)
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
export function academicEventPreferenceEnabled(category: AcademicEventCategory): boolean {
  return Boolean(db.prepare<[AcademicEventCategory], { enabled: number }>(
    'SELECT enabled FROM academic_event_preferences WHERE category = ?',
  ).get(category)?.enabled);
}
export function setAcademicEventProfile(profile: AcademicAudience): void {
  const value = parseAudience(normalizeAudience(profile));
  db.prepare(`INSERT INTO academic_event_profile (id, universities_json, programs_json, semesters_json, courses_json, campuses_json, updated_at)
    VALUES (1, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET universities_json=excluded.universities_json, programs_json=excluded.programs_json, semesters_json=excluded.semesters_json, courses_json=excluded.courses_json, campuses_json=excluded.campuses_json, updated_at=excluded.updated_at`)
    .run(JSON.stringify(value.universities ?? []), JSON.stringify(value.programs ?? []), JSON.stringify(value.semesters ?? []), JSON.stringify(value.courses ?? []), JSON.stringify(value.campuses ?? []), now());
}
function relevantAudience(audience: AcademicAudience): boolean {
  const profile = db.prepare<[], { universities: string; programs: string; semesters: string; courses: string; campuses: string }>('SELECT universities_json AS universities, programs_json AS programs, semesters_json AS semesters, courses_json AS courses, campuses_json AS campuses FROM academic_event_profile WHERE id=1').get();
  if (!profile) return Object.values(audience).every((values) => !values?.length);
  return overlap(audience.universities, JSON.parse(profile.universities) as string[]) && overlap(audience.programs, JSON.parse(profile.programs) as string[]) && overlap(audience.semesters, JSON.parse(profile.semesters) as string[]) && overlap(audience.courses, JSON.parse(profile.courses) as string[]) && overlap(audience.campuses, JSON.parse(profile.campuses) as string[]);
}

export function notificationCandidates(limit = 10): AcademicEvent[] {
  const query = db.prepare<[string, string, number, number], AcademicEvent & { audienceJson: string }>(`SELECT id, source, external_id AS externalId, category, title, details, source_url AS sourceUrl, audience_json AS audienceJson,
    published_at AS publishedAt, effective_at AS effectiveAt, due_at AS dueAt, observed_at AS observedAt, verification, state, revision_hash AS revisionHash
    FROM academic_events e WHERE state = 'active' AND verification = 'verified' AND (e.due_at IS NULL OR e.due_at > ?)
    AND (e.effective_at IS NULL OR e.effective_at >= ?)
    AND NOT EXISTS (SELECT 1 FROM academic_event_notifications n WHERE n.event_id=e.id AND n.revision_hash=e.revision_hash)
    AND (e.category IN ('fee','registration','exam','assignment','quiz') OR COALESCE((SELECT enabled FROM academic_event_preferences p WHERE p.category=e.category), 0) = 1)
    ORDER BY e.due_at IS NULL, e.due_at, e.id LIMIT ? OFFSET ?`);
  const selected: AcademicEvent[] = [];
  const batchSize = 50;
  for (let offset = 0; selected.length < limit; offset += batchSize) {
    const currentTime = now();
    const batch = query.all(currentTime, currentTime, batchSize, offset);
    if (batch.length === 0) break;
    for (const { audienceJson, ...event } of batch) {
      if (relevantAudience(parseAudience(audienceJson))) selected.push({ ...event, audience: parseAudience(audienceJson) });
      if (selected.length === limit) break;
    }
    if (batch.length < batchSize) break;
  }
  return selected;
}
export function markAcademicEventNotified(event: AcademicEvent): boolean {
  return db.prepare('INSERT OR IGNORE INTO academic_event_notifications (event_id, revision_hash, sent_at) VALUES (?, ?, ?)').run(event.id, event.revisionHash, now()).changes === 1;
}
export function eventIsCritical(category: AcademicEventCategory): boolean { return critical.has(category); }
