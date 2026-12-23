import { useEffect, useMemo, useState } from 'react';
import { ContractCard } from './components/ContractCard';
import { computeLensLayout, getBreadcrumbs, type LayoutResult } from './layout';
import {
  getDataEntities,
  getDataLifecycleSubgraph,
  getExecutionEntryPoints,
  getExecutionFlowSubgraph,
  type LensId,
} from './lenses';
import type { StrataGraph } from './types';

const LENS_OPTIONS: Array<{ id: LensId; label: string }> = [
  { id: 'architecture', label: 'Architecture' },
  { id: 'execution_flow', label: 'Execution Flow' },
  { id: 'data_lifecycle', label: 'Data Lifecycle' },
];

function edgeStrokeColor(kind: string): string {
  switch (kind) {
    case 'READS_ENTITY':
      return '#38bdf8';
    case 'WRITES_ENTITY':
      return '#f59e0b';
    case 'MUTATES_STATE':
      return '#c084fc';
    case 'CALLS_EXTERNAL':
      return '#fb7185';
    case 'CALLS_HTTP':
      return '#22d3ee';
    default:
      return '#64748b';
  }
}

export function App() {
  const [graph, setGraph] = useState<StrataGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeLens, setActiveLens] = useState<LensId>('architecture');
  const [scopeParentId, setScopeParentId] = useState<string | null>(null);
  const [flowAnchorId, setFlowAnchorId] = useState<string | null>(null);
  const [entityFilterId, setEntityFilterId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [layout, setLayout] = useState<LayoutResult | null>(null);

  useEffect(() => {
    fetch('/strata.graph.json')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<StrataGraph>;
      })
      .then((data) => {
        setGraph(data);
        setSelectedNodeId(data.rootId);
      })
      .catch((err) => {
        setError(
          `Could not load /strata.graph.json (${err instanceof Error ? err.message : String(err)}). Run ./play to analyze a repository.`,
        );
      });
  }, []);

  const entryPoints = useMemo(() => (graph ? getExecutionEntryPoints(graph) : []), [graph]);
  const dataEntities = useMemo(() => (graph ? getDataEntities(graph) : []), [graph]);

  const effectiveFlowAnchorId = useMemo(() => {
    if (flowAnchorId && graph?.nodes.some((n) => n.id === flowAnchorId)) {
      return flowAnchorId;
    }
    return entryPoints[0]?.id ?? null;
  }, [flowAnchorId, graph, entryPoints]);

  useEffect(() => {
    if (!graph) return;
    let cancelled = false;
    computeLensLayout(graph, {
      lens: activeLens,
      scopeParentId,
      flowAnchorId: effectiveFlowAnchorId,
      entityFilterId,
    }).then((res) => {
      if (!cancelled) setLayout(res);
    });
    return () => {
      cancelled = true;
    };
  }, [graph, activeLens, scopeParentId, effectiveFlowAnchorId, entityFilterId]);

  const breadcrumbs = useMemo(() => (graph ? getBreadcrumbs(graph, scopeParentId) : []), [graph, scopeParentId]);

  const selectedNode = useMemo(() => {
    if (!graph || !selectedNodeId) return null;
    return graph.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [graph, selectedNodeId]);

  const selectedChildCount = useMemo(() => {
    if (!graph || !selectedNodeId) return 0;
    return graph.nodes.filter((n) => n.parentId === selectedNodeId).length;
  }, [graph, selectedNodeId]);

  const handleDrillDown = (nodeId: string) => {
    setActiveLens('architecture');
    setScopeParentId(nodeId);
    setSelectedNodeId(nodeId);
  };

  const handleSwitchLens = (nextLens: LensId) => {
    setActiveLens(nextLens);
    if (!graph) return;

    if (nextLens === 'execution_flow') {
      const isSelectedEntryPoint = selectedNodeId && entryPoints.some((e) => e.id === selectedNodeId);
      const nextAnchor = isSelectedEntryPoint ? selectedNodeId : effectiveFlowAnchorId;
      if (nextAnchor) setFlowAnchorId(nextAnchor);

      const sub = getExecutionFlowSubgraph(graph, nextAnchor);
      if (selectedNodeId && sub.nodes.some((n) => n.id === selectedNodeId)) {
        return;
      }
      if (sub.activeAnchorId) {
        setSelectedNodeId(sub.activeAnchorId);
      }
    } else if (nextLens === 'data_lifecycle') {
      const sub = getDataLifecycleSubgraph(graph, entityFilterId);
      if (selectedNodeId && sub.nodes.some((n) => n.id === selectedNodeId)) {
        return;
      }
      if (dataEntities.length > 0) {
        setSelectedNodeId(dataEntities[0].id);
      }
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="logo">STRATA</span>
          {graph && <span className="repo-name">{graph.repoName}</span>}
        </div>

        <div className="lens-switcher" role="tablist" aria-label="Perspective lenses">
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
          {activeLens === 'architecture' && (
            <nav className="breadcrumbs" aria-label="Abstraction breadcrumbs">
              {breadcrumbs.map((crumb, idx) => (
                <span key={crumb.id ?? 'root'} className="crumb-item">
                  {idx > 0 && <span className="sep">/</span>}
                  <button
                    type="button"
                    className={crumb.id === scopeParentId ? 'crumb active' : 'crumb'}
                    onClick={() => {
                      setScopeParentId(crumb.id);
                      if (crumb.id) setSelectedNodeId(crumb.id);
                    }}
                  >
                    {crumb.label}
                  </button>
                </span>
              ))}
            </nav>
          )}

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
                  if (nextId) setSelectedNodeId(nextId);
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
                  if (nextId) setSelectedNodeId(nextId);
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
        </div>
      </header>

      <main className="workspace">
        <section className="canvas-pane">
          {error && <div className="banner error">{error}</div>}
          {!error && !layout && <div className="banner">Computing deterministic ELK layout…</div>}
          {!error && layout && layout.nodes.length === 0 && (
            <div className="banner">
              {activeLens === 'execution_flow'
                ? 'No execution flow entry points or traced edges detected in this repository.'
                : activeLens === 'data_lifecycle'
                  ? 'No database entities or data lifecycle edges detected in this repository.'
                  : 'No nodes visible at this abstraction level.'}
            </div>
          )}
          {layout && layout.nodes.length > 0 && (
            <svg className="graph-svg" viewBox={`0 0 ${layout.width} ${layout.height}`}>
              <defs>
                <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="#64748b" />
                </marker>
              </defs>

              {layout.edges.map(({ edge, points }) => {
                if (points.length < 2) return null;
                const d = points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
                const mid = points[Math.floor(points.length / 2)];
                const stroke = edgeStrokeColor(edge.kind);
                return (
                  <g key={edge.id} className="edge-group">
                    <path d={d} fill="none" stroke={stroke} strokeWidth="1.75" markerEnd="url(#arrow)" />
                    {(edge.label || activeLens !== 'architecture') && mid && (
                      <text x={mid.x} y={mid.y - 6} textAnchor="middle" className="edge-label">
                        {edge.label ?? edge.kind.toLowerCase().replace(/_/g, ' ')}
                      </text>
                    )}
                  </g>
                );
              })}

              {layout.nodes.map(({ node, x, y, width, height, childCount }) => {
                const isSelected = node.id === selectedNodeId;
                const isAnchor = activeLens === 'execution_flow' && node.id === effectiveFlowAnchorId;
                return (
                  <g
                    key={node.id}
                    transform={`translate(${x}, ${y})`}
                    className={`node-group kind-${node.kind} ${isSelected ? 'selected' : ''} ${isAnchor ? 'anchor' : ''}`}
                    onClick={() => setSelectedNodeId(node.id)}
                    onDoubleClick={() => {
                      if (activeLens === 'architecture' && childCount > 0) handleDrillDown(node.id);
                    }}
                  >
                    <rect width={width} height={height} rx="10" ry="10" className="node-rect" />
                    <text x="14" y="24" className="node-kind">
                      {node.abstractionLevel} · {node.kind}
                    </text>
                    <text x="14" y="48" className="node-title">
                      {node.name.length > 24 ? `${node.name.slice(0, 23)}…` : node.name}
                    </text>
                    {activeLens === 'architecture' && childCount > 0 && (
                      <text x={width - 14} y="24" textAnchor="end" className="node-children">
                        +{childCount} ▾
                      </text>
                    )}
                    {isAnchor && (
                      <text x={width - 14} y="24" textAnchor="end" className="node-anchor-badge">
                        ENTRY
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          )}
        </section>

        <ContractCard node={selectedNode} childCount={selectedChildCount} onDrillDown={handleDrillDown} />
      </main>
    </div>
  );
}
