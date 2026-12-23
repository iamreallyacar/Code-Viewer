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
- [x] **Slice 4 — Contracts & Blast Radius + Search & Noise Suppression:** Add the Contracts & Blast Radius lens (1-hop / 2-hop / Full upstream & downstream highlighting + Isolate Impact mode), fuzzy search / quick jump, and utility/boilerplate noise filtering.
- [x] **Slice 5 — Rules & Verification Overlay:** Add static branch/guard-clause complexity scoring (Rule-Density) and static test file indexing (`*.test.*`, `*.spec.*`, `*Tests.cs`, E2E) → `TESTS` edges (Verification), rendered as a toggleable heatmap overlay.

---

## 12. v2 Spatial Canvas & Depth-of-Field Redesign

v2 completely replaces the v1 ELK box-and-drill-down canvas with a unified, multi-scale spatial map where all abstraction levels (`L1`–`L4`) coexist on a single canvas without separate layer tabs.

### Core UX & Rendering Requirements

1. **Unified Multi-Scale Canvas (No Layer Tabs):**
   - All `L1`–`L4` nodes exist simultaneously on one spatial canvas (the v1 ELK drill-down canvas is removed).
   - **Depth-of-Field Opacity:** Default view focuses on `L1` (crisp, full opacity), with `L2` vague, `L3` fainter, and `L4` barely-there ghost dots so density and topology are visible without clutter.
   - **Edge Depth-of-Field:** Edge visibility follows the same depth-of-field—`L1`/`L2` aggregated edges are prominent at default zoom, while deeper `L3`/`L4` edges are progressively fainter until zoomed in or focused.
   - **Focus-in-Context:** Clicking any node (at any level) or zooming smoothly shifts the focal plane to that level/node, lighting up the node and its connected path across boundaries while keeping outer layers vaguely visible in the background for spatial orientation.
2. **Two Switchable Spatial Modes:**
   - **Territories (Nested Hulls):** `L1` → `L2` → `L3` rendered as soft organic nested regions/hulls, with `L4` nodes positioned inside them. Dragging a node updates its parent hull dynamically.
   - **Constellation (Hub & Orbit):** `L1`/`L2`/`L3` rendered as progressively larger hub nodes with their child nodes orbiting around them as smaller satellites connected by subtle containment tethers.
3. **Free-Form Dragging & Weighted Curved Edges:**
   - Deterministic seeded initial layout (settled before render so the graph never wobbles or reshuffles randomly on reload).
   - Session-only free-form dragging of any node (or cluster), with a **Reset Layout** control.
   - Curved edges whose stroke thickness encodes connection weight (call count / rollup weight).
4. **Perspectives as Lighting Modes:**
   - All 5 v1 lenses (Architecture, Execution Flow, Data Lifecycle, Contracts & Blast Radius, Rules & Verification) operate in-place on the same spatial map—controlling highlighting, dimming, and overlays without switching to a different layout.

### v2 Delivery Slices

- [x] **Slice 6 — Unified Spatial Engine, Depth-of-Field & Territories Mode:** Replace the ELK drill-down viewer with a deterministic seeded spatial canvas, depth-of-field node/edge opacity (`L1` default → `L4` ghost), curved weighted edges, session-only node dragging + Reset Layout, and **Territories (Nested Hulls)** mode.
- [x] **Slice 7 — Constellation Mode (Hub & Orbit):** Add the **Constellation** spatial mode (progressively sized hub nodes with orbiting children and containment tethers) and a toolbar toggle to switch cleanly between Territories and Constellation.
- [x] **Slice 8 — Focus-in-Context & Perspectives as Lighting Modes:** Wire click/zoom focal-plane shifting (dimming unrelated nodes while keeping outer layers vaguely visible) and adapt all 5 v1 perspectives + search + Semantic Contract Card to operate as in-place lighting/filter modes on the unified spatial canvas.

---

## 13. v3 Perspective-Driven Layouts & Strict Edge Filtering

v3 replaces v2's static in-place perspective positioning and manual node dragging with deterministic, perspective-driven layouts and strict per-perspective edge visibility.

### Core UX & Rendering Requirements

1. **Remove Free-Form Dragging:**
   - Remove manual node/cluster dragging, drag position overrides, dynamic hull recomputation on drag, and the **Reset Layout** control. All layouts are 100% deterministic.
2. **Strict Per-Perspective Edge Visibility:**
   - Edges belonging to other perspectives are **completely hidden** (never shown or dimmed) unless their perspective is active:
     - **Architecture:** `CALLS_HTTP`, `CALLS_INTERNAL`, `CALLS_EXTERNAL`, `IMPLEMENTS_CONTRACT`, `CONSUMES_CONTRACT`
     - **Execution Flow:** `CALLS_HTTP`, `CALLS_INTERNAL`, `CALLS_EXTERNAL` (+ terminal DB/external touches along the traced flow)
     - **Data Lifecycle:** `READS_ENTITY`, `WRITES_ENTITY`, `MUTATES_STATE`
     - **Contracts & Blast Radius:** `IMPLEMENTS_CONTRACT`, `CONSUMES_CONTRACT` (+ upstream/downstream edges of the selected node)
     - **Rules & Verification (Overlay):** `TESTS` edges only when toggled on
3. **Perspective-Driven Layouts with Smooth Transitions:**
   - Switching perspectives deterministically rearranges nodes into a layout tailored to that perspective, smoothly animating node positions:
     - **Architecture:** Containment layout (**Territories** & **Constellation** modes preserved; mode toggle shown only in Architecture).
     - **Execution Flow:** Left-to-right layered flow (`Entry UI → API/Seam → Services → DB/External`).
     - **Data Lifecycle:** Entity-centered layout (DB entities in the center, readers on one side, writers/mutators on the other).
     - **Contracts & Blast Radius:** Seam-centered layout by default; concentric hop rings (`1-hop`, `2-hop`, `Full`) radiating from the selected node when focused.
   - **Dimmed Unconnected Band:** In non-Architecture perspectives, nodes with no connections in the active perspective remain visible and dimmed in a tidy **"Unconnected"** band below the main layout so orphaned/unconnected nodes are easy to spot and inspect.

### v3 Delivery Slices

- [ ] **Slice 9 — Remove Dragging & Strict Edge Ownership:** Strip free-form node dragging and Reset Layout; hide all non-active perspective edges; scope the Territories/Constellation toggle to Architecture.
- [ ] **Slice 10 — Perspective-Driven Layouts, Unconnected Band & Transitions:** Implement deterministic per-perspective layouts (Execution Flow L→R, Data Lifecycle entity-centered, Contracts/Blast Radius seam & hop-ring), the dimmed Unconnected band, and smooth animated node transitions between perspectives.
