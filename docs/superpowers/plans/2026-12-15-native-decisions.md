# Native decisions Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline.

**Goal:** Remove written response contracts for every agent, retaining deterministic approval and recovery.

**Architecture:** Private Pi tools for reviewer decisions and planner submissions; use existing approval boundaries and state machine. Persist only safe review retry metadata.

**Tech Stack:** Pi 1.10, TypeBox, TypeScript, Node 22.19+.

**Spec:** docs/superpowers/specs/2026-12-15-native-decisions-design.md

## Global Constraints

Scripted agents only, no live inference or modifying user run state. Never derive approval from free text.

## Review Focus

Wrong models, conflicting decisions, malformed arguments, unchanged snapshots and legacy blocked runs.

### Task 1: Native decisions, safe diagnostics and retry

**Files:** src/{host,prepare,setup,pi,protocol,review-tools,run,recover,store}.ts, extensions/orchestrate.ts, tests, fixtures and README.md.

- [ ] Test tool-only approvals, ordinary free text, strict submission validation and confirmed review retry.
- [ ] Verify failure on the old parser and recovery policy.
- [ ] Implement tool adapters and error handling, preserving model, process and workspace checks.
- [ ] Run scripted Pi integrations, packaging, full suite and typecheck.
- [ ] Commit locally on the existing development branch.
