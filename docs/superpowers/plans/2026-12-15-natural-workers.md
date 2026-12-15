# Natural workers Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline.

**Goal:** Let workers answer naturally and use independent checks and review for approval.

**Architecture:** The Pi adapter binds a settled worker session to its controller-owned assignment. Git supplies evidence. A private child-only tool signals blockers through Pi events. Only reviewers decode verdicts.

**Tech Stack:** Pi 1.10, Node 22.19+, Git, TypeScript.

**Spec:** docs/superpowers/specs/2026-12-15-natural-workers-design.md

## Global Constraints

No live model calls, self-hosting, public tools or automatic approval. Preserve retries, cancellation and reviewer contracts.

## Review Focus

Worker prose or fake approval, sticky blockers, incorrect model, interrupted sessions and empty or out-of-scope changes.

### Task 1: Worker lifecycle and review boundary

**Files:** src/{pi,protocol,run,worker-blocker}.ts, test/{protocol,run}.test.ts, test/fixtures/{scripted-agent,pi-smoke}.mjs, package manifests, README.md.

- [ ] Test plain worker replies, blocker events, identity and lifecycle errors, strict review and actual Git effects.
- [ ] Run focused tests first; expect failure on the old worker JSON requirement.
- [ ] Split worker and reviewer prompts and results. Register only the worker blocker in child sessions, inspect Git changes, and preserve independent verification.
- [ ] Exercise real Pi with scripted responses, run the full suite, typecheck and check packaging.
- [ ] Commit on the feature branch.
