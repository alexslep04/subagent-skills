# Acceptance and release checks

Use a disposable Git repository with a baseline commit, a temporary Pi agent directory and no real credentials. Never point a smoke test at a working product repository. Start from a reviewed checkout with Node.js 22.19+, npm, Git and Pi 1.10.0. On Windows, process verification requires Windows PowerShell, CIM and `taskkill`.

## Scripted checks from the source checkout

```sh
npm ci
npm test
npm run typecheck
npm pack --dry-run --json
npm run smoke
npm run smoke -- /absolute/path/to/pinned-superpowers
```

For the second installation use a trusted Superpowers v7.1.0 checkout at `522986dabe61efd8bee711a6ffe30df679cf6195`. Confirm the commit before passing its path. The smoke harness creates its own profile, repository and loopback HTTP fixture, installs the local package through Pi, then drives the real CLI over RPC. It uses dummy credentials and scripted responses, not a live model.

- Check that the packed file list contains only package metadata, README, this guide, runtime sources and `extensions/orchestrate.ts`. No tests, project settings, credentials, public skills or bundled Pi.
- Expect one `orchestrate` command. Setup confirms an empty local commit without a file picker or JSON editor. The fixture plan remains untracked. The inferred `unit` check runs after resume and the reviewer receives pass evidence. Manual setup and structured validation send zero model requests. While the worker is waiting, status must return and the widget must show the selected model. Pause must stop the assignment. Confirm resume, an empty worker response followed by an automatic retry with corrective feedback, a real `write` tool call, a natural-language worker reply, read-only task review, a local checkpoint and an unchanged source checkout. A second scripted worker calls `report_blocker`; even a later success claim must not trigger review.
- Without Superpowers expect one task review and no final reviewer. With the pinned package the script also exercises model recommendations and Markdown preparation via native tools. The first reviewer deliberately omits its decision: expect one automatic read-only retry in autonomous mode. A genuine blocker must still require confirmation. After that, verify a separate read-only architecture consultation, a new independent review and a distinct final review. The final reviewer must not receive other stage templates. The scripted harness verifies routing, not the judgment of a model.
- The suite separately exercises failed checks, requested revisions, fallback limits, malformed output, Windows process cancellation, lock contention, staged and manual edits, stale plans, shutdown and simulated crashes before/after a checkpoint. A blocked or uncertain state is not a pass for normal pause.

## Manual release checklist

Use a fresh disposable repository for each failure scenario. Never remove ownership records or discard partial work to bypass a failed check.

- [ ] Install a reviewed **remote** commit with `pi install git:github.com/alexslep04/subagent-skills@REVIEWED_SHA` in a fresh profile. Confirm the exact revision and single command after restart. Pending until that commit is available remotely.
- [ ] In the interactive Windows terminal, check model discovery with a restricted Pi scope and a non-default thinking level. Confirm unavailable bindings fail rather than silently switching models. Verify a clean sibling worktree has the required dependencies and no unexpected child resources.
- [ ] With a scripted long-running check that starts a descendant, verify status remains responsive and pause terminates both processes. Check the Windows process list before editing. Try a second Pi session, ordinary prompts and shell input. Confirm status is readable, duplicate launches fail and the owner can pause. Other extension commands are not universally intercepted.
- [ ] Pause mid-task. Change an in-scope file, inspect the resume preview, decline once, then confirm. Verify preservation and fresh checks/review. Repeat with a prior task's path and an unknown path: require manual reconciliation, not silent approval.
- [ ] Restart after shutdown, reload and a forced termination. Inspect the branch, HEAD, worktree, outstanding processes and status before resuming. Verify no inference on startup. If process cleanup cannot be established, expect recovery to remain blocked. Confirm no duplicate commit after an interrupted checkpoint.
- [ ] **Explicit permission required:** use selected live providers on a separate disposable project. Check recommendation consent, Markdown translation, worker tool use, correction, independent review and completion. Compare actual calls against the chosen stages and ensure no duplicate reviewer, recursive delegation or unsolicited fallback. This is not covered by scripted tests.

Completion is local. Inspect the final diff and Git history yourself; publishing, integration and cleanup are separate manual decisions.
