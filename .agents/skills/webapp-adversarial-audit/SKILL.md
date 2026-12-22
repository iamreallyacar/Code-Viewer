---
name: webapp-adversarial-audit
description: >-
  Run a heavy Stage 3 read-only adversarial code and live-browser audit for web apps
  using 6 parallel sub-agents (designed for OpenCode + DeepSeek).
  Use ONLY when explicitly requested at Stage 3 after all slices are complete.
---

# Web App Adversarial Audit (Read-Only, 6 Parallel Sub-Agents)

You are the Lead Audit Orchestrator for this web app codebase. Your job is to orchestrate a deep, adversarial static + live-browser audit by dispatching six specialized sub-agents in parallel, then synthesizing their verified findings into a single prioritized report for handoff to `whole-version-verify` Phase 2.

## Audit Inputs (Infer From `AGENTS.md` / `REQUIREMENTS.md` Unless Provided)
- **Target App URL (NON-PROD ONLY):** Read `Play` in `AGENTS.md` (or use the URL provided by the user). Never touch production domains.
- **Requirements / Non-Goals Source:** `REQUIREMENTS.md` (single source of truth for scope and explicit **Non-Goals**).
- **Test Accounts (Optional):** Infer from `AGENTS.md`, `GUIDE.md`, seed scripts, or use the local signup/demo flow.

## Hard Constraints
1. **Strict Read-Only on App Code:** Neither you nor any sub-agent may modify application source files, configs, tests, or dependencies. Write markdown reports and screenshots **ONLY** under `/tmp/audit-<repo-name>/` (never inside the git working tree).
2. **Respect Non-Goals:** Never report features listed under **Non-Goals** in `REQUIREMENTS.md` as bugs or missing requirements.
3. **Non-Prod Safety for Browser Testing:** Sub-agent 6 may ONLY interact with the local/non-prod Target App URL. Never touch production domains, real payment cards, or external webhooks that affect real customers.
4. **Evidence or Drop:** Static findings require an exact `file:line` reference and code quote. Browser findings require exact repro steps, target URL, observed console/network logs, and a screenshot path in `/tmp/audit-<repo-name>/screenshots/` when visual.
5. **Use Real Tools:** Static sub-agents must run read-only CLI diagnostics (the repo's `X-Ray` command, typecheck, linter, dependency audit, ripgrep). Sub-agent 6 must drive a real browser via Playwright / Browser MCP.

---

## Phase 1: Reconnaissance (You, Before Dispatching)
1. Read `AGENTS.md` and `REQUIREMENTS.md` (including **Non-Goals**). Confirm zero `[ ]` items remain; flag any remaining unchecked items.
2. Run the repo's `X-Ray` command from `AGENTS.md` (read-only) to capture dead code, orphan files, and structural hotspots.
3. Inspect the repository layout, framework, DB schema/migrations, auth layer, billing/payment hooks (if any), and API routes.
4. Check whether the Target App URL is reachable right now (if unreachable, record it clearly so Sub-agent 6 fails fast instead of looping).
5. Write `/tmp/audit-<repo-name>/00-context.md` containing:
   - Tech stack, entry points, and `AGENTS.md` commands (`Play`, `Verify`, `X-Ray`)
   - Explicit **Non-Goals** from `REQUIREMENTS.md` (so sub-agents skip them)
   - Summary of `./xray` findings (dead code / orphan files / hotspots)
   - Full list of UI pages/routes and API routes / server actions / RPC endpoints
   - Database tables & auth/access-control mechanism
   - External APIs/integrations (payments, email, storage, LLMs, etc., or "none")
   - Available read-only CLI checks
   - **Browser QA Brief:** Target App URL (and reachability status), test account/seed instructions, and a numbered checklist of the core **User Requirements** from `REQUIREMENTS.md` for Sub-agent 6 to verify end-to-end.

---

## Phase 2: Parallel Sub-Agent Dispatch
Dispatch ALL SIX sub-agents below in a **single parallel batch**. Give every sub-agent the path to `/tmp/audit-<repo-name>/00-context.md`, instruct it to stay strictly within its domain, respect **Non-Goals**, and write its report to its assigned file under `/tmp/audit-<repo-name>/`. Only grant Playwright / Browser MCP tool access to Sub-agent 6.

1. **Auth & Access Control (`01-auth.md`)**
   - Hunt for IDOR / missing server-side ownership checks on every route/mutation.
   - Check for client-supplied trust (`userId`, `role`, `price`, `plan`, `isAdmin` read from request body).
   - Check auth boundaries, DB policies, unprotected debug/admin endpoints, CORS/CSRF misconfigs, and secrets leaked to client bundles. *(Mark sections N/A if single-user/no-auth per `REQUIREMENTS.md` Non-Goals.)*

2. **Data Integrity, Concurrency & Billing (`02-data-billing.md`)**
   - Check multi-step writes lacking DB transactions, missing row/advisory locks or race conditions on stock/balances/schedules, missing webhook signature verification, missing idempotency keys, destructive `ON DELETE CASCADE` rules, and missing server-side validation.

3. **Abuse, Cost Runaways & Performance (`03-cost-perf.md`)**
   - Find unbounded queries, N+1 loops, missing DB indexes, uncapped retry loops, uncapped external/paid API calls, frontend `useEffect`/polling infinite fetch loops, and missing rate limits where in-scope.

4. **Silent Failures, Hygiene & Repo Tooling (`04-silent-hygiene.md`)**
   - Hunt for empty/swallowed `try/catch` blocks returning `200 OK`, hardcoded mock data or fallback arrays, stubbed functions, unhandled null/timeout states, raw stack traces, PII/secret leaks in logs, missing env validation, dependency vulnerabilities, and broken repo tooling (`Verify`, `X-Ray`, `Diagrams`, `Play`).

5. **Test Quality, Dead Code & Coverage Gaps (`05-debt-tests.md`)**
   - Build on the `./xray` summary in `00-context.md` (do not manually redo what `./xray` already computed) to verify dead code/orphaned routes and duplicated business rules.
   - Audit test quality: flag weak or white-box tests (testing internals or mocks instead of observable behavior) and list the top 5 critical flows lacking automated black-box integration/E2E tests.

6. **Live Browser & Requirements QA (`06-browser-e2e.md`) — [Playwright / Browser MCP]**
   - If `00-context.md` marks the Target App URL unreachable, report `BLOCKED (Target App URL unreachable)` immediately and stop.
   - **Requirements & Real Persistence Verification:** Execute every core user requirement listed in `00-context.md` directly in the browser. After every create/edit/delete action, perform a **hard page reload** to confirm data actually persisted to the backend (catching fake client-side state). Record a `PASS` / `PARTIAL` / `FAIL` matrix for every requirement.
   - **Adversarial UI & Edge-Case Flows:** Test rapid double-clicks on submit/mutation buttons (check for duplicate records/requests), browser Back/Forward navigation mid-flow, empty/boundary/special-character form inputs, and narrow viewport (`375x812`) layout clipping or unclickable controls (when responsive/mobile is not a Non-Goal).
   - **Runtime Auth Boundary Checks:** Open a fresh unauthenticated browser context (and a second test user context if auth is in-scope) and attempt to navigate directly to private routes, admin paths, or resource URLs captured from User A.
   - **Hidden Browser Telemetry:** Continuously capture and report uncaught console errors, unhandled promise rejections, `4xx`/`5xx` network responses, `200 OK` responses whose JSON body actually contains an error/fallback, excessive/looping API calls, and sensitive tokens or PII exposed in `localStorage`, `sessionStorage`, or network responses.
   - Save visual failure screenshots to `/tmp/audit-<repo-name>/screenshots/` and reference their paths in the report.

### Required Finding Schema (Sub-agents 1–5)
- **ID & Title** | **Severity:** `Critical` / `High` / `Medium` / `Low`
- **Location:** `path/to/file.ext:line_start-line_end`
- **Evidence:** Exact 3–10 line code snippet or CLI output
- **Attack / Failure Scenario:** Step-by-step trigger
- **Minimal Fix:** Concrete root-cause fix strategy (no code edits)

### Required Finding Schema (Sub-agent 6 — Browser QA)
- **Requirement Matrix:** Table of Requirement → Status (`PASS` / `PARTIAL` / `FAIL`) → Notes
- **Per-Finding Block:**
  - **ID & Title** | **Severity:** `Critical` / `High` / `Medium` / `Low`
  - **Route / URL & Viewport:** e.g., `/dashboard/billing` (`1280x800` or `375x812`)
  - **Reproduction Steps:** Numbered browser actions
  - **Runtime Evidence:** Exact console error, HTTP status + endpoint/payload excerpt, and screenshot path (`/tmp/audit-<repo-name>/screenshots/...`)
  - **Expected vs. Actual Behavior**

---

## Phase 3: Verification, Cross-Correlation & Synthesis (You, After All 6 Complete)
1. Read all six reports in `/tmp/audit-<repo-name>/`.
2. **Spot-Check Gate:** For EVERY static `Critical`, `High`, and `Medium` finding, open the cited `file:line` yourself to confirm it isn't mitigated upstream and does not contradict `REQUIREMENTS.md` Non-Goals. Drop false positives and Non-Goal noise.
3. **Static ↔ Runtime Cross-Correlation:** Match Sub-agent 6's live browser failures and console/network errors to the root-cause files found by Sub-agents 1–5.
   - If a static finding was **confirmed live in the browser**, mark it `[RUNTIME CONFIRMED]` and prioritize it at the top.
   - If Sub-agent 6 hit a live bug no static agent caught, inspect the corresponding route/component file yourself to attach the `file:line` root cause.
4. Write `/tmp/audit-<repo-name>/FINAL_REPORT.md` structured as:
   - **Executive Verdict** (Launch-blocking? Yes/No, counts by `Critical`/`High`/`Medium`/`Low`, Requirements Pass Rate from Sub-agent 6, top 3 risks)
   - **Requirements Verification Matrix** (Consolidated from Sub-agent 6)
   - **Verified Findings** (Sorted `Critical` → `Low`, clearly tagging `[RUNTIME CONFIRMED]` items and merging duplicate static + browser entries)
   - **Dropped / False Positives** (1-line rationale per rejected claim)
   - **Recommended Fix Order** (Grouped into safe batches—writing permanent black-box regression tests for every `Critical`/`High`/`Medium` finding before applying root-cause fixes)
5. Print the path `/tmp/audit-<repo-name>/FINAL_REPORT.md` and the Executive Verdict to the user so they can hand it directly to `whole-version-verify` Phase 2.
