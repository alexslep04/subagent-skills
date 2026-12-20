# Interrupted run recovery

Design: show observed local lease and process health without rewriting the durable phase. Timestamp the last checkpoint (not proof of worker activity). For interrupted reserved implementation work, separate new scoped edits from changes to prior work. Identify individual disallowed paths. Only explicitly confirmed, untracked regular additions whose subtraction exactly restores the saved tree may move to private quarantine. Require another decision before any execution. Preserve source, scope, ownership, policy, attempt and independent review gates.

- [x] Reproduce stale status, misleading overlap and untracked drift in test/run.test.ts.
- [x] Implement observed status, time and precise scoped recovery.
- [x] Prove quarantine in a disposable index; guard confirmation, cancellation, drift, rollback and re-inspection.
- [x] Document recovery, dry-run if applicable, verify serial tests, Pi smoke, types and diff before publishing.
