import { config } from '../config/env.js';
import { db } from '../db/client.js';
import { universityCheckingPaused } from '../db/repos/source-controls.js';
import { recentTaskObservations } from '../db/repos/task-observations.js';
import { syncNfcAssignments } from '../features/nfc.js';
import { syncNfcPublicNews } from '../features/nfc-public-news.js';
import { syncVuClassicTodo } from '../features/vu.js';
import { syncVuAcademicCalendar } from '../features/vu-calendar.js';
import { formatTaskDue } from '../utils/time.js';
import { UniversityPluginRegistry, type AcademicCapability, type CapabilityStatus, type UniversityPlugin, type UniversitySyncResult, type UniversityTaskChange } from './plugin.js';

export const universityPlugins = new UniversityPluginRegistry();

function taskChanges(source: string, startedAt: string): UniversityTaskChange[] {
  return recentTaskObservations(source, startedAt).map(({ source: changeSource, title, subject, status,
    previousStatus, dueAt, previousDueAt, duePrecision }) => ({
    source: changeSource, title, subject, status, previousStatus, dueAt, previousDueAt, duePrecision,
  }));
}

function describeStatus(status: string): string {
  return ({ available: 'open', submitted: 'submitted', reviewing: 'under review', graded: 'graded', expired: 'expired', missing: 'no longer listed' } as Record<string, string>)[status] ?? status;
}

function describeChange(change: UniversityTaskChange): string {
  const name = `*${change.subject ? `${change.subject} — ` : ''}${change.title}*`;
  if (change.status === 'missing') return `${name} is no longer listed by the portal. I left it unchanged until you confirm it.`;
  if (change.previousDueAt !== change.dueAt && change.dueAt) {
    const deadline = formatTaskDue(change);
    const before = change.previousDueAt
      ? ` (was ${formatTaskDue({ dueAt: change.previousDueAt, duePrecision: change.duePrecision })})`
      : '';
    return `${name}: deadline ${change.previousDueAt ? 'changed to' : 'added for'} ${deadline}${before}.`;
  }
  if (change.previousStatus !== change.status) return `${name}: portal status is now ${describeStatus(change.status)}.`;
  return `${name}: new item saved${change.dueAt ? ` — due ${formatTaskDue(change)}.` : '.'}`;
}

function readableNotice(label: string, result: UniversitySyncResult): string | null {
  const changes = result.changes ?? [];
  const failed = result.failedSources ?? [];
  const lines: string[] = [];
  if (changes.length) {
    lines.push(`${label} update:`);
    for (const change of changes.slice(0, 3)) lines.push(`• ${describeChange(change)}`);
    if (changes.length > 3) lines.push(`• Plus ${changes.length - 3} more change${changes.length === 4 ? '' : 's'} saved.`);
  }
  if (failed.length) lines.push(`${changes.length ? '' : `${label}: `}${failed.join(' and ')} could not be checked. I’ll try again at the next scheduled check.`);
  return lines.length ? lines.join('\n') : null;
}

const vuPlugin: UniversityPlugin = {
  id: 'vu', version: '1.0.0', displayName: 'Virtual University of Pakistan', institutions: ['VU'],
  capabilities: ['assignments', 'quizzes', 'academic-calendar', 'results', 'scholarships'], configure: () => undefined, start: async () => undefined, stop: async () => undefined,
  compatibility: { core: '^0.1.0' },
  configuration: [
    { key: 'VU_LMS_SYNC', required: false, secret: false, description: 'Enable scheduled read-only checks' },
    { key: 'VU_PUBLIC_CALENDAR_SYNC', required: false, secret: false, description: 'Enable public Academic Calendar checks (no account needed)' },
    { key: 'VU_STUDENT_ID_SECRET_OCID', required: true, secret: true, description: 'Reference to the student ID secret' },
    { key: 'VU_PASSWORD_SECRET_OCID', required: true, secret: true, description: 'Reference to the password secret' },
  ],
  isEnabled: () => config.VU_LMS_SYNC || config.VU_PUBLIC_CALENDAR_SYNC,
  schedule: { cron: config.VU_SYNC_CRON, jobName: 'maya-vu-academic-sync' },
  sync: async () => {
    const totals: UniversitySyncResult = { created: 0, updated: 0, unchanged: 0, changes: [], failedSources: [] };
    if (config.VU_LMS_SYNC) {
      const startedAt = new Date().toISOString();
      try {
        const result = await syncVuClassicTodo();
        totals.created += result.created; totals.updated += result.updated; totals.unchanged += result.unchanged;
        totals.changes!.push(...taskChanges('vu-classic-todo', startedAt));
      } catch {
        totals.failedSources!.push('VU Classic To Do');
      }
    }
    if (config.VU_PUBLIC_CALENDAR_SYNC) {
      try {
        const result = await syncVuAcademicCalendar();
        totals.created += result.created; totals.updated += result.updated; totals.unchanged += result.unchanged;
      } catch {
        totals.failedSources!.push('the VU public Academic Calendar');
      }
    }
    return totals;
  },
  syncNotice: (result) => readableNotice('VU', result),
  syncFailureNotice: 'I couldn’t check VU today. Your saved deadlines are still here, and I’ll try again at the next scheduled check.',
};

const nfcPlugin: UniversityPlugin = {
  id: 'nfc-iet', version: '1.0.0', displayName: 'NFC Institute of Engineering and Technology', institutions: ['NFC-IET'],
  capabilities: ['assignments', 'exams', 'scholarships'], configure: () => undefined, start: async () => undefined, stop: async () => undefined,
  compatibility: { core: '^0.1.0' },
  configuration: [
    { key: 'NFC_CMS_SYNC', required: false, secret: false, description: 'Enable scheduled read-only checks' },
    { key: 'NFC_PUBLIC_NEWS_SYNC', required: false, secret: false, description: 'Enable public News checks (no account needed)' },
    { key: 'NFC_STUDENT_ID_SECRET_OCID', required: true, secret: true, description: 'Reference to the student ID secret' },
    { key: 'NFC_PASSWORD_SECRET_OCID', required: true, secret: true, description: 'Reference to the password secret' },
  ],
  isEnabled: () => config.NFC_CMS_SYNC || config.NFC_PUBLIC_NEWS_SYNC,
  schedule: { cron: config.NFC_SYNC_CRON, jobName: 'maya-nfc-academic-sync' },
  sync: async () => {
    const totals: UniversitySyncResult = { created: 0, updated: 0, unchanged: 0, statusChanged: 0, deadlineChanged: 0, missing: 0, changes: [], failedSources: [] };
    if (config.NFC_CMS_SYNC) {
      const startedAt = new Date().toISOString();
      try {
        const result = await syncNfcAssignments();
        totals.created += result.created; totals.updated += result.updated; totals.unchanged += result.unchanged;
        totals.statusChanged! += result.statusChanged; totals.deadlineChanged! += result.deadlineChanged; totals.missing! += result.missing;
        totals.changes!.push(...taskChanges('nfc-cms', startedAt));
      } catch {
        totals.failedSources!.push('NFC CMS');
      }
    }
    if (config.NFC_PUBLIC_NEWS_SYNC) {
      try {
        const result = await syncNfcPublicNews();
        totals.created += result.created; totals.updated += result.updated; totals.unchanged += result.unchanged;
      } catch {
        totals.failedSources!.push('NFC-IET public News');
      }
    }
    return totals;
  },
  syncNotice: (result) => {
    if (result.skipped) return null;
    return readableNotice('NFC CMS', result);
  },
  syncFailureNotice: 'I couldn’t check NFC CMS today. Your saved deadlines are still here, and I’ll try again at the next scheduled check.',
};

universityPlugins.register(vuPlugin);
universityPlugins.register(nfcPlugin);

export function enabledUniversityPlugins(): UniversityPlugin[] {
  return universityPlugins.plugins().filter((plugin) => plugin.isEnabled());
}

export async function syncInstalledUniversityPlugin(id: string): Promise<UniversitySyncResult> {
  return universityPlugins.sync(id);
}

export async function stopInstalledUniversityPlugin(id: string): Promise<void> {
  await universityPlugins.stop(id);
}

/** Maps existing source health into the neutral contract without exposing credentials. */
export function installedCapability(pluginId: 'vu' | 'nfc-iet', capability: AcademicCapability): CapabilityStatus {
  const publicVuCapability = capability === 'academic-calendar' || capability === 'results' || capability === 'scholarships';
  const publicNfcCapability = capability === 'exams' || capability === 'scholarships';
  const source = pluginId === 'vu' ? (publicVuCapability ? 'vu-academic-calendar' : 'vu-classic-todo')
    : publicNfcCapability ? 'nfc-public-news' : 'nfc-cms';
  const enabled = pluginId === 'vu' ? (publicVuCapability ? config.VU_PUBLIC_CALENDAR_SYNC : config.VU_LMS_SYNC)
    : publicNfcCapability ? config.NFC_PUBLIC_NEWS_SYNC : config.NFC_CMS_SYNC;
  if (!universityPlugins.plugin(pluginId)?.capabilities.includes(capability)) return universityPlugins.capability(pluginId, capability);
  if (!enabled) return { capability, state: 'disabled', lastSuccessAt: null, lastFailureAt: null, limitation: 'Module is disabled' };
  if (universityCheckingPaused(source)) return { capability, state: 'paused', lastSuccessAt: null, lastFailureAt: null, limitation: 'Owner paused checking' };
  const state = db.prepare<[string], { success: string | null; failure: string | null }>(
    'SELECT last_success_at AS success, last_failure_at AS failure FROM source_sync_state WHERE source = ?',
  ).get(source);
  if (state?.failure && (!state.success || state.failure > state.success)) {
    return { capability, state: 'failed', lastSuccessAt: state.success ?? null, lastFailureAt: state.failure, limitation: 'Latest source check failed' };
  }
  if (!state?.success) return { capability, state: 'stale', lastSuccessAt: null, lastFailureAt: null, limitation: 'No successful source check yet' };
  const limitation = pluginId === 'vu' && capability === 'results'
    ? 'Public result-announcement dates only; individual marks stay private'
    : pluginId === 'vu' && capability === 'scholarships'
      ? 'Public scholarship dates only; Maya cannot submit an application'
      : pluginId === 'nfc-iet' && capability === 'scholarships'
        ? 'Public scholarship notices only; Maya cannot submit an application'
      : null;
  return { capability, state: 'available', lastSuccessAt: state.success, lastFailureAt: state.failure, limitation };
}
