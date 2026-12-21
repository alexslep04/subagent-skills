# Two-model acceptance checks

Run from the extension checkout with dependencies installed:

- `npm run typecheck` — verify the TypeScript interfaces.
- `npm test` — exercise plan parsing, session protocol, process cleanup, Git isolation, budgets and restart behavior using disposable repositories and fake sessions.
- `npm run smoke` — exercise real Pi CLI sessions over RPC with a loopback-only scripted provider. No paid model credentials are needed.

The smoke plan has two tasks. The first worker writes a misspelling. The reviewer requests a correction. The worker revises, the reviewer approves and the second task proceeds. Expect three worker sessions, three review sessions, two checkpoints and an unchanged original checkout. Reopening or validating must not invoke a model.

This verifies orchestration, not model quality, actual credit savings or compatibility with a particular development environment. Compare the same approved plan and acceptance tests against a strong-only run before claiming savings. Never run paid benchmarks without consent.
