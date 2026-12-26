import { useEffect, useMemo, useRef, useState } from 'react';
import { ContractCard } from './components/ContractCard';
import { SpatialCanvas } from './components/SpatialCanvas';
import {
  computeBlastRadius,
  getDataEntities,
  getExecutionEntryPoints,
  getVerificationSummary,
  searchNodes,
  type HopDepth,
  type LensId,
} from './lenses';
import {
  computeFitZoom,
  computeLightingState,
  computePerspectiveLayout,
  type SpatialMode,
} from './spatial';
import type { GraphNode, StrataGraph } from './types';

function isValidStrataGraph(data: unknown): data is StrataGraph {
  if (!data || typeof data !== 'object') return false;
  const g = data as Record<string, unknown>;
  return (
    typeof g.schemaVersion === 'string' &&
    typeof g.repoName === 'string' &&
    typeof g.rootId === 'string' &&
    Array.isArray(g.nodes) &&
    Array.isArray(g.edges) &&
    Array.isArray(g.diagnostics)
  );
}

const LENS_OPTIONS: Array<{ id: LensId; label: string }> = [
  { id: 'architecture', label: 'Architecture' },
  { id: 'execution_flow', label: 'Execution Flow' },
  { id: 'data_lifecycle', label: 'Data Lifecycle' },
  { id: 'contracts_blast_radius', label: 'Contracts & Blast Radius' },
];

const MODE_OPTIONS: Array<{ id: SpatialMode; label: string }> = [
  { id: 'territories', label: 'Territories' },
  { id: 'constellation', label: 'Constellation' },
];

const HOP_OPTIONS: Array<{ value: HopDepth; label: string }> = [
  { value: 1, label: '1 Hop' },
  { value: 2, label: '2 Hops' },
  { value: 'full', label: 'Full' },
];

export function App() {
  const [graph, setGraph] = useState<StrataGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [spatialMode, setSpatialMode] = useState<SpatialMode>('territories');
  const [activeLens, setActiveLens] = useState<LensId>('architecture');
  const [flowAnchorId, setFlowAnchorId] = useState<string | null>(null);
  const [entityFilterId, setEntityFilterId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ nodeId: string; seq: number } | null>(null);
  const [zoom, setZoom] = useState<number>(0.75);
  const [hopDepth, setHopDepth] = useState<HopDepth>(1);
  const [isolateImpact, setIsolateImpact] = useState<boolean>(false);
  const [suppressNoise, setSuppressNoise] = useState<boolean>(false);
  const [showRulesOverlay, setShowRulesOverlay] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');

  useEffect(() => {
    const controller = new AbortController();
    fetch('/strata.graph.json', { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<unknown>;
      })
      .then((data) => {
        if (!isValidStrataGraph(data)) {
          throw new Error('Invalid strata.graph.json schema');
        }
        setGraph(data);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(
          `Could not load /strata.graph.json (${err instanceof Error ? err.message : String(err)}). Run ./play to analyze a repository.`,
        );
      });
    return () => controller.abort();
  }, []);

  const entryPoints = useMemo(() => (graph ? getExecutionEntryPoints(graph) : []), [graph]);
  const dataEntities = useMemo(() => (graph ? getDataEntities(graph) : []), [graph]);

  const effectiveFlowAnchorId = useMemo(() => {
    if (flowAnchorId && graph?.nodes.some((n) => n.id === flowAnchorId)) {
      return flowAnchorId;
    }
    return entryPoints[0]?.id ?? null;
  }, [flowAnchorId, graph, entryPoints]);

  const overlayActive =
    showRulesOverlay &&
    (activeLens === 'architecture' ||
      activeLens === 'execution_flow' ||
      activeLens === 'data_lifecycle');

  const effectiveIsolateImpact = Boolean(selectedNodeId && isolateImpact);

  const layoutSelectedId = activeLens === 'contracts_blast_radius' ? selectedNodeId : null;
  const layoutIsolate = activeLens === 'contracts_blast_radius' ? effectiveIsolateImpact : false;

  const spatialLayout = useMemo(() => {
    if (!graph) return null;
    return computePerspectiveLayout(graph, {
      lens: activeLens,
      mode: spatialMode,
      selectedNodeId: layoutSelectedId,
      flowAnchorId: effectiveFlowAnchorId,
      entityFilterId,
      hopDepth,
      isolateImpact: layoutIsolate,
    });
  }, [graph, activeLens, spatialMode, layoutSelectedId, effectiveFlowAnchorId, entityFilterId, hopDepth, layoutIsolate]);

  const didInitialFitRef = useRef(false);
  useEffect(() => {
    if (spatialLayout && !didInitialFitRef.current) {
      didInitialFitRef.current = true;
      setZoom(computeFitZoom(spatialLayout.bounds));
    }
  }, [spatialLayout]);

  const lighting = useMemo(() => {
    if (!graph) return null;
    return computeLightingState(graph, {
      lens: activeLens,
      zoom,
      selectedNodeId,
      flowAnchorId: effectiveFlowAnchorId,
      entityFilterId,
      hopDepth,
      isolateImpact: effectiveIsolateImpact,
      overlayActive,
    });
  }, [
    graph,
    activeLens,
    zoom,
    selectedNodeId,
    effectiveFlowAnchorId,
    entityFilterId,
    hopDepth,
    effectiveIsolateImpact,
    overlayActive,
  ]);

  const blastRadius = useMemo(() => {
    if (!graph || !selectedNodeId) return null;
    if (activeLens !== 'contracts_blast_radius') return null;
    return computeBlastRadius(graph, selectedNodeId, hopDepth);
  }, [graph, selectedNodeId, activeLens, hopDepth]);

  const searchResults = useMemo(() => {
    if (!graph || !searchQuery.trim()) return [];
    return searchNodes(graph, searchQuery, 10);
  }, [graph, searchQuery]);

  const routeDiagnostics = useMemo(() => {
    if (!graph) return [];
    return graph.diagnostics.filter((d) => d.severity === 'warning' || d.severity === 'error');
  }, [graph]);

  const selectedNode = useMemo(() => {
    if (!graph || !selectedNodeId) return null;
    return graph.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [graph, selectedNodeId]);

  const selectedChildCount = useMemo(() => {
    if (!graph || !selectedNodeId) return 0;
    return graph.nodes.filter((n) => n.parentId === selectedNodeId).length;
  }, [graph, selectedNodeId]);

  const selectedVerification = useMemo(() => {
    if (!graph || !selectedNodeId) return null;
    return getVerificationSummary(graph, selectedNodeId);
  }, [graph, selectedNodeId]);

  const selectedBreadcrumbs = useMemo(() => {
    if (!graph || !selectedNode) return [];
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const chain: string[] = [];
    let cur = selectedNode.parentId ? byId.get(selectedNode.parentId) : undefined;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur.name);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return chain;
  }, [graph, selectedNode]);

  const handleFocusNode = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    setFocusRequest((prev) => ({ nodeId, seq: (prev?.seq ?? 0) + 1 }));
  };

  const handleSwitchLens = (nextLens: LensId) => {
    setActiveLens(nextLens);
    if (!graph) return;

    if (nextLens === 'execution_flow') {
      const isSelectedEntryPoint = selectedNodeId && entryPoints.some((e) => e.id === selectedNodeId);
      const nextAnchor = isSelectedEntryPoint ? selectedNodeId : effectiveFlowAnchorId;
      if (nextAnchor) setFlowAnchorId(nextAnchor);
    }
  };

  const handleQuickJump = (node: GraphNode) => {
    setSearchQuery('');
    setSelectedNodeId(node.id);
    setFocusRequest((prev) => ({ nodeId: node.id, seq: (prev?.seq ?? 0) + 1 }));
    if (activeLens === 'execution_flow') {
      setFlowAnchorId(node.id);
    } else if (activeLens === 'data_lifecycle' && (node.kind === 'db_entity' || node.kind === 'datastore')) {
      setEntityFilterId(node.id);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="logo">STRATA</span>
          {graph && <span className="repo-name">{graph.repoName}</span>}
        </div>

        {activeLens === 'architecture' && (
          <div className="mode-switcher" role="group" aria-label="Spatial mode">
            {MODE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={spatialMode === opt.id ? 'lens-btn active' : 'lens-btn'}
                onClick={() => setSpatialMode(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}

        <div className="lens-switcher" role="tablist" aria-label="Perspective lighting modes">
          {LENS_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              role="tab"
              aria-selected={activeLens === option.id}
              className={activeLens === option.id ? 'lens-btn active' : 'lens-btn'}
              onClick={() => handleSwitchLens(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div className="topbar-context">
          {activeLens === 'execution_flow' && (
            <div className="lens-controls">
              <label htmlFor="flow-anchor-select" className="control-label">
                Entry Point
              </label>
              <select
                id="flow-anchor-select"
                className="control-select"
                value={effectiveFlowAnchorId ?? ''}
                onChange={(e) => {
                  const nextId = e.target.value || null;
                  setFlowAnchorId(nextId);
                  if (nextId) handleFocusNode(nextId);
                }}
              >
                {entryPoints.length === 0 ? (
                  <option value="">No entry points detected</option>
                ) : (
                  entryPoints.map((ep) => (
                    <option key={ep.id} value={ep.id}>
                      {ep.name} ({ep.kind})
                    </option>
                  ))
                )}
              </select>
            </div>
          )}

          {activeLens === 'data_lifecycle' && (
            <div className="lens-controls">
              <label htmlFor="entity-filter-select" className="control-label">
                Entity
              </label>
              <select
                id="entity-filter-select"
                className="control-select"
                value={entityFilterId ?? ''}
                onChange={(e) => {
                  const nextId = e.target.value || null;
                  setEntityFilterId(nextId);
                  if (nextId) handleFocusNode(nextId);
                }}
              >
                <option value="">All Entities ({dataEntities.length})</option>
                {dataEntities.map((entity) => (
                  <option key={entity.id} value={entity.id}>
                    {entity.name}
                  </option>
                ))}
              </select>
              <div className="legend">
                <span className="legend-item reads">Reads</span>
                <span className="legend-item writes">Writes</span>
                <span className="legend-item mutates">Mutates</span>
              </div>
            </div>
          )}

          {activeLens === 'contracts_blast_radius' && (
            <div className="lens-controls">
              <span className="control-label">Depth</span>
              <div className="hop-group" role="group" aria-label="Blast radius hop depth">
                {HOP_OPTIONS.map((opt) => (
                  <button
                    key={String(opt.value)}
                    type="button"
                    className={hopDepth === opt.value ? 'hop-btn active' : 'hop-btn'}
                    onClick={() => setHopDepth(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={isolateImpact ? 'toggle-btn active' : 'toggle-btn'}
                onClick={() => setIsolateImpact((prev) => !prev)}
                disabled={!selectedNodeId}
              >
                {isolateImpact ? 'Isolated Impact' : 'Isolate Impact'}
              </button>
              {blastRadius && (
                <div className="impact-summary">
                  <span className="impact-pill upstream">↑ {blastRadius.upstreamIds.size} upstream</span>
                  <span className="impact-pill downstream">↓ {blastRadius.downstreamIds.size} downstream</span>
                  <span className="impact-pill">
                    {blastRadius.impactedCapabilityCount} cap · {blastRadius.impactedEndpointCount} ep
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="topbar-tools">
          {routeDiagnostics.length > 0 && (
            <span className="impact-pill warn" title={routeDiagnostics.map((d) => d.message).join('\n')}>
              ⚠ {routeDiagnostics.length} warning{routeDiagnostics.length === 1 ? '' : 's'}
            </span>
          )}
          <div className="search-box">
            <input
              type="search"
              className="search-input"
              placeholder="Jump to node, route, env…"
              aria-label="Search nodes"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchResults.length > 0 && (
              <ul className="search-dropdown" role="listbox" aria-label="Search results">
                {searchResults.map(({ node, matchedField }) => (
                  <li key={node.id}>
                    <button
                      type="button"
                      className="search-result-btn"
                      onClick={() => handleQuickJump(node)}
                    >
                      <span className="search-result-name">{node.name}</span>
                      <span className="search-result-meta">
                        {node.abstractionLevel} · {node.kind} · {matchedField}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <button
            type="button"
            className={showRulesOverlay ? 'toggle-btn active' : 'toggle-btn'}
            onClick={() => setShowRulesOverlay((prev) => !prev)}
            title="Toggle Rules & Verification heatmap overlay"
          >
            {showRulesOverlay ? 'Rules & Tests: ON' : 'Rules & Tests'}
          </button>

          <button
            type="button"
            className={suppressNoise ? 'toggle-btn active' : 'toggle-btn'}
            onClick={() => setSuppressNoise((prev) => !prev)}
            title="Hide utility, logging, pure DTO, and UI primitive nodes"
          >
            {suppressNoise ? 'Noise Hidden' : 'Hide Noise'}
          </button>
        </div>
      </header>

      <main className="workspace">
        <section className="canvas-pane spatial-pane">
          {error && <div className="banner error">{error}</div>}
          {!error && (!graph || !spatialLayout || !lighting) && (
            <div className="banner">Computing deterministic spatial map…</div>
          )}
          {!error && graph && spatialLayout && lighting && (
            <SpatialCanvas
              graph={graph}
              layout={spatialLayout}
              activeLens={activeLens}
              mode={spatialMode}
              lighting={lighting}
              selectedNodeId={selectedNodeId}
              zoom={zoom}
              onZoomChange={setZoom}
              onSelectNode={setSelectedNodeId}
              suppressNoise={suppressNoise}
              overlayActive={overlayActive}
              focusRequest={focusRequest}
            />
          )}
        </section>

        <ContractCard
          node={selectedNode}
          childCount={selectedChildCount}
          breadcrumbs={selectedBreadcrumbs}
          linkedTests={selectedVerification?.linkedTests ?? []}
          onDrillDown={handleFocusNode}
        />
      </main>
    </div>
  );
}
