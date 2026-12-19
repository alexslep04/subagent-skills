# Verified Swift artifacts and status implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Prevent verified Swift test bundle duplicates from blocking approved edits; simplify status.
**Architecture:** Apply artifact checks only to temporary Git snapshots. Use the existing confirmation and review lifecycle.
**Tech Stack:** Node, TypeScript, Git, node:test
**Spec:** [Design](../specs/2026-12-19-generated-artifacts-design.md)

## Global constraints

No deletions, global ignores, new dependencies, scope expansion or bypassed checks.

## Review focus

- Tracked or staged files stay visible.
- Mismatches and symlinks fail closed.
- Unknown edits block recovery.
- Identical approved work still needs fresh checks.
- Compact status does not lose detailed evidence.

### 1. Snapshot and recovery
- [x] Write failing tests in test/git.test.ts and test/run.test.ts for verified duplicates, counterexamples and confirmed recovery.
- [x] Update src/git.ts and src/recover.ts; compare byte-identical output and keep attempt counts.
- [x] Run node --test test/{git,run}.test.ts and commit.

### 2. Compact reporting
- [x] Test normal, blocked and detailed output in test/extension.test.ts.
- [x] Update src/run.ts, src/store.ts, src/view.ts, extensions/orchestrate.ts and README.md to show paths and guidance.
- [x] Verify npm test, npm run typecheck, npm run smoke, read-only Golf recovery and git diff --check before pushing.
