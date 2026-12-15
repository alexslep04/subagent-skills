# Simple onboarding Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline.

**Goal:** Start an empty project without selecting files or editing JSON.

**Architecture:** Git and readiness share a narrow clean-source check. Discovery feeds preparation before translation. Persist inferred checks with approval for recovery.

**Tech Stack:** Git, Node 22.19+, TypeScript, Pi 1.10.

**Spec:** docs/superpowers/specs/2026-12-15-simple-onboarding-design.md

## Global Constraints

No live inference. Disposable projects only. No arbitrary command parsing or unapproved commits.

## Review Focus

- Staged work, untracked source, established repos, command injection and stale translations.

### Task 1: Empty baseline and inferred checks

**Files:** src/{git,readiness,host,checks,prepare}.ts, extensions/orchestrate.ts, test/{readiness,checks,extension}.test.ts, test/fixtures/pi-smoke.mjs, README.md and docs/acceptance.md.

- [ ] Test empty commit, clean policy, no editor, discovery and cached translation.
- [ ] Run targeted tests and verify failures.
- [ ] Implement shared clean policy, empty commit confirmation, check discovery and progress/cache wiring.
- [ ] Run targeted and full tests, typecheck, package and scripted Pi checks.
- [ ] Commit and update the project pin instructions.
