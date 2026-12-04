# Contributing to Maya

Thanks for wanting to improve Maya. It is an experimental personal assistant,
so correctness, privacy, and safety matter more than feature count.

## Before opening a pull request

- Discuss a substantial feature in an issue first, especially a new university
  integration, portal automation, or change to data handling.
- Never commit `.env`, `auth_info/`, SQLite databases, backups, real chat
  content, phone numbers, OAuth tokens, or LMS credentials.
- Keep a change focused. Do not mix refactors with a feature or bug fix.
- Preserve the rule that Maya sends messages only to the verified owner and
  never posts into groups.

## Local checks

Use Node 22 or newer, then run:

```bash
npm ci
npm run typecheck
npm run lint
node --import tsx --test tests/*.test.mjs
```

Please add a regression test for changed behaviour. For UI/site changes, check
the local or deploy preview in a browser and keep all public claims truthful.

## University integrations

Read [the university plugin guide](docs/UNIVERSITY-PLUGINS.md) first. Parsers
must fail closed when a portal changes. Credentials stay in the owner's secret
store and must never enter Gemini prompts, logs, tests, or pull requests.
Assignment uploads and any other consequential portal action need an explicit,
fresh owner confirmation and independently verified success.

## Pull request notes

Explain what changed, how you tested it, and anything a maintainer must check
manually. Do not claim a portal, WhatsApp, or provider action succeeded unless
there is evidence for it.
