# Repair and reset orchestration

Use path-only inspection before requesting a bounded binary diff. Refuse oversized review inputs, never silently truncate them. Give Swift tests a platform-specific scratch path, and warn workers against sharing build directories or writing build output at the workspace root.

Offer repair first under the repository lease. Preview and quarantine recognized untracked SwiftPM output outside the worker tree, with confirmation and no destructive cleanup. Recheck head, scoped snapshot and ownership. Verification requires a separate resume with policy and source checks and independent review. Never infer approval from a failed session.

Restart a task in a fresh linked workspace at the last reviewed commit while keeping the old edits. Archive or delete active run metadata only after separate confirmation. Preserve settings, source, branches and worker files. Do not automatically launch work.
