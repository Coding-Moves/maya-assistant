import { db } from '../db/client.js';
import { upsertAcademicEvent } from '../db/repos/academic-events.js';
import { universityCheckingPaused } from '../db/repos/source-controls.js';
import { fetchVuAcademicCalendar, type VuPublicCalendarItem } from '../sources/vu/academic-calendar.js';

export async function syncVuAcademicCalendar(
  fetchItems: typeof fetchVuAcademicCalendar = fetchVuAcademicCalendar,
  apply: typeof upsertAcademicEvent = upsertAcademicEvent,
): Promise<{ created: number; updated: number; unchanged: number }> {
  if (universityCheckingPaused('vu-academic-calendar')) return { created: 0, updated: 0, unchanged: 0 };
  try {
    const items = await fetchItems();
    const observedAt = new Date().toISOString();
    let created = 0; let updated = 0; let unchanged = 0;
    for (const item of items as VuPublicCalendarItem[]) {
      const exists = db.prepare<[string, string], { id: number }>('SELECT id FROM academic_events WHERE source=? AND external_id=?')
        .get('vu-academic-calendar', item.externalId);
      const { changed } = apply({ ...item, source: 'vu-academic-calendar', observedAt });
      if (!exists) created++; else if (changed) updated++; else unchanged++;
    }
    db.prepare(`INSERT INTO source_sync_state (source, last_success_at, last_failure_at)
      VALUES ('vu-academic-calendar', ?, NULL) ON CONFLICT(source) DO UPDATE SET
      last_success_at=excluded.last_success_at, last_failure_at=NULL`).run(observedAt);
    return { created, updated, unchanged };
  } catch (error) {
    db.prepare(`INSERT INTO source_sync_state (source, last_failure_at)
      VALUES ('vu-academic-calendar', ?) ON CONFLICT(source) DO UPDATE SET
      last_failure_at=excluded.last_failure_at`).run(new Date().toISOString());
    throw error;
  }
}
