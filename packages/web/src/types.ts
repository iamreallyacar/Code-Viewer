export type AbstractionLevel = 'L1' | 'L2' | 'L3' | 'L4';

export interface SourceRef {
  file: string;
  startLine: number;
  endLine: number;
}

export interface NodeContract {
  summary?: string;
  protocol?: string;
  method?: string;
  path?: string;
  auth?: string[];
  inputs?: string[];
  outputs?: string[];
  fields?: string[];
  envVars?: string[];
  exports?: string[];
  dependencies?: string[];
}

export interface SideEffects {
  readsDb: string[];
  writesDb: string[];
  callsExternal: string[];
  readsEnv: string[];
  mutatesState: string[];
}

export interface NodeMetrics {
  fanIn: number;
  fanOut: number;
  branchDensity: number;
  testTouchCount: number;
}

export interface GraphNode {
  id: string;
  name: string;
  abstractionLevel: AbstractionLevel;
  kind: string;
  parentId: string | null;
  contract: NodeContract;
  sideEffects: SideEffects;
  metrics: NodeMetrics;
  sourceRefs: SourceRef[];
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: string;
  label?: string;
  aggregatedCount?: number;
}

export interface StrataGraph {
  schemaVersion: string;
  repoName: string;
  rootId: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  diagnostics: Array<{
    severity: string;
    code: string;
    message: string;
  }>;
}
