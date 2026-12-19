# Blocker recovery implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Explain check failures and allow deliberate verification after a worker stops.
**Architecture:** Sanitize at protocol and process boundaries. Reuse the recovery and review lifecycle.
**Tech Stack:** Node, TypeScript, node:test
**Spec:** [Design](../specs/2026-12-19-worker-blockers-design.md)

## Global constraints

No raw log persistence, implicit retries, new dependencies or bypassed approvals.

## Review focus

- Malformed calls cannot authorize recovery.
- Sensitive output is omitted.
- A stale or changed snapshot cannot resume.
- Failed verification cannot trigger an automatic worker.
- A successful check still requires review.

### Diagnostics
- [x] Add failing tests for worker events and failed checks.
- [x] Update src/worker-blocker.ts, src/protocol.ts, src/pi.ts and src/run.ts with bounded diagnostic extraction.
- [x] Verify protocol, check and runner tests.

### Recovery
- [x] Test refusal, legacy blockers, unchanged work and fresh review.
- [x] Update src/loop.ts, src/recover.ts, src/view.ts, extensions/orchestrate.ts and README.md.
- [x] Dry-run Golf, run npm test, npm run typecheck, npm run smoke and git diff --check before pushing.
