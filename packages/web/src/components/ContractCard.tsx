import { useEffect, useState } from 'react';
import type { LinkedTestInfo } from '../lenses';
import type { GraphNode } from '../types';

interface ContractCardProps {
  node: GraphNode | null;
  childCount: number;
  breadcrumbs?: string[];
  linkedTests?: LinkedTestInfo[];
  onDrillDown: (nodeId: string) => void;
}

export function ContractCard({
  node,
  childCount,
  breadcrumbs = [],
  linkedTests = [],
  onDrillDown,
}: ContractCardProps) {
  const [showSourceRefs, setShowSourceRefs] = useState(false);

  useEffect(() => {
    setShowSourceRefs(false);
  }, [node?.id]);

  if (!node) {
    return (
      <aside className="contract-card empty">
        <h2>Semantic Contract Card</h2>
        <p className="muted">Select any node on the canvas to inspect its public contract, side effects, and static signals.</p>
      </aside>
    );
  }

  const sideEffectTags: Array<{ label: string; items: string[] }> = [
    { label: 'Reads DB', items: node.sideEffects.readsDb },
    { label: 'Writes DB', items: node.sideEffects.writesDb },
    { label: 'Calls External API', items: node.sideEffects.callsExternal },
    { label: 'Reads Env Vars', items: node.sideEffects.readsEnv },
    { label: 'Mutates State', items: node.sideEffects.mutatesState },
  ].filter((t) => t.items.length > 0);

  return (
    <aside className="contract-card">
      <div className="card-header">
        <div className="badges">
          <span className="badge level">{node.abstractionLevel}</span>
          <span className="badge kind">{node.kind}</span>
        </div>
        {breadcrumbs.length > 0 && (
          <div className="card-breadcrumb" aria-label="Parent capability breadcrumb">
            {breadcrumbs.join(' › ')}
          </div>
        )}
        <h2>{node.name}</h2>
        {childCount > 0 && (
          <button type="button" className="drill-btn" onClick={() => onDrillDown(node.id)}>
            Center on node ({childCount} {childCount === 1 ? 'child' : 'children'})
          </button>
        )}
      </div>

      <section className="card-section">
        <h3>Public Contract</h3>
        {node.contract.summary && <p>{node.contract.summary}</p>}
        {(node.contract.method || node.contract.path) && (
          <div className="kv">
            <span>Route</span>
            <code>
              {[node.contract.method, node.contract.path].filter(Boolean).join(' ')}
            </code>
          </div>
        )}
        {node.contract.protocol && (
          <div className="kv">
            <span>Protocol</span>
            <code>{node.contract.protocol}</code>
          </div>
        )}
        {node.contract.auth && node.contract.auth.length > 0 && (
          <div className="list-block">
            <span className="label">Auth / Middleware</span>
            <div className="chips">
              {node.contract.auth.map((a) => (
                <code key={a} className="chip">
                  {a}
                </code>
              ))}
            </div>
          </div>
        )}
        {node.contract.inputs && node.contract.inputs.length > 0 && (
          <div className="list-block">
            <span className="label">Inputs</span>
            <div className="chips">
              {node.contract.inputs.map((inp) => (
                <code key={inp} className="chip">
                  {inp}
                </code>
              ))}
            </div>
          </div>
        )}
        {node.contract.outputs && node.contract.outputs.length > 0 && (
          <div className="list-block">
            <span className="label">Outputs</span>
            <div className="chips">
              {node.contract.outputs.map((out) => (
                <code key={out} className="chip">
                  {out}
                </code>
              ))}
            </div>
          </div>
        )}
        {node.contract.fields && node.contract.fields.length > 0 && (
          <div className="list-block">
            <span className="label">Fields ({node.contract.fields.length})</span>
            <div className="chips">
              {node.contract.fields.map((f) => (
                <code key={f} className="chip">
                  {f}
                </code>
              ))}
            </div>
          </div>
        )}
        {node.contract.exports && node.contract.exports.length > 0 && (
          <div className="list-block">
            <span className="label">Exports</span>
            <div className="chips">
              {node.contract.exports.map((exp) => (
                <code key={exp} className="chip">
                  {exp}
                </code>
              ))}
            </div>
          </div>
        )}
        {node.contract.envVars && node.contract.envVars.length > 0 && (
          <div className="list-block">
            <span className="label">Environment Variables</span>
            <div className="chips">
              {node.contract.envVars.map((v) => (
                <code key={v} className="chip">
                  {v}
                </code>
              ))}
            </div>
          </div>
        )}
        {node.contract.dependencies && node.contract.dependencies.length > 0 && (
          <div className="list-block">
            <span className="label">Dependencies</span>
            <div className="chips">
              {node.contract.dependencies.map((dep) => (
                <code key={dep} className="chip">
                  {dep}
                </code>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="card-section">
        <h3>Side Effects &amp; External Touches</h3>
        {sideEffectTags.length === 0 ? (
          <p className="muted">None detected statically.</p>
        ) : (
          <div className="side-effects">
            {sideEffectTags.map((tag) => (
              <div key={tag.label} className="se-group">
                <span className="se-label">{tag.label}</span>
                <div className="chips">
                  {tag.items.map((item) => (
                    <code key={item} className="chip">
                      {item}
                    </code>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card-section">
        <h3>Static Signals</h3>
        <div className="metrics-grid">
          <div className="metric">
            <span className="metric-val">{node.metrics.fanIn}</span>
            <span className="metric-lbl">Fan-In</span>
          </div>
          <div className="metric">
            <span className="metric-val">{node.metrics.fanOut}</span>
            <span className="metric-lbl">Fan-Out</span>
          </div>
          <div className="metric">
            <span className="metric-val">{node.metrics.branchDensity}</span>
            <span className="metric-lbl">Branch Score</span>
          </div>
          <div className="metric">
            <span className="metric-val">{node.metrics.testTouchCount}</span>
            <span className="metric-lbl">Test Touches</span>
          </div>
        </div>
        <div className="list-block linked-tests-block">
          <span className="label">Linked Test Files</span>
          {linkedTests.length === 0 ? (
            <p className="muted">No linked test files detected.</p>
          ) : (
            <div className="chips">
              {linkedTests.map((t) => (
                <code key={t.id} className={`chip test-chip test-${t.category}`} title={t.file}>
                  [{t.category}] {t.name}
                </code>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="card-section escape-hatch">
        <button
          type="button"
          className="toggle-refs"
          onClick={() => setShowSourceRefs((prev) => !prev)}
          aria-expanded={showSourceRefs}
        >
          {showSourceRefs ? '▾' : '▸'} Source References ({node.sourceRefs.length})
        </button>
        {showSourceRefs && (
          <ul className="refs-list">
            {node.sourceRefs.length === 0 ? (
              <li className="muted">Synthesized architectural node (no single source file).</li>
            ) : (
              node.sourceRefs.map((ref) => (
                <li key={`${ref.file}:${ref.startLine}-${ref.endLine}`}>
                  <code>
                    {ref.file}:{ref.startLine}-{ref.endLine}
                  </code>
                </li>
              ))
            )}
          </ul>
        )}
      </section>
    </aside>
  );
}
