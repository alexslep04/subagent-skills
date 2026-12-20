# subagent-skills

Run an approved development plan in Pi. Pick a worker and a reviewer, approve the tasks and checks, then watch progress while Pi runs one assignment at a time. The extension creates local Git checkpoints. You decide what to integrate.

This is an experimental Pi extension, not a collection of public skills. It works without Superpowers. It provides no background service, automatic push, merge or deployment.

## Install

Use Node.js 22.19 or later, Git with a configured commit identity, and the Node distribution of Pi (tested with 1.10.0). Configure the models in Pi first. Inspect packages before installing: Pi extensions run with your permissions.

From a separate trusted project, install a reviewed local checkout and restart Pi:

```sh
pi install /absolute/path/to/subagent-skills
```

To install from GitHub, replace `REVIEWED_SHA` with the full commit ID you reviewed:

```sh
pi install git:github.com/alexslep04/subagent-skills@REVIEWED_SHA
```

For a project-only install, use `pi install -l` instead. A pinned install stays at its commit: run the same install command with the new SHA, then `/reload`. If the only local change is the 40-character commit hash for `git:github.com/alexslep04/subagent-skills` in tracked `.pi/settings.json`, you can run without committing the update. Setup, validation and start check both staged and unstaged versions. The original checkout keeps your changes; the worker worktree uses the committed settings. Changes to other packages, settings or source files still require review. See [acceptance and release checks](docs/acceptance.md) for what has been exercised.

## First run

Start Pi in a trusted project folder. Use a disposable project for the first run. A clean Git baseline is required before validation and execution.

On a new project, `/orchestrate setup` asks once to initialize Git if needed and create an **empty** local commit. No file selection or staging is required. Git hooks can run; setup never changes your Git identity or pushes. The worker starts in an empty checkout. Only on this empty baseline can the chosen untracked Markdown/JSON plan, `.pi/settings.json` and `.pi/git/.gitignore` stay in the original folder without blocking execution.

Already staged files and changes in established projects are yours to handle manually. Run `git status` and review what to commit or ignore, including existing source files needed by the worker. Put private plans outside the checkout. If Git is not ready, `validate` and `start` give guidance without making a commit or requesting translation.

1. `/orchestrate setup` — choose personal model assignments. Manual selection uses no inference. Recommendations and conversational changes require consent to send model metadata and preferences. The architect and fallback are optional. Choose a project execution mode (Bounded by default). Automatic fallback requires separate approval.
2. `/orchestrate validate path/to/plan.json` — choose one methodology and approve the mapping. JSON needs no translation call. Markdown requires permission to send the plan and available check IDs to the architect or current model. The widget shows elapsed translation time. A valid translation can be reused after declining task approval; it never replaces approval. Validation does not start work.
3. `/orchestrate start path/to/plan.json` — reuse matching approval or prepare again. Check the branch, scope, roles, tools and verification commands before confirming. Omit the path to choose a plan. The worker runs in a new sibling worktree, not the source checkout.
4. `/orchestrate status` — inspect progress, stage and any blocker without calling a model. Use `/orchestrate status --details` for the worktree path, last result, full list of offending paths and deferred phases. For active checkpoints, status checks the local controller lease and recorded process tree. A dead controller and cleared child tree show **interrupted**. Ambiguous ownership or a surviving orphan shows **uncertain**; inspect before proceeding. UTC timestamps distinguish the last checkpoint from observed child output (sampled at most once per 30 seconds, without logging content). Silence alone never means a worker has died.
5. `/orchestrate pause` — request cancellation in the owning session. **Wait for `paused` before editing.** Inspect the linked worktree, not the original checkout.
6. `/orchestrate resume` — inspect the recovery proposal, changes and affected tasks before confirming. Recovery starts a fresh stage, not the old model conversation.

### Roadmaps and linked plans

Select the roadmap with `/orchestrate validate docs/plans/roadmap.md`. Use ordinary inline Markdown links such as `[Phase A](phase-a.md#tasks)` and `[Design](../specs/design.md)`. Commit the documents first. Links resolve from the file containing them. The resolver includes the whole linked document once, even for repeated anchors or circular links. It doesn't verify heading names.

Before model submission, review the list of paths and roles. The root defines scope. Linked implementation plans can supply missing check IDs; explicit root checks and configured checks take precedence. Markdown in `specs/`, `reference/` and `design/` is supporting context, not a source of check commands. Linked JSON files are checked for existence and listed by path only. Changes to the Markdown contents or link graph require fresh preparation. Fixture contents aren't read or hashed by the resolver.

- Only local inline `.md` and `.json` links are resolved. Remote URLs aren't fetched. Images, reference-style links, raw HTML and code examples aren't supported as dependency declarations.
- All such local links must resolve. Missing files, paths outside the repository, symlinks, hidden paths and common credential filenames are rejected. Don't link sensitive material. Limits: 16 files including the root and fixture paths, six link levels, 256 KiB total Markdown.
- Structured JSON plans and explicitly selected files outside the repository stay standalone.

**Stopping points:** Evidence required to leave a phase is not a prerequisite for starting that phase. For example, if A must pass a device demonstration before B, work that builds A can start without an existing demonstration. A request to start at B still requires proof that A passed.

State what can proceed independently. For example, “Build and test with fixtures now. Provision staging in parallel. Stop before live testing until the device owner approves.” The translator can propose only the independent work and list later phases and their unmet requirements as **Deferred**. Check the boundary before approving. Missing requirements or unresolved gates affecting the proposed work still block preparation. Completion applies only to the approved portion. After resolving the gate, update the plan to identify remaining work and validate again; resume does not unlock deferred tasks.

Verification is detected during preparation. For example, write “Run `node --test` after each task and at completion” in Markdown. The extension proposes a `unit` check for one recognized test runner (`node --test`, `npm test`, `pytest`, `cargo test` or `go test ./...`). Use inline backticks for the exact command. It also checks project metadata such as a package test script, pytest configuration, Cargo.toml or go.mod. Existing configured checks take precedence. Ambiguous or unknown runners are not automatically authorized. Review the commands shown before launch: scripts and tests run with your permissions.

### Workspace repair and reset

Run `/orchestrate reset` in an idle session. Each choice requires a separate confirmation. Cancel leaves the run unchanged. Reset does not start workers, change project settings or delete Git worktrees or branches.

- **Repair workspace and preserve progress** previews a misplaced Linux SwiftPM debug build at the worker root. It moves only recognized untracked output into private quarantine after checking that removing it restores the saved in-scope snapshot. Unknown files, staged output and changed work require manual inspection. Keep the quarantine until you have verified the work. Use `/orchestrate resume` to confirm fresh checks and independent review.
- **Restart current task** keeps the old workspace and creates a new one from the last reviewed commit. It resets the current task’s attempt budget and fallback, not completed tasks. Resume still checks approved resources and policy.
- **Archive run and start fresh** moves the active checkpoints, cached approval and translation to an archive in private storage. Use `/orchestrate start` separately.
- **Delete orchestration run** permanently removes those metadata files instead. Source and worker files remain available for manual recovery.

Uncertain process ownership blocks reset. Path inspection precedes binary review. Diffs above 16 MiB stop execution rather than giving a reviewer incomplete input.

### Swift and custom checks

Standard `swift test` and `swift test --package-path <dir>` checks use a package-local `.build/pi-<platform>` scratch directory to separate Linux and Windows builds. Keep `.build/` ignored. Custom commands and explicit scratch paths are not rewritten.

For a new app, put each command in the plan at the stage that needs it. For example:

```bash
swift test --package-path Packages/GolfCore
```

Later, after creating the Xcode project:

```bash
xcodebuild test -project Golf.xcodeproj \
  -scheme Golf \
  -destination "platform=iOS Simulator,id=$SIMULATOR_UDID"
```

The first proposes `unit`; the second proposes `ios`. Neither project needs to exist yet. Use `swift test` for the repository root. Without an explicit unit command, discovery looks for a single root or nested `Package.swift`. Use an explicit path for multiple packages. Xcode also accepts `-workspace Golf.xcworkspace` and destinations such as `"platform=iOS Simulator,name=iPhone 16"`. Use the flag order shown, simple names, and repository-relative paths without symlinks. Conflicting commands for the same ID require manual configuration.

**Custom commands:** Run `/orchestrate setup` and open the project-specific `settings.json` path printed at completion (not the repository's Pi settings). Edit its `checks` object, preserving other settings. For example:

```json
{
  "checks": {
    "unit": { "executable": "swift", "argv": ["test", "--package-path", "Packages/GolfCore"] },
    "integration": { "executable": "dotnet", "argv": ["test", "Integration.Tests"] }
  }
}
```

Use those IDs in task `checks` or `finalChecks`. Configured IDs win independently. Arguments are literal, not shell commands. Only the exact Xcode simulator destination shown above substitutes an environment variable. Set `SIMULATOR_UDID` to a simulator UUID before launching Pi on macOS; list devices with `xcrun simctl list devices available`.

**Validation is not execution.** You can validate on Windows. Missing required tools or simulator configuration block start, not plan approval. Install the tools on PATH or set up and validate on a compatible Mac with Xcode. Readiness does not run tests or prove a device is installed. Worktree-relative executables, project contents and simulator availability are verified at execution. Empty stages are skipped, not passed.

Example structured plan for a repository with a Node test suite:

```json
{
  "tasks": [{
    "id": "trim",
    "requirements": "Trim leading and trailing spaces when normalizing a display name. Verify with `node --test`.",
    "acceptance": ["Internal spaces are preserved", "Whitespace-only input becomes an empty string"],
    "scope": ["src/name.js", "test/name.test.js"],
    "dependsOn": [],
    "checks": ["unit"]
  }],
  "finalChecks": ["unit"],
  "completion": ["The full test suite passes"]
}
```

Scope entries are literal repository-relative paths or directories, not globs. Empty check arrays mean **no automated checks** at that stage. Make dependencies and verification explicit. Only select checks that can run in a fresh worktree.

## Execution and trust

Agents can write in ordinary language. The extension uses **native tool actions**, not the wording of replies, to record decisions. Use tool-capable models. Setup recommendations use `suggest_models` and Markdown preparation uses `submit_plan`. Both proposals are validated before user approval. No additional model is called to reformat replies. Manual setup and structured plan imports remain available without these calls.

Workers, revisions and fallbacks need no success action. The controller checks the Pi lifecycle and model identity, inspects the Git diff, and runs approved checks. Reviewers use `approve_task`, `request_changes`, `request_evidence`, `ask_architect` (when offered) or `report_blocker` as their last tool action. Only one successful decision from the assigned reviewer on the checked snapshot counts. A worker can also signal `report_blocker` with a short, non-sensitive explanation, but cannot approve work. These private tools are not installed in the supervising session.

### Execution modes

Choose the mode in `/orchestrate setup` after model selection. It is saved in project settings as `executionMode`, shown at launch and recorded in the run. Existing settings and checkpoints default to **bounded**.

- **Bounded:** The listed file and directory scope is enforced. An initial attempt plus two revisions shared across failed checks and requested changes. An explicitly enabled fallback gets one additional attempt.
- **Autonomous:** No fixed attempt cap while improving. Three consecutive attempts without a new best result switch to the approved fallback or stop if none is authorized. Three stalled fallback attempts stop for intervention. The next approved task starts with the original worker and fresh counters. More model calls can increase cost.

**Adaptive autonomy.** In autonomous mode the planned paths are guidance, not a complete file inventory. Workers may add supporting tests, helpers or documentation, or modify ordinary project files. The controller highlights all additional paths for review. The reviewer can request cleanup or revisions. The complete snapshot must pass the approved task checks and receive independent approval before a local checkpoint. Approval is specific to that tree; it never changes the plan, grants a directory permission or skips the next task's review.

Extra paths require at least one approved task check. Inferred changes must be regular non-executable text files (up to 128 files, 2 MiB total). Deletions, links, binary content, hidden paths, recognized secrets, plan sources, explicitly referenced verification scripts and protected automation or configuration files are not inferred. These checks reduce risk, not a sandbox: run only on trusted projects.

Workers and reviewers can ask an engineering question with `ask_architect`. The configured architect, or a fresh read-only reviewer session if unset, can advise but cannot edit, approve, run commands or expand permissions. A configured architect also advises after repeated stalls and on changes to existing files beyond the planned paths. The controller returns the advice to a worker or a fresh independent review. A missing terminal decision gets one automatic read-only retry; a genuine safety blocker still stops execution.

Progress means passing more of the task's ordered checks, or fewer failures at the same check without reducing the test total. The first failure sets a baseline and counts as one stall. The controller recognizes common XCTest, Node/TAP, Jest and pytest summaries. Unknown formats still use check exit codes. Repeating the same result, changing files or cycling between checks and review does not reset the counter. Test summaries never make a failed check pass. Explicit blockers, toolchain failures, protected changes and final verification failures still stop execution.

For an unchanged bounded run exhausted by a failed check or an autonomous run stalled on checks, use `/orchestrate resume`. **Retry verification only** keeps the original limit and stall count. Success still requires independent review; neither another failed check nor a rejected review grants more implementation attempts. **Continue in autonomous mode** requires confirmation and authorizes additional revisions for this run only. An exhausted review instead resumes with the requested changes; there is no check-only shortcut. Project defaults, approved models, fallback permission and check policy do not change.

**No changes:** A settled worker that leaves no task diff is not automatically blocked. Without nonempty regular tracked files in scope (excluding Git housekeeping files), the attempt counts as no progress. The controller supplies corrective feedback and follows the same retry, stall and authorized fallback limits. Repeating a rejected tree sends the findings back for revision, not another chance at approval. An explicit blocker still stops immediately.

Existing files are candidates, not proof of completion. The controller runs the approved task checks and requires the independent reviewer to inspect the existing implementation against the acceptance criteria. With no configured checks, the review receives an explicit verification-not-executed notice. A no-diff approval records the existing commit without creating an empty one. Final verification still applies.

For older runs stopped with “Worker finished with no changes to review”, use `/orchestrate resume` on the unchanged workspace. Inspect the proposal before confirming. The empty attempt is counted once, not replayed. Additional attempts beyond the original limit require explicit authorization.

A fresh read-only reviewer checks the actual work after checks pass. Each approved snapshot gets a local checkpoint; final checks and any required branch review follow. `complete` means ready for your inspection, not merged. Review the branch and handle any push, merge and worktree cleanup yourself.

**A worktree is not a sandbox.** Workers have shell and file tools. They and your checks can access files, credentials and the network with your OS permissions. Reviewers get read, grep, find and ls; read access is not confined to the checkout. Plans, instructions, source, diffs and evidence can reach selected providers. Never include secrets in settings, commands or plans. Pi's agent directory contains `subagent-skills/models.json` and repository-specific settings, approvals and current/previous checkpoints under `subagent-skills/runs/`. Protect this directory; it can contain sensitive project data.

**Interrupted workers:** Autonomous resume can keep eligible project files from an interrupted assignment or a matching legacy scope stop. Confirm fresh verification and independent review, without moving the files or restarting the worker. Use `/orchestrate resume` to inspect recovery. In-scope edits can proceed to fresh checks and independent review after confirmation, not straight to approval. A previous task's broad directory alone need not block an explicitly assigned new file when the reviewed commit and prior change inventories rule out overlap. Changes to prior work still require inspection. An unchanged interrupted assignment remains consumed and uses the existing retry and fallback limits.

In bounded mode, when the only drift is up to 16 unexpected untracked regular files outside the interrupted task's scope, resume can offer **Quarantine unexpected files**. Check the listed paths. The controller proves their removal restores the saved Git tree in a temporary index, then rechecks after confirmation. It moves only those files into a private quarantine folder, preserving relative paths. Keep the displayed backup until you verify your work. Tracked or staged changes, ambiguous paths, links and uncertain ownership cannot use this shortcut. A separate confirmation is required to launch anything. Cancelling that second prompt leaves the files safely quarantined.

Keep Pi open. Ordinary input and shell shortcuts are guarded during execution, but other extensions, slash commands and external processes can bypass those hooks. Use one Pi agent directory for all sessions in the repository. Startup does not resume work. Shutdown requests cancellation; hard kills may leave descendants. If cleanup, ownership, history or edit impact is uncertain, stop and inspect manually. Do not delete locks or reset the worktree to force a restart.

Swift on Windows can leave a test resource bundle's `Info.plist` next to `Package.swift`. Only an untracked, unstaged Swift test plist matching the generated metadata format and a byte-identical copy under `.build/out/Products/<configuration>/<test-bundle>.bundle/` or its platform-specific scratch equivalent is excluded from review snapshots and commits. The file stays on disk. Tracked files, app plists and unmatched output still undergo normal scope checks.

For a previous “Worker changed unapproved paths” block, leave the worktree and build output intact. Update the extension in the original checkout, reload Pi and run `/orchestrate resume`. If the duplicate is verified and only approved edits remain, inspect the recovery proposal. Confirming reruns checks and independent review without restarting the worker or resetting the revision budget. Do not approve a proposal you don't recognize.

**Environment preflight:** Before reserving an implementation worker, the controller checks the task's host executables and known toolchain requirements without building project code. If unavailable, fix the host and use `/orchestrate resume` to recheck the pending assignment. A preflight never consumes a worker attempt or counts as a passed check.

**Windows Swift:** The controller reads current user/machine settings and looks for the SDK and runtime matching the installed toolchain. Only Swift verification subprocesses receive the adjusted `SDKROOT` and `PATH`. It never replaces an absolute compiler pin, rewrites system settings or changes the worker shell. A stale parent environment alone no longer requires restarting Pi.

**Retry verification:** Swift startup failures can retry once if refreshed settings differ. A recognized corrupt or locked SwiftPM cache can retry once in a fresh package-local scratch directory for standard commands. Existing caches are not deleted. Retries require unchanged work and the same executable. Persistent infrastructure failures and unexplained Swift test exits pause without advancing attempts, stalls or fallback. Identified compiler errors and failed assertions still count as implementation failures. Pi keeps bounded diagnostics, not full logs or environment values. Keep credentials out of check messages and blocker reasons.

After repairing the environment, use `/orchestrate resume` to confirm rerunning the approved checks on the unchanged snapshot. This also works on older runs where a failed task check exhausted implementation attempts. A verification-only retry does not grant extra attempts. Success still requires the usual review. Changed work, review rejection and uncertain process cleanup cannot use this shortcut.

**Worker blockers:** Inspect the workspace shown by `/orchestrate status --details` and resolve the concern first. Older runs do not retain the original explanation. For unchanged, in-scope edits with approved checks, use `/orchestrate resume` → **Retry verification only** and confirm separately. Cancel if unsure. Failed verification stops without a worker retry. Success returns to normal independent review and execution. Reviewer blockers cannot be cleared this way.

**Verification evidence:** Successful approved checks can attach bounded test counts and named passes to the reviewed snapshot. Only recognized runner formats and simple identifiers are retained; raw output, arbitrary test descriptions and worker claims are not proof. A missing name is not a failed test. Reviewers still inspect the implementation and test assertions.

When only a named result is missing, reviewers use `request_evidence` with a bare test identifier. The controller repeats the approved checks once on the unchanged snapshot, without changing command arguments or spending a worker attempt. Only a successful check set reporting that exact name goes back for independent review. Missing results, repeated requests and failed refreshes pause rather than demanding edits. Code and test defects still require `request_changes`.

For older exhausted no-progress runs, `/orchestrate resume` may offer **Refresh named evidence and review** when the saved reviewer explicitly requested proof for one recognizable test and stated no edits were needed. Confirm only after inspecting the finding. The snapshot, permissions and attempt limits must still match; this does not approve the task.

**Reviewer blockers:** Reviewers use `request_changes` for actionable defects and missing tests. When access, missing context or a human decision prevents safe review, `report_blocker` requires a brief non-sensitive reason. Status shows a sanitized line; legacy checkpoints cannot recover the original explanation.

Inspect and resolve the concern before choosing `/orchestrate resume` → **Retry independent review**. For an unchanged task or final snapshot with matching verification evidence, this opens a fresh read-only review without repeating implementation or checks. It preserves prior review feedback, attempts and stalls. A retry never counts as approval. Changes requested by the new reviewer follow the usual revision limits.

After two consecutive blockers on the same review, **Choose another reviewer** is available if Pi has a different eligible model in scope. The configured reviewer, worker and fallback models are excluded as alternatives. Confirm sharing workspace access and review context with the selected provider for one session only. This does not change saved roles or authorize another automatic retry.

If a review session fails or finishes without a decision, use `/orchestrate resume` to confirm a new reviewer session on the unchanged checked snapshot. This includes older `review failed; inspect provider, executable or workspace` errors. No worker is repeated just to retry review. A changed snapshot, explicit blocker or uncertain process cleanup cannot use this shortcut.

For older runs blocked with `implement failed; inspect provider, executable or workspace`, `/orchestrate resume` can offer to verify existing edits if the original branch and HEAD are intact, approved checks exist, and the changes are confined to the unapproved task. Inspect the diff before confirming. This does not assume the previous worker succeeded or restore its conversation.

Edits confined to the active task require fresh checks and review. Earlier approvals remain historical. Edits affecting approved tasks or unknown scope, changed instructions or plans, exhausted attempts and blocked runs may require manual reconciliation; there is no automatic rebase, override or in-place replacement of an unfinished plan. Restore approved inputs if appropriate, or preserve the current work and prepare a separate clean checkout after verifying processes have stopped.

## Methodology handoff

Choose `plan-only` for built-in stage instructions or an explicit structured plan with `implement`, `review`, `reReview` on tasks and optional `finalReview` at plan level. Do not combine a coordinator workflow with the extension. Resolve human decisions, unsupported gates and ambiguous review cadence before starting.

The adapter recognizes the Superpowers v7.1.0 `subagent-driven-development` skill and its sibling final reviewer. It loads stage templates, not the outer delegation loop. A custom Pi skill named `orchestrate-NAME` can supply `implementer-prompt.md`, `task-reviewer-prompt.md`, `re-review-prompt.md` and optionally `final-review.md` alongside its `SKILL.md`. Child sessions disable automatic extensions, skills, context files and MCP. Models requiring extension-only providers may be unavailable there. Scripted template routing does not establish live model compliance.

## Development

Run `npm ci`, `npm test`, `npm run typecheck` and `npm run smoke` in the source checkout. The smoke test installs into a temporary Pi profile and uses scripted loopback responses. No provider credentials are required. The development checkout pins Superpowers for contributors; it is not a runtime dependency. The job application agent is deferred to a separate project.
