import { db } from '../db/client.js';
import { upsertAcademicEvent } from '../db/repos/academic-events.js';
import { universityCheckingPaused } from '../db/repos/source-controls.js';
import { fetchNfcPublicNews, type NfcPublicNewsItem } from '../sources/nfc/public-news.js';

export async function syncNfcPublicNews(
  fetchItems: typeof fetchNfcPublicNews = fetchNfcPublicNews,
  apply: typeof upsertAcademicEvent = upsertAcademicEvent,
): Promise<{ created: number; updated: number; unchanged: number }> {
  if (universityCheckingPaused('nfc-public-news')) return { created: 0, updated: 0, unchanged: 0 };
  try {
    const observedAt = new Date().toISOString();
    let created = 0; let updated = 0; let unchanged = 0;
    for (const item of await fetchItems() as NfcPublicNewsItem[]) {
      const exists = db.prepare<[string, string], { id: number }>('SELECT id FROM academic_events WHERE source=? AND external_id=?')
        .get('nfc-public-news', item.externalId);
      const { changed } = apply({ ...item, source: 'nfc-public-news', observedAt });
      if (!exists) created++; else if (changed) updated++; else unchanged++;
    }
    db.prepare(`INSERT INTO source_sync_state (source, last_success_at, last_failure_at) VALUES ('nfc-public-news', ?, NULL)
      ON CONFLICT(source) DO UPDATE SET last_success_at=excluded.last_success_at, last_failure_at=NULL`).run(observedAt);
    return { created, updated, unchanged };
  } catch (error) {
    db.prepare(`INSERT INTO source_sync_state (source, last_failure_at) VALUES ('nfc-public-news', ?)
      ON CONFLICT(source) DO UPDATE SET last_failure_at=excluded.last_failure_at`).run(new Date().toISOString());
    throw error;
  }
}
