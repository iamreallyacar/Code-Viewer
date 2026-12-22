---
name: whole-version-verify
description: >-
  Run a Stage 3 whole-version adversarial audit across the entire repo after all slices are complete.
  Use ONLY when the user explicitly requests a whole-version verification in a fresh session—never after a single slice.
---

# Whole-Version Adversarial Verification

## Trigger
Run **only** when explicitly requested by the user in a fresh top-level session after all planned slices for the version are complete. Never use this for single-slice verification.

## Phase 1: Independent Read-Only Audit (Stop Before Fixing)
Do **not** edit production code during this phase.

1. Read `REQUIREMENTS.md` (including **Non-Goals**) and `AGENTS.md`.
2. Confirm zero `[ ]` items remain in `REQUIREMENTS.md`. Report any remaining unchecked items as findings.
3. Run the repo's `X-Ray` command from `AGENTS.md` to flag dead code and orphan files. Defer non-blocking structural refactors to Stage 1 of the next version.
4. Audit the entire app for:
   - Missing or partially met requirements and Non-Goal scope creep.
   - Cross-slice interaction bugs, state/ordering/timing bugs, and edge cases.
   - Weak or white-box tests (testing internals or mocks instead of observable behavior).
   - Broken repo tooling (`Verify`, `X-Ray`, `Diagrams`, `Play`).
5. Prove every behavioral bug with an exact reproduction or a failing black-box test in a temporary scratch path (clean up temporary files or clearly list them so production code stays untouched). Ignore style nitpicks.
6. If a missing tool or environment prevents verification, report `BLOCKED` with what is missing.
7. Return findings ranked by severity (`Critical`, `High`, `Medium`, `Low`), then **stop and wait for the user** (either to supply an external audit report to merge, or to tell you to proceed directly to Phase 2).

## Phase 2: Verify, Merge & Fix
Once the user gives you an external audit report (e.g., `/tmp/audit-<repo-name>/FINAL_REPORT.md` from DeepSeek) or tells you to proceed:

1. **Verify & Merge (when an external report is provided):**
   - For every reported `Critical`, `High`, and `Medium` finding, inspect the cited `file:line` and check `REQUIREMENTS.md` (including **Non-Goals**).
   - Drop false positives, duplicates, and Non-Goal noise (list each dropped item with a 1-line rationale).
   - Merge all confirmed findings with your own Phase 1 findings into one deduplicated list.
2. **Auto-Fix Rule (Binary):**
   - **Never defer confirmed in-scope `Critical` or `High` bugs:** Fix every confirmed `Critical` and `High` finding unless it is a false positive or contradicts `REQUIREMENTS.md`/Non-Goals.
   - **Fix `Medium` bugs & test gaps directly:** Fix every confirmed in-scope `Medium` finding (including broken/flaky test assertions, dead code/orphan files, and tooling gaps). For each bug fix, add a permanent black-box regression test reproducing it and fix the root cause (never weaken existing tests).
   - **Strict deferral boundary:** Defer a `Medium` finding *only* if it requires changing `REQUIREMENTS.md`/Non-Goals, changing infrastructure or major dependencies, or rewriting a multi-module subsystem/media pipeline (defer those to Stage 1 of the next version).
   - **Report without fixing (no lumped deferrals):** Report all `Low` findings, dropped false positives, and strictly deferred items. Every dropped or deferred `Critical`/`High`/`Medium` finding **must be listed individually (one line per ID)** with its exact rationale—never lump multiple IDs into a single blanket sentence.
3. **Done Gate:** Run the repo's `Verify` command from `AGENTS.md` and report actual output confirming exit `0`, along with a concise summary of fixed items, `Low`/deferred items, and dropped false positives.
