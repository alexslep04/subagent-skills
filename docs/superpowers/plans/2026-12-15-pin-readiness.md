# Pin readiness Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline.

**Goal:** Allow only tracked subagent-skills commit-pin updates during readiness checks.

**Architecture:** Extend the shared cleanSource predicate. Compare the committed, staged and working versions without staging, copying or committing changes.

**Tech Stack:** Git, Node 22.19+, TypeScript.

**Spec:** Approved exception to docs/superpowers/specs/2026-12-15-simple-onboarding-design.md: a sole change of the exact subagent-skills Git SHA in .pi/settings.json may remain local. Keep the worker checkout at HEAD.

## Global Constraints

Disposable test repositories only. No model calls. Preserve the index and existing empty-baseline policy.

## Review Focus

Reject mixed staged and unstaged edits, other packages, non-pin settings, mode changes and additional dirty paths.

### Task 1: Pin-only readiness

**Files:** test/readiness.test.ts, src/git.ts and README.md.

- [ ] Test staged, unstaged and mixed pin changes and negative cases through requireReady and openWorkspace.
- [ ] Run `node --experimental-strip-types --test test/readiness.test.ts` and verify expected rejection before the change.
- [ ] Allow only the exact package hash to vary in otherwise identical valid settings. Check both index and worktree against HEAD and retain existing exceptions.
- [ ] Run focused tests, full suite, typecheck and diff checks. Document the exception.
- [ ] Commit locally on the feature branch.
