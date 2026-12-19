# Roadmap preparation implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prepare linked plans and stop at the first unresolved mandatory gate.
**Architecture:** Resolve local context once per integrity boundary. Retain existing task execution and review.
**Tech Stack:** Node, TypeScript, node:test.
**Spec:** [Roadmap preparation](../specs/2026-12-19-plan-context-design.md)

## Global constraints

No network, fixture bodies, symlink traversal, extra model tools, implicit scope expansion or weakened blockers. Limit Markdown traversal to 16 documents, 6 levels and 256 KiB.

## Review focus

- Repeated anchors and cycles share one document.
- Escapes, missing links and limits fail before submission.
- Specification commands never register checks.
- Changed dependencies invalidate cached and live approvals.
- Deferred phases cannot be mistaken for completed work.

### 1. Resolve and bind linked context

- [x] Add test/plan-context.test.ts and test/extension.test.ts cases for a three-phase graph, anchors, cycles, path-only fixtures, denied consent, limits, traversal, missing links, changed membership and stale approval at launch/resume.
- [x] Run node --test test/{plan-context,extension}.test.ts and confirm new cases fail.
- [x] Create src/plan-context.ts: resolvePlanContext(root, path) returns deterministic source, check source and consent inventory. In extensions/orchestrate.ts use it at preparation, approval save, launch and resume. In src/prepare.ts label root authority and preserve existing standalone identity.
- [x] Rerun focused tests; verify standalone and JSON compatibility and commit.

### 2. Prepare only ungated work

- [x] In test/prepare.test.ts and test/extension.test.ts cover explicit fixture-first work, deferred device evidence, visible approval boundary and fatal unresolved blockers.
- [x] Run node --test test/{prepare,extension}.test.ts and confirm new cases fail.
- [x] Update src/submissions.ts, src/prepare.ts and src/loop.ts with validated optional deferred notes. Display them in src/view.ts and extensions/orchestrate.ts without scheduling them. Document limits and fresh preparation in README.md.
- [x] Rerun focused tests and commit. Verify read-only against golf-ios subagent-test 8596400: root, three plans, one spec, fixture path only. Run npm test, npm run typecheck, npm run smoke and git diff --check. Review then push only orchestrator HEAD:main without force if all pass.
