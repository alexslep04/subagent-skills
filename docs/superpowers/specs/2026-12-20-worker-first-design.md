# Worker-first execution: two models, one approval gate

This replaces the earlier design at 2a8dff6. The goal is to spend strong-model credits on reviewing work, not supervising it.

1. The user picks a worker and a reviewer, confirms the plan's logical tasks and sets limits.
2. The worker implements and tests one task in an isolated Git worktree. It chooses the supporting files and reports what it tested, including failures and anything it could not verify.
3. The read-only reviewer examines the requirements, full changes, relevant source and worker report. It approves or sends actionable criticism to the worker. Advice is part of criticism, not a third role.
4. On approval, checkpoint the exact reviewed work and proceed. On rejection, return feedback to the same worker role and repeat. A blocker, exhausted budget or uncertain workspace pauses the run with a reason.

The extension owns sequencing, model selection, budgets, isolation and resumable progress. It does not interpret test output, require named checks, repair toolchains, enforce plan file lists as allowlists or call another model to arbitrate. Keep workspace and protected-path safeguards. Never auto-merge, push or discard work.

Default to four worker sessions and two reviewer sessions per task, subject to a user-confirmed run-wide reviewer limit. Session counts are not credit estimates. No inference on setup, plan parsing, status or reopening Pi.

We chose this over a separate advisor and automated verification engine because both duplicate decisions the agents can make. Reviewer approval is the quality decision, not a guarantee of correctness. A reviewer missing proof requests it from the worker through ordinary feedback.
