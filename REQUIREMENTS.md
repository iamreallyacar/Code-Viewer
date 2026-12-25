# Requirements

## Goal
Build **Strata**, a purely deterministic static-analysis tool and interactive visual map that parses a repository's source code, schemas, configs, and API contracts into a multi-level, multi-perspective architecture graph—validated against two benchmark repositories (`../E-Commerce` Next.js/Prisma/Stripe monolith and `../Scheduling` ASP.NET Core/EF Core/React/OpenAPI polyglot app) without executing target code or using LLMs.

## Non-Goals
- **No LLM or AI-generated summaries:** Every node, edge, cluster label, and card field is derived deterministically from static repository artifacts; re-running on the same commit produces byte-for-byte identical output.
- **No runtime instrumentation or code execution:** Analysis succeeds on a fresh `git clone` with no `node_modules`, `.NET` build artifacts, `.env` secrets, or running Docker containers.
- **No IDE or code-editor replacement:** Raw file viewing is hidden behind an opt-in collapsed source reference link.
- **No flat file-import hairball:** File-to-file `import`/`using` edges are intermediate parsing signals, not the primary user-facing graph.
- **No universal language support (v1–v3):** Scoped to TypeScript/JavaScript (React/Next.js/Prisma), C# (.NET/ASP.NET Core/EF Core), and common config/OpenAPI formats.
- **No live git/PR collaboration platform:** Runs locally against a checked-out repository on disk.
- **No manual node dragging (v3):** All layouts are 100% deterministic.

## Domain Rules
- **Static IR (`strata.graph.json`):** Normalized nodes (`id`, `abstractionLevel` `L1`–`L4`, `kind`, `parentId`, `contract`, `sideEffects`, `metrics`, `sourceRefs`) and typed directed edges (`CONTAINS`, `CALLS_HTTP`, `CALLS_INTERNAL`, `CALLS_EXTERNAL`, `READS_ENTITY`, `WRITES_ENTITY`, `MUTATES_STATE`, `IMPLEMENTS_CONTRACT`, `CONSUMES_CONTRACT`, `VALIDATES`, `TESTS`) with deterministic edge rollup across ancestor levels.
- **Levels of Abstraction:** `L1` System Context, `L2` Containers & Seams, `L3` Domain Capabilities (anchor-based slicing by route namespace/aggregate entity, `Shared Kernel` for 3+ capability references, optional `strata.config.json` overrides), `L4` Structural Units.
- **5 Perspectives (Strict Edge Ownership in v3):**
  - **Architecture:** `CALLS_HTTP`, `CALLS_INTERNAL`, `CALLS_EXTERNAL`, `IMPLEMENTS_CONTRACT`, `CONSUMES_CONTRACT`.
  - **Execution Flow:** `CALLS_HTTP`, `CALLS_INTERNAL`, `CALLS_EXTERNAL` (+ terminal DB/external touches).
  - **Data Lifecycle:** `READS_ENTITY`, `WRITES_ENTITY`, `MUTATES_STATE`.
  - **Contracts & Blast Radius:** `IMPLEMENTS_CONTRACT`, `CONSUMES_CONTRACT` (+ upstream/downstream edges of selected node).
  - **Rules & Verification (Overlay):** `TESTS` edges + branch/guard-clause rule-density heatmap when toggled on.
- **Semantic Contract Card:** Clicking any node opens a right-hand black-box card (header, public contract, side-effect tags, static signals, and collapsed file/line escape hatch) with zero raw code blocks shown by default.

## v1

### Slice 0 — Walking Skeleton (CLI + IR + Viewer Shell)
- [x] Monorepo setup (`packages/analyzer`, `packages/web`), `./play` & `./verify` scripts, deterministic `strata.graph.json` schema/serializer (byte-for-byte identical across runs, < 15s on medium repos).
- [x] Basic infra extractor (`docker-compose.yml`, `Dockerfile`, `.env.example`, `package.json`) and viewer shell with L1→L2 drill-down, breadcrumbs, and a basic Semantic Contract Card.

### Slice 1 — TypeScript / Next.js / Prisma Extractor (`../E-Commerce`)
- [x] Extract Next.js App/Pages Router routes, API handlers, client/server actions, fetch calls, external SDKs (Stripe), and `schema.prisma` models/reads/writes.
- [x] Add anchor-based L3 capability grouping (`Shared Kernel` fallback + `strata.config.json` overrides) and deterministic edge rollup (L4 → L1).

### Slice 2 — .NET / ASP.NET Core / EF Core + OpenAPI Stitcher (`../Scheduling`)
- [x] Extract `*.csproj`/`*.slnx`, controllers/Minimal APIs, DI services, EF Core `DbContext`/`DbSet<T>`, and OpenAPI 3.x specs.
- [x] Deterministically stitch >= 90% of frontend HTTP calls across the OpenAPI boundary to backend route handlers and surface unmatched/orphaned route diagnostics.

### Slice 3 — Execution Flow & Data Lifecycle Lenses
- [x] Add the left-to-right Execution Flow lens (anchored on any selected entry point) and entity-centric Data Lifecycle lens, with a top lens switcher preserving selection where applicable.

### Slice 4 — Contracts & Blast Radius + Search & Noise Suppression
- [x] Add the Contracts & Blast Radius lens (1-hop / 2-hop / Full upstream & downstream highlighting + Isolate Impact mode).
- [x] Add fuzzy search / quick jump across node names, routes, entities, and env vars, plus utility/boilerplate noise suppression.

### Slice 5 — Rules & Verification Overlay
- [x] Add static branch/guard-clause complexity scoring (Rule-Density) and static test file indexing (`*.test.*`, `*.spec.*`, `*Tests.cs`, E2E) → `TESTS` edges (Verification), rendered as a toggleable heatmap overlay.

## v2

### Slice 1 — Unified Spatial Engine, Depth-of-Field & Territories Mode
- [x] Replace the ELK drill-down canvas with a unified deterministic seeded spatial canvas where `L1`–`L4` coexist with depth-of-field node/edge opacity (`L1` crisp → `L4` ghost), curved weighted edges, and **Territories (Nested Hulls)** mode.

### Slice 2 — Constellation Mode (Hub & Orbit)
- [x] Add the **Constellation** spatial mode (progressively sized hub nodes with orbiting children and containment tethers) and a toolbar toggle between Territories and Constellation.

### Slice 3 — Focus-in-Context & Perspectives as Lighting Modes
- [x] Wire click/zoom focal-plane shifting (dimming unrelated nodes while keeping outer layers vaguely visible) and adapt all 5 perspectives, search, and Semantic Contract Card to operate on the unified spatial canvas.

## v3

### Slice 1 — Remove Dragging & Strict Edge Ownership
- [x] Remove manual node/cluster dragging, drag position overrides, dynamic hull recomputation, and Reset Layout; hide all non-active perspective edges; scope the Territories/Constellation toggle to Architecture.

### Slice 2 — Perspective-Driven Layouts, Unconnected Band & Transitions
- [x] Implement deterministic per-perspective layouts (Architecture containment, Execution Flow L→R, Data Lifecycle entity-centered, Contracts/Blast Radius seam & concentric hop rings), a dimmed "Unconnected" band for orphaned nodes, and smooth animated transitions between perspectives.
