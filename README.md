# README

A pure static-analysis codebase cartographer that turns a repository into an interactive, multi-layered architecture graph—letting you understand how a system works, how data moves through it, and what breaks when something changes without digging through raw implementation files.

See [REQUIREMENTS.md](REQUIREMENTS.md) for the full problem statement, Non-Goals, graph model, lens specifications, and v1 acceptance criteria.

## Core Idea

Most code visualizers plot raw file-to-file imports, which quickly turn into unreadable hairballs. Strata deterministically parses source ASTs, database schemas, API contracts, and infrastructure configs into a single typed graph organized across two axes:

- **Vertical (Levels of Abstraction):** Zoom semantically from External System Context (L1) → Containers & Seams (L2) → Domain Capabilities (L3) → Structural Units (L4).
- **Horizontal (Perspectives):** Switch lenses at any zoom level—**Architecture**, **Execution Flow**, **Data Lifecycle**, **Contracts & Blast Radius**, and **Rules & Verification Overlay**.
- **No-Code Inspection:** Clicking any node opens a **Semantic Contract Card** showing its public interface, inputs/outputs, database touches, external calls, and static complexity signals rather than raw source code.

## v1 Target Ecosystem

Strata v1 analyzes repositories offline using zero runtime execution and zero LLM inference, with first-class static extractors for:

- **TypeScript / React / Next.js** (pages, app routes, API routes, server actions, hooks, client API calls, Prisma schemas)
- **.NET / C# / ASP.NET Core** (controllers, Minimal APIs, services, validators, EF Core `DbContext` & entities)
- **Cross-Boundary Seams** (OpenAPI 3.x specs, Docker Compose, `.env.example`, external SDKs, and test suites)

## Proposed Architecture

- **Analyzer CLI (`packages/analyzer`):** TypeScript / Node.js static extraction pipeline powered by the TypeScript Compiler API (TS/TSX), `web-tree-sitter` (C#), and structured schema parsers (`schema.prisma`, OpenAPI, `*.csproj`, `package.json`, `docker-compose.yml`). Emits a deterministic `strata.graph.json` artifact.
- **Graph Viewer (`packages/web`):** Local React + TypeScript interactive canvas with hierarchical layout (ELK), semantic zoom, lens filtering, blast-radius highlighting, and contract inspection panels.

## Planned Workflow

```bash
# Analyze a local repository and emit the static graph IR
npx strata analyze /path/to/repo --out strata.graph.json

# Launch the interactive graph viewer
npx strata view strata.graph.json
```