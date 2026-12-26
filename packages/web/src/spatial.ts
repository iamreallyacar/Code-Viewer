import {
  compareCodeUnits,
  computeBlastRadius,
  FLOW_EDGE_KINDS,
  getDataLifecycleSubgraph,
  getExecutionFlowSubgraph,
  isBoundarySeamNode,
  type HopDepth,
  type LensId,
} from './lenses';
import type { AbstractionLevel, GraphEdge, GraphNode, StrataGraph } from './types';

export type SpatialMode = 'territories' | 'constellation';

export interface Point {
  x: number;
  y: number;
}

export interface SpatialNodeLayout {
  node: GraphNode;
  x: number;
  y: number;
  radius: number;
  levelNum: 1 | 2 | 3 | 4;
  childCount: number;
}

export interface TerritoryHull {
  nodeId: string;
  name: string;
  levelNum: 1 | 2 | 3;
  kind: string;
  path: string;
  labelX: number;
  labelY: number;
}

export interface ContainmentTether {
  id: string;
  parentId: string;
  childId: string;
  levelNum: 1 | 2 | 3 | 4;
}

export interface UnconnectedBand {
  x: number;
  y: number;
  width: number;
  height: number;
  count: number;
  nodeIds: Set<string>;
}

export interface HopRingGuide {
  hop: number;
  radius: number;
}

export interface SpatialLayout {
  mode: SpatialMode;
  nodes: SpatialNodeLayout[];
  nodeById: Map<string, SpatialNodeLayout>;
  positions: Map<string, Point>;
  tethers: ContainmentTether[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number };
  unconnectedBand?: UnconnectedBand;
  hopRings?: HopRingGuide[];
}

export type NodeLightingRole = 'normal' | 'anchor' | 'upstream' | 'downstream' | 'boundary';

export interface NodeLighting {
  opacity: number;
  highlighted: boolean;
  dimmed: boolean;
  role: NodeLightingRole;
}

export interface EdgeLighting {
  opacity: number;
  highlighted: boolean;
  dimmed: boolean;
}

export interface LightingState {
  focalLevel: 1 | 2 | 3 | 4;
  nodes: Map<string, NodeLighting>;
  edges: Map<string, EdgeLighting>;
}

export interface LightingOptions {
  lens: LensId;
  zoom: number;
  selectedNodeId: string | null;
  flowAnchorId: string | null;
  entityFilterId: string | null;
  hopDepth: HopDepth;
  isolateImpact: boolean;
  overlayActive?: boolean;
}

export interface PerspectiveLayoutOptions {
  lens: LensId;
  mode: SpatialMode;
  selectedNodeId: string | null;
  flowAnchorId: string | null;
  entityFilterId: string | null;
  hopDepth: HopDepth;
  isolateImpact?: boolean;
}

export function computeFitZoom(
  bounds: { width: number; height: number },
  viewWidth = 1200,
  viewHeight = 840,
): number {
  const padW = Math.max(1, bounds.width + 120);
  const padH = Math.max(1, bounds.height + 120);
  const raw = Math.min(viewWidth / padW, viewHeight / padH);
  return Math.min(1.5, Math.max(0.15, Math.round(raw * 100) / 100));
}

const ARCHITECTURE_EDGE_KINDS = new Set([
  'CALLS_HTTP',
  'CALLS_INTERNAL',
  'CALLS_EXTERNAL',
  'IMPLEMENTS_CONTRACT',
  'CONSUMES_CONTRACT',
]);

const EXECUTION_FLOW_EDGE_KINDS = new Set([
  'CALLS_HTTP',
  'CALLS_INTERNAL',
  'CALLS_EXTERNAL',
  'READS_ENTITY',
  'WRITES_ENTITY',
  'MUTATES_STATE',
]);

const DATA_LIFECYCLE_EDGE_KINDS = new Set([
  'READS_ENTITY',
  'WRITES_ENTITY',
  'MUTATES_STATE',
]);

const CONTRACT_EDGE_KINDS = new Set([
  'IMPLEMENTS_CONTRACT',
  'CONSUMES_CONTRACT',
]);

export function levelToNumber(level: AbstractionLevel): 1 | 2 | 3 | 4 {
  switch (level) {
    case 'L1':
      return 1;
    case 'L2':
      return 2;
    case 'L3':
      return 3;
    case 'L4':
      return 4;
  }
}

export function zoomToFocalLevel(zoom: number): 1 | 2 | 3 | 4 {
  if (zoom < 0.85) return 1;
  if (zoom < 1.45) return 2;
  if (zoom < 2.2) return 3;
  return 4;
}

export function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function baseNodeRadius(levelNum: 1 | 2 | 3 | 4, mode: SpatialMode): number {
  if (mode === 'constellation') {
    switch (levelNum) {
      case 1:
        return 44;
      case 2:
        return 24;
      case 3:
        return 11;
      case 4:
        return 4.5;
    }
  }
  // Territories mode: L4 nodes sit inside nested hulls
  switch (levelNum) {
    case 1:
      return 34;
    case 2:
      return 20;
    case 3:
      return 11;
    case 4:
      return 5;
  }
}

function hullPaddingForLevel(levelNum: 1 | 2 | 3): number {
  switch (levelNum) {
    case 1:
      return 64;
    case 2:
      return 42;
    case 3:
      return 26;
  }
}

interface PlacedChild {
  id: string;
  dx: number;
  dy: number;
  subtreeRadius: number;
}

function packSiblings(
  items: Array<{ id: string; radius: number }>,
  gap: number,
  seedKey: string,
): { children: PlacedChild[]; boundingRadius: number } {
  if (items.length === 0) {
    return { children: [], boundingRadius: 0 };
  }
  if (items.length === 1) {
    return {
      children: [{ id: items[0].id, dx: 0, dy: 0, subtreeRadius: items[0].radius }],
      boundingRadius: items[0].radius,
    };
  }

  const rng = seededRandom(hashString(seedKey));
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const placed: PlacedChild[] = items.map((item, idx) => {
    const angle = idx * goldenAngle + (rng() - 0.5) * 0.25;
    const dist = Math.sqrt(idx + 0.5) * (item.radius + gap) * 0.9;
    return {
      id: item.id,
      dx: Math.cos(angle) * dist,
      dy: Math.sin(angle) * dist,
      subtreeRadius: item.radius,
    };
  });

  // Deterministic relaxation to eliminate overlaps
  const iterations = 28;
  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        const vx = b.dx - a.dx;
        const vy = b.dy - a.dy;
        const dist = Math.hypot(vx, vy) || 0.001;
        const minDist = a.subtreeRadius + b.subtreeRadius + gap;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.52;
          const nx = vx / dist;
          const ny = vy / dist;
          a.dx -= nx * push;
          a.dy -= ny * push;
          b.dx += nx * push;
          b.dy += ny * push;
        }
      }
    }
  }

  // Re-center around centroid
  let cx = 0;
  let cy = 0;
  for (const p of placed) {
    cx += p.dx;
    cy += p.dy;
  }
  cx /= placed.length;
  cy /= placed.length;

  let maxExtent = 0;
  for (const p of placed) {
    p.dx -= cx;
    p.dy -= cy;
    const extent = Math.hypot(p.dx, p.dy) + p.subtreeRadius;
    if (extent > maxExtent) maxExtent = extent;
  }

  return { children: placed, boundingRadius: maxExtent };
}

export function computeSpatialLayout(graph: StrataGraph, mode: SpatialMode): SpatialLayout {
  const sortedNodes = [...graph.nodes].sort((a, b) => compareCodeUnits(a.id, b.id));
  const nodeMap = new Map(sortedNodes.map((n) => [n.id, n]));
  const childrenByParent = new Map<string, GraphNode[]>();
  const roots: GraphNode[] = [];

  for (const node of sortedNodes) {
    if (node.parentId && nodeMap.has(node.parentId)) {
      const list = childrenByParent.get(node.parentId) ?? [];
      list.push(node);
      childrenByParent.set(node.parentId, list);
    } else {
      roots.push(node);
    }
  }

  // Bottom-up subtree radius & local child offsets
  const localOffsets = new Map<string, Point>();
  const subtreeRadiusById = new Map<string, number>();

  function measureSubtree(node: GraphNode): number {
    const levelNum = levelToNumber(node.abstractionLevel);
    const ownRadius = baseNodeRadius(levelNum, mode);
    const children = childrenByParent.get(node.id) ?? [];

    if (children.length === 0) {
      subtreeRadiusById.set(node.id, ownRadius);
      return ownRadius;
    }

    const childMeasures = children.map((child) => ({
      id: child.id,
      radius: measureSubtree(child),
    }));

    if (mode === 'constellation') {
      // Orbit children around the hub
      const maxChildR = Math.max(...childMeasures.map((c) => c.radius));
      const baseOrbit = ownRadius + maxChildR + (levelNum === 1 ? 72 : levelNum === 2 ? 42 : 22);
      const count = childMeasures.length;
      const circumferenceNeeded = childMeasures.reduce((sum, c) => sum + c.radius * 2 + 18, 0);
      const orbitRadius = Math.max(baseOrbit, circumferenceNeeded / (2 * Math.PI));
      const angleOffset = (hashString(node.id) % 360) * (Math.PI / 180);

      for (let i = 0; i < count; i++) {
        const angle = angleOffset + (i / count) * Math.PI * 2;
        localOffsets.set(childMeasures[i].id, {
          x: Math.cos(angle) * orbitRadius,
          y: Math.sin(angle) * orbitRadius,
        });
      }

      const totalRadius = orbitRadius + maxChildR + 18;
      subtreeRadiusById.set(node.id, totalRadius);
      return totalRadius;
    }

    // Territories mode: pack children organically inside parent
    const gap = levelNum === 1 ? 34 : levelNum === 2 ? 22 : 14;
    const packed = packSiblings(childMeasures, gap, node.id);
    for (const c of packed.children) {
      localOffsets.set(c.id, { x: c.dx, y: c.dy });
    }
    const pad = levelNum === 1 ? 48 : levelNum === 2 ? 32 : 20;
    const totalRadius = Math.max(ownRadius, packed.boundingRadius + pad);
    subtreeRadiusById.set(node.id, totalRadius);
    return totalRadius;
  }

  for (const root of roots) {
    measureSubtree(root);
  }

  // Place roots: primary system root at center (0,0), other L1 roots orbiting around it
  const primaryRoot = roots.find((r) => r.id === graph.rootId) ?? roots[0];
  const otherRoots = roots.filter((r) => r !== primaryRoot);
  const positions = new Map<string, Point>();

  if (primaryRoot) {
    positions.set(primaryRoot.id, { x: 0, y: 0 });
    const primaryR = subtreeRadiusById.get(primaryRoot.id) ?? 120;

    if (otherRoots.length > 0) {
      const maxOtherR = Math.max(...otherRoots.map((r) => subtreeRadiusById.get(r.id) ?? 40));
      const ringRadius = primaryR + maxOtherR + (mode === 'constellation' ? 110 : 95);
      for (let i = 0; i < otherRoots.length; i++) {
        // Place external services / datastores / actors on a balanced ring around system
        const angle = -Math.PI / 2 + (i / otherRoots.length) * Math.PI * 2;
        positions.set(otherRoots[i].id, {
          x: Math.cos(angle) * ringRadius,
          y: Math.sin(angle) * ringRadius,
        });
      }
    }
  }

  // Top-down world coordinate propagation
  function assignWorldPositions(parent: GraphNode): void {
    const parentPos = positions.get(parent.id) ?? { x: 0, y: 0 };
    const children = childrenByParent.get(parent.id) ?? [];
    for (const child of children) {
      const offset = localOffsets.get(child.id) ?? { x: 0, y: 0 };
      positions.set(child.id, {
        x: Math.round((parentPos.x + offset.x) * 100) / 100,
        y: Math.round((parentPos.y + offset.y) * 100) / 100,
      });
      assignWorldPositions(child);
    }
  }

  for (const root of roots) {
    const p = positions.get(root.id) ?? { x: 0, y: 0 };
    positions.set(root.id, {
      x: Math.round(p.x * 100) / 100,
      y: Math.round(p.y * 100) / 100,
    });
    assignWorldPositions(root);
  }

  const tethers: ContainmentTether[] = [];
  const spatialNodes: SpatialNodeLayout[] = sortedNodes.map((node) => {
    const pos = positions.get(node.id) ?? { x: 0, y: 0 };
    const levelNum = levelToNumber(node.abstractionLevel);
    const children = childrenByParent.get(node.id) ?? [];
    if (node.parentId && nodeMap.has(node.parentId)) {
      tethers.push({
        id: `tether:${node.parentId}->${node.id}`,
        parentId: node.parentId,
        childId: node.id,
        levelNum,
      });
    }
    return {
      node,
      x: pos.x,
      y: pos.y,
      radius: baseNodeRadius(levelNum, mode),
      levelNum,
      childCount: children.length,
    };
  });

  const nodeById = new Map(spatialNodes.map((n) => [n.node.id, n]));

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const sn of spatialNodes) {
    const pad = sn.levelNum === 1 ? 90 : 40;
    if (sn.x - pad < minX) minX = sn.x - pad;
    if (sn.y - pad < minY) minY = sn.y - pad;
    if (sn.x + pad > maxX) maxX = sn.x + pad;
    if (sn.y + pad > maxY) maxY = sn.y + pad;
  }

  if (!Number.isFinite(minX)) {
    minX = -300;
    minY = -200;
    maxX = 300;
    maxY = 200;
  }

  return {
    mode,
    nodes: spatialNodes,
    nodeById,
    positions,
    tethers,
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(400, maxX - minX),
      height: Math.max(300, maxY - minY),
    },
  };
}

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function convexHull(points: Point[]): Point[] {
  if (points.length <= 2) return points;
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function buildOrganicHullPath(points: Point[], pad: number): { path: string; labelX: number; labelY: number } {
  if (points.length === 0) {
    return { path: '', labelX: 0, labelY: 0 };
  }

  if (points.length === 1) {
    const { x, y } = points[0];
    const r = pad;
    const path = `M ${x - r} ${y} A ${r} ${r} 0 1 0 ${x + r} ${y} A ${r} ${r} 0 1 0 ${x - r} ${y} Z`;
    return { path, labelX: x, labelY: y - r - 8 };
  }

  // Generate padded polygon vertices around every point so even 2 collinear points form a smooth capsule
  const expandedSamples: Point[] = [];
  const sampleCount = 8;
  for (const pt of points) {
    for (let k = 0; k < sampleCount; k++) {
      const a = (k / sampleCount) * Math.PI * 2;
      expandedSamples.push({
        x: pt.x + Math.cos(a) * pad,
        y: pt.y + Math.sin(a) * pad,
      });
    }
  }

  const hull = convexHull(expandedSamples);
  if (hull.length < 3) {
    const { x, y } = points[0];
    const path = `M ${x - pad} ${y} A ${pad} ${pad} 0 1 0 ${x + pad} ${y} A ${pad} ${pad} 0 1 0 ${x - pad} ${y} Z`;
    return { path, labelX: x, labelY: y - pad - 8 };
  }

  // Smooth closed quadratic spline through edge midpoints
  const n = hull.length;
  const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const start = mid(hull[n - 1], hull[0]);
  const parts: string[] = [`M ${start.x.toFixed(1)} ${start.y.toFixed(1)}`];
  for (let i = 0; i < n; i++) {
    const curr = hull[i];
    const next = hull[(i + 1) % n];
    const m = mid(curr, next);
    parts.push(`Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${m.x.toFixed(1)} ${m.y.toFixed(1)}`);
  }
  parts.push('Z');

  let minY = Number.POSITIVE_INFINITY;
  let sumX = 0;
  for (const p of hull) {
    if (p.y < minY) minY = p.y;
    sumX += p.x;
  }

  return {
    path: parts.join(' '),
    labelX: sumX / hull.length,
    labelY: minY - 6,
  };
}

export function computeTerritoryHulls(
  graph: StrataGraph,
  positions: Map<string, Point>,
): TerritoryHull[] {
  const childrenByParent = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (node.parentId) {
      const list = childrenByParent.get(node.parentId) ?? [];
      list.push(node.id);
      childrenByParent.set(node.parentId, list);
    }
  }

  function collectDescendantPoints(nodeId: string, out: Point[]): void {
    const children = childrenByParent.get(nodeId) ?? [];
    if (children.length === 0) {
      const p = positions.get(nodeId);
      if (p) out.push(p);
      return;
    }
    for (const childId of children) {
      collectDescendantPoints(childId, out);
    }
  }

  const hulls: TerritoryHull[] = [];
  const containerNodes = graph.nodes
    .filter((n) => {
      const lvl = levelToNumber(n.abstractionLevel);
      return lvl <= 3 && (childrenByParent.get(n.id)?.length ?? 0) > 0;
    })
    .sort((a, b) => levelToNumber(a.abstractionLevel) - levelToNumber(b.abstractionLevel) || compareCodeUnits(a.id, b.id));

  for (const node of containerNodes) {
    const levelNum = levelToNumber(node.abstractionLevel) as 1 | 2 | 3;
    const pts: Point[] = [];
    collectDescendantPoints(node.id, pts);
    if (pts.length === 0) continue;

    const { path, labelX, labelY } = buildOrganicHullPath(pts, hullPaddingForLevel(levelNum));
    hulls.push({
      nodeId: node.id,
      name: node.name,
      levelNum,
      kind: node.kind,
      path,
      labelX,
      labelY,
    });
  }

  return hulls;
}

export function getEdgeStrokeWidth(edge: GraphEdge): number {
  const weight = Math.max(1, edge.aggregatedCount ?? 1);
  return Math.min(6, Math.round((1.25 + Math.log2(weight) * 1.15) * 100) / 100);
}

export function computeCurvedEdgePath(
  source: Point,
  target: Point,
  edgeId: string,
): { path: string; midX: number; midY: number } {
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;
  const sign = hashString(edgeId) % 2 === 0 ? 1 : -1;
  const curvature = Math.min(52, Math.max(14, dist * 0.16)) * sign;

  const cx = (source.x + target.x) / 2 + nx * curvature;
  const cy = (source.y + target.y) / 2 + ny * curvature;

  // Point on quadratic Bézier at t = 0.5
  const midX = 0.25 * source.x + 0.5 * cx + 0.25 * target.x;
  const midY = 0.25 * source.y + 0.5 * cy + 0.25 * target.y;

  return {
    path: `M ${source.x.toFixed(1)} ${source.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${target.x.toFixed(1)} ${target.y.toFixed(1)}`,
    midX,
    midY,
  };
}

export function depthOfFieldNodeOpacity(levelNum: 1 | 2 | 3 | 4, focalLevel: 1 | 2 | 3 | 4): number {
  const dist = Math.abs(levelNum - focalLevel);
  if (dist === 0) return 1.0;
  if (dist === 1) return 0.5;
  if (dist === 2) return 0.24;
  return 0.11;
}

export function depthOfFieldEdgeOpacity(
  sourceLevel: 1 | 2 | 3 | 4,
  targetLevel: 1 | 2 | 3 | 4,
  focalLevel: 1 | 2 | 3 | 4,
): number {
  const edgeLevel = Math.max(sourceLevel, targetLevel) as 1 | 2 | 3 | 4;
  const dist = Math.abs(edgeLevel - focalLevel);
  if (dist === 0) return 0.85;
  if (dist === 1) return 0.36;
  if (dist === 2) return 0.15;
  return 0.06;
}

export function computeLightingState(graph: StrataGraph, options: LightingOptions): LightingState {
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const selectedNode = options.selectedNodeId ? nodeById.get(options.selectedNodeId) ?? null : null;

  const focalLevel: 1 | 2 | 3 | 4 = selectedNode
    ? levelToNumber(selectedNode.abstractionLevel)
    : zoomToFocalLevel(options.zoom);

  const nodeLighting = new Map<string, NodeLighting>();
  const edgeLighting = new Map<string, EdgeLighting>();

  // Helper to collect ancestors so outer layers stay vaguely visible for spatial orientation
  const ancestorIds = new Set<string>();
  if (selectedNode) {
    let cur: GraphNode | undefined = selectedNode;
    while (cur?.parentId) {
      ancestorIds.add(cur.parentId);
      cur = nodeById.get(cur.parentId);
    }
  }

  const showTests = Boolean(options.overlayActive);

  if (options.lens === 'execution_flow') {
    const sub = getExecutionFlowSubgraph(graph, options.flowAnchorId);
    const activeNodes = new Set(sub.nodes.map((n) => n.id));
    const activeEdges = new Set(
      sub.edges.filter((e) => EXECUTION_FLOW_EDGE_KINDS.has(e.kind)).map((e) => e.id),
    );

    for (const node of graph.nodes) {
      const inFlow = activeNodes.has(node.id);
      const isAnchor = node.id === sub.activeAnchorId;
      nodeLighting.set(node.id, {
        opacity: inFlow ? 1.0 : 0.24,
        highlighted: inFlow,
        dimmed: !inFlow,
        role: isAnchor ? 'anchor' : 'normal',
      });
    }
    for (const edge of graph.edges) {
      if (edge.kind === 'CONTAINS') continue;
      if (edge.kind === 'TESTS') {
        if (showTests) {
          edgeLighting.set(edge.id, { opacity: 0.55, highlighted: false, dimmed: false });
        }
        continue;
      }
      if (!activeEdges.has(edge.id)) continue;
      edgeLighting.set(edge.id, {
        opacity: 0.95,
        highlighted: true,
        dimmed: false,
      });
    }
    return { focalLevel, nodes: nodeLighting, edges: edgeLighting };
  }

  if (options.lens === 'data_lifecycle') {
    const sub = getDataLifecycleSubgraph(graph, options.entityFilterId);
    const activeNodes = new Set(sub.nodes.map((n) => n.id));
    const activeEdges = new Set(
      sub.edges.filter((e) => DATA_LIFECYCLE_EDGE_KINDS.has(e.kind)).map((e) => e.id),
    );

    for (const node of graph.nodes) {
      const inLifecycle = activeNodes.has(node.id);
      const isEntity = node.kind === 'db_entity' || node.kind === 'datastore';
      nodeLighting.set(node.id, {
        opacity: inLifecycle ? 1.0 : 0.24,
        highlighted: inLifecycle,
        dimmed: !inLifecycle,
        role: inLifecycle && isEntity ? 'anchor' : 'normal',
      });
    }
    for (const edge of graph.edges) {
      if (edge.kind === 'CONTAINS') continue;
      if (edge.kind === 'TESTS') {
        if (showTests) {
          edgeLighting.set(edge.id, { opacity: 0.55, highlighted: false, dimmed: false });
        }
        continue;
      }
      if (!activeEdges.has(edge.id)) continue;
      edgeLighting.set(edge.id, {
        opacity: 0.95,
        highlighted: true,
        dimmed: false,
      });
    }
    return { focalLevel, nodes: nodeLighting, edges: edgeLighting };
  }

  if (options.lens === 'contracts_blast_radius') {
    const blast =
      options.selectedNodeId && nodeById.has(options.selectedNodeId)
        ? computeBlastRadius(graph, options.selectedNodeId, options.hopDepth)
        : null;

    const contractConnectedIds = new Set<string>();
    for (const edge of graph.edges) {
      if (CONTRACT_EDGE_KINDS.has(edge.kind)) {
        contractConnectedIds.add(edge.source);
        contractConnectedIds.add(edge.target);
      }
    }

    for (const node of graph.nodes) {
      const isBoundary = isBoundarySeamNode(node);
      if (blast) {
        const isImpacted = blast.allImpactedIds.has(node.id);
        const isUp = blast.upstreamIds.has(node.id);
        const isDown = blast.downstreamIds.has(node.id);
        const role: NodeLightingRole =
          node.id === blast.anchorId
            ? 'anchor'
            : isUp
              ? 'upstream'
              : isDown
                ? 'downstream'
                : isBoundary
                  ? 'boundary'
                  : 'normal';
        nodeLighting.set(node.id, {
          opacity: isImpacted ? 1.0 : options.isolateImpact ? 0.04 : 0.24,
          highlighted: isImpacted,
          dimmed: !isImpacted,
          role,
        });
      } else {
        const inSeamView = isBoundary || contractConnectedIds.has(node.id);
        nodeLighting.set(node.id, {
          opacity: inSeamView ? (isBoundary ? 1.0 : 0.82) : 0.24,
          highlighted: isBoundary,
          dimmed: !inSeamView,
          role: isBoundary ? 'boundary' : 'normal',
        });
      }
    }

    for (const edge of graph.edges) {
      if (edge.kind === 'CONTAINS') continue;
      if (edge.kind === 'TESTS') {
        if (showTests) {
          edgeLighting.set(edge.id, { opacity: 0.55, highlighted: false, dimmed: false });
        }
        continue;
      }
      const isContractEdge = CONTRACT_EDGE_KINDS.has(edge.kind);
      if (blast) {
        const isImpacted = blast.impactedEdgeIds.has(edge.id);
        if (options.isolateImpact) {
          if (!isImpacted) continue;
        } else if (!isImpacted && !isContractEdge) {
          continue;
        }
        edgeLighting.set(edge.id, {
          opacity: isImpacted ? 0.95 : 0.25,
          highlighted: isImpacted,
          dimmed: !isImpacted,
        });
      } else {
        if (!isContractEdge) continue;
        edgeLighting.set(edge.id, { opacity: 0.85, highlighted: true, dimmed: false });
      }
    }
    return { focalLevel, nodes: nodeLighting, edges: edgeLighting };
  }

  // Architecture lens (default): Depth-of-Field + Focus-in-Context + strict Architecture edge ownership
  const connectedNodeIds = new Set<string>();
  const connectedEdgeIds = new Set<string>();
  if (selectedNode) {
    connectedNodeIds.add(selectedNode.id);
    for (const edge of graph.edges) {
      if (!ARCHITECTURE_EDGE_KINDS.has(edge.kind)) continue;
      if (edge.source === selectedNode.id || edge.target === selectedNode.id) {
        connectedEdgeIds.add(edge.id);
        connectedNodeIds.add(edge.source);
        connectedNodeIds.add(edge.target);
      }
    }
  }

  for (const node of graph.nodes) {
    const lvl = levelToNumber(node.abstractionLevel);
    const dofOp = depthOfFieldNodeOpacity(lvl, focalLevel);

    if (selectedNode) {
      if (connectedNodeIds.has(node.id)) {
        nodeLighting.set(node.id, {
          opacity: 1.0,
          highlighted: true,
          dimmed: false,
          role: node.id === selectedNode.id ? 'anchor' : 'normal',
        });
      } else if (lvl === focalLevel) {
        // Keep peers on the active focal layer clearly readable
        nodeLighting.set(node.id, {
          opacity: 0.72,
          highlighted: false,
          dimmed: false,
          role: 'normal',
        });
      } else if (ancestorIds.has(node.id)) {
        nodeLighting.set(node.id, {
          opacity: Math.max(0.45, dofOp * 0.85),
          highlighted: false,
          dimmed: true,
          role: 'normal',
        });
      } else {
        nodeLighting.set(node.id, {
          opacity: Math.max(0.14, dofOp * 0.7),
          highlighted: false,
          dimmed: true,
          role: 'normal',
        });
      }
    } else {
      nodeLighting.set(node.id, {
        opacity: dofOp,
        highlighted: lvl === focalLevel,
        dimmed: false,
        role: 'normal',
      });
    }
  }

  for (const edge of graph.edges) {
    if (edge.kind === 'CONTAINS') continue;
    if (edge.kind === 'TESTS') {
      if (showTests) {
        edgeLighting.set(edge.id, { opacity: 0.55, highlighted: false, dimmed: false });
      }
      continue;
    }
    if (!ARCHITECTURE_EDGE_KINDS.has(edge.kind)) continue;
    const src = nodeById.get(edge.source);
    const tgt = nodeById.get(edge.target);
    if (!src || !tgt) continue;

    if (selectedNode) {
      const isConnected = connectedEdgeIds.has(edge.id);
      const baseOp = depthOfFieldEdgeOpacity(
        levelToNumber(src.abstractionLevel),
        levelToNumber(tgt.abstractionLevel),
        focalLevel,
      );
      edgeLighting.set(edge.id, {
        opacity: isConnected ? 0.95 : Math.max(0.06, baseOp * 0.35),
        highlighted: isConnected,
        dimmed: !isConnected,
      });
    } else {
      const op = depthOfFieldEdgeOpacity(
        levelToNumber(src.abstractionLevel),
        levelToNumber(tgt.abstractionLevel),
        focalLevel,
      );
      edgeLighting.set(edge.id, {
        opacity: op,
        highlighted: false,
        dimmed: false,
      });
    }
  }

  return { focalLevel, nodes: nodeLighting, edges: edgeLighting };
}

export function getVisibleEdgesForPerspective(
  graph: StrataGraph,
  options: LightingOptions,
): GraphEdge[] {
  const lighting = computeLightingState(graph, options);
  return graph.edges.filter((edge) => lighting.edges.has(edge.id));
}

function finalizePerspectiveLayout(
  graph: StrataGraph,
  mode: SpatialMode,
  positions: Map<string, Point>,
  unconnectedNodes: GraphNode[],
  mainMaxY: number,
  hopRings?: HopRingGuide[],
  includedNodeIds?: Set<string>,
): SpatialLayout {
  const sourceNodes = includedNodeIds
    ? graph.nodes.filter((n) => includedNodeIds.has(n.id))
    : graph.nodes;
  const sortedNodes = [...sourceNodes].sort((a, b) => compareCodeUnits(a.id, b.id));
  const filteredPositions = includedNodeIds
    ? new Map(Array.from(positions.entries()).filter(([id]) => includedNodeIds.has(id)))
    : positions;
  const childrenByParent = new Map<string, number>();
  for (const n of sortedNodes) {
    if (n.parentId) {
      childrenByParent.set(n.parentId, (childrenByParent.get(n.parentId) ?? 0) + 1);
    }
  }

  let unconnectedBand: UnconnectedBand | undefined;
  if (unconnectedNodes.length > 0) {
    const sortedUnconnected = [...unconnectedNodes].sort(
      (a, b) =>
        levelToNumber(a.abstractionLevel) - levelToNumber(b.abstractionLevel) ||
        compareCodeUnits(a.id, b.id),
    );
    const cols = Math.min(10, Math.max(4, Math.ceil(Math.sqrt(sortedUnconnected.length * 2))));
    const cellX = 110;
    const cellY = 64;
    const rows = Math.ceil(sortedUnconnected.length / cols);
    const bandWidth = Math.max(360, (Math.min(cols, sortedUnconnected.length) - 1) * cellX + 120);
    const bandHeight = rows * cellY + 56;
    const bandTop = Math.round(mainMaxY + 110);
    const startX = -((Math.min(cols, sortedUnconnected.length) - 1) * cellX) / 2;

    const bandIds = new Set<string>();
    sortedUnconnected.forEach((node, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      filteredPositions.set(node.id, {
        x: Math.round((startX + col * cellX) * 100) / 100,
        y: Math.round((bandTop + 42 + row * cellY) * 100) / 100,
      });
      bandIds.add(node.id);
    });

    unconnectedBand = {
      x: Math.round(-bandWidth / 2),
      y: bandTop,
      width: Math.round(bandWidth),
      height: Math.round(bandHeight),
      count: sortedUnconnected.length,
      nodeIds: bandIds,
    };
  }

  const spatialNodes: SpatialNodeLayout[] = sortedNodes.map((node) => {
    const pos = filteredPositions.get(node.id) ?? { x: 0, y: 0 };
    const levelNum = levelToNumber(node.abstractionLevel);
    const inBand = unconnectedBand?.nodeIds.has(node.id) ?? false;
    const radius = inBand ? 9 : levelNum === 1 ? 22 : levelNum === 2 ? 18 : levelNum === 3 ? 15 : 13;
    return {
      node,
      x: pos.x,
      y: pos.y,
      radius,
      levelNum,
      childCount: childrenByParent.get(node.id) ?? 0,
    };
  });

  const nodeById = new Map(spatialNodes.map((n) => [n.node.id, n]));

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const sn of spatialNodes) {
    const pad = 60;
    if (sn.x - pad < minX) minX = sn.x - pad;
    if (sn.y - pad < minY) minY = sn.y - pad;
    if (sn.x + pad > maxX) maxX = sn.x + pad;
    if (sn.y + pad > maxY) maxY = sn.y + pad;
  }
  if (!Number.isFinite(minX)) {
    minX = -300;
    minY = -200;
    maxX = 300;
    maxY = 200;
  }

  return {
    mode,
    nodes: spatialNodes,
    nodeById,
    positions: filteredPositions,
    tethers: [],
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(400, maxX - minX),
      height: Math.max(300, maxY - minY),
    },
    unconnectedBand,
    hopRings,
  };
}

export function computePerspectiveLayout(
  graph: StrataGraph,
  options: PerspectiveLayoutOptions,
): SpatialLayout {
  if (options.lens === 'architecture') {
    return computeSpatialLayout(graph, options.mode);
  }

  const positions = new Map<string, Point>();
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));

  if (options.lens === 'execution_flow') {
    const sub = getExecutionFlowSubgraph(graph, options.flowAnchorId);
    const activeIds = new Set(sub.nodes.map((n) => n.id));
    const depthById = new Map<string, number>();

    if (sub.activeAnchorId && activeIds.has(sub.activeAnchorId)) {
      const outgoing = new Map<string, string[]>();
      for (const e of sub.edges) {
        const list = outgoing.get(e.source) ?? [];
        list.push(e.target);
        outgoing.set(e.source, list);
      }
      depthById.set(sub.activeAnchorId, 0);
      const queue: string[] = [sub.activeAnchorId];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const d = depthById.get(cur) ?? 0;
        for (const nxt of outgoing.get(cur) ?? []) {
          if (!depthById.has(nxt)) {
            depthById.set(nxt, d + 1);
            queue.push(nxt);
          }
        }
      }
    }

    const columns = new Map<number, GraphNode[]>();
    for (const node of sub.nodes) {
      const col = depthById.get(node.id) ?? 0;
      const list = columns.get(col) ?? [];
      list.push(node);
      columns.set(col, list);
    }

    const colKeys = Array.from(columns.keys()).sort((a, b) => a - b);
    const colSpacing = 220;
    const rowSpacing = 84;
    const totalWidth = Math.max(0, (colKeys.length - 1) * colSpacing);
    let mainMaxY = 80;

    colKeys.forEach((colKey, colIdx) => {
      const colNodes = columns.get(colKey)!.sort((a, b) => compareCodeUnits(a.id, b.id));
      const x = -totalWidth / 2 + colIdx * colSpacing;
      const startY = -((colNodes.length - 1) * rowSpacing) / 2;
      colNodes.forEach((node, rowIdx) => {
        const y = startY + rowIdx * rowSpacing;
        positions.set(node.id, { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 });
        if (y > mainMaxY) mainMaxY = y;
      });
    });

    const unconnected = graph.nodes.filter((n) => !activeIds.has(n.id));
    return finalizePerspectiveLayout(graph, options.mode, positions, unconnected, mainMaxY);
  }

  if (options.lens === 'data_lifecycle') {
    const sub = getDataLifecycleSubgraph(graph, options.entityFilterId);
    const activeIds = new Set(sub.nodes.map((n) => n.id));
    const entities: GraphNode[] = [];
    const writerIds = new Set<string>();
    const readerIds = new Set<string>();

    for (const edge of sub.edges) {
      if (edge.kind === 'WRITES_ENTITY' || edge.kind === 'MUTATES_STATE') {
        writerIds.add(edge.source);
      } else if (edge.kind === 'READS_ENTITY') {
        readerIds.add(edge.source);
      }
    }

    const readers: GraphNode[] = [];
    const writers: GraphNode[] = [];

    for (const node of sub.nodes) {
      if (node.kind === 'db_entity' || node.kind === 'datastore') {
        entities.push(node);
      } else if (writerIds.has(node.id)) {
        writers.push(node);
      } else if (readerIds.has(node.id)) {
        readers.push(node);
      } else {
        readers.push(node);
      }
    }

    entities.sort((a, b) => compareCodeUnits(a.id, b.id));
    readers.sort((a, b) => compareCodeUnits(a.id, b.id));
    writers.sort((a, b) => compareCodeUnits(a.id, b.id));

    const rowSpacing = 82;
    let mainMaxY = 80;

    const placeColumn = (colNodes: GraphNode[], x: number) => {
      const startY = -((colNodes.length - 1) * rowSpacing) / 2;
      colNodes.forEach((node, idx) => {
        const y = startY + idx * rowSpacing;
        positions.set(node.id, { x, y: Math.round(y * 100) / 100 });
        if (y > mainMaxY) mainMaxY = y;
      });
    };

    placeColumn(readers, -280);
    placeColumn(entities, 0);
    placeColumn(writers, 280);

    const unconnected = graph.nodes.filter((n) => !activeIds.has(n.id));
    return finalizePerspectiveLayout(graph, options.mode, positions, unconnected, mainMaxY);
  }

  // Contracts & Blast Radius
  const selectedNode =
    options.selectedNodeId && nodeById.has(options.selectedNodeId)
      ? nodeById.get(options.selectedNodeId)!
      : null;

  if (selectedNode) {
    const blast = computeBlastRadius(graph, selectedNode.id, options.hopDepth);
    const activeIds = blast ? blast.allImpactedIds : new Set([selectedNode.id]);
    positions.set(selectedNode.id, { x: 0, y: 0 });

    // Compute exact shortest hop distances for upstream & downstream
    const depEdges = graph.edges.filter(
      (e) => FLOW_EDGE_KINDS.has(e.kind) && nodeById.has(e.source) && nodeById.has(e.target),
    );
    const outgoing = new Map<string, string[]>();
    const incoming = new Map<string, string[]>();
    for (const e of depEdges) {
      const o = outgoing.get(e.source) ?? [];
      o.push(e.target);
      outgoing.set(e.source, o);
      const i = incoming.get(e.target) ?? [];
      i.push(e.source);
      incoming.set(e.target, i);
    }

    const bfsDist = (adj: Map<string, string[]>): Map<string, number> => {
      const dist = new Map<string, number>([[selectedNode.id, 0]]);
      const q: string[] = [selectedNode.id];
      while (q.length > 0) {
        const cur = q.shift()!;
        const d = dist.get(cur)!;
        for (const nxt of adj.get(cur) ?? []) {
          if (!dist.has(nxt)) {
            dist.set(nxt, d + 1);
            q.push(nxt);
          }
        }
      }
      return dist;
    };

    const upDist = bfsDist(incoming);
    const downDist = bfsDist(outgoing);

    const upByHop = new Map<number, GraphNode[]>();
    const downByHop = new Map<number, GraphNode[]>();
    let maxHop = 1;

    if (blast) {
      for (const id of blast.upstreamIds) {
        const node = nodeById.get(id);
        if (!node) continue;
        const hop = upDist.get(id) ?? 1;
        if (hop > maxHop) maxHop = hop;
        const list = upByHop.get(hop) ?? [];
        list.push(node);
        upByHop.set(hop, list);
      }
      for (const id of blast.downstreamIds) {
        if (blast.upstreamIds.has(id)) continue;
        const node = nodeById.get(id);
        if (!node) continue;
        const hop = downDist.get(id) ?? 1;
        if (hop > maxHop) maxHop = hop;
        const list = downByHop.get(hop) ?? [];
        list.push(node);
        downByHop.set(hop, list);
      }
    }

    const ringStep = 175;
    const hopRings: HopRingGuide[] = [];
    for (let h = 1; h <= maxHop; h++) {
      const r = h * ringStep;
      hopRings.push({ hop: h, radius: r });

      const ups = (upByHop.get(h) ?? []).sort((a, b) => compareCodeUnits(a.id, b.id));
      ups.forEach((node, idx) => {
        const angle = Math.PI * 0.65 + ((idx + 0.5) / ups.length) * Math.PI * 0.7;
        positions.set(node.id, {
          x: Math.round(Math.cos(angle) * r * 100) / 100,
          y: Math.round(Math.sin(angle) * r * 100) / 100,
        });
      });

      const downs = (downByHop.get(h) ?? []).sort((a, b) => compareCodeUnits(a.id, b.id));
      downs.forEach((node, idx) => {
        const angle = -Math.PI * 0.35 + ((idx + 0.5) / downs.length) * Math.PI * 0.7;
        positions.set(node.id, {
          x: Math.round(Math.cos(angle) * r * 100) / 100,
          y: Math.round(Math.sin(angle) * r * 100) / 100,
        });
      });
    }

    const mainMaxY = maxHop * ringStep + 40;
    const unconnected = options.isolateImpact
      ? []
      : graph.nodes.filter((n) => !activeIds.has(n.id));
    return finalizePerspectiveLayout(
      graph,
      options.mode,
      positions,
      unconnected,
      mainMaxY,
      hopRings,
      options.isolateImpact ? activeIds : undefined,
    );
  }

  // Default Contracts & Blast Radius (no node selected): seam-centered layout
  const contractEdges = graph.edges.filter((e) => CONTRACT_EDGE_KINDS.has(e.kind));
  const consumers = new Set<string>();
  const implementers = new Set<string>();
  const contractTargets = new Set<string>();
  for (const e of contractEdges) {
    if (e.kind === 'CONSUMES_CONTRACT') consumers.add(e.source);
    if (e.kind === 'IMPLEMENTS_CONTRACT') implementers.add(e.source);
    contractTargets.add(e.target);
  }

  const seams: GraphNode[] = [];
  const leftNodes: GraphNode[] = [];
  const rightNodes: GraphNode[] = [];
  const activeIds = new Set<string>();

  for (const node of graph.nodes) {
    if (isBoundarySeamNode(node) || contractTargets.has(node.id)) {
      seams.push(node);
      activeIds.add(node.id);
    } else if (consumers.has(node.id)) {
      leftNodes.push(node);
      activeIds.add(node.id);
    } else if (implementers.has(node.id)) {
      rightNodes.push(node);
      activeIds.add(node.id);
    }
  }

  seams.sort((a, b) => compareCodeUnits(a.id, b.id));
  leftNodes.sort((a, b) => compareCodeUnits(a.id, b.id));
  rightNodes.sort((a, b) => compareCodeUnits(a.id, b.id));

  const rowSpacing = 80;
  let mainMaxY = 80;
  const placeColumn = (colNodes: GraphNode[], x: number) => {
    const startY = -((colNodes.length - 1) * rowSpacing) / 2;
    colNodes.forEach((node, idx) => {
      const y = startY + idx * rowSpacing;
      positions.set(node.id, { x, y: Math.round(y * 100) / 100 });
      if (y > mainMaxY) mainMaxY = y;
    });
  };

  placeColumn(leftNodes, -280);
  placeColumn(seams, 0);
  placeColumn(rightNodes, 280);

  const unconnected = graph.nodes.filter((n) => !activeIds.has(n.id));
  return finalizePerspectiveLayout(graph, options.mode, positions, unconnected, mainMaxY);
}
