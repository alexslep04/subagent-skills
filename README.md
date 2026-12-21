# subagent-skills

Run an existing plan in Pi with two configured models. The worker edits and tests. The read-only reviewer approves the result or sends criticism back for revision. The extension commits only the reviewed snapshot on a local worktree branch. You decide what to integrate.

## Start

Use Node.js 22.19+, Git with a commit identity, and the Node distribution of Pi (tested with 1.10.0). Configure your models in Pi. Install this checkout with `pi install /absolute/path/to/subagent-skills-portable` and restart Pi. For a published revision use `pi install git:github.com/alexslep04/subagent-skills@REVIEWED_SHA`, replacing REVIEWED_SHA with the reviewed commit ID.

Use a trusted project with a clean, committed baseline. Setup can initialize an empty one with permission. Untracked source files are not copied to the worktree.

1. `/orchestrate setup` — select a worker (such as a local model) and reviewer. Choices are stored per repository.
2. `/orchestrate validate plan.md` — preview logical tasks without inference.
3. `/orchestrate start plan.md` — enter a positive run-wide review session cap and confirm the plan, models and permissions. Allow at least one review per task plus room for revisions.
4. `/orchestrate status` — inspect progress, feedback, remaining sessions and worktree location.
5. `/orchestrate pause` — cancel the current assignment. Started sessions still count.
6. `/orchestrate resume` — confirm continuation from saved work. Exhausted limits require explicit permission to increase. Opening Pi never starts inference.

## Plan format

Use level 2 or 3 numbered task headings. Text before the first heading applies to every task. Include acceptance criteria and test instructions in the plan itself. Linked files must be available to the worker; the extension does not fetch them.

```md
# Export feature
Use the existing CSV library. Run the relevant tests and report results.

## Task 1: Write the exporter
Handle embedded quotes and add regression tests.

## Task 2: Connect the CLI
Expose the exporter through the existing command and update help.
```

JSON plans use a tasks array with unique string IDs and optional dependsOn arrays. Other fields are passed as instructions, not executed by the controller.

```json
{"tasks":[{"id":"a","requirements":"Write and test the exporter"},{"id":"b","dependsOn":["a"],"requirements":"Connect the CLI"}]}
```

For example, if the reviewer finds no coverage for escaped quotes, it requests changes. The worker adds the case and reports the result. Only after approval does the controller checkpoint and begin the CLI task. There is no extra final review.

## Limits and trust

- Defaults: four worker and two reviewer sessions per task, subject to your run-wide reviewer limit. Sessions can contain many requests. Counts are not token or credit guarantees.
- The reviewer receives the task, worker report, feedback and complete task diff. It can read project files, not run tests. It can request missing proof through ordinary feedback. Approval is not a substitute for your own release checks.
- Worktree isolation is **not a sandbox**. The worker can run shell commands with your permissions. Use trusted models, repositories and plans, and keep secrets out of inputs. The extension checks for protected paths and unsafe changes before review; it cannot prevent every side effect.
- If the tree changed unexpectedly or child cleanup is uncertain, inspect the saved worktree before proceeding. Never delete an active worktree. No automatic push, merge, reset or repair.
- Version 1 records are not migrated. Finish old runs using the prior checkout before upgrading. Preserve old records; use a separate clone for a new run if needed. Reselect roles in setup.

See [acceptance checks](docs/acceptance.md) for the offline verification procedure.
