# Autonomous mode implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Opt into progress-based retries for new and exhausted runs.
**Architecture:** Separate project preference from durable per-run counters. Keep all actions routed through existing checks and reviews.
**Tech Stack:** Node, TypeScript, node:test
**Spec:** [Design](../specs/2026-12-19-autonomous-mode-design.md)

## Global constraints

Default bounded; fallback requires explicit approval. Never retry an environment error automatically.

## Review focus

- Regressions and oscillation cannot reset a stall streak.
- Fallback remains active until task approval.
- Old sessions remain bounded without a new explicit choice.
- Interruptions and failed reviews cannot bypass limits.
- Scope, approvals and policy must match on resume.

### 1. Mode and progress
- [x] Add failing loop, setup and runner tests for defaults, improving and stalled attempts, fallback and reset.
- [x] Implement project setup, numeric evidence and scheduling in src/setup.ts, src/host.ts, src/run.ts, src/loop.ts and src/checks.ts.
- [x] Run focused tests and commit.
### 2. Resume and reporting
- [x] Add failing extension and recovery tests for choice, refusal, stale edits and safe continuation.
- [x] Update extensions/orchestrate.ts, src/recover.ts, src/run.ts, src/view.ts and README.md.
- [x] Verify both recovery choices read-only on Golf. Run npm test, npm run typecheck, npm run smoke and git diff --check before push.
