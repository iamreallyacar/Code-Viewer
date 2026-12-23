# Strata — Requirements Specification (v1)

## 1. Problem Statement

Understanding how a software codebase actually works—what it does, how its pieces connect, how data moves through it, and what might break when something changes—still forces developers to dig through scattered, low-level implementation files across different folders and languages. Written documentation quickly falls out of date, while folder structures and raw file lists show how code is stored rather than how the system behaves. Because there is no reliable way to see the real architecture and behavior of a project at a high level, developers spend excessive time and mental effort reconstructing a mental model line by line just to orient themselves, evaluate risks, or make informed decisions.

## 2. Solution Approach & Goal

Strata uses **pure static analysis** to deterministically parse a repository's source code, schemas, configurations, and API contracts into an interactive map that stays faithful to the actual codebase without running the code or relying on AI guesswork.

The goal of v1 is to validate whether a purely deterministic, multi-level, multi-perspective graph gives a developer an accurate and actionable mental model of two target benchmark repositories:
1. **`../E-Commerce`:** A full-stack single-language monolith (TypeScript, Next.js, Prisma, external Stripe/webhook integrations).
2. **`../Scheduling`:** A polyglot multi-tier web application (ASP.NET Core, EF Core, React/Vite/TypeScript, OpenAPI contract boundary).

## 3. Non-Goals (v1)

- **No LLM or AI-generated summaries:** Every node, edge, cluster label, and card field must be derived deterministically from static repository artifacts. Re-running analysis on the same commit must produce an identical graph.
- **No runtime instrumentation or code execution:** Strata must never require running `docker compose up`, starting databases, installing target repo dependencies, or executing the target application.
- **No IDE or code-editor replacement:** Strata is for architectural comprehension and impact analysis, not editing code. Raw file viewing is explicitly secondary and hidden behind an opt-in source reference link.
- **No flat file-import hairball:** File-to-file `import`/`using` edges are an intermediate parsing signal, not the primary user-facing graph.
- **No universal language support in v1:** Support is intentionally scoped to TypeScript/JavaScript (React/Next.js/Prisma) and C# (.NET/ASP.NET Core/EF Core) plus common config/contract formats.
- **No live git/PR collaboration platform:** v1 runs locally against a checked-out repository on disk.

---

## 4. Graph Data Model (Static IR)

All language and config extractors normalize their output into a single versioned Intermediate Representation (`strata.graph.json`):

- **Nodes:** Each node has a stable deterministic ID, `abstractionLevel` (`L1`–`L4`), `kind` (e.g., `external_service`, `datastore`, `container`, `seam`, `capability`, `ui_route`, `api_endpoint`, `service`, `rule_validator`, `db_entity`), `parentId` (containment hierarchy), `contract` (typed inputs/outputs/routes/fields), `sideEffects` (DB reads/writes, external calls, state mutations), `metrics` (fan-in, fan-out, branch/decision density, static test-touch count), and `sourceRefs` (file path + line range).
- **Edges:** Directed, typed relationships carrying a `kind`:
  - `CONTAINS` (hierarchical zoom nesting)
  - `CALLS_HTTP` / `CALLS_INTERNAL` / `CALLS_EXTERNAL`
  - `READS_ENTITY` / `WRITES_ENTITY` / `MUTATES_STATE`
  - `IMPLEMENTS_CONTRACT` / `CONSUMES_CONTRACT`
  - `VALIDATES` (rule/guard relationship)
  - `TESTS` (test suite → production unit reference)
- **Deterministic Aggregation:** Edges between lower-level nodes automatically roll up into aggregated summary edges between their ancestor nodes when collapsed at higher zoom levels (e.g., 4 endpoint→table writes roll up into a single `Writes: Order, Cart` edge at L3).

---

## 5. Vertical Axis: Levels of Abstraction

Zooming is **semantic**, not merely optical. Expanding a node replaces its summary box with its constituent child graph while preserving cross-boundary edges.

| Level | Name | What It Represents | Deterministic Sources |
| :--- | :--- | :--- | :--- |
| **L1** | **System Context** | Deployable system, external actors (browser/client), databases, and third-party APIs/webhooks. | `docker-compose.yml`, `Dockerfile`, `.env.example`, external SDK imports (e.g., `stripe`), database connection/provider configs. |
| **L2** | **Containers & Seams** | Runtime tiers and explicit boundary contracts (Frontend SPA/SSR, Backend API, ORM layer, OpenAPI specs, webhook receivers, test runners). | `package.json`, `*.csproj`/`*.slnx`, Next.js `app/` vs client/server directives, OpenAPI JSON/YAML, Prisma/EF Core entrypoints. |
| **L3** | **Domain Capabilities** | Vertical feature slices ("what the system does"), grouping UI, API, logic, and entities by domain rather than technical folder. | Deterministic grouping via URL/route prefixes (`/api/v1/<resource>`, Next.js route segments), entity affinity, and `Shared Kernel` tagging (with optional user override via `strata.config.json`). |
| **L4** | **Structural Units** | Concrete architectural building blocks: pages, endpoints, services, rule validators, DTOs/contracts, and DB entities. | TypeScript Compiler API (TS/TSX), `web-tree-sitter` (C#), `schema.prisma`, EF Core `DbContext` & model classes, OpenAPI operations. |

### Deterministic L3 Capability Grouping Rules
Because L3 must work without an LLM:
1. **Anchor-based slicing (Primary):** Group endpoints, UI pages, and services sharing a primary route namespace (e.g., `/checkout`, `/api/v1/lots`) or mutating the same primary aggregate entity.
2. **Shared & Unassigned fallback:** Nodes referenced by 3+ distinct capabilities are automatically tagged as `Shared Kernel`; remaining unanchored helpers/utilities are placed in a `Shared` / `Unassigned` bucket.
3. **Optional config overrides:** If a repository contains `strata.config.json`, users can explicitly rename or pin L3 capability groups without changing source code.

---

## 6. Horizontal Axis: Perspectives (Lenses)

Users can switch lenses at any abstraction level. Each lens filters visible node kinds, selects active edge types, and adapts layout direction:

1. **Architecture Lens (Default):**
   - Hierarchical compound layout showing containment (L1 → L4) and primary structural dependencies.
2. **Execution Flow Lens:**
   - Strict left-to-right directed graph anchored on a selected entry point (UI route, HTTP endpoint, or webhook).
   - Traces across framework and language seams (e.g., React component → HTTP client → OpenAPI route → ASP.NET controller → service → EF Core entity) down to DB writes and external side effects.
3. **Data Lifecycle Lens:**
   - Places database entities/tables (`schema.prisma` models, EF Core `DbSet<T>` entities) at the center.
   - Displays every structural unit or capability that performs `READS_ENTITY`, `WRITES_ENTITY`, or `MUTATES_STATE` (e.g., enum/status column updates).
4. **Contracts & Blast Radius Lens:**
   - Highlights boundary seams (OpenAPI schemas/endpoints, DB entity models, shared TS types, environment variables).
   - Selecting any node dims unrelated nodes and highlights **upstream callers** and **downstream dependents** up to a configurable hop depth (`1`, `2`, `Full`), reporting total impacted capabilities and endpoints.
5. **Rules & Verification Overlay (Toggleable Heatmap):**
   - Can be overlaid onto Architecture, Execution Flow, or Data Lifecycle.
   - **Rule-Density Signal:** Highlights nodes with high conditional/guard-clause/validation density vs. low-branch CRUD pass-throughs, surfacing core domain logic (e.g., conflict checkers, pricing calculators).
   - **Verification Signal:** Badges nodes by static test linkage (unit tests, integration/Testcontainers tests, E2E test route references, or unreferenced/untested).

---

## 7. No-Code Inspection: Semantic Contract Card

Clicking any node opens a right-hand **Semantic Contract Card** designed to explain the node as a black box without showing implementation code:

- **Header:** Node name, kind badge, abstraction level, and parent capability breadcrumb.
- **Public Contract:**
  - *Endpoints:* HTTP method, path template, auth/middleware decorators, request/response type signatures.
  - *Entities:* Fields, primary/foreign keys, relationships, and detected status/enum values.
  - *UI Pages/Components:* Route path, props/params signature, and API endpoints/actions invoked.
  - *Services/Validators:* Exported method signatures (name + parameter/return types).
- **Side Effects & External Touches:** Explicit tags for `Reads DB`, `Writes DB`, `Calls External API`, and `Reads Env Vars`.
- **Static Signals:** Fan-in / fan-out counts, branch complexity score, and linked test files.
- **Escape Hatch (Collapsed by default):** File path and line range (`path/to/file.ts:42-98`) so a developer *can* jump to source only if needed.

---

## 8. Static Analysis Extraction Requirements (v1 Adapters)

1. **TypeScript / React / Next.js Extractor:**
   - Detect Next.js App Router / Pages Router routes, API route handlers (`GET`, `POST`, etc.), `'use client'` vs `'use server'` / server actions, React fetch/API calls, and external SDK imports.
   - Parse `schema.prisma` for models, fields, enums, relations, and map Prisma client calls (`prisma.<model>.find*|create|update|delete`) to `READS_ENTITY` / `WRITES_ENTITY` edges.
2. **.NET / C# / ASP.NET Core Extractor:**
   - Parse `*.csproj` / `*.slnx` for project boundaries and NuGet packages.
   - Extract ASP.NET Core controllers (`[Route]`, `[HttpGet/Post/Put/Patch/Delete]`) and Minimal API route registrations (`MapGet`, `MapPost`, etc.), constructor-injected services, and EF Core `DbContext` `DbSet<T>` queries/mutations.
3. **Cross-Language Seam Stitcher:**
   - Parse OpenAPI 3.x specs (`*.json` / `*.yaml`) as first-class L2/L4 contract nodes.
   - Deterministically link frontend HTTP calls (URL path templates + HTTP verbs, or typed OpenAPI client calls) to backend route handlers via normalized route matching.
   - Surface **unmatched edges** (frontend calling an unknown endpoint, or unused backend endpoints) as explicit diagnostic warnings.
4. **Infra & Test Extractor:**
   - Parse `docker-compose.yml`, `Dockerfile`, and `.env.example` for external datastores, services, and required secrets/keys.
   - Index test files (`*.test.*`, `*.spec.*`, `*Tests.cs`, Playwright/E2E files) to build static `TESTS` edges without executing tests.

---

## 9. Interactive Canvas & UX Requirements

- **Drill-Down Navigation:** Double-click (or expand button) on any L1–L3 node smoothly drills into its children; persistent breadcrumb bar (`System > Backend API > Scheduling`) allows instant zoom-out.
- **Lens Switcher:** Top toolbar toggles between the 5 perspectives while preserving the currently selected node where applicable.
- **Blast-Radius Focus Mode:** Single-click highlights direct neighbors; "Isolate Impact" button filters the canvas down to the transitive upstream/downstream subgraph of the selected node.
- **Search & Quick Jump:** Fuzzy search across node names, routes (`/api/v1/...`), entity names, and env vars.
- **Noise Suppression:** Utility/boilerplate filtering (e.g., toggle visibility of logging, pure DTOs, UI primitive components) so architectural signal stays dominant.
- **Deterministic Layouts:** Layout positions are computed deterministically (e.g., via ELK layered/compound layout) so the graph does not jump randomly between reloads.

---

## 10. v1 Acceptance Criteria

v1 is considered complete when all of the following pass automatically or via repeatable manual verification on the two benchmark repositories:

1. **Deterministic Build:** Running `strata analyze` twice on the same commit produces byte-for-byte identical `strata.graph.json` output (ignoring optional run timestamps) in under 15 seconds on medium-sized repos (< 500 files).
2. **Zero-Execution Offline Analysis:** Analysis succeeds on a fresh `git clone` with no `node_modules`, no `.NET` build artifacts, no `.env` secrets, and no running Docker containers.
3. **Full-Stack Monolith Fidelity:** On a Next.js + Prisma + Stripe repository:
   - L1 accurately displays the App, PostgreSQL datastore, and Stripe external boundary.
   - L2 distinguishes client UI, Next.js server/API layer, Prisma ORM seam, and Stripe webhook seam.
   - Execution Flow cleanly traces a checkout interaction from UI → API/server action → Prisma entity writes + Stripe API call.
   - Data Lifecycle lists every reader and writer for core Prisma models without requiring manual configuration.
4. **Polyglot Cross-Seam Fidelity:** On an ASP.NET Core + EF Core + React/Vite + OpenAPI repository:
   - L2 shows the React frontend, OpenAPI `/api/v1` contract seam, ASP.NET Core API, and PostgreSQL/EF Core layer.
   - Execution Flow stitches at least 90% of frontend API calls across the OpenAPI boundary to their exact C# controller/endpoint handlers and downstream EF Core entities.
   - Rules & Verification Overlay visually distinguishes high-branching domain logic (e.g., conflict/rule validation) from basic CRUD endpoints, and links backend/frontend/E2E test files to covered units.
5. **No-Code Comprehension Check:** Selecting any endpoint, entity, or capability displays a populated Semantic Contract Card (interface signature, DB touches, external calls, fan-in/fan-out) with zero raw code blocks shown by default.
6. **Blast-Radius Accuracy:** Selecting an OpenAPI route or database entity highlights both upstream UI callers and downstream storage/service impacts, and accurately flags any orphaned endpoints or unresolved frontend routes.
7. **Self-Verification:** The Strata repository itself passes static typecheck, lint, unit tests for each extractor/stitcher, and snapshot tests verifying IR output against fixture repos.

---

## 11. v1 Delivery Slices

- [x] **Slice 0 — Walking Skeleton (CLI + IR + Viewer Shell):** Monorepo setup (`packages/analyzer`, `packages/web`), `./play` & `./verify` scripts, deterministic `strata.graph.json` schema/serializer, basic infra extractor (`docker-compose.yml`, `.env.example`, `package.json`), and React + ELK viewer with L1→L2 drill-down, breadcrumbs, and a basic Semantic Contract Card.
- [x] **Slice 1 — TypeScript / Next.js / Prisma Extractor (`../E-Commerce`):** Extract Next.js routes, API handlers, client/server actions, fetch calls, external SDKs (Stripe), and `schema.prisma` reads/writes; add anchor-based L3 capability grouping and deterministic edge rollup (L4 → L1).
- [x] **Slice 2 — .NET / ASP.NET Core / EF Core + OpenAPI Stitcher (`../Scheduling`):** Extract `*.csproj`/`*.slnx`, controllers/Minimal APIs, DI services, EF Core `DbContext`/`DbSet<T>`, and OpenAPI 3.x specs; stitch frontend HTTP calls to backend routes and surface unmatched/orphaned route diagnostics.
- [x] **Slice 3 — Execution Flow & Data Lifecycle Lenses:** Add the left-to-right Execution Flow lens (anchored on any selected entry point), the entity-centric Data Lifecycle lens, and the top lens switcher preserving selection where applicable.
- [ ] **Slice 4 — Contracts & Blast Radius + Search & Noise Suppression:** Add the Contracts & Blast Radius lens (1-hop / 2-hop / Full upstream & downstream highlighting + Isolate Impact mode), fuzzy search / quick jump, and utility/boilerplate noise filtering.
- [ ] **Slice 5 — Rules & Verification Overlay:** Add static branch/guard-clause complexity scoring (Rule-Density) and static test file indexing (`*.test.*`, `*.spec.*`, `*Tests.cs`, E2E) → `TESTS` edges (Verification), rendered as a toggleable heatmap overlay.