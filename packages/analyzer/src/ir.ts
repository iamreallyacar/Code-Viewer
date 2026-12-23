export type AbstractionLevel = 'L1' | 'L2' | 'L3' | 'L4';

export type NodeKind =
  | 'system'
  | 'actor'
  | 'external_service'
  | 'datastore'
  | 'container'
  | 'seam'
  | 'capability'
  | 'ui_route'
  | 'api_endpoint'
  | 'service'
  | 'rule_validator'
  | 'db_entity';

export type EdgeKind =
  | 'CONTAINS'
  | 'CALLS_HTTP'
  | 'CALLS_INTERNAL'
  | 'CALLS_EXTERNAL'
  | 'READS_ENTITY'
  | 'WRITES_ENTITY'
  | 'MUTATES_STATE'
  | 'IMPLEMENTS_CONTRACT'
  | 'CONSUMES_CONTRACT'
  | 'VALIDATES'
  | 'TESTS';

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
  kind: NodeKind;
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
  kind: EdgeKind;
  label?: string;
  aggregatedCount?: number;
}

export interface Diagnostic {
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  sourceRef?: SourceRef;
}

export interface StrataGraph {
  schemaVersion: '1.0.0';
  repoName: string;
  rootId: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  diagnostics: Diagnostic[];
}

export function emptySideEffects(): SideEffects {
  return {
    readsDb: [],
    writesDb: [],
    callsExternal: [],
    readsEnv: [],
    mutatesState: [],
  };
}

export function emptyMetrics(): NodeMetrics {
  return {
    fanIn: 0,
    fanOut: 0,
    branchDensity: 0,
    testTouchCount: 0,
  };
}
