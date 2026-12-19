# Verification recovery implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Retry verification without increasing implementation budgets.
**Architecture:** Classify toolchain failures at the check boundary. Use existing confirmed recovery on the same snapshot.
**Tech Stack:** Node, TypeScript, node:test
**Spec:** [Design](../specs/2026-12-19-verification-retry-design.md)

## Global constraints

No raw log persistence, unapproved process changes or skipped reviews.

## Review focus

- Split diagnostics match without retaining private output.
- Ordinary assertion and compile errors keep revision behavior.
- Refused proposals do not mutate the checkpoint.
- Stale work and reviewer rejection remain blocked.
- Retry never grants another implementation attempt.

### 1. Environment-aware checks
- [x] Add failing classifier and driver tests in test/checks.test.ts and test/run.test.ts.
- [x] Implement bounded recognition and a distinct unavailable outcome in src/checks.ts, src/run.ts, src/loop.ts.
- [x] Run focused tests, review and commit.

### 2. Recovery
- [x] Test exhausted, unavailable, refused, successful and invalid resumes in test/run.test.ts.
- [x] Update src/recover.ts, src/view.ts and README.md for confirmed retries.
- [x] Verify dry run, npm test, npm run typecheck, npm run smoke and git diff --check before pushing.
