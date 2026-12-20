# Snapshot-bound review evidence
Design: prefer a dedicated terminal reviewer tool over interpreting ordinary change requests or trusting worker prose. Parse bounded test identifiers only from successful approved processes. Preserve summary and checkpoint compatibility. One refresh per unchanged snapshot; missing proof, repeated requests or failing refresh stop. No implicit approval or new worker allowance. Old exhausted no-progress records require explicit confirmation and exact scope, reservation, head, tree, policy and source checks.

- [x] Reproduce dropped results and evidence-only deadlock in test/run.test.ts and test/protocol.test.ts.
- [x] Capture bounded streaming test results; add reviewer decision, state transitions and confirmed legacy recovery.
- [x] Validate isolated Golf results and read-only proposal; document limits and run serial, smoke, type and diff gates.
