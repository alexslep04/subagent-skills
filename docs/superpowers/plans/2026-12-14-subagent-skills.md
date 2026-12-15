# Subagent Skills v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run a confirmed implementation plan through separate Pi worker and reviewer sessions, with bounded revisions, observable progress and safe recovery.

**Architecture:** A thin foreground extension drives a persisted, deterministic state machine. The runner executes one requested effect at a time through Pi, Git or an approved check command. Structured input works without any planning package; preparation translates other plans into that same contract.

**Tech Stack:** Pi 1.10.0, TypeScript, Node.js 22.19+ (local 24.11.1), Node test runner, Git CLI; Windows first. Use Node built-ins for runtime infrastructure.

**Spec:** [Approved design](../specs/2026-12-14-subagent-skills-design.md)

## Global Constraints

- No public skills, service, general-purpose delegate tool, implicit paid launches, automatic push or merge. No hardcoded models, mandatory methodology or inference for status.
- One run per repository, one live assignment at a time. One initial worker attempt plus two revisions shared across check failures and review rejections. At most one fallback, off by default.
- Test in disposable Git repositories, not this checkout. Scripted tests require no credentials or network. Ask before live inference. Never use a dirty worktree as a baseline or sweep unrelated edits into commits.
- Before coding, use an isolated worktree. Read installed Pi documentation and examples in full for the integration being changed, following related references: `docs/{extensions,packages,cli,cli-integration,json,models,skills,security}.md`, `examples/extensions/{subagent,commands.ts,status-line.ts,model-status.ts}` and the SDK examples if using its APIs. Verify actual installed types rather than guessing. Keep Superpowers a development resource only.
- Run tasks in order. Use `import type` and explicit `.ts` paths in Node tests. Each slice ends in a testable deliverable and a review point. **Proposal for this build:** stop at slice boundaries if the user wants to push the reviewed development branch. This is a manual handoff, not a new extension command or a remote write. For the product itself, the approved baseline allows manual pause and push. A possible follow-up is a user-selected “pause after this task” marker in the prepared plan: consume it once after a successful checkpoint, show the branch and SHA, and wait for explicit resume. Do not implement scheduled stops or remote writes as part of this baseline.

## Review Focus

- A split UTF-8 record, retry or premature EOF must never turn partial text into approval (T1).
- Windows process trees can outlive Pi; never mark paused on an unverified cancellation (T2).
- A linked worktree or second Pi window must not bypass ownership (T5).
- A crash between Git commit and durable state must not create another commit or skip review (T6).
- A changed reviewer template or manual edit after approval must not silently reuse stale evidence (T7, T9).

---

## File map and conventions

`src/protocol.ts` validates Pi output; `src/process.ts` owns child lifetime; `src/pi.ts` selects resources. `src/loop.ts` decides the next effect, `src/run.ts` performs it, `src/store.ts` owns persistence/locks, `src/git.ts` owns snapshots, `src/recover.ts` reconciles them. `src/setup.ts` and `src/prepare.ts` own configuration and plan translation. `extensions/orchestrate.ts` binds commands and `src/view.ts` formats events. Tests live in `test/`; reusable executable fixtures live under `test/fixtures/`. Each test snippet names the required cases and assertions; implement its named fixtures locally unless shared explicitly. Use strict assertions from `node:assert/strict`. No generated product files in this planning commit.

## Slice A — Prove delegation without a live account

### Task 1: Parse a completed Pi assignment

**Files:** Create `package.json`, `tsconfig.json`, `src/protocol.ts`, `test/protocol.test.ts`.

**Interfaces:** `readResult(stdout: AsyncIterable<Uint8Array>, expected: AssignmentKey): Promise<Result>`. `AssignmentKey = {runId:string; taskId:string; attemptId:string; stage:'implement'|'review'|'final'; snapshot:string}`. `Result` carries the matching key and either worker `done` with evidence, reviewer `approved`, `changes_requested` with nonempty feedback, or `blocked` with reason. Throw on protocol violations.

- [ ] Add private development scripts `test` (`node --experimental-strip-types --test test/*.test.ts`) and `typecheck` (`tsc --noEmit`), ESM, explicit `.ts` imports, erasable syntax, strict NodeNext, dev dependencies TypeScript and Node types. Track `package-lock.json`; ignore `node_modules/` in `.gitignore`. Use `npm install` in the implementation worktree only.
- [ ] Write cases for a retry ending in valid approval, wrong key/stage, empty feedback, aborted/length/error stops, missing settlement, invalid JSON and a UTF-8 feedback string split inside a multibyte character including U+2028.
```ts
assert.deepEqual(await readResult(splitBytes(retryThenApproval), key), approved);
for (const bad of invalidStreams) await assert.rejects(readResult(splitBytes(bad), key));
```
- [ ] Run `node --experimental-strip-types --test test/protocol.test.ts`; expect missing protocol module.
- [ ] Implement LF framing with optional CR, stream decoding, final assistant `message_end` after the last retry, successful stop, non-aborted `agent_settled` and clean EOF. Never use text deltas or `agent_end` alone. Reject mismatched keys and verdicts; keep diagnostic output out of results.
- [ ] Repeat test; expect zero failures. Run `npm run typecheck`; expect exit 0.
- [ ] `git add .gitignore package.json package-lock.json tsconfig.json src/protocol.ts test/protocol.test.ts && git commit -m 'Validate settled Pi assignment results'`

### Task 2: Launch and stop isolated sessions

**Files:** Create `src/process.ts`, `src/pi.ts`, `test/fixtures/child.mjs`, `test/process.test.ts`.

**Interfaces:** `runProcess(spec: ProcessSpec, signal: AbortSignal, hooks: ProcessHooks): Promise<Exit>` takes executable, argv, cwd, stdin, child identity and stream callbacks; `Exit` includes code, signal and confirmed tree termination. `launch(job: Job, signal: AbortSignal, hooks: ProcessHooks): Promise<Result>` consumes T1. Job holds key, exact model binding, workspace, trusted resource paths, prompt and tool policy.

- [ ] Write a child fixture that records argv, emits scripted JSONL, can exit nonzero after valid output, or starts a long-running grandchild. Include cwd with spaces, missing model, injected fake provider and denied reviewer write/MCP tests.
```ts
assert.equal(reviewArgs.includes('--no-mcp'), true);
assert.deepEqual(reviewTools.sort(), ['find','grep','ls','read']);
await assert.rejects(nonzeroAfterApproval());
assert.equal(await grandchildAliveAfterCancel(), false);
assert.equal((await uncertainCleanup()).state, 'recovery-required');
```
- [ ] Run `node --experimental-strip-types --test test/process.test.ts`; expect missing launcher.
- [ ] Implement shell-free child invocation, including a direct Node entrypoint rather than shell interpolation for Windows shims. Use explicit provider/model and thinking, `--mode json --no-session`, disable discovery of unrelated resources/context/MCP and opt in only approved resources. Preflight exact model resolution in the child environment; fail closed on mismatch. Feed assignments over stdin. Drain both streams and require successful process close in addition to T1.
- [ ] Implement cancellation for checks and agents: track identity on spawn, verify process tree termination on Windows and process-group cleanup on POSIX. When identity or cleanup cannot be verified, report recovery required. Do not kill by process name alone.
- [ ] Repeat test on Windows; expect zero failures and no fixture children left. Stop here if actual process-tree control cannot meet the spec.
- [ ] `git add src/process.ts src/pi.ts test/fixtures/child.mjs test/process.test.ts && git commit -m 'Run isolated Pi jobs with verified cancellation'`

### Task 3: Demonstrate worker, check, review, revise and advance

**Files:** Create `src/loop.ts`, `test/loop.test.ts`.

**Interfaces:** `initial(plan: Plan, roles: Roles): State`, `next(state: State): Effect`, `apply(state: State, outcome: Outcome): State`. Plan v1 uses the spec's prepared record fields, including ordered tasks, check IDs and optional final review. Roles bind worker/reviewer and optional architect/fallback to exact models. Effects: implement, check, review, checkpoint, final-check, final-review, blocked, complete. Outcomes include T1 results, check classifications and committed snapshot IDs.

- [ ] Test the following scripted outcomes and assert exact effect order, plus cases for rejected fallback, stale responses, provider failure, invalid verdict, failed final review and no available dependency.
```ts
assert.deepEqual(trace(twoTasks, ['done','fail','done','pass','changes_requested','done','pass','approved','saved']).slice(0,10),
 ['worker:A','check:A','worker:A','check:A','review:A','worker:A','check:A','review:A','checkpoint:A','worker:B']);
assert.deepEqual(exhaustedWorkers(false), ['worker','worker','worker','blocked']);
assert.deepEqual(exhaustedWorkers(true), ['worker','worker','worker','fallback','blocked']);
```
- [ ] Run `node --experimental-strip-types --test test/loop.test.ts`; expect missing loop.
- [ ] Implement pure transitions, ordered dependency selection, role-specific feedback, snapshot matching, independent re-review and a single required final review if selected. Infrastructure and ambiguity block rather than consume automatic revisions. Only completed checkpoints unlock dependent tasks. Require final checks before complete.
- [ ] Repeat test; expect zero failures, including fallback success followed by a fresh reviewer even when model IDs match.
- [ ] `git add src/loop.ts test/loop.test.ts && git commit -m 'Route deterministic bounded implementation cycles'`

**Slice gate:** `npm test && npm run typecheck` exits 0. Review transitions and Windows cleanup before adding persistence.

## Slice B — Make unattended work recoverable

### Task 4: Bind review to actual isolated Git changes

**Files:** Create `src/git.ts`, `test/fixtures/repo.ts`, `test/git.test.ts`.

**Interfaces:** `openWorkspace(root:string, runId:string): Promise<Workspace>`, `inspect(ws:Workspace, base:string): Promise<Snapshot>`, `checkpoint(ws:Workspace, approved:Snapshot): Promise<string>`. Snapshot records baseline, HEAD, full tree identity, changed paths and diff including nonignored untracked files. Shared fixture `repo(): Promise<WorkspaceFixture>` creates a temporary repository and local test identity.

- [ ] Write tests for dirty/unborn source, new files, prior worker commits, drift after review, unexpected out-of-scope edits and unchanged original checkout.
```ts
assert.ok(snapshot.paths.includes('added.txt'));
assert.equal(await checkpoint(ws, alreadyCommitted), alreadyCommitted.head);
await assert.rejects(checkpoint(ws, stale), /changed/);
assert.equal(await originalHead(), baseline);
```
- [ ] Run `node --experimental-strip-types --test test/git.test.ts`; expect missing Git module.
- [ ] Implement a unique local branch and linked worktree per run. Use a temporary index for complete tree comparisons without mutating the user's index. Require approval of scope, recompute snapshot immediately before committing, verify resulting tree/ancestry and reuse a matching existing commit. Do not stage arbitrary unrelated paths. No remote writes, destructive resets or automatic worktree removal.
- [ ] Repeat test; expect zero failures and original branch untouched.
- [ ] `git add src/git.ts test/fixtures/repo.ts test/git.test.ts && git commit -m 'Isolate execution and checkpoint the exact reviewed tree'`

### Task 5: Persist attempts and exclude competing controllers

**Files:** Create `src/store.ts`, `test/store.test.ts`.

**Interfaces:** `openStore(userDir:string, root:string): Promise<Store>` exposes `claim():Promise<Lease>`, `read():Promise<RecordV1|null>`, `save(lease:Lease,record:RecordV1):Promise<void>`, `release(lease:Lease):Promise<void>`. Record includes T3 state, T4 workspace, phase, effect intent/result, attempt reservations, selected input fingerprints, process identity and evidence references.

- [ ] Test concurrent claims via T4 linked paths, wrong-owner writes, interrupted replace, corrupted current and previous files, and read-only status.
```ts
assert.equal((await Promise.allSettled([main.claim(), linked.claim()])).filter(x=>x.status==='fulfilled').length, 1);
assert.equal((await recovered.read())?.phase, 'interrupted');
await assert.rejects(unrecoverable.read(), /corrupt/);
```
- [ ] Run `node --experimental-strip-types --test test/store.test.ts`; expect missing store.
- [ ] Key by canonical Git common directory. Use restricted per-user storage, atomic exclusive ownership and same-directory atomic snapshot replacement with last valid predecessor. Fail closed on unknown ownership. Recovery from predecessor always needs reconciliation, never automatic launch. No credentials, full transcripts or unredacted tool output.
- [ ] Repeat test; expect zero failures across concurrent processes, not just mocked handles.
- [ ] `git add src/store.ts test/store.test.ts && git commit -m 'Persist run intents and serialize repository writers'`

### Task 6: Execute one effect at a time and reconcile crash windows

**Files:** Create `src/run.ts`, `src/recover.ts`, `test/run.test.ts`.

**Interfaces:** `drive(run:RunContext, signal:AbortSignal):Promise<State>` connects T2–T5 via injectable effect adapters. `reconcile(record:RecordV1, actual:Observed):Recovery` returns `continue`, `inspect`, `reprepare` or `blocked` with reason and proposed next effect. Observed includes process identity/liveness, current inputs and T4 snapshot. Never perform inference in reconcile.

- [ ] Add fault injection before spawn, after reservation, during checks and immediately before/after Git commit. Use T2's scripted child and T4 real Git fixture.
```ts
assert.equal((await crashAfterCommitThenResume()).commitCount, 1);
assert.equal(reconcile(record, liveOrphan).kind, 'blocked');
assert.equal(reconcile(record, changedPlan).kind, 'reprepare');
assert.equal((await interruptedFallback()).remainingFallback, 0);
```
- [ ] Run `node --experimental-strip-types --test test/run.test.ts`; expect missing runner.
- [ ] Persist intent and reserve attempts before launch, then record child identity and outcome. Execute only confirmed check argv in the worktree; distinguish failed tests from missing executables. Pass reviewer the approved instructions, real diff and check evidence. Compare tree at checks, review and commit. Treat shutdown as cancellation; do not schedule during pause. Reconcile commit intent against HEAD/tree before advancing. Never replay uncertain actions. Quota/provider failures stop scheduling.
- [ ] Repeat test; expect zero failures. Demonstrate two scripted tasks finishing via real subprocesses with failed check and rejected review corrected, then a required final review.
- [ ] `git add src/run.ts src/recover.ts test/run.test.ts && git commit -m 'Drive recorded effects and reconcile interrupted actions'`

### Task 7: Preserve edits without erasing approved history

**Files:** Modify `src/recover.ts`, `src/run.ts`, `test/run.test.ts`.

**Interfaces:** `affected(plan:Plan, paths:string[]):string[] | 'unknown'` maps changed paths to recorded task scope plus transitive dependents. Extend `Recovery` with affected IDs, invalidated evidence and confirmation requirements. Include task path scope and actual touched paths in the persisted impact index.

- [ ] Write tests for paused edits to current task only, changed shared files, unknown impact and resume with no checkpoint.
```ts
assert.deepEqual(affected(planABC, ['src/a.ts']), ['A','B']); // B depends on A, C independent
assert.equal(affected(planABC, ['unknown.cfg']), 'unknown');
assert.deepEqual(afterEdit.history, beforeEdit.history);
assert.equal(afterEdit.canReuseCurrentVerdict, false);
```
- [ ] Run `node --experimental-strip-types --test test/run.test.ts`; expect missing impact calculation.
- [ ] Preserve edits and immutable historical approvals. On changed current work require fresh checks/review; on overlap with approved tasks present impact and block until reconciled. Require broader checks for unknown scope. Never auto-reset attempts or resume on startup. Report absent checkpoints without creating runs.
- [ ] Repeat test; expect zero failures and no discarded edits.
- [ ] `git add src/recover.ts src/run.ts test/run.test.ts && git commit -m 'Revalidate changed work while retaining approved snapshots'`

**Slice gate:** `npm test && npm run typecheck` exits 0. Inspect interrupted fixture branch history, workspace and event records for accidental replays or private data.

## Slice C — Configure models and import real plans

### Task 8: Personal model selection and project setup

**Files:** Create `src/setup.ts`, `test/setup.test.ts`.

**Interfaces:** `setup(ctx:SetupContext):Promise<Settings|null>` consumes injected catalog, scoped models, picker, recommendation callback and user/project storage; returns approved Roles, project check argv and fallback opt-in. `resolve(binding:Binding,catalog:Binding[]):Binding` requires exact provider/model/thinking support.

- [ ] Test manual mode, opt-in recommendation, natural-language edits, ambiguous aliases, optional architect, reuse of one model, cancellation, new project reusing defaults and unavailable old IDs.
```ts
assert.equal(manual.inferenceCalls, 0);
assert.equal(cancelled.writes, 0);
assert.equal(ambiguous.saved, false);
assert.equal(newProject.roles.worker.id, prior.roles.worker.id);
```
- [ ] Run `node --experimental-strip-types --test test/setup.test.ts`; expect missing setup.
- [ ] Use scoped models when present, otherwise available chat models. Send only allowlisted metadata to the approved active model. Explain uncertainty, validate proposed changes and show final confirmation before saving personal defaults separately from project settings. Do not infer zero cost from missing metadata. Never silently substitute a missing binding.
- [ ] Repeat test; expect zero failures and no credentials in prompts or settings.
- [ ] `git add src/setup.ts test/setup.test.ts && git commit -m 'Configure reusable Pi model assignments and project checks'`

### Task 9: Prepare and validate without competing workflows

**Files:** Create `src/prepare.ts`, `test/prepare.test.ts`, `test/fixtures/plan.md`.

**Interfaces:** `prepare(input:PreparationInput):Promise<Plan>` uses T3 Plan, T8 Settings, source, selected resources, consent callbacks and cached approval; `validate(plan:Plan, settings:Settings):Issue[]` is pure. Use content fingerprints, not filenames or timestamps alone.

- [ ] Test duplicate IDs, cycles, missing dependencies/criteria, unapproved commands, unsupported gates, structured input, no methodology, multiple packages, modified selected template and unmodified plan after unrelated installation.
```ts
assert.equal(reused.translationCalls, 0);
assert.equal(changedReviewer.needsConfirmation, true);
assert.equal(unrelatedInstall.needsConfirmation, false);
assert.equal(superpowers.taskReviewers.length, 1);
assert.ok(superpowers.finalReview);
```
- [ ] Run `node --experimental-strip-types --test test/prepare.test.ts`; expect missing preparation.
- [ ] Discover current resources per new plan, prioritize explicit references and require one confirmed selection or plan-only mode. Preserve source. Use internal translation prompt with architect or explicitly approved active model only if needed. Show task mapping, scope, checks, instruction sources, completion conditions and blockers. Reuse unchanged approval; never replace a live run. Do not import a second coordinator or change methodology criteria. Use minimal plan-only assignment instructions. Validate even structured input and require explicit approval of any new verification command.
- [ ] Repeat test; expect zero failures. Compare one pinned Superpowers plan and a plain Markdown plan manually for task, re-review and final review fidelity.
- [ ] `git add src/prepare.ts test/prepare.test.ts test/fixtures/plan.md && git commit -m 'Prepare confirmed methodology-neutral execution records'`

**Slice gate:** `npm test && npm run typecheck` exits 0. Inspect the two execution mappings; unsupported interactive requirements must surface before launch.

## Slice D — Ship the foreground extension

### Task 10: Bind the six commands, live widget and lifecycle

**Files:** Create `extensions/orchestrate.ts`, `src/view.ts`, `test/extension.test.ts`; modify `package.json`, `package-lock.json`.

**Interfaces:** default export `(pi:ExtensionAPI):void`, `render(state:State, events:SafeEvent[]):string[]`. Register one `orchestrate` command with setup/validate/start/status/pause/resume; connect T5–T9 to real Pi hooks. Expose only the extension in the package manifest. Use host dependencies as `*` peers with matching pinned development dependencies; do not bundle Pi.

- [ ] Test fake Pi command registration and lifecycle with a controllable pending worker, shutdown, reload, switching sessions, duplicate start, conflicting input and status from a second reader.
```ts
assert.deepEqual(commandNames, ['orchestrate']);
assert.equal(await pausedDuringWorker(), 'paused');
assert.equal(reopened.launches, 0);
assert.equal(status.inferenceCalls, 0);
assert.ok(!rendered.includes('SECRET_FIXTURE'));
```
- [ ] Run `node --experimental-strip-types --test test/extension.test.ts`; expect missing extension.
- [ ] Wire setup to T8 and both validate/start to T9. Missing settings direct to setup. Show launch confirmation with exact roles, tools, checks, branch, fallback and scope. Return control to Pi while T6 runs. Render progress, model, stage, revision, inactivity and a bounded redacted event trail. Keep status/pause available; guard own commands, ordinary prompts and shell interactions where supported. Pi extension commands bypass ordinary input hooks: do not claim universal interception. On shutdown request pause; on startup offer inspection only. Resume via T6–T7 with confirmation and visible worktree path.
- [ ] Repeat test; run `npm run typecheck`; expect both exit 0. In disposable Pi session verify the terminal responds to status and pause while a scripted job is running.
- [ ] `git add extensions/orchestrate.ts src/view.ts test/extension.test.ts package.json package-lock.json && git commit -m 'Expose six foreground orchestration actions and live progress'`

### Task 11: Verify installation and document operating limits

**Files:** Create `test/package.test.ts`, `docs/acceptance.md`; modify `README.md`, `package.json`, `package-lock.json` as needed for distribution. Preserve existing README edits; stage only reviewed hunks.

**Interfaces:** consume T10 manifest and command; acceptance instructions cover exported behavior only. No new public APIs.

- [ ] Write a package test against `npm pack --dry-run --json` in an isolated fixture. Verify installation instructions and manifest match the shipped entrypoint.
```ts
assert.ok(files.includes('extensions/orchestrate.ts'));
assert.ok(files.includes('src/prepare.ts'));
assert.ok(!files.some(path => /^(?:\.pi|skills|test)\//.test(path)));
assert.ok(readme.includes('/orchestrate resume'));
```
- [ ] Run `node --experimental-strip-types --test test/package.test.ts`; expect missing install/usage documentation or unexpected files.
- [ ] Restrict published files to the extension and runtime sources plus documentation. Document Git and local installs, six actions, tool trust, manual push/merge, recovery limits, supported methodology handoff and no background service. Include a real Pi checklist for Windows process cleanup, scope discovery, manual edits and crash recovery.
- [ ] Run `npm test && npm run typecheck && git diff --check`; expect exit 0. With a temporary Pi agent directory and disposable repository, exercise local installation without Superpowers and then with the pinned package. With consent, smoke-test real model tool use and independent review; confirm no duplicate reviewers. Test pinned Git install from an available reviewed commit; if unavailable record it as a pending release gate, never push to satisfy a test.
- [ ] `git add test/package.test.ts docs/acceptance.md package.json package-lock.json && git add -p README.md && git commit -m 'Verify clean installation and document foreground recovery'`

**Final gate:** review the full branch against the spec, record evidence and any unrun live checks, and hand the branch to the user. Do not publish or merge automatically.
