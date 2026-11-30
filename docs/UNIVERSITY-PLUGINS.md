# University plugins

Maya's core does not know how any particular university portal works. A university
plugin declares the academic capabilities it supports and owns the read-only adapter
that checks that portal. This keeps a new university contribution separate from Maya's
WhatsApp, reminder, task, and private-answer code.

## Contract

Every plugin implements `UniversityPlugin` in `src/universities/plugin.ts`.
It must provide a stable lowercase kebab-case `id`, a semantic `version`, a display
name, institutions, compatibility metadata, declared capabilities, a configuration
schema, one schedule, and a read-only `sync()`.
The scheduler invokes only the plugin registry. It never imports a VU or NFC portal
reader directly.

Each declared capability has the same health shape:

| State | Meaning |
| --- | --- |
| `unsupported` | The plugin does not declare that feature. |
| `disabled` | The owner has disabled its sync setting. |
| `needs-configuration` | The plugin cannot start until its required configuration exists. |
| `unauthenticated` | The portal rejected its configured identity. |
| `available` | The latest portal check succeeded. |
| `stale` | It has no successful check yet, or its known data is old. |
| `paused` | The owner paused source checking. |
| `failed` | The latest check failed before any successful check. |

Credential **values** must never be put in a plugin manifest, logs, context, or
Git. The configuration schema describes only a named secret reference. The plugin may
receive or resolve that reference through the existing
secure configuration path. Configuration persistence for multiple users belongs to
issue #37, not a university plugin.

When an adapter emits portal data, it normalizes it as `AcademicPluginOutput`: stable
external ID, capability, source provenance, observed time, effective/due time,
confidence, and optional pagination cursor/rate-limit state. This lets the core make
safe reminder decisions without treating an empty page or a rate-limited response as
an empty successful result.

## Adding a university

Create a focused folder such as `src/universities/example-university/` for portal
parsing and a manifest in `src/universities/builtins.ts` (or the future installed
plugin loader). Keep all portal-specific selectors, data mapping, and error handling
inside that folder. Normalize useful evidence into the core task model; do not make
WhatsApp behavior depend on portal HTML.

```ts
const examplePlugin: UniversityPlugin = {
  id: 'example-university',
  version: '1.0.0',
  displayName: 'Example University',
  institutions: ['Example University'],
  compatibility: { core: '^0.1.0' },
  capabilities: ['assignments', 'quizzes'],
  configuration: [
    { key: 'EXAMPLE_TOKEN_SECRET_OCID', required: true, secret: true,
      description: 'OCI Vault reference for the portal token' },
  ],
  configure: () => undefined, // validate references only; never log secret values
  start: async () => undefined,
  stop: async () => undefined,
  isEnabled: () => config.EXAMPLE_SYNC,
  schedule: { cron: config.EXAMPLE_SYNC_CRON, jobName: 'maya-example-university' },
  sync: syncExamplePortal,
  syncNotice: (result) => result.created ? `I found ${result.created} new item.` : null,
  syncFailureNotice: 'I could not check Example University just now. I will try again later.',
};

universityPlugins.register(examplePlugin);
```

Add a test with a fake third university plugin. It must prove that registration,
unsupported capabilities, pause/resume health, lifecycle hooks, and scheduling work
without changing VU or NFC code.

## Runtime flow

```text
core scheduler
  → UniversityPluginRegistry
  → university plugin manifest
  → university-specific, read-only portal adapter
  → normalized evidence and source-sync health
  → core tasks, reminders, and private answers
```

Portal actions, including uploads or submissions, must be explicit and separately
authorized. Declaring `portal-actions` does not authorize Maya to perform them.
