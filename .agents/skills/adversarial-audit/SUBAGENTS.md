# Sub-Agent Briefs, Live Harnesses & Finding Schemas

Reference for Phase 2 of [`adversarial-audit`](SKILL.md). Every sub-agent reads `/tmp/audit-<repo-name>/00-context.md`, stays within its domain, respects **Non-Goals** (marking inapplicable sections `N/A`), and writes its report to its assigned file under `/tmp/audit-<repo-name>/`.

## Sub-Agent 1: Security, Trust Boundaries & Access Control (`01-security.md`)
- Untrusted input crossing trust boundaries: SQL/NoSQL/command/shell/template injection, path traversal / zip-slip / symlink attacks, unsafe deserialization, SSRF, ReDoS, prototype pollution.
- Trust & authority gaps: IDOR / missing server-side ownership checks, client-supplied trust (`userId`, `role`, `price`, `plan`, `isAdmin`, or client-authoritative multiplayer RPCs / peer ID spoofing), auth middleware or DB/RLS gaps, unprotected debug/admin endpoints, CORS/CSRF misconfigs. *(Mark auth sections `N/A` if single-user/no-auth per Non-Goals.)*
- Secret & privilege hygiene: hardcoded secrets/tokens, secrets leaked into client bundles, logs, error objects, or build artifacts, insecure temp files or permissions.

## Sub-Agent 2: State Integrity, Concurrency & Data Correctness (`02-state-integrity.md`)
- Non-atomic multi-step mutations & crash safety: DB writes lacking transactions, missing row/advisory locks on balances/stock/schedules, non-atomic file/save/checkpoint writes (truncating instead of temp-file + flush + atomic rename), partial batch failures, destructive `ON DELETE CASCADE` or overwrites.
- Concurrency, retries & networking: race conditions / TOCTOU, non-idempotent retries or at-least-once delivery creating duplicates/double charges, missing webhook signature verification or idempotency keys, checkpoint/cursor advancing before durable commit, multiplayer desyncs or mid-turn disconnect/reconnect corruption, shared mutable global state.
- Data, math & contract correctness: missing boundary/schema validation, numeric/precision/timezone/Unicode/DST bugs, `NaN`/zero-division or metric/aggregation bugs, malformed/truncated external or LLM output parsing, broken seed reproducibility, frame-rate-dependent simulation logic (`_process` vs `_physics_process`).

## Sub-Agent 3: Resource Bounds, Cost Runaways & Performance (`03-resources-perf.md`)
- Unbounded growth & algorithmic traps: loading entire files/streams/tables into RAM, unbounded queries (missing pagination/limits), N+1 loops, missing DB indexes, unbounded caches/queues, $O(n^2)$ loops, catastrophic regex backtracking.
- Loops, timeouts & external costs: uncapped retry/polling/recursion loops, frontend `useEffect`/polling infinite fetch loops, missing timeouts on network/DB/IPC/subprocess/LLM calls, uncapped paid/external API calls, missing rate limits where in-scope.
- Resource & lifecycle leaks: unclosed files, sockets, DB connections, subprocesses/zombies, timers, event listeners, or game engine nodes/signals (`queue_free` orphans, dangling references, blocking sync I/O on async/UI loops).

## Sub-Agent 4: Silent Failures, Observability & Repo Hygiene (`04-silent-hygiene.md`)
- Swallowed errors & fake success: empty/swallowed `try/catch` blocks or ignored error returns silently succeeding (returning `200 OK`, exit code `0`, or fallback empty arrays/defaults on failure), hardcoded mock data or stubbed functions in production paths, unhandled null/EOF/timeout/signal (`SIGINT`/`SIGTERM`) states.
- Observability & interface hygiene: raw stack traces or PII/secrets leaked in logs, stdout, or error responses; CLI diagnostic logs mixed into `stdout` (breaking pipes/JSON) instead of `stderr`; libraries printing unexpectedly or stripping original error causes; missing startup env/config validation (failing late instead of fail-fast).
- Tooling & dependencies: dependency vulnerabilities (`audit` CLI), broken package metadata/exports/types, and broken repo tooling (`Verify`, `X-Ray`, `Diagrams`, `Play`, build/pack scripts).

## Sub-Agent 5: Test Quality, Dead Code & Coverage Gaps (`05-debt-tests.md`)
- Build on the `X-Ray` summary in `00-context.md` to verify dead code, unreachable branches, orphaned surfaces (routes, CLI commands, scenes/RPCs, exported symbols), and duplicated business rules.
- Audit test quality: flag weak or white-box tests (mocking the unit under test, testing internal implementation details instead of observable behavior, tautological assertions, skipped/disabled tests, missing failure-path assertions).
- List the **top 5 critical flows / contracts / failure scenarios** lacking automated black-box integration, contract, CLI, or E2E tests.

## Sub-Agent 6: Live Black-Box Execution & Requirements QA (`06-live-qa.md`)
- If `00-context.md` marks the target completely unrunnable/unreachable, report `BLOCKED (<exact reason>)` immediately and stop. If partially runnable, run the deepest feasible black-box harness and mark untestable items `BLOCKED`.
- **Requirements & Persistence Matrix (All Harnesses):** Execute every core user requirement in `00-context.md` end-to-end against the real running/built artifact and record a `PASS` / `PARTIAL` / `FAIL` / `BLOCKED` matrix.
- **Run ONLY the Harness(es) Tagged in `00-context.md`:**
  - **`WEB_APP` [Playwright / Browser MCP / HTTP Client]:**
    - Perform a **hard page reload** after every create/edit/delete action to confirm real backend persistence.
    - Test rapid double-clicks / concurrent duplicate requests, browser Back/Forward mid-flow, empty/boundary/special-character inputs, malformed/wrong-`Content-Type` payloads, and narrow viewport (`375x812`) layout clipping (unless mobile is a Non-Goal).
    - Open a fresh unauthenticated context (and a second test user context if auth is in-scope) to probe private routes, admin paths, and User A resource URLs (IDOR).
    - Capture console errors, unhandled promise rejections, `4xx`/`5xx` responses, `200 OK` responses containing error/fallback JSON, looping API calls, and secrets/PII in storage/network payloads. Save visual failure screenshots to `/tmp/audit-<repo-name>/artifacts/screenshots/`.
  - **`CLI_PIPELINE` [Sandboxed Process Execution & Fixture Replay]:**
    - Run the real built binary/entrypoint inside `/tmp/audit-<repo-name>/sandbox/` (isolated `HOME`/config/output dirs) against small realistic fixtures (bounded runs only).
    - Verify exit codes (`0` on success, non-zero on every failure mode), strict `stdout` vs `stderr` separation (including `--json`/piped mode), and real on-disk output persistence without stray temp files.
    - Test idempotency / checkpoint resume (re-running the same input/command twice), empty/missing/corrupt/poison-pill inputs, filenames with spaces/Unicode/leading dashes, invalid flags, and unreachable upstream/local-server failure handling.
  - **`GAME_APP` [Headless Engine / Scripted Scene & Network Harness]:**
    - Run the real engine/app headless (e.g., `godot --headless` scene/script runner or packaged app automation) inside `/tmp/audit-<repo-name>/sandbox/` to exercise core gameplay loops, state transitions, and save/load persistence across restarts.
    - For multiplayer/networked apps, launch local host + peer instances to test join/sync, invalid/out-of-turn actions, and mid-session disconnect/reconnect behavior.
    - Capture engine stderr/stdout `ERROR:`/`SCRIPT ERROR:` lines, orphan node/resource leak warnings, and crash/hang exit codes. Mark visual/rendering checks `BLOCKED` if no display/automation harness is available.
  - **`LIBRARY_SDK` [External Consumer Harness]:**
    - Create a standalone consumer script/project in `/tmp/audit-<repo-name>/sandbox/consumer/` that imports **only the public package surface** (ideally the built/packed artifact).
    - Execute every requirement in `REQUIREMENTS.md`, plus boundary inputs, invalid types/arguments, concurrent calls, error-handling paths, and clean process teardown (confirm no hanging handles/timers).

---

## Required Finding Schema (Sub-Agents 1–5)
- **ID & Title** | **Severity:** `Critical` / `High` / `Medium` / `Low`
- **Location:** `path/to/file.ext:line_start-line_end`
- **Evidence:** Exact 3–10 line code snippet or CLI output
- **Attack / Failure Scenario:** Step-by-step trigger
- **Minimal Fix:** Concrete root-cause fix strategy (read-only; no code edits)

## Required Finding Schema (Sub-Agent 6 — Live QA)
- **Requirement Matrix:** Table of Requirement → Status (`PASS` / `PARTIAL` / `FAIL` / `BLOCKED`) → Notes
- **Per-Finding Block:**
  - **ID & Title** | **Severity:** `Critical` / `High` / `Medium` / `Low`
  - **Surface / Command / Route:** e.g., `/dashboard/billing (375x812)`, `mycli run --resume`, `godot --headless ...`, or `sdk.parse()`
  - **Reproduction Steps:** Numbered actions, exact CLI command, or consumer snippet path
  - **Runtime Evidence:** Exact exit code / HTTP status + payload / console or engine stderr excerpt, and artifact/screenshot path (`/tmp/audit-<repo-name>/artifacts/...`)
  - **Expected vs. Actual Behavior**
