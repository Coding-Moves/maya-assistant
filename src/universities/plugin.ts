/** Stable, provider-neutral academic integration contract. */
export type AcademicCapability =
  | 'assignments' | 'quizzes' | 'exams' | 'academic-calendar' | 'results'
  | 'fees' | 'scholarships' | 'announcements' | 'timetable' | 'portal-actions';

export type CapabilityState =
  | 'unsupported' | 'disabled' | 'needs-configuration' | 'unauthenticated'
  | 'available' | 'stale' | 'paused' | 'failed';

export interface CapabilityStatus {
  capability: AcademicCapability;
  state: CapabilityState;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  limitation: string | null;
}

/** A provider-neutral result from one read-only academic source check. */
export interface UniversitySyncResult {
  created: number;
  updated: number;
  unchanged: number;
  skipped?: boolean;
  statusChanged?: number;
  deadlineChanged?: number;
  missing?: number;
  changes?: UniversityTaskChange[];
  failedSources?: string[];
}

/** A user-safe, evidence-backed task change from a successful portal check. */
export interface UniversityTaskChange {
  source: string;
  title: string;
  subject: string | null;
  status: string;
  previousStatus: string | null;
  dueAt: string | null;
  previousDueAt: string | null;
  duePrecision: 'date' | 'time';
}

export interface UniversityPluginSchedule {
  cron: string;
  jobName: string;
}

/** Metadata only. Secret values stay in the configured secret store. */
export interface PluginConfigurationField {
  key: string;
  required: boolean;
  secret: boolean;
  description: string;
}

export interface PluginCompatibility {
  core: string;
}

/** The normalized evidence a portal adapter may emit into the core task pipeline. */
export interface AcademicPluginOutput {
  externalId: string;
  capability: AcademicCapability;
  title: string;
  source: string;
  observedAt: string;
  effectiveAt: string | null;
  dueAt: string | null;
  confidence: 'verified' | 'reported' | 'uncertain';
  cursor: string | null;
  rateLimit: { retryAfterMs: number | null; remaining: number | null } | null;
}

export interface UniversityPlugin {
  id: string;
  version: string;
  displayName: string;
  institutions: readonly string[];
  capabilities: readonly AcademicCapability[];
  compatibility: PluginCompatibility;
  configuration: readonly PluginConfigurationField[];
  configure(): Promise<void> | void;
  start(): Promise<void>;
  stop(): Promise<void>;
  isEnabled(): boolean;
  schedule: UniversityPluginSchedule;
  sync(): Promise<UniversitySyncResult>;
  syncNotice(result: UniversitySyncResult): string | null;
  syncFailureNotice: string;
}

function checkedId(id: string): string {
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/u.test(id)) throw new Error('Plugin ID must be lowercase kebab-case');
  return id;
}

/** Registry deliberately has no credential values: each plugin resolves its own secret references. */
export class UniversityPluginRegistry {
  readonly #plugins = new Map<string, UniversityPlugin>();
  readonly #states = new Map<string, Map<AcademicCapability, CapabilityStatus>>();
  readonly #started = new Set<string>();

  register(plugin: UniversityPlugin): void {
    const id = checkedId(plugin.id);
    if (!/^\d+\.\d+\.\d+$/u.test(plugin.version)) throw new Error('Plugin version must be semantic versioning');
    if (!plugin.displayName.trim() || plugin.institutions.length === 0 || plugin.capabilities.length === 0 || !plugin.compatibility.core.trim())
      throw new Error('Plugin identity and capabilities are required');
    if (this.#plugins.has(id)) throw new Error(`Plugin ${id} is already registered`);
    this.#plugins.set(id, plugin);
    this.#states.set(id, new Map(plugin.capabilities.map((capability) => [capability, {
      capability, state: 'disabled', lastSuccessAt: null, lastFailureAt: null, limitation: null,
    }])));
  }

  plugin(id: string): UniversityPlugin | undefined { return this.#plugins.get(id); }
  plugins(): UniversityPlugin[] { return [...this.#plugins.values()]; }
  capability(id: string, capability: AcademicCapability): CapabilityStatus {
    const status = this.#states.get(id)?.get(capability);
    if (!status) return { capability, state: 'unsupported', lastSuccessAt: null, lastFailureAt: null, limitation: null };
    return { ...status };
  }
  setCapability(id: string, status: CapabilityStatus): void {
    const capabilities = this.#states.get(id);
    if (!capabilities?.has(status.capability)) throw new Error(`Plugin ${id} does not support ${status.capability}`);
    capabilities.set(status.capability, { ...status });
  }
  async start(id: string): Promise<void> {
    const plugin = this.plugin(id);
    if (!plugin) throw new Error(`Unknown plugin ${id}`);
    if (this.#started.has(id)) return;
    await plugin.configure();
    await plugin.start();
    this.#started.add(id);
  }
  async stop(id: string): Promise<void> {
    const plugin = this.plugin(id);
    if (!plugin) throw new Error(`Unknown plugin ${id}`);
    if (!this.#started.delete(id)) return;
    await plugin.stop();
  }
  async sync(id: string): Promise<UniversitySyncResult> {
    const plugin = this.plugin(id);
    if (!plugin) throw new Error(`Unknown plugin ${id}`);
    await this.start(id);
    return plugin.sync();
  }
}
