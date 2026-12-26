#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { analyzeRepository } from './analyze.js';
import type { StrataGraph } from './ir.js';
import { serializeGraph } from './serializer.js';

function isValidStrataGraph(value: unknown): value is StrataGraph {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.schemaVersion === 'string' &&
    typeof obj.repoName === 'string' &&
    typeof obj.rootId === 'string' &&
    Array.isArray(obj.nodes) &&
    Array.isArray(obj.edges)
  );
}

function sanitizeMermaidId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_]/g, '_');
}

function sanitizeMermaidText(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/[`"\\<>|[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function writeFileAtomicNoSymlink(targetPath: string, content: string): void {
  const resolved = path.resolve(targetPath);
  const dir = path.dirname(resolved);

  // Reject symlinked existing destination or directory
  try {
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to write to symlink destination: ${targetPath}`);
    }
    if (st.isDirectory()) {
      throw new Error(`Output path is a directory: ${targetPath}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
  }

  // Reject symlinked existing parent components
  const parts = dir.split(path.sep);
  let current = parts[0] === '' ? path.sep : parts[0] ?? '';
  for (let i = 1; i < parts.length; i++) {
    current = path.join(current, parts[i]!);
    try {
      const st = fs.lstatSync(current);
      if (st.isSymbolicLink()) {
        throw new Error(`Refusing to write through symlinked directory: ${current}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    }
  }

  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.strata-tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(8).toString('hex')}`);
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function renderArchitectureMarkdown(graph: StrataGraph): string {
  const lines: string[] = [];
  lines.push(`# ${sanitizeMermaidText(graph.repoName)} — Architecture Diagram`);
  lines.push('');
  lines.push('_Generated deterministically by Strata (`./xray`)._');
  lines.push('');
  lines.push('```mermaid');
  lines.push('flowchart TD');

  const l1Nodes = graph.nodes.filter((n) => n.abstractionLevel === 'L1');
  const l2Nodes = graph.nodes.filter((n) => n.abstractionLevel === 'L2');

  for (const node of l1Nodes) {
    const mid = sanitizeMermaidId(node.id);
    const safeName = sanitizeMermaidText(node.name);
    const safeKind = sanitizeMermaidText(node.kind);
    if (node.id === graph.rootId && l2Nodes.length > 0) {
      lines.push(`  subgraph ${mid}["${safeName} (L1 ${safeKind})"]`);
      for (const child of l2Nodes) {
        const cid = sanitizeMermaidId(child.id);
        lines.push(`    ${cid}["${sanitizeMermaidText(child.name)} (${sanitizeMermaidText(child.kind)})"]`);
      }
      lines.push('  end');
    } else {
      lines.push(`  ${mid}["${safeName} (L1 ${safeKind})"]`);
    }
  }

  for (const edge of graph.edges) {
    if (edge.kind === 'CONTAINS') continue;
    const src = sanitizeMermaidId(edge.source);
    const tgt = sanitizeMermaidId(edge.target);
    const label = sanitizeMermaidText(edge.label ? `${edge.kind}: ${edge.label}` : edge.kind);
    lines.push(`  ${src} -->|${label}| ${tgt}`);
  }

  lines.push('```');
  lines.push('');
  return `${lines.join('\n')}`;
}

function parseOutArg(args: string[], defaultPath: string): string {
  const outIdx = args.indexOf('--out');
  if (outIdx === -1) return defaultPath;
  const val = args[outIdx + 1];
  if (!val || val.startsWith('--')) {
    throw new Error('Missing value for --out option');
  }
  return val;
}

function main(): void {
  const args = process.argv.slice(2);
  const command = args[0];

  try {
    if (command === 'analyze') {
      const targetRepo = args[1] && !args[1].startsWith('--') ? args[1] : '.';
      const outPath = parseOutArg(args, 'strata.graph.json');

      const graph = analyzeRepository(targetRepo);
      const serialized = serializeGraph(graph);

      writeFileAtomicNoSymlink(outPath, serialized);
      console.log(`Wrote ${graph.nodes.length} nodes and ${graph.edges.length} edges to ${outPath}`);
      const warnCount = graph.diagnostics.filter((d) => d.severity === 'warning' || d.severity === 'error').length;
      if (warnCount > 0) {
        console.error(`Diagnostics: ${warnCount} warning/error item(s) recorded in ${outPath}`);
      }
      return;
    }

    if (command === 'diagram') {
      const graphPath = args[1] && !args[1].startsWith('--') ? args[1] : 'strata.graph.json';
      const outPath = parseOutArg(args, 'DIAGRAMS/architecture.md');

      const raw = fs.readFileSync(path.resolve(graphPath), 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!isValidStrataGraph(parsed)) {
        throw new Error(`Invalid strata.graph.json schema in ${graphPath}`);
      }
      const markdown = renderArchitectureMarkdown(parsed);

      writeFileAtomicNoSymlink(outPath, markdown);
      console.log(`Wrote architecture diagram to ${outPath}`);
      return;
    }
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  console.error('Usage: strata analyze <repoPath> [--out strata.graph.json] | strata diagram <graphPath> [--out DIAGRAMS/architecture.md]');
  process.exit(1);
}

main();
