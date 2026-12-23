#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { analyzeRepository } from './analyze.js';
import type { StrataGraph } from './ir.js';
import { serializeGraph } from './serializer.js';

function sanitizeMermaidId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_]/g, '_');
}

function renderArchitectureMarkdown(graph: StrataGraph): string {
  const lines: string[] = [];
  lines.push(`# ${graph.repoName} — Architecture Diagram`);
  lines.push('');
  lines.push('_Generated deterministically by Strata (`./xray`)._');
  lines.push('');
  lines.push('```mermaid');
  lines.push('flowchart TD');

  const l1Nodes = graph.nodes.filter((n) => n.abstractionLevel === 'L1');
  const l2Nodes = graph.nodes.filter((n) => n.abstractionLevel === 'L2');

  for (const node of l1Nodes) {
    const mid = sanitizeMermaidId(node.id);
    if (node.id === graph.rootId && l2Nodes.length > 0) {
      lines.push(`  subgraph ${mid}["${node.name} (L1 ${node.kind})"]`);
      for (const child of l2Nodes) {
        const cid = sanitizeMermaidId(child.id);
        lines.push(`    ${cid}["${child.name} (${child.kind})"]`);
      }
      lines.push('  end');
    } else {
      lines.push(`  ${mid}["${node.name} (L1 ${node.kind})"]`);
    }
  }

  for (const edge of graph.edges) {
    if (edge.kind === 'CONTAINS') continue;
    const src = sanitizeMermaidId(edge.source);
    const tgt = sanitizeMermaidId(edge.target);
    const label = edge.label ? `${edge.kind}: ${edge.label}` : edge.kind;
    lines.push(`  ${src} -->|${label}| ${tgt}`);
  }

  lines.push('```');
  lines.push('');
  return `${lines.join('\n')}`;
}

function main(): void {
  const args = process.argv.slice(2);
  const command = args[0];

  if (command === 'analyze') {
    const targetRepo = args[1] ?? '.';
    const outIdx = args.indexOf('--out');
    const outPath = outIdx !== -1 ? args[outIdx + 1] : 'strata.graph.json';

    const graph = analyzeRepository(targetRepo);
    const serialized = serializeGraph(graph);

    const resolvedOut = path.resolve(outPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.writeFileSync(resolvedOut, serialized, 'utf8');
    console.log(`Wrote ${graph.nodes.length} nodes and ${graph.edges.length} edges to ${outPath}`);
    return;
  }

  if (command === 'diagram') {
    const graphPath = args[1] ?? 'strata.graph.json';
    const outIdx = args.indexOf('--out');
    const outPath = outIdx !== -1 ? args[outIdx + 1] : 'DIAGRAMS/architecture.md';

    const raw = fs.readFileSync(path.resolve(graphPath), 'utf8');
    const graph = JSON.parse(raw) as StrataGraph;
    const markdown = renderArchitectureMarkdown(graph);

    const resolvedOut = path.resolve(outPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.writeFileSync(resolvedOut, markdown, 'utf8');
    console.log(`Wrote architecture diagram to ${outPath}`);
    return;
  }

  console.error('Usage: strata analyze <repoPath> [--out strata.graph.json] | strata diagram <graphPath> [--out DIAGRAMS/architecture.md]');
  process.exit(1);
}

main();
