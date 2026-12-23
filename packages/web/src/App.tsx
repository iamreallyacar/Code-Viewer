import { useEffect, useMemo, useState } from 'react';
import { ContractCard } from './components/ContractCard';
import { computeDeterministicLayout, getBreadcrumbs, type LayoutResult } from './layout';
import type { StrataGraph } from './types';

export function App() {
  const [graph, setGraph] = useState<StrataGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scopeParentId, setScopeParentId] = useState<string | null>(null);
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
        setError(`Could not load /strata.graph.json (${err instanceof Error ? err.message : String(err)}). Run ./play to analyze a repository.`);
      });
  }, []);

  useEffect(() => {
    if (!graph) return;
    let cancelled = false;
    computeDeterministicLayout(graph, scopeParentId).then((res) => {
      if (!cancelled) setLayout(res);
    });
    return () => {
      cancelled = true;
    };
  }, [graph, scopeParentId]);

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
    setScopeParentId(nodeId);
    setSelectedNodeId(nodeId);
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="logo">STRATA</span>
          {graph && <span className="repo-name">{graph.repoName}</span>}
        </div>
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
      </header>

      <main className="workspace">
        <section className="canvas-pane">
          {error && <div className="banner error">{error}</div>}
          {!error && !layout && <div className="banner">Computing deterministic ELK layout…</div>}
          {layout && (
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
                return (
                  <g key={edge.id} className="edge-group">
                    <path d={d} fill="none" stroke="#64748b" strokeWidth="1.75" markerEnd="url(#arrow)" />
                    {edge.label && mid && (
                      <text x={mid.x} y={mid.y - 6} textAnchor="middle" className="edge-label">
                        {edge.label}
                      </text>
                    )}
                  </g>
                );
              })}

              {layout.nodes.map(({ node, x, y, width, height, childCount }) => {
                const isSelected = node.id === selectedNodeId;
                return (
                  <g
                    key={node.id}
                    transform={`translate(${x}, ${y})`}
                    className={`node-group kind-${node.kind} ${isSelected ? 'selected' : ''}`}
                    onClick={() => setSelectedNodeId(node.id)}
                    onDoubleClick={() => {
                      if (childCount > 0) handleDrillDown(node.id);
                    }}
                  >
                    <rect width={width} height={height} rx="10" ry="10" className="node-rect" />
                    <text x="14" y="24" className="node-kind">
                      {node.abstractionLevel} · {node.kind}
                    </text>
                    <text x="14" y="48" className="node-title">
                      {node.name.length > 24 ? `${node.name.slice(0, 23)}…` : node.name}
                    </text>
                    {childCount > 0 && (
                      <text x={width - 14} y="24" textAnchor="end" className="node-children">
                        +{childCount} ▾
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
