# Worker-first execution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Execute approved plans with inexpensive workers and a bounded read-only reviewer/advisor.

**Architecture:** Keep the Pi subprocess, Git and lease boundaries. Replace project-specific policy with approved argv checks, deterministic preparation and a persistent session ledger feeding the sequential controller.

**Tech Stack:** TypeScript, Node.js >=22.19, node:test, Pi 1.10.0, Git.

**Spec:** docs/superpowers/specs/2026-12-20-worker-first-design.md

## Global Constraints

- Work in ../subagent-skills-portable on refactor/worker-first; preserve the original checkout and all user work.
- Four worker attempts, two task review sessions and one advisory session per task by default. Advice only after two unsuccessful attempts. Never substitute a model.
- Confirm a run-wide strong-session cap. Unknown usage is not zero; a session is not a credit guarantee.
- No inference on open, automatic push, merge, reset, quarantine or deletion of user work. No paid benchmarks.
- Preserve snapshot approval, leases, cancellation and scope protections throughout. Remove obsolete callers and migrate their tests in the same commit as each API removal.

## Review Focus

- File changes between approval and commit must invalidate approval (1).
- Shell metacharacters must remain literal arguments (2).
- A crash before a model replies must not refund the reservation (3).
- Example headings inside fenced code must not create tasks (4).
- Resume with unrelated local edits must preserve them and not launch a session (6).

---

Before task 1 run `npm run typecheck && npm test` with a 15-minute timeout, saving output outside the repo. The prior 180-second run was inconclusive. Record failing test names or isolate the stalled file before attributing regressions to changes. Tests below describe assertions on fixture observations; use node:assert/strict. Paths relative to implementation worktree.

### Task 1: Guard the existing safety boundary

**Files:** test/run.test.ts test/git.test.ts test/process.test.ts

**Interfaces:** Existing drive(ctx: RunContext, signal: AbortSignal): Promise<State>, repo fixture and injected agent. Produce regression tests only; do not change the public API.

- [ ] **1. Add regression coverage:** stale approval never commits.
  ```ts
  assert.equal(await gitHead(), baseline); assert.equal(reviewedTree===mutatedTree,false)
  ```
- [ ] **2. Run red:** `node --experimental-strip-types --test test/run.test.ts test/git.test.ts test/process.test.ts`. Expect a failure with the inverted expectation.
- [ ] **3. Implement:** Use the existing temporary repo and Git helper (gitHead denotes git rev-parse HEAD). Mutate a file between approval and checkpoint and simulate cancellation with a live child. Characterization tests may already pass; prove sensitivity by temporarily inverting the HEAD expectation, then restore. Assert no successor starts during cancellation.
- [ ] **4. Verify:** `node --experimental-strip-types --test test/run.test.ts test/git.test.ts test/process.test.ts && npm run typecheck`. Expect zero exit and no failed tests.
- [ ] **5. Commit:** `git add -- test/run.test.ts test/git.test.ts test/process.test.ts && git diff --cached --check && git commit -m "Guard the existing safety boundary"`. Include only these paths and the explicitly staged removals.

### Task 2: Replace discovery with explicit project checks

**Files:** src/checks.ts src/verification.ts src/diagnostics.ts src/git.ts src/scope.ts src/host.ts src/setup.ts src/prepare.ts src/run.ts src/recover.ts src/reset.ts src/view.ts extensions/orchestrate.ts test/checks.test.ts test/git.test.ts test/reset.test.ts test/run.test.ts test/setup.test.ts test/extension.test.ts

**Interfaces:** Keep validCheck(name: string, command: unknown) and verify's existing arguments. Check = {executable:string; argv:string[]}. Return passed, failed (exit code plus bounded redacted diagnostic), unavailable or error.

- [ ] **1. Add regression coverage:** literal arguments.
  ```ts
  assert.deepEqual(spawned.argv,['a b','; echo nope']); assert.equal(missing.kind,'unavailable'); assert.equal(mutations,0)
  ```
- [ ] **2. Run red:** `node --experimental-strip-types --test test/checks.test.ts test/git.test.ts test/reset.test.ts test/run.test.ts test/setup.test.ts test/extension.test.ts`. Expect the new assertion or missing API to fail.
- [ ] **3. Implement:** Accept reviewed project JSON via setup; display executable and argv before approval. Invoke without shell in worktree. Reject unknown IDs before dispatch. Test a nonzero exit, missing executable, secret redaction and no checks explicitly shown as unverified. Remove discovery, special build paths, toolchain prompts and repair branches. Delete src/swift-{artifact,environment,repair}.ts and test/swift-environment.test.ts via git rm after replacing any generic coverage. Retain protected paths and detect changes by checks.
- [ ] **4. Verify:** `node --experimental-strip-types --test test/checks.test.ts test/git.test.ts test/reset.test.ts test/run.test.ts test/setup.test.ts test/extension.test.ts && npm run typecheck`. Expect zero exit and no failed tests.
- [ ] **5. Commit:** `git add -- src/checks.ts src/verification.ts src/diagnostics.ts src/git.ts src/scope.ts src/host.ts src/setup.ts src/prepare.ts src/run.ts src/recover.ts src/reset.ts src/view.ts extensions/orchestrate.ts test/checks.test.ts test/git.test.ts test/reset.test.ts test/run.test.ts test/setup.test.ts test/extension.test.ts && git diff --cached --check && git commit -m "Replace discovery with explicit project checks"`. Include only these paths and the explicitly staged removals.

### Task 3: Persist bounded role usage

**Files:** src/usage.ts src/store.ts src/pi.ts src/protocol.ts test/usage.test.ts test/store.test.ts test/protocol.test.ts

**Interfaces:** Create src/usage.ts and test/usage.test.ts. Limits = {workers:number;reviews:number;advice:0|1;strong:number}; Entry = {id:string;taskId:string;role:'worker'|'review'|'advice'|'translation'|'final';requests?:number;tokens?:number;cost?:number}. reserve(entries:Entry[], next:Entry, limits:Limits, requiredReviews:number):Entry[] throws on duplicate ID or exhausted quota.

- [ ] **1. Add regression coverage:** crash after reservation.
  ```ts
  assert.throws(()=>reserve(reloaded, retry, limits,0)); assert.equal(reloaded[0].tokens,undefined)
  ```
- [ ] **2. Run red:** `node --experimental-strip-types --test test/usage.test.ts test/store.test.ts test/protocol.test.ts`. Expect the new assertion or missing API to fail.
- [ ] **3. Implement:** Test with strong=1, a failed review saved before launch and fresh retry ID. Count all nonworker roles; refuse advice if remaining slots would fall below requiredReviews. Use optional usage callback on Job and readResult to report distinct terminal assistant usage including partial failures; test two requests in one session without counting streamed deltas twice. Add lease-protected atomic preparation ledger keyed by approval input identity for translations; keep active record migration for task 5.
- [ ] **4. Verify:** `node --experimental-strip-types --test test/usage.test.ts test/store.test.ts test/protocol.test.ts && npm run typecheck`. Expect zero exit and no failed tests.
- [ ] **5. Commit:** `git add -- src/usage.ts src/store.ts src/pi.ts src/protocol.ts test/usage.test.ts test/store.test.ts test/protocol.test.ts && git diff --cached --check && git commit -m "Persist bounded role usage"`. Include only these paths and the explicitly staged removals.

### Task 4: Map existing plans without routine inference

**Files:** src/markdown.ts src/prepare.ts src/plan-context.ts src/host.ts extensions/orchestrate.ts test/prepare.test.ts test/plan-context.test.ts

**Interfaces:** Create src/markdown.ts. parseTasks(source:string):{shared:string;tasks:{id:string;body:string}[]}|null feeds prepare(input:PreparationInput):Promise<Plan>. Use task 3 ledger for optional translation.

- [ ] **1. Add regression coverage:** fenced heading.
  ```ts
  assert.equal(parsed.tasks.length,1); assert.ok(parsed.tasks[0].body.includes('### Task 99:')); assert.equal(modelCalls,0)
  ```
- [ ] **2. Run red:** `node --experimental-strip-types --test test/prepare.test.ts test/plan-context.test.ts`. Expect the new assertion or missing API to fail.
- [ ] **3. Implement:** Recognize ## or ### Task N: outside backtick/tilde fences, including CRLF. Preserve shared constraints, examples and full instructions; use explicit Files and acceptance/verification sections, ask for missing mapping fields or corrected JSON rather than guessing. Test duplicate IDs, unknown sections, dependencies, missing checks and cache invalidation on settings or source change. Keep validated JSON path. Only after consent reserve one translation before inference using reviewer; show mapping before approval. Never infer final review from template availability.
- [ ] **4. Verify:** `node --experimental-strip-types --test test/prepare.test.ts test/plan-context.test.ts && npm run typecheck`. Expect zero exit and no failed tests.
- [ ] **5. Commit:** `git add -- src/markdown.ts src/prepare.ts src/plan-context.ts src/host.ts extensions/orchestrate.ts test/prepare.test.ts test/plan-context.test.ts && git diff --cached --check && git commit -m "Map existing plans without routine inference"`. Include only these paths and the explicitly staged removals.

### Task 5: Switch the live controller to worker-only edits

**Files:** src/loop.ts src/run.ts src/setup.ts src/store.ts src/recover.ts src/host.ts src/view.ts src/pi.ts src/protocol.ts src/submissions.ts src/review-tools.ts src/architect-tools.ts src/prepare.ts extensions/orchestrate.ts test/loop.test.ts test/run.test.ts test/setup.test.ts test/store.test.ts test/extension.test.ts test/submissions.test.ts

**Interfaces:** Roles = {worker:Binding;reviewer:Binding}; Settings = {version:2;roles:Roles;checks:Project['checks'];limits:Limits}. RecordV2 replaces RecordV1 with version:2 and usage:Entry[]. Keep next(s:State):Effect, apply(state:State,outcome:Outcome):State and drive signature. Retain architect wire stage only for read-only advice.

- [ ] **1. Add regression coverage:** two failures then pass.
  ```ts
  assert.deepEqual(roles,['worker','worker','advice','worker','review']); assert.equal(checkpoints,1)
  ```
- [ ] **2. Run red:** `node --experimental-strip-types --test test/loop.test.ts test/run.test.ts test/setup.test.ts test/store.test.ts test/extension.test.ts test/submissions.test.ts`. Expect the new assertion or missing API to fail.
- [ ] **3. Implement:** Use manual setup only; require explicit run cap at launch (tasks + required final review + 2 + translation already spent). Default workers=4, reviews=2, advice=1. Transfer preparation reservations once. Persist intent and reservation together under lease before every launch. Dispatch advice after second unsuccessful attempt only when another worker can run; use fresh reviewer binding with no edit tools. Remove fallback, adaptive scope and consultation-on-demand. Keep complete diff, requirements, constraints, evidence and feedback, no transcripts. Pause on oversized diff. Test rejected unchanged tree never returns to review, preexisting work still reviewed, invalid advice cannot approve, exhausted limits pause and final review runs only when required. Reject incompatible settings and records without rewriting them; show prior-version instructions.
- [ ] **4. Verify:** `node --experimental-strip-types --test test/loop.test.ts test/run.test.ts test/setup.test.ts test/store.test.ts test/extension.test.ts test/submissions.test.ts && npm run typecheck`. Expect zero exit and no failed tests.
- [ ] **5. Commit:** `git add -- src/loop.ts src/run.ts src/setup.ts src/store.ts src/recover.ts src/host.ts src/view.ts src/pi.ts src/protocol.ts src/submissions.ts src/review-tools.ts src/architect-tools.ts src/prepare.ts extensions/orchestrate.ts test/loop.test.ts test/run.test.ts test/setup.test.ts test/store.test.ts test/extension.test.ts test/submissions.test.ts && git diff --cached --check && git commit -m "Switch the live controller to worker-only edits"`. Include only these paths and the explicitly staged removals.

### Task 6: Simplify recovery and status

**Files:** src/recover.ts src/pi.ts src/run.ts src/store.ts src/view.ts src/scope.ts src/host.ts extensions/orchestrate.ts test/run.test.ts test/store.test.ts test/extension.test.ts

**Interfaces:** Keep drive and Store.claim/read/save contracts from task 5. Use resume to reconcile recorded HEAD, tree, intent, policy digest, process ownership and prior reservations.

- [ ] **1. Add regression coverage:** interrupted review.
  ```ts
  assert.equal(status.usage.length,1); assert.equal(launches,0); assert.equal(await readFile(extra,'utf8'),'mine')
  ```
- [ ] **2. Run red:** `node --experimental-strip-types --test test/run.test.ts test/store.test.ts test/extension.test.ts`. Expect the new assertion or missing API to fail.
- [ ] **3. Implement:** Test restart with unexpected file and outstanding reservation; status and opening Pi never launch inference. Resume only on verified unchanged state and user consent; changed scope, uncertain child or incompatible record pauses without destructive action. Allow explicit limit increases only, preserving history. Show usage by task/role, unknown metrics and remaining slots. Retire reset, quarantine, named evidence refresh and specialist worker-blocker paths; git rm src/reset.ts src/quarantine.ts src/worker-blocker.ts src/ask-architect.ts test/reset.test.ts after moving safety assertions. Remove unused evidence helpers and tests only if no consumers remain.
- [ ] **4. Verify:** `node --experimental-strip-types --test test/run.test.ts test/store.test.ts test/extension.test.ts && npm run typecheck`. Expect zero exit and no failed tests.
- [ ] **5. Commit:** `git add -- src/recover.ts src/pi.ts src/run.ts src/store.ts src/view.ts src/scope.ts src/host.ts extensions/orchestrate.ts test/run.test.ts test/store.test.ts test/extension.test.ts && git diff --cached --check && git commit -m "Simplify recovery and status"`. Include only these paths and the explicitly staged removals.

### Task 7: Exercise unrelated projects and document the new contract

**Files:** test/fixtures/pi-smoke.mjs test/package.test.ts README.md docs/acceptance.md

**Interfaces:** Consume /orchestrate setup, validate, start, status, pause, resume. Use the existing offline mock provider; no paid credentials.

- [ ] **1. Add regression coverage:** portable smoke.
  ```ts
  assert.equal(translations,0); assert.equal(workerEdits,1); assert.equal(reviewerEdits,0)
  ```
- [ ] **2. Run red:** `node --experimental-strip-types --test test/package.test.ts`. Expect the new assertion or missing API to fail.
- [ ] **3. Implement:** Run equivalent structured and Markdown scenarios across a Node fixture and a documentation-only fixture. Assert exact launch counts, unverified label for no checks, approved HEAD and original checkout unchanged. Replace obsolete commands, show example settings, migration and recovery instructions, and describe comparing credits, requests, tokens, correctness and interventions to strong-only execution without claiming savings. Verify package contents and absence of production toolchain references.
- [ ] **4. Verify:** `node --experimental-strip-types --test test/package.test.ts && npm run typecheck && npm test && npm run smoke`. Expect zero exit and no failed tests.
- [ ] **5. Commit:** `git add -- test/fixtures/pi-smoke.mjs test/package.test.ts README.md docs/acceptance.md && git diff --cached --check && git commit -m "Exercise unrelated projects and document the new contract"`. Include only these paths and the explicitly staged removals.
