# Portable checks implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Validate staged Swift/iOS plans on Windows without claiming verification.
**Architecture:** Keep discovery pure of execution. Use the existing settings and process boundaries for approval and enforcement.
**Tech Stack:** TypeScript, Node built-ins, node:test.
**Spec:** [Portable verification](../specs/2026-12-19-portable-checks-design.md)

## Global constraints

No new dependencies, arbitrary Markdown execution, shell expansion, or bypass of review and policy digests.

## Review focus

- Missing package: explicit safe path still works.
- Two packages: never guess.
- Configured unit: preserve independent ios.
- Missing simulator ID: block without spawning.
- Empty check list: no pass evidence.

### 1. Discovery and configuration

- [x] In test/checks.test.ts cover greenfield, root/nested manifests, conflicting candidates, unsafe paths/operators, multiline Xcode project and workspace variants, and configured overrides. Assert independent unit and ios argv.
- [x] Run node --test test/checks.test.ts; confirm new cases fail.
- [x] In src/checks.ts keep discoverChecks(root, source, configured) and merge unique proposals per ID. In src/host.ts expose the project settings path. In src/prepare.ts describe staged mapping without transmitting custom arguments.
- [x] Run node --test test/{checks,prepare,setup}.test.ts and commit passing discovery changes.

### 2. Readiness and evidence

- [x] Add test/extension.test.ts validation vs launch coverage, test/run.test.ts missing tool, simulator and successful argv cases, and test/loop.test.ts skipped vs passed evidence.
- [x] Run node --test test/{extension,run,loop}.test.ts; confirm new cases fail.
- [x] In src/checks.ts resolve approved argv or return a blocker. In extensions/orchestrate.ts report only required blockers; in src/run.ts recheck before spawn. In src/loop.ts distinguish skipped checks without bypassing required reviews. Document settings and remediation in README.md.
- [x] Rerun focused tests and commit. Run npm test, npm run typecheck and npm run smoke. Review diff and push HEAD:main without force only if all pass.
