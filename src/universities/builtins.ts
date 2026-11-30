import { config } from '../config/env.js';
import { db } from '../db/client.js';
import { universityCheckingPaused } from '../db/repos/source-controls.js';
import { syncNfcAssignments } from '../features/nfc.js';
import { syncNfcPublicNews } from '../features/nfc-public-news.js';
import { syncVuClassicTodo } from '../features/vu.js';
import { syncVuAcademicCalendar } from '../features/vu-calendar.js';
import { UniversityPluginRegistry, type AcademicCapability, type CapabilityStatus, type UniversityPlugin, type UniversitySyncResult } from './plugin.js';

export const universityPlugins = new UniversityPluginRegistry();

function vuSourceLabel(): string {
  if (config.VU_LMS_SYNC && config.VU_PUBLIC_CALENDAR_SYNC) return 'VU Classic To Do and the public Academic Calendar';
  if (config.VU_PUBLIC_CALENDAR_SYNC) return "VU's public Academic Calendar";
  return 'VU Classic To Do';
}

function nfcSourceLabel(): string {
  if (config.NFC_CMS_SYNC && config.NFC_PUBLIC_NEWS_SYNC) return 'NFC CMS and NFC-IET public News';
  if (config.NFC_PUBLIC_NEWS_SYNC) return 'NFC-IET public News';
  return 'NFC CMS';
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
    const totals = { created: 0, updated: 0, unchanged: 0 };
    if (config.VU_LMS_SYNC) {
      const result = await syncVuClassicTodo();
      totals.created += result.created; totals.updated += result.updated; totals.unchanged += result.unchanged;
    }
    if (config.VU_PUBLIC_CALENDAR_SYNC) {
      const result = await syncVuAcademicCalendar();
      totals.created += result.created; totals.updated += result.updated; totals.unchanged += result.unchanged;
    }
    return totals;
  },
  syncNotice: (result) => {
    if (!result.created && !result.updated) return null;
    const parts = [result.created ? `${result.created} new` : '', result.updated ? `${result.updated} updated` : ''].filter(Boolean).join(' and ');
    return `I checked ${vuSourceLabel()} and found ${parts} academic item${result.created + result.updated === 1 ? '' : 's'}. I’ve saved the important dates for you.`;
  },
  syncFailureNotice: `I couldn’t update ${vuSourceLabel()} today. I’ll try again at the next scheduled check.`,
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
    const totals: UniversitySyncResult = { created: 0, updated: 0, unchanged: 0, statusChanged: 0, deadlineChanged: 0, missing: 0 };
    if (config.NFC_CMS_SYNC) {
      const result = await syncNfcAssignments();
      totals.created += result.created; totals.updated += result.updated; totals.unchanged += result.unchanged;
      totals.statusChanged! += result.statusChanged; totals.deadlineChanged! += result.deadlineChanged; totals.missing! += result.missing;
    }
    if (config.NFC_PUBLIC_NEWS_SYNC) {
      const result = await syncNfcPublicNews();
      totals.created += result.created; totals.updated += result.updated; totals.unchanged += result.unchanged;
    }
    return totals;
  },
  syncNotice: (result) => {
    if (result.skipped || (!result.created && !result.statusChanged && !result.deadlineChanged && !result.missing)) return null;
    if (!config.NFC_CMS_SYNC) {
      const parts = [result.created ? `${result.created} new` : '', result.updated ? `${result.updated} updated` : ''].filter(Boolean).join(' and ');
      return `I checked ${nfcSourceLabel()} and found ${parts} academic item${result.created + result.updated === 1 ? '' : 's'}. I’ve saved the important dates for you.`;
    }
    const changes = [
      result.created ? `${result.created} new academic item${result.created === 1 ? '' : 's'}` : '',
      result.statusChanged ? `${result.statusChanged} status change${result.statusChanged === 1 ? '' : 's'}` : '',
      result.deadlineChanged ? `${result.deadlineChanged} deadline change${result.deadlineChanged === 1 ? '' : 's'}` : '',
      result.missing ? `${result.missing} item${result.missing === 1 ? '' : 's'} no longer listed` : '',
    ].filter(Boolean).join(', ');
    return `I checked ${nfcSourceLabel()} and found ${changes}. I kept missing CMS items unresolved, so nothing was marked complete without portal evidence.`;
  },
  syncFailureNotice: `I couldn’t update ${nfcSourceLabel()} today. I have not attempted any upload; I’ll try again at the next scheduled check.`,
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
  if (state?.failure && !state.success) return { capability, state: 'failed', lastSuccessAt: null, lastFailureAt: state.failure, limitation: 'Latest source check failed' };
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
