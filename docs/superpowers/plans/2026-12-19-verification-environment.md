# Verification environment implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Keep infrastructure out of worker scoring and recover stalled checks.
**Architecture:** Resolve Swift subprocess settings at the check boundary. Preflight before reserving work. Keep stalled verification-only retries distinct from autonomous authorization.
**Tech Stack:** Node, TypeScript, node:test, SwiftPM.

- [x] Test Windows environment resolution, environment isolation and executable selection. Implement in src/swift-environment.ts and src/process.ts.
- [x] Test early unavailability and retry, genuine failures, ambiguous output and cache recovery. Update src/checks.ts, src/run.ts and the extension.
- [x] Test stalled verification and review limits. Update src/loop.ts, src/recover.ts, src/view.ts and README.md.
- [x] Verify against temporary Golf copies, dry-run the checkpoint and run tests, typecheck, smoke, and diff checks before pushing.
