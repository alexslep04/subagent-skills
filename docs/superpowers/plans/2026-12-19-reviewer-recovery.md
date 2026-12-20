# Reviewer recovery implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Explain reviewer blockers and retry only independent review.
**Architecture:** Bind tool decisions to the existing protocol, track repeated reviewer stops in the checkpoint, and revalidate recovery before confirming one session.
**Tech Stack:** TypeScript, Pi, node:test.

- [x] Test and implement reviewer reason validation, sanitization and decision guidance in protocol.ts, review-tools.ts and pi.ts.
- [x] Test and implement guarded task/final and legacy recovery in recover.ts, store.ts and run.ts.
- [x] Test scoped escalation, cancellation and status; update extensions/orchestrate.ts, view.ts and README.
- [x] Dry-run the real checkpoint without writes. Run full serial suite, typecheck, smoke and diff checks before publishing.
