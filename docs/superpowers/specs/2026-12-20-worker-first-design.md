# Worker-first plan execution — design for approval

Base: e24da8d. Keep the Pi extension and /orchestrate. The objective is fewer paid inference credits per correctly completed plan, not more unattended retries.

## Decisions and alternatives

Selectively rebuild the controller. Incremental patching leaves toolchain-specific recovery in the execution path; starting over risks losing proven Git, process and approval safeguards. Keep those safeguards and replace the policy around them.

Chosen role policy B: the configured worker alone edits files. The stronger reviewer can also give read-only advice when the worker stalls. Review alone leaves a weak worker without help; premium implementation fallback defeats predictable delegation. No automatic model substitution or paid implementation. Use one strong binding for both modes, separate fresh sessions and distinct verdicts. Advice never counts as approval.

## User contract

Keep setup, validate, start, status, pause and resume. Setup selects models, project checks and limits without inference. Show the exact choices before launch. Accept validated JSON and standard Superpowers Markdown task headings, preserving task bodies, examples, shared constraints and order. Respect explicit dependencies. Show the mapping for confirmation; never silently drop ambiguous sections or invent acceptance criteria. Unsupported input requires corrected input or explicitly approved, metered one-time translation. Cache confirmed mappings by input and configuration identity.

Project owners supply named executable/argument arrays or scripts, not shell text extracted from the plan. Approve commands before execution. Missing required checks block before work. Explicitly approved no-check tasks report unverified and still require review. Do not infer, install or repair toolchains.

## Execution and spending

Run one ready task at a time. Persist intent before launching a child. Verify the resulting tree independently. Return bounded, redacted failure diagnostics to the worker without review. After two unsuccessful worker attempts on a task, allow one advisory session before the next attempt if enabled and funded. Include the task, relevant changes and failure evidence. Missing prerequisites and unsafe workspace changes pause instead. No automatic expansion of approved scope.

Review each logical task, not each checkbox. Send requirements, relevant constraints, the complete task diff, check results and outstanding feedback, not session history. Do not silently truncate changes. A rejection returns actionable feedback to the worker. Do not re-review identical rejected work. Existing work may be approved without a diff only after independent inspection and applicable checks. Checkpoint only the exact approved tree. Run required final checks and any explicitly required final review; do not add a second review by default.

Proposed defaults: four worker attempts, two task review sessions and one advisory session per task. Require a confirmed run-wide strong-session cap, suggesting one per task plus required final review and two spare sessions for advice or revisions. If translation is requested before the task count is known, confirm its one-session allowance first and count it against the displayed launch total. Reserve before dispatch, including retries, and persist across restart. Never start optional advice if it would consume the remaining required reviews. Pause before exceeding a limit; raising it requires explicit approval. Record usage by role and task, including failed sessions where reported. A session can include multiple provider requests: report those separately when available. Missing token/cost data is unknown, not zero. Session limits are not credit guarantees.

## Safety and migration

Preserve isolated worktrees, single-writer leases, cancellation, protected paths, structured terminal decisions and unchanged-snapshot checks. No automatic push, merge, reset, quarantine or deletion of user work. Reconcile interrupted actions conservatively; pause on uncertainty. Never restart inference on opening Pi. Version saved records; refuse incompatible runs with instructions to finish using the previous version. Never discard old records or silently reuse obsolete fallback settings.

## Cleanup sequence and acceptance

- [ ] Establish baseline and characterize generic safety behavior with fake Pi sessions.
- [ ] Introduce versioned settings, task mapping and usage records. Test ambiguous input and restart accounting.
- [ ] Route execution through bounded worker, verification, advisory and review transitions. Test rejection, no progress, budget exhaustion and stale approvals.
- [ ] Replace discovery with approved checks. Remove Swift/Xcode, environment repair, adaptive scope, fallback implementation and obsolete recovery paths from runtime, UI and tests once replacements pass.
- [ ] Update setup, status, README and acceptance guidance. Keep historical design records distinct from current instructions.
- [ ] Verify typecheck, full tests and offline Pi smoke. Exercise unrelated code and documentation fixtures without runtime changes. Golf may be an external integration test, never a runtime dependency.

Measure paid requests, tokens, completed tasks, correctness and interventions against strong-only execution on equivalent tasks before claiming savings. Live paid benchmarking requires separate permission. Module layout and test fixture choices are left to the implementer.
