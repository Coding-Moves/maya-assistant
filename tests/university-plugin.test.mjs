import assert from 'node:assert/strict';
import test from 'node:test';

process.env.GEMINI_API_KEY = 'test-key';
process.env.DATABASE_PATH = ':memory:';

const { UniversityPluginRegistry } = await import('../src/universities/plugin.ts');
const { universityPlugins } = await import('../src/universities/builtins.ts');

test('registry isolates plugin capability state and lifecycle', async () => {
  const calls = [];
  const registry = new UniversityPluginRegistry();
  registry.register({ id: 'test-university', version: '1.0.0', displayName: 'Test University',
    institutions: ['TEST'], capabilities: ['assignments'], configure: () => calls.push('configure'),
    start: async () => { calls.push('start'); }, stop: async () => { calls.push('stop'); } });
  assert.equal(registry.capability('test-university', 'results').state, 'unsupported');
  registry.setCapability('test-university', { capability: 'assignments', state: 'paused',
    lastSuccessAt: null, lastFailureAt: null, limitation: 'Owner paused checking' });
  assert.equal(registry.capability('test-university', 'assignments').state, 'paused');
  await registry.start('test-university');
  await registry.stop('test-university');
  assert.deepEqual(calls, ['configure', 'start', 'stop']);
});

test('registry rejects duplicate IDs and unsupported state updates', () => {
  const registry = new UniversityPluginRegistry();
  const plugin = { id: 'test-university', version: '1.0.0', displayName: 'Test University',
    institutions: ['TEST'], capabilities: ['quizzes'], configure: () => undefined,
    start: async () => undefined, stop: async () => undefined };
  registry.register(plugin);
  assert.throws(() => registry.register(plugin), /already registered/);
  assert.throws(() => registry.setCapability('test-university', { capability: 'fees', state: 'available', lastSuccessAt: null, lastFailureAt: null, limitation: null }), /does not support/);
});

test('built-in manifests expose only their declared capabilities', () => {
  assert.deepEqual(universityPlugins.plugin('vu').capabilities, ['assignments', 'quizzes']);
  assert.equal(universityPlugins.capability('nfc-iet', 'results').state, 'unsupported');
});
