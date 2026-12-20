# Workspace repair implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Recover a blocked workspace and provide safe reset options.
**Architecture:** Git metadata before diff, leased reset operations, existing resume verification gates.
**Tech Stack:** TypeScript, Git, SwiftPM, node:test

- [ ] Reproduce oversized diffs and test scoped inspection and safe diagnostics in test/git.test.ts; update src/git.ts and src/run.ts.
- [ ] Test isolated Swift scratch paths and update src/checks.ts and src/swift-artifact.ts.
- [ ] Test repair, refusal, restart, archive and deletion in test/reset.test.ts and confirmed verification in test/run.test.ts.
- [ ] Wire src/reset.ts, src/recover.ts, src/store.ts, extensions/orchestrate.ts and README.md.
- [ ] Verify full tests, typecheck, smoke, diff and isolated Golf repro before quarantining verified output. Verify Golf snapshot and dry-run resume.
