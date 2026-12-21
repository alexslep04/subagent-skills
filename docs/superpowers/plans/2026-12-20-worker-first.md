# Two-model plan execution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the worker implement and test, then let the reviewer approve or return feedback until the plan is complete.

**Architecture:** Keep Pi child sessions and the isolated Git worktree. A small sequential controller passes work between two models and checkpoints only what the reviewer approved.

**Tech Stack:** TypeScript, Node.js >=22.19, Pi 1.10.0, Git, node:test.

**Spec:** docs/superpowers/specs/2026-12-20-worker-first-design.md

## Global Constraints

- Work on refactor/worker-first. No paid model calls in tests.
- Four worker sessions and two reviewer sessions per task by default; require a confirmed run-wide reviewer cap.
- No architect, fallback developer, automated check engine, extra final review or project-specific recovery.
- Keep leases, cancellation, protected paths and snapshot identity. Never push, merge or discard work.

## Review Focus

- A task heading inside a code example is not a task (1).
- A supporting file absent from the plan still reaches review (2).
- Missing test proof goes back as ordinary feedback (2).
- A changed tree invalidates approval (2).
- Restart cannot refund a dispatched review or start inference (3).

---

Run `npm run typecheck && npm test` first; capture baseline failures separately. The previous 180-second timeout was inconclusive. Use fake sessions and temporary Git repositories throughout.

### Task 1: Read the plan without a model

**Files:** Create src/tasks.ts and test/tasks.test.ts. Keep the existing command wired until task 2.

**Interfaces:** `readTasks(source:string, format:'markdown'|'structured'): WorkItem[]`, where `WorkItem = {id:string; instructions:string}`.

- [ ] Test a shared constraint, two Superpowers tasks, a fenced example and structured JSON with dependencies: `assert.deepEqual(items.map(t=>t.id), ['1','2']); assert.match(items[1].instructions,/shared constraint/)`.
- [ ] Run `node --experimental-strip-types --test test/tasks.test.ts`; expect missing module.
- [ ] Split Markdown only at unfenced ## or ### Task N headings. Preserve shared instructions, task bodies, examples and links. Preserve JSON task details and resolve declared dependencies. Reject ambiguous boundaries, duplicate IDs and invalid dependencies with a clear correction instead of guessing.
- [ ] Repeat the test command and `npm run typecheck`; expect both to pass.
- [ ] Commit: `git add src/tasks.ts test/tasks.test.ts && git commit -m "Read logical plan tasks without inference"`.

### Task 2: Replace orchestration policy with the worker/reviewer loop

**Files:** Replace policy in src/loop.ts, src/run.ts, src/prepare.ts, src/setup.ts, src/host.ts, src/view.ts and extensions/orchestrate.ts. Adapt src/pi.ts, src/protocol.ts, src/review-tools.ts, src/submissions.ts, src/git.ts, src/scope.ts, src/store.ts and src/recover.ts. Test in test/loop.test.ts, test/run.test.ts and test/git.test.ts.

**Interfaces:** Consume WorkItem[] and `Roles = {worker:Binding; reviewer:Binding}`. Keep `drive(ctx:RunContext, signal:AbortSignal):Promise<State>`. Retain done, approved, changes_requested and blocked decisions.

- [ ] Script a worker adding an unlisted supporting file, a reviewer asking for missing test proof, revision and approval. Assert `assert.deepEqual(stages,['implement','review','implement','review']); assert.equal(commits.length,1)`. Assert both reviews see the file, the worker receives the critique and a post-approval mutation prevents commit.
- [ ] Run `node --experimental-strip-types --test test/{loop,run,git}.test.ts`; expect the new loop assertions to fail.
- [ ] Wire manual model selection, task preview and launch confirmation to task 1. Pass task instructions, prior feedback and current work to the worker. Ask it to implement, test and report results. Send the read-only reviewer the task, full diff, report and outstanding feedback. Never treat free text or missing decisions as approval.
- [ ] Replace the old transitions with implement → review → checkpoint or revise. Pause on blockers, invalid decisions, unsafe changes or limits. Persist task index, feedback, snapshot and per-role session counts with intent before dispatch. Check caps before starting either side of another round. Keep checkpointing bound to the approved tree.
- [ ] Remove unused check discovery, verification, evidence refresh, Swift repair, architect tools, adaptive scope, quarantine and reset code together with their callers. Retain generic protection and cancellation tests; replace obsolete policy tests with the new contract. No replacement plugin system.
- [ ] Run `npm run typecheck && npm test`; expect zero failures.
- [ ] Review `git diff --stat`, stage only the changed source and tests, then `git commit -m "Make reviewer approval the only quality gate"`.

### Task 3: Prove safe resume and document normal use

**Files:** src/store.ts, src/recover.ts, src/view.ts, extensions/orchestrate.ts, test/store.test.ts, test/extension.test.ts, test/fixtures/pi-smoke.mjs, README.md and docs/acceptance.md.

**Interfaces:** Keep Store.claim/read/save/release and /orchestrate setup, validate, start, status, pause and resume.

- [ ] Simulate interruption after reserving the last review. Reopen and inspect status: `assert.equal(launches,0); assert.equal(remainingReviews,0)`. Assert incompatible records and unexpected edits remain untouched.
- [ ] Run `node --experimental-strip-types --test test/{store,extension}.test.ts`; expect restart assertions to fail.
- [ ] Version saved runs. Resume only by explicit request on reconciled state; otherwise show why paused. Never reset counters on restart. Display task, stage, feedback and remaining sessions. Direct legacy runs to the prior version without rewriting them.
- [ ] Update offline smoke and README to show one rejection, revision, approval and continuation to the next task. Verify the original checkout is unchanged and no third role or project check configuration is required.
- [ ] Run `npm run typecheck && npm test && npm run smoke && git diff --check`; expect all to exit zero.
- [ ] Stage the listed changes and `git commit -m "Verify bounded resume and document two-model execution"`.
