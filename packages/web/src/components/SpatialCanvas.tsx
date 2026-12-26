import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computeAllVerificationSummaries, getRuleDensityTier, isNoiseNode, type LensId } from '../lenses';
import {
  computeCurvedEdgePath,
  computeFitZoom,
  computeTerritoryHulls,
  depthOfFieldNodeOpacity,
  getEdgeStrokeWidth,
  type LightingState,
  type Point,
  type SpatialLayout,
  type SpatialMode,
} from '../spatial';
import type { StrataGraph } from '../types';

interface SpatialCanvasProps {
  graph: StrataGraph;
  layout: SpatialLayout;
  activeLens: LensId;
  mode: SpatialMode;
  lighting: LightingState;
  selectedNodeId: string | null;
  zoom: number;
  onZoomChange: (nextZoom: number | ((prev: number) => number)) => void;
  onSelectNode: (nodeId: string | null) => void;
  suppressNoise: boolean;
  overlayActive: boolean;
  focusRequest: { nodeId: string; seq: number } | null;
}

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
    case 'IMPLEMENTS_CONTRACT':
    case 'CONSUMES_CONTRACT':
      return '#f472b6';
    case 'TESTS':
      return '#34d399';
    default:
      return '#64748b';
  }
}

function nodeFillColor(kind: string): string {
  switch (kind) {
    case 'system':
      return '#1e3a5f';
    case 'datastore':
    case 'db_entity':
      return '#2e1f4d';
    case 'external_service':
      return '#4a2518';
    case 'actor':
      return '#153b32';
    case 'ui_route':
      return '#16354d';
    case 'api_endpoint':
      return '#133a47';
    case 'capability':
      return '#1d2d4a';
    case 'container':
      return '#1b2842';
    default:
      return '#1a253d';
  }
}

function nodeStrokeColor(kind: string): string {
  switch (kind) {
    case 'datastore':
    case 'db_entity':
      return '#a78bfa';
    case 'external_service':
      return '#fb923c';
    case 'actor':
      return '#34d399';
    case 'ui_route':
      return '#38bdf8';
    case 'api_endpoint':
      return '#22d3ee';
    case 'seam':
      return '#f472b6';
    case 'capability':
      return '#60a5fa';
    default:
      return '#64748b';
  }
}

const TRANSITION_MS = 320;

export function SpatialCanvas({
  graph,
  layout,
  activeLens,
  mode,
  lighting,
  selectedNodeId,
  zoom,
  onZoomChange,
  onSelectNode,
  suppressNoise,
  overlayActive,
  focusRequest,
}: SpatialCanvasProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const panStartRef = useRef<{ pointerX: number; pointerY: number; origX: number; origY: number } | null>(null);
  const didPanRef = useRef<boolean>(false);

  // Smooth animated node transitions between perspectives/layouts
  const [animatedPositions, setAnimatedPositions] = useState<Map<string, Point>>(
    () => new Map(layout.positions),
  );
  const currentPosRef = useRef<Map<string, Point>>(new Map(layout.positions));

  useEffect(() => {
    const startMap = new Map(currentPosRef.current);
    const targetMap = layout.positions;

    if (startMap.size === 0) {
      const next = new Map(targetMap);
      currentPosRef.current = next;
      setAnimatedPositions(next);
      return;
    }

    // Skip animation if all target positions already match current positions
    let changed = startMap.size !== targetMap.size;
    if (!changed) {
      for (const [id, target] of targetMap.entries()) {
        const from = startMap.get(id);
        if (!from || Math.abs(from.x - target.x) > 0.01 || Math.abs(from.y - target.y) > 0.01) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;

    let rafId = 0;
    const startTime = performance.now();

    const step = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / TRANSITION_MS);
      const ease = 1 - Math.pow(1 - t, 3); // cubic ease-out

      const next = new Map<string, Point>();
      for (const [id, target] of targetMap.entries()) {
        const from = startMap.get(id) ?? target;
        next.set(id, {
          x: from.x + (target.x - from.x) * ease,
          y: from.y + (target.y - from.y) * ease,
        });
      }
      currentPosRef.current = next;
      setAnimatedPositions(next);

      if (t < 1) {
        rafId = requestAnimationFrame(step);
      }
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [layout.positions]);

  // Re-center camera when perspective or mode changes
  useEffect(() => {
    const cx = (layout.bounds.minX + layout.bounds.maxX) / 2;
    const cy = (layout.bounds.minY + layout.bounds.maxY) / 2;
    setPan({ x: -cx, y: -cy });
  }, [activeLens, mode, layout.bounds.minX, layout.bounds.maxX, layout.bounds.minY, layout.bounds.maxY]);

  // Smoothly center on quick-jump / Center on node target
  useEffect(() => {
    if (!focusRequest) return;
    const target = layout.positions.get(focusRequest.nodeId);
    if (!target) return;
    setPan({ x: -target.x, y: -target.y });
  }, [focusRequest, layout.positions]);

  const verificationById = useMemo(() => {
    if (!overlayActive) return null;
    return computeAllVerificationSummaries(graph);
  }, [graph, overlayActive]);

  const hiddenNodeIds = useMemo(() => {
    if (!suppressNoise) return new Set<string>();
    return new Set(graph.nodes.filter((n) => isNoiseNode(n)).map((n) => n.id));
  }, [graph.nodes, suppressNoise]);

  const showTerritories = activeLens === 'architecture' && mode === 'territories';
  const showConstellation = activeLens === 'architecture' && mode === 'constellation';

  const hulls = useMemo(() => {
    if (!showTerritories) return [];
    return computeTerritoryHulls(graph, animatedPositions);
  }, [showTerritories, graph, animatedPositions]);

  // Strict per-perspective edge visibility: only render edges present in lighting.edges
  const visibleEdges = useMemo(() => {
    return graph.edges.filter(
      (e) =>
        lighting.edges.has(e.id) &&
        !hiddenNodeIds.has(e.source) &&
        !hiddenNodeIds.has(e.target) &&
        animatedPositions.has(e.source) &&
        animatedPositions.has(e.target),
    );
  }, [graph.edges, lighting.edges, hiddenNodeIds, animatedPositions]);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      onZoomChange((prev) => Math.min(3.5, Math.max(0.15, Math.round(prev * factor * 100) / 100)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onZoomChange]);

  const handleBackgroundPointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.button !== 0) return;
      setIsPanning(true);
      didPanRef.current = false;
      panStartRef.current = {
        pointerX: e.clientX,
        pointerY: e.clientY,
        origX: pan.x,
        origY: pan.y,
      };
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    },
    [pan.x, pan.y],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (!panStartRef.current || !isPanning) return;
      const dxScreen = e.clientX - panStartRef.current.pointerX;
      const dyScreen = e.clientY - panStartRef.current.pointerY;
      if (Math.hypot(dxScreen, dyScreen) > 3) {
        didPanRef.current = true;
      }
      setPan({
        x: panStartRef.current.origX + dxScreen / zoom,
        y: panStartRef.current.origY + dyScreen / zoom,
      });
    },
    [isPanning, zoom],
  );

  const handlePointerUp = useCallback(() => {
    if (isPanning && !didPanRef.current) {
      onSelectNode(null);
    }
    setIsPanning(false);
    panStartRef.current = null;
  }, [isPanning, onSelectNode]);

  const handlePointerCancel = useCallback(() => {
    setIsPanning(false);
    panStartRef.current = null;
  }, []);

  const containerIdsWithHull = useMemo(() => new Set(hulls.map((h) => h.nodeId)), [hulls]);

  return (
    <div className="spatial-wrapper">
      <svg
        ref={svgRef}
        className={`spatial-svg ${isPanning ? 'panning' : ''}`}
        viewBox="-600 -420 1200 840"
        onPointerDown={handleBackgroundPointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      >
        <defs>
          <marker
            id="spatial-arrow"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#94a3b8" />
          </marker>
        </defs>

        <g transform={`scale(${zoom}) translate(${pan.x}, ${pan.y})`}>
          {/* Territories Mode (Architecture only): Nested Organic Hulls (L1 -> L2 -> L3) */}
          {showTerritories &&
            hulls.map((hull) => {
              const nodeLight = lighting.nodes.get(hull.nodeId);
              const isSelected = hull.nodeId === selectedNodeId;
              const baseOpacity = nodeLight
                ? nodeLight.opacity
                : depthOfFieldNodeOpacity(hull.levelNum, lighting.focalLevel);
              const fillOpacity = Math.max(0.05, Math.min(0.22, baseOpacity * 0.18));
              const strokeOpacity = Math.max(0.16, Math.min(0.95, baseOpacity * 0.85));

              return (
                <g
                  key={`hull:${hull.nodeId}`}
                  className={`territory-hull level-${hull.levelNum} ${isSelected ? 'selected' : ''}`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectNode(hull.nodeId);
                  }}
                >
                  <path
                    d={hull.path}
                    fill={nodeFillColor(hull.kind)}
                    fillOpacity={fillOpacity}
                    stroke={isSelected ? '#38bdf8' : nodeStrokeColor(hull.kind)}
                    strokeOpacity={strokeOpacity}
                    strokeWidth={isSelected ? 2.5 : hull.levelNum === 1 ? 2 : 1.3}
                  />
                  <text
                    x={hull.labelX}
                    y={hull.labelY}
                    textAnchor="middle"
                    className={`hull-label level-${hull.levelNum}`}
                    opacity={Math.max(0.22, baseOpacity)}
                  >
                    {hull.name} (L{hull.levelNum})
                  </text>
                </g>
              );
            })}

          {/* Constellation Mode (Architecture only): Containment Tethers (Parent -> Child) */}
          {showConstellation &&
            layout.tethers.map((tether) => {
              if (hiddenNodeIds.has(tether.parentId) || hiddenNodeIds.has(tether.childId)) {
                return null;
              }
              const p1 = animatedPositions.get(tether.parentId);
              const p2 = animatedPositions.get(tether.childId);
              if (!p1 || !p2) return null;
              const childLight = lighting.nodes.get(tether.childId);
              const op = Math.max(0.06, (childLight?.opacity ?? 0.3) * 0.35);
              return (
                <line
                  key={tether.id}
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  className="constellation-tether"
                  stroke="#64748b"
                  strokeWidth={tether.levelNum <= 2 ? 1.2 : 0.8}
                  strokeDasharray="3 4"
                  opacity={op}
                />
              );
            })}

          {/* Concentric Hop Ring Guides (Contracts & Blast Radius focused) */}
          {layout.hopRings &&
            layout.hopRings.map((ring) => (
              <g key={`ring:${ring.hop}`} className="hop-ring-guide">
                <circle cx={0} cy={0} r={ring.radius} className="hop-ring-circle" />
                <text x={0} y={-ring.radius - 6} textAnchor="middle" className="hop-ring-label">
                  {ring.hop}-hop
                </text>
              </g>
            ))}

          {/* Dimmed Unconnected Band (Non-Architecture perspectives) */}
          {layout.unconnectedBand && (
            <g className="unconnected-band">
              <rect
                x={layout.unconnectedBand.x}
                y={layout.unconnectedBand.y}
                width={layout.unconnectedBand.width}
                height={layout.unconnectedBand.height}
                rx={12}
                className="unconnected-band-rect"
              />
              <text
                x={layout.unconnectedBand.x + 14}
                y={layout.unconnectedBand.y + 18}
                className="unconnected-band-label"
              >
                Unconnected ({layout.unconnectedBand.count})
              </text>
            </g>
          )}

          {/* Weighted Curved Dependency Edges */}
          {visibleEdges.map((edge) => {
            const p1 = animatedPositions.get(edge.source)!;
            const p2 = animatedPositions.get(edge.target)!;
            const { path, midX, midY } = computeCurvedEdgePath(p1, p2, edge.id);
            const edgeLight = lighting.edges.get(edge.id) ?? {
              opacity: 0.35,
              highlighted: false,
              dimmed: false,
            };
            const strokeWidth = getEdgeStrokeWidth(edge);
            const stroke = edgeStrokeColor(edge.kind);

            return (
              <g
                key={edge.id}
                className={`spatial-edge ${edgeLight.highlighted ? 'highlighted' : ''}`}
                opacity={edgeLight.opacity}
              >
                <path
                  d={path}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={edgeLight.highlighted ? strokeWidth + 0.6 : strokeWidth}
                  strokeDasharray={edge.kind === 'TESTS' ? '4 4' : undefined}
                  markerEnd="url(#spatial-arrow)"
                />
                {edgeLight.highlighted && (edge.label || (edge.aggregatedCount ?? 0) > 1) && (
                  <text x={midX} y={midY - 5} textAnchor="middle" className="spatial-edge-label">
                    {edge.label ?? `${edge.aggregatedCount}x`}
                  </text>
                )}
              </g>
            );
          })}

          {/* All L1-L4 Spatial Nodes */}
          {layout.nodes.map((sn) => {
            if (hiddenNodeIds.has(sn.node.id)) return null;
            // In Territories mode, container nodes with hulls are represented by their hull;
            // still render a small draggable anchor dot for them so they remain directly interactive.
            const isHullContainer = showTerritories && containerIdsWithHull.has(sn.node.id);
            const pos = animatedPositions.get(sn.node.id) ?? { x: sn.x, y: sn.y };
            const nodeLight = lighting.nodes.get(sn.node.id) ?? {
              opacity: depthOfFieldNodeOpacity(sn.levelNum, lighting.focalLevel),
              highlighted: false,
              dimmed: false,
              role: 'normal',
            };
            const isSelected = sn.node.id === selectedNodeId;
            const ruleTier = overlayActive ? getRuleDensityTier(sn.node.metrics.branchDensity) : null;
            const verification = overlayActive ? (verificationById?.get(sn.node.id) ?? null) : null;

            const r = isHullContainer ? 5 : sn.radius;
            const stroke =
              nodeLight.role === 'upstream'
                ? '#38bdf8'
                : nodeLight.role === 'downstream'
                  ? '#f59e0b'
                  : nodeLight.role === 'anchor' || isSelected
                    ? '#38bdf8'
                    : ruleTier === 'high'
                      ? '#f43f5e'
                      : ruleTier === 'medium'
                        ? '#f59e0b'
                        : nodeStrokeColor(sn.node.kind);

            const fill =
              ruleTier === 'high'
                ? '#4c1420'
                : ruleTier === 'medium'
                  ? '#3d2e10'
                  : nodeFillColor(sn.node.kind);

            const showLabel =
              !isHullContainer &&
              (isSelected ||
                nodeLight.highlighted ||
                sn.levelNum <= lighting.focalLevel ||
                nodeLight.opacity >= 0.45);

            return (
              <g
                key={sn.node.id}
                transform={`translate(${pos.x}, ${pos.y})`}
                className={`spatial-node level-${sn.levelNum} ${isSelected ? 'selected' : ''} ${nodeLight.highlighted ? 'highlighted' : ''}`}
                opacity={nodeLight.opacity}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectNode(sn.node.id);
                }}
              >
                {(isSelected || nodeLight.role === 'anchor') && (
                  <circle r={r + 6} fill="none" stroke="#38bdf8" strokeWidth="1.5" strokeDasharray="3 2" />
                )}
                <circle
                  r={r}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={isSelected || nodeLight.highlighted ? 2.4 : sn.levelNum === 1 ? 2 : 1.4}
                />
                {showLabel && (
                  <text y={r + 13} textAnchor="middle" className={`spatial-node-label level-${sn.levelNum}`}>
                    {sn.node.name.length > 22 ? `${sn.node.name.slice(0, 21)}…` : sn.node.name}
                  </text>
                )}
                {overlayActive && verification && !isHullContainer && nodeLight.opacity >= 0.35 && (
                  <text
                    y={-r - 6}
                    textAnchor="middle"
                    className={`node-verif-badge verif-${verification.badge}`}
                  >
                    B:{sn.node.metrics.branchDensity} · {verification.badge.toUpperCase()}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>

      {/* Bottom-left Spatial HUD */}
      <div className="spatial-hud" aria-label="Spatial canvas controls">
        <span className="hud-pill">Focal: L{lighting.focalLevel}</span>
        <span className="hud-pill">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="hud-btn"
          onClick={() => onZoomChange(Math.min(3.5, Math.round(zoom * 1.25 * 100) / 100))}
          title="Zoom in"
        >
          +
        </button>
        <button
          type="button"
          className="hud-btn"
          onClick={() => onZoomChange(Math.max(0.15, Math.round(zoom * 0.8 * 100) / 100))}
          title="Zoom out"
        >
          −
        </button>
        <button
          type="button"
          className="hud-btn"
          onClick={() => {
            onZoomChange(computeFitZoom(layout.bounds));
            onSelectNode(null);
            const cx = (layout.bounds.minX + layout.bounds.maxX) / 2;
            const cy = (layout.bounds.minY + layout.bounds.maxY) / 2;
            setPan({ x: -cx, y: -cy });
          }}
          title="Fit system overview"
        >
          Fit
        </button>
      </div>
    </div>
  );
}
