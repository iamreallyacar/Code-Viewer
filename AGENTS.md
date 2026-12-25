# AGENTS.md

## Project
- **What:** Strata (`Code-Viewer`) — a pure static-analysis codebase cartographer that parses source ASTs, schemas, configs, and OpenAPI contracts into a deterministic multi-level, multi-perspective architecture graph (`strata.graph.json`), viewed in a local React + TypeScript canvas (`packages/analyzer` CLI + `packages/web` viewer).
- **Play:** `./play` (optional target repo path: `./play ../E-Commerce`)
- **Verify:** `./verify`
- **Diagrams:** `./xray`
- **X-Ray:** `./xray`
- **Layout:** `README.md` (overview), `REQUIREMENTS.md` (v1 spec & checklist), `packages/analyzer` (planned CLI & static extractors), `packages/web` (planned interactive graph viewer), `DIAGRAMS/architecture.md` (planned generated diagram).

## Engineering Rules
- **Challenge the premise:** Before non-trivial work, challenge the premise first: if it looks flawed or unnecessary, push back and discuss it before proposing solutions.
- **Simpler path:** Once the premise holds, check for a simpler or better option before committing to the proposed approach.
- **Scope:** Implement only what `REQUIREMENTS.md` specifies, respecting its Non-Goals.
- **Verification:** Test only observable behavior and invariants (black-box); any compliant implementation must pass the same tests. Whenever a slice touches timers, state machines, or concurrency/networking, add a deterministic-seed fuzz/chaos test exercising those invariants.
- **Test integrity:** Keep all existing passing tests intact (never weaken, skip, or delete them to make code pass). If an existing test looks wrong, stop and escalate.
- **Root-cause fixes:** Reproduce bugs first, then fix the root cause; if it sits outside current scope or design, stop and escalate.
- **Done gate:** Run the `Verify` command above and report actual output confirming exit `0` before declaring work done. If a missing tool or environment blocks verification, report `BLOCKED`, never `PASS`.

## Slice Workflow
- **Specified slices only:** Build only the slice(s) I specify. Track completed items with `- [ ]` / `- [x]` in `REQUIREMENTS.md`, checking off `[x]` only when an item is completely done.
- **Commit gates:** When I approve updated `REQUIREMENTS.md`, commit and stop. When I approve playtested slice(s), run the `Diagrams` command above, commit, and stop.
