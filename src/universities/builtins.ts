import { config } from '../config/env.js';
import { db } from '../db/client.js';
import { universityCheckingPaused } from '../db/repos/source-controls.js';
import { UniversityPluginRegistry, type AcademicCapability, type CapabilityStatus } from './plugin.js';

export const universityPlugins = new UniversityPluginRegistry();

function readonlyPlugin(id: string, displayName: string, institution: string, capabilities: AcademicCapability[]) {
  return { id, version: '1.0.0', displayName, institutions: [institution], capabilities,
    configure: () => undefined, start: async () => undefined, stop: async () => undefined };
}

universityPlugins.register(readonlyPlugin('vu', 'Virtual University of Pakistan', 'VU', ['assignments', 'quizzes']));
universityPlugins.register(readonlyPlugin('nfc-iet', 'NFC Institute of Engineering and Technology', 'NFC-IET', ['assignments']));

/** Maps existing source health into the neutral contract without exposing credentials. */
export function installedCapability(pluginId: 'vu' | 'nfc-iet', capability: AcademicCapability): CapabilityStatus {
  const source = pluginId === 'vu' ? 'vu-classic-todo' : 'nfc-cms';
  const enabled = pluginId === 'vu' ? config.VU_LMS_SYNC : config.NFC_CMS_SYNC;
  if (!universityPlugins.plugin(pluginId)?.capabilities.includes(capability)) return universityPlugins.capability(pluginId, capability);
  if (!enabled) return { capability, state: 'disabled', lastSuccessAt: null, lastFailureAt: null, limitation: 'Module is disabled' };
  if (universityCheckingPaused(source)) return { capability, state: 'paused', lastSuccessAt: null, lastFailureAt: null, limitation: 'Owner paused checking' };
  const state = db.prepare<[string], { success: string | null; failure: string | null }>(
    'SELECT last_success_at AS success, last_failure_at AS failure FROM source_sync_state WHERE source = ?',
  ).get(source);
  if (state?.failure && !state.success) return { capability, state: 'failed', lastSuccessAt: null, lastFailureAt: state.failure, limitation: 'Latest source check failed' };
  if (!state?.success) return { capability, state: 'needs-configuration', lastSuccessAt: null, lastFailureAt: null, limitation: 'No successful source check yet' };
  return { capability, state: 'available', lastSuccessAt: state.success, lastFailureAt: state.failure, limitation: null };
}
