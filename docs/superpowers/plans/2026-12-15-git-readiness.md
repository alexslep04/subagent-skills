# Guided Git readiness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Guide users from a new folder to an approved local baseline.

**Architecture:** Git adapter owns detection and selected snapshots. Pi prompts belong in setup, with nonmutating checks before validation and launch.

**Tech Stack:** TypeScript, Node 22.19+, Git, Pi 1.10.

**Spec:** docs/superpowers/specs/2026-12-15-git-readiness-design.md

## Global Constraints

No inference or product-repo fixtures. No silent commits, resets, identity changes or remote writes by the extension.

## Review Focus

- Do not mistake failed Git access for an uninitialized folder.
- Declining either prompt must prevent the corresponding write.
- No staged, ignored or unselected files swept into a commit.
- Refuse stale selections or changes to existing history.
- Report remaining dirty paths before model usage.

### Task 1: Guided baseline

**Files:** src/git.ts, src/readiness.ts, extensions/orchestrate.ts, test/readiness.test.ts, test/extension.test.ts, README.md.

- [ ] Test setup, cancellation, selective commits, changed files, staged work, empty folders and read-only guidance in disposable Git repos.
- [ ] Run `node --experimental-strip-types --test test/readiness.test.ts test/extension.test.ts`; expect missing readiness adapter and failing guidance.
- [ ] Add `ensureGit(cwd, ui, signal)` and `requireReady(cwd)`; check before store lookup. Use explicit selection, isolated Git snapshots and confirmation. Document workflow.
- [ ] Repeat targeted tests, typecheck, full suite and standalone and pinned smoke tests. Inspect diff.
- [ ] Commit tested files, fast-forward GitHub main if checks pass, verify project-local pinned update with a temporary profile.
