import assert from 'node:assert/strict';
import test from 'node:test';

process.env.GEMINI_API_KEY = 'test-key';
process.env.DATABASE_PATH = ':memory:';

const { UniversityPluginRegistry } = await import('../src/universities/plugin.ts');
const { universityPlugins } = await import('../src/universities/builtins.ts');
const { startJobs } = await import('../src/scheduler/jobs.ts');

test('registry isolates plugin capability state and lifecycle', async () => {
  const calls = [];
  const registry = new UniversityPluginRegistry();
  registry.register({ id: 'test-university', version: '1.0.0', displayName: 'Test University',
    institutions: ['TEST'], capabilities: ['assignments'], configure: () => calls.push('configure'),
    compatibility: { core: '^0.1.0' }, configuration: [{ key: 'TEST_TOKEN_SECRET_REF', required: true, secret: true, description: 'Secret reference only' }],
    start: async () => { calls.push('start'); }, stop: async () => { calls.push('stop'); },
    isEnabled: () => true, schedule: { cron: '0 1 * * *', jobName: 'maya-test-university' },
    sync: async () => ({ created: 1, updated: 0, unchanged: 0 }), syncNotice: () => null, syncFailureNotice: 'Unavailable' });
  assert.equal(registry.capability('test-university', 'results').state, 'unsupported');
  registry.setCapability('test-university', { capability: 'assignments', state: 'paused',
    lastSuccessAt: null, lastFailureAt: null, limitation: 'Owner paused checking' });
  assert.equal(registry.capability('test-university', 'assignments').state, 'paused');
  await registry.start('test-university');
  assert.deepEqual(await registry.sync('test-university'), { created: 1, updated: 0, unchanged: 0 });
  registry.setCapability('test-university', { capability: 'assignments', state: 'available',
    lastSuccessAt: '2026-11-30T00:00:00.000Z', lastFailureAt: null, limitation: null });
  assert.equal(registry.capability('test-university', 'assignments').state, 'available');
  registry.setCapability('test-university', { capability: 'assignments', state: 'needs-configuration',
    lastSuccessAt: null, lastFailureAt: null, limitation: 'Student identity reference is missing' });
  assert.equal(registry.capability('test-university', 'assignments').state, 'needs-configuration');
  registry.setCapability('test-university', { capability: 'assignments', state: 'stale',
    lastSuccessAt: '2026-11-20T00:00:00.000Z', lastFailureAt: null, limitation: 'Last check is old' });
  assert.equal(registry.capability('test-university', 'assignments').state, 'stale');
  registry.setCapability('test-university', { capability: 'assignments', state: 'failed',
    lastSuccessAt: null, lastFailureAt: '2026-11-30T00:00:00.000Z', limitation: 'Portal error' });
  assert.equal(registry.capability('test-university', 'assignments').state, 'failed');
  await registry.stop('test-university');
  assert.deepEqual(calls, ['configure', 'start', 'stop']);
});

test('registry rejects duplicate IDs and unsupported state updates', () => {
  const registry = new UniversityPluginRegistry();
  const plugin = { id: 'test-university', version: '1.0.0', displayName: 'Test University',
    institutions: ['TEST'], capabilities: ['quizzes'], configure: () => undefined,
    compatibility: { core: '^0.1.0' }, configuration: [],
    start: async () => undefined, stop: async () => undefined, isEnabled: () => true,
    schedule: { cron: '0 1 * * *', jobName: 'maya-test-university' },
    sync: async () => ({ created: 0, updated: 0, unchanged: 0 }), syncNotice: () => null, syncFailureNotice: 'Unavailable' };
  registry.register(plugin);
  assert.throws(() => registry.register(plugin), /already registered/);
  assert.throws(() => registry.setCapability('test-university', { capability: 'fees', state: 'available', lastSuccessAt: null, lastFailureAt: null, limitation: null }), /does not support/);
});

test('registry propagates a plugin sync error and still shuts its lifecycle down', async () => {
  const calls = [];
  const registry = new UniversityPluginRegistry();
  registry.register({ id: 'failing-university', version: '1.0.0', displayName: 'Failing University',
    institutions: ['FAIL'], capabilities: ['assignments'], compatibility: { core: '^0.1.0' }, configuration: [],
    configure: () => calls.push('configure'), start: async () => { calls.push('start'); }, stop: async () => { calls.push('stop'); },
    isEnabled: () => true, schedule: { cron: '0 1 * * *', jobName: 'maya-failing-university' },
    sync: async () => { throw new Error('portal unavailable'); }, syncNotice: () => null, syncFailureNotice: 'Unavailable' });
  await assert.rejects(registry.sync('failing-university'), /portal unavailable/);
  await registry.stop('failing-university');
  assert.deepEqual(calls, ['configure', 'start', 'stop']);
});

test('built-in manifests expose only their declared capabilities', () => {
  assert.deepEqual(universityPlugins.plugin('vu').capabilities, ['assignments', 'quizzes', 'academic-calendar', 'results', 'scholarships']);
  assert.equal(universityPlugins.capability('nfc-iet', 'results').state, 'unsupported');
});

test('scheduler can run a third university plugin without core changes', async () => {
  const registrations = [];
  const plugin = {
    id: 'third-university', version: '1.0.0', displayName: 'Third University', institutions: ['THIRD'],
    capabilities: ['assignments'], configure: () => undefined, start: async () => undefined, stop: async () => undefined,
    compatibility: { core: '^0.1.0' }, configuration: [],
    isEnabled: () => true, schedule: { cron: '15 8 * * *', jobName: 'maya-third-university' },
    sync: async () => ({ created: 0, updated: 0, unchanged: 0 }), syncNotice: () => null, syncFailureNotice: 'Unavailable',
  };
  let ran = 0;
  let stopped = 0;
  const stop = startJobs({
    enabledUniversityPlugins: () => [plugin],
    universitySync: async (id) => { assert.equal(id, 'third-university'); ran++; return { created: 0, updated: 0, unchanged: 0 }; },
    universityStop: async (id) => { assert.equal(id, 'third-university'); stopped++; },
    schedule: (expression, callback, options) => { registrations.push({ expression, callback, options }); return { stop: () => undefined }; },
    every: () => 1,
    clear: () => undefined,
  });
  const registration = registrations.find(({ options }) => options.name === 'maya-third-university');
  assert.equal(registration.expression, '15 8 * * *');
  registration.callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ran, 1);
  await stop();
  assert.equal(stopped, 1);
});

test('NFC notices name the changed assignment and its actual deadline', () => {
  const notice = universityPlugins.plugin('nfc-iet').syncNotice({
    created: 0, updated: 1, unchanged: 0, statusChanged: 0, deadlineChanged: 1, missing: 0,
    changes: [{ source: 'nfc-cms', subject: 'CS101', title: 'Assignment 2', status: 'available', previousStatus: 'available',
      dueAt: '2026-12-10T05:00:00.000Z', previousDueAt: '2026-12-09T05:00:00.000Z', duePrecision: 'time' }],
  });
  assert.match(notice, /NFC CMS update/);
  assert.match(notice, /\*CS101 — Assignment 2\*/);
  assert.match(notice, /deadline changed to/);
  assert.doesNotMatch(notice, /1 deadline change/);
});

test('university notices preserve successful changes when another source fails', () => {
  const notice = universityPlugins.plugin('vu').syncNotice({
    created: 1, updated: 0, unchanged: 0, changes: [{ source: 'vu-classic-todo', subject: 'MTH404', title: 'Quiz 2',
      status: 'available', previousStatus: null, dueAt: '2026-12-10T05:00:00.000Z', previousDueAt: null, duePrecision: 'time' }],
    failedSources: ['the VU public Academic Calendar'],
  });
  assert.match(notice, /\*MTH404 — Quiz 2\*/);
  assert.match(notice, /public Academic Calendar could not be checked/);
});
