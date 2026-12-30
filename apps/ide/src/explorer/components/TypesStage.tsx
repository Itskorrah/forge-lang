import React, { useEffect, useMemo, useState } from 'react';
import { inspectorStore } from '../../debugger/store';
import type {
  AstNodeView,
  EditorCursor,
  HoverInfoView,
  InferenceStepKind,
  InferenceStepView,
  TypeBindingView,
} from '../../debugger/types';
import { findAstNodeAtOffset } from '../astLayout';
import { buildSubstitutionAtStep, tokenizeTypeString } from '../hmTrace';

interface TypesStageProps {
  activeFile: string;
  ast: AstNodeView | null;
  bindings: TypeBindingView[];
  hoverByNodeId: Record<number, HoverInfoView>;
  trace: InferenceStepView[];
  cursor: EditorCursor | null;
  followCursor: boolean;
}

type TypesSubView = 'bindings' | 'trace';

const RenderedType: React.FC<{ text: string }> = ({ text }) => {
  const tokens = useMemo(() => tokenizeTypeString(text), [text]);
  return (
    <span className="fx-mono">
      {tokens.map((tok, i) => (
        <span key={i} className={tok.kind === 'text' ? undefined : `fx-type-${tok.kind}`}>
          {tok.text}
        </span>
      ))}
    </span>
  );
};

function stepPillClass(kind: InferenceStepKind): string {
  switch (kind) {
    case 'unify':
      return 'fx-pill fx-pill--accent';
    case 'generalize':
      return 'fx-pill fx-pill--ok';
    case 'instantiate':
      return 'fx-pill fx-pill--effect';
    case 'default':
    case 'constraint':
      return 'fx-pill fx-pill--warn';
    case 'error':
      return 'fx-pill fx-pill--error';
    default:
      return 'fx-pill';
  }
}

export const TypesStage: React.FC<TypesStageProps> = ({
  activeFile,
  ast,
  bindings,
  hoverByNodeId,
  trace,
  cursor,
  followCursor,
}) => {
  const [subView, setSubView] = useState<TypesSubView>('bindings');
  const [filterKind, setFilterKind] = useState<'all' | InferenceStepKind>('all');
  const [search, setSearch] = useState('');
  const [stepIdx, setStepIdx] = useState(0);
  const [playing, setPlaying] = useState(false);

  const fileBindings = useMemo(() => {
    const q = search.trim().toLowerCase();
    return bindings.filter((b) => {
      if (b.file && b.file !== activeFile) return false;
      if (q && !b.name.toLowerCase().includes(q) && !b.type.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [bindings, activeFile, search]);

  const filteredTrace = useMemo(() => {
    return trace.filter((step) => {
      if (step.file && step.file !== activeFile) return false;
      if (filterKind !== 'all' && step.kind !== filterKind) return false;
      return true;
    });
  }, [trace, activeFile, filterKind]);

  // Clamp step index when trace changes
  const clampedStepIdx =
    filteredTrace.length === 0 ? 0 : Math.max(0, Math.min(stepIdx, filteredTrace.length - 1));
  const currentStep = filteredTrace[clampedStepIdx] ?? null;

  // Map filtered step back into full trace index so cumulative substitution stays exact
  const fullTraceIndex = useMemo(() => {
    if (!currentStep) return -1;
    const idx = trace.findIndex((s) => s.id === currentStep.id);
    return idx >= 0 ? idx : clampedStepIdx;
  }, [trace, currentStep, clampedStepIdx]);

  const substitutions = useMemo(
    () => buildSubstitutionAtStep(trace, fullTraceIndex),
    [trace, fullTraceIndex],
  );

  // Auto-play timer for HM trace step-through
  useEffect(() => {
    if (!playing) return;
    if (clampedStepIdx >= filteredTrace.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => {
      setStepIdx((i) => Math.min(filteredTrace.length - 1, i + 1));
    }, 650);
    return () => clearTimeout(timer);
  }, [playing, clampedStepIdx, filteredTrace.length]);

  // Cross-highlight the active trace step's source span in the editor
  useEffect(() => {
    if (subView !== 'trace' || !currentStep?.span) return;
    inspectorStore.setPinnedHighlight(
      {
        file: currentStep.file ?? activeFile,
        span: currentStep.span,
        source: 'trace',
        label: `${currentStep.kind}: ${currentStep.note}`,
      },
      false,
    );
  }, [subView, currentStep, activeFile]);

  // Live hover type for expression under the editor cursor
  const cursorHover: HoverInfoView | null = useMemo(() => {
    if (!followCursor || !cursor || cursor.file !== activeFile || !ast) return null;
    const node = findAstNodeAtOffset(ast, cursor.offset);
    if (!node) return null;
    return hoverByNodeId[node.id] ?? null;
  }, [followCursor, cursor, activeFile, ast, hoverByNodeId]);

  const hasData =
    bindings.length > 0 || trace.length > 0 || Object.keys(hoverByNodeId).length > 0;

  if (!hasData) {
    return (
      <div className="fx-empty">
        <div className="fx-empty__title">No type inference data yet</div>
        <div className="fx-empty__desc">
          Per-binding inferred polymorphic types and the Hindley–Milner inference trace
          (unifications, instantiations, generalizations) are supplied by @forge/core's type checker.
        </div>
      </div>
    );
  }

  return (
    <div className="fx-body">
      <div className="fx-toolbar">
        <div className="fx-seg">
          <button
            type="button"
            className={`fx-seg__item ${subView === 'bindings' ? 'fx-seg__item--active' : ''}`}
            onClick={() => {
              setPlaying(false);
              setSubView('bindings');
            }}
          >
            Inferred Bindings ({fileBindings.length})
          </button>
          <button
            type="button"
            className={`fx-seg__item ${subView === 'trace' ? 'fx-seg__item--active' : ''}`}
            onClick={() => setSubView('trace')}
          >
            HM Inference Trace ({filteredTrace.length})
          </button>
        </div>

        {subView === 'bindings' ? (
          <input
            type="search"
            className="fx-input"
            placeholder="Filter binding or type…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 155 }}
            aria-label="Filter bindings"
          />
        ) : (
          <select
            className="fx-input"
            value={filterKind}
            onChange={(e) => {
              setFilterKind(e.target.value as 'all' | InferenceStepKind);
              setStepIdx(0);
            }}
            aria-label="Filter inference step kind"
          >
            <option value="all">All steps</option>
            <option value="unify">Unify</option>
            <option value="instantiate">Instantiate</option>
            <option value="generalize">Generalize</option>
            <option value="bind">Bind</option>
            <option value="default">Default (Num)</option>
            <option value="error">Errors</option>
          </select>
        )}
      </div>

      {/* Cursor expression type lookup bar */}
      {cursorHover && (
        <div
          style={{
            padding: '5px 10px',
            background: 'var(--bg, #0c0e11)',
            borderBottom: '1px solid var(--border, #232a35)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            fontSize: 11,
          }}
        >
          <span className="fx-pill fx-pill--accent">At Cursor</span>
          {cursorHover.title && <span className="fx-mono">{cursorHover.title}</span>}
          <span className="fx-dim">:</span>
          <RenderedType text={cursorHover.type} />
          {cursorHover.effects && cursorHover.effects.length > 0 && (
            <span className="fx-pill fx-pill--effect">
              effects: {cursorHover.effects.join(', ')}
            </span>
          )}
        </div>
      )}

      {subView === 'bindings' ? (
        <div className="fx-scroll">
          {fileBindings.length === 0 ? (
            <div className="fx-empty">
              <div className="fx-empty__title">No matching bindings in {activeFile}</div>
            </div>
          ) : (
            <table className="fx-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th style={{ width: 64 }}>Kind</th>
                  <th>Inferred Type / Scheme</th>
                  <th style={{ width: 62 }}>Line</th>
                </tr>
              </thead>
              <tbody>
                {fileBindings.map((b, idx) => (
                  <tr
                    key={`${b.name}-${b.nodeId}-${idx}`}
                    className="fx-row"
                    onMouseEnter={() =>
                      inspectorStore.setHoverHighlight({
                        file: b.file,
                        span: b.span,
                        source: 'type',
                        label: `${b.name}: ${b.type}`,
                      })
                    }
                    onMouseLeave={() => inspectorStore.setHoverHighlight(null)}
                    onClick={() =>
                      inspectorStore.setPinnedHighlight({
                        file: b.file,
                        span: b.span,
                        source: 'type',
                        label: `${b.name}: ${b.type}`,
                      })
                    }
                  >
                    <td style={{ fontWeight: 600 }}>{b.name}</td>
                    <td className="fx-muted">{b.kind}</td>
                    <td>
                      <RenderedType text={b.type} />
                      {b.effects && b.effects.length > 0 && (
                        <span className="fx-pill fx-pill--effect" style={{ marginLeft: 6 }}>
                          !{b.effects.join(', ')}
                        </span>
                      )}
                    </td>
                    <td className="fx-dim">
                      {b.span.line}:{b.span.col}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="fx-body">
          {filteredTrace.length === 0 ? (
            <div className="fx-empty">
              <div className="fx-empty__title">No inference trace steps</div>
              <div className="fx-empty__desc">
                Select a different filter or write expressions/functions to step through real
                Hindley–Milner unifications and generalizations.
              </div>
            </div>
          ) : (
            <>
              {/* HM Step-Through Transport */}
              <div className="fx-toolbar" style={{ background: 'var(--bg, #0c0e11)' }}>
                <button
                  type="button"
                  className="fx-btn fx-btn--icon"
                  disabled={clampedStepIdx <= 0}
                  onClick={() => {
                    setPlaying(false);
                    setStepIdx(0);
                  }}
                  title="First step"
                >
                  |&lt;
                </button>
                <button
                  type="button"
                  className="fx-btn fx-btn--icon"
                  disabled={clampedStepIdx <= 0}
                  onClick={() => {
                    setPlaying(false);
                    setStepIdx((i) => Math.max(0, i - 1));
                  }}
                  title="Previous inference step"
                >
                  &lt;
                </button>
                <button
                  type="button"
                  className={`fx-btn ${playing ? 'fx-btn--active' : ''}`}
                  onClick={() => setPlaying((p) => !p)}
                >
                  {playing ? '❚❚ Pause' : '▶ Play'}
                </button>
                <button
                  type="button"
                  className="fx-btn fx-btn--icon"
                  disabled={clampedStepIdx >= filteredTrace.length - 1}
                  onClick={() => {
                    setPlaying(false);
                    setStepIdx((i) => Math.min(filteredTrace.length - 1, i + 1));
                  }}
                  title="Next inference step"
                >
                  &gt;
                </button>
                <button
                  type="button"
                  className="fx-btn fx-btn--icon"
                  disabled={clampedStepIdx >= filteredTrace.length - 1}
                  onClick={() => {
                    setPlaying(false);
                    setStepIdx(filteredTrace.length - 1);
                  }}
                  title="Last step"
                >
                  &gt;|
                </button>
                <input
                  type="range"
                  aria-label="Inference trace step"
                  min={0}
                  max={Math.max(0, filteredTrace.length - 1)}
                  value={clampedStepIdx}
                  onChange={(e) => {
                    setPlaying(false);
                    setStepIdx(Number(e.target.value));
                  }}
                  style={{ flex: 1, minWidth: 80, accentColor: 'var(--accent, #f0a34a)' }}
                />
                <span className="fx-pill fx-pill--accent">
                  {clampedStepIdx + 1} / {filteredTrace.length}
                </span>
              </div>

              <div className="fx-scroll">
                {/* Active HM Step Detail Card */}
                {currentStep && (
                  <div className="fx-trace-card">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span className={stepPillClass(currentStep.kind)}>
                        {currentStep.kind.toUpperCase()}
                      </span>
                      <span style={{ fontWeight: 500 }}>{currentStep.note}</span>
                      {currentStep.span && (
                        <button
                          type="button"
                          className="fx-btn"
                          style={{ marginLeft: 'auto' }}
                          onClick={() =>
                            inspectorStore.setPinnedHighlight({
                              file: currentStep.file ?? activeFile,
                              span: currentStep.span!,
                              source: 'trace',
                              label: currentStep.note,
                            })
                          }
                        >
                          L{currentStep.span.line}:{currentStep.span.col}
                        </button>
                      )}
                    </div>

                    {(currentStep.left || currentStep.right) && (
                      <div className="fx-trace-eq">
                        {currentStep.left && <RenderedType text={currentStep.left} />}
                        <span className="fx-trace-op">~</span>
                        {currentStep.right && <RenderedType text={currentStep.right} />}
                      </div>
                    )}

                    {(currentStep.before || currentStep.after) && (
                      <div className="fx-trace-eq">
                        {currentStep.before && <RenderedType text={currentStep.before} />}
                        <span className="fx-trace-op">⇒</span>
                        {currentStep.after && <RenderedType text={currentStep.after} />}
                      </div>
                    )}

                    {currentStep.subst && Object.keys(currentStep.subst).length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                        <span className="fx-muted" style={{ fontSize: 10.5 }}>
                          Solved:
                        </span>
                        {Object.entries(currentStep.subst).map(([k, v]) => (
                          <span key={k} className="fx-pill fx-pill--ok">
                            {k} ↦ {v}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Cumulative Substitution Environment (Unifier State) */}
                {substitutions.length > 0 && (
                  <div style={{ margin: '0 10px 10px' }} className="fx-card">
                    <div className="fx-card__head">
                      <span>Active Substitution Map (Unifier State at Step {clampedStepIdx + 1})</span>
                      <span className="fx-pill">{substitutions.length} vars</span>
                    </div>
                    <table className="fx-table">
                      <thead>
                        <tr>
                          <th style={{ width: 72 }}>Type Var</th>
                          <th>Direct Binding</th>
                          <th>Resolved Type</th>
                        </tr>
                      </thead>
                      <tbody>
                        {substitutions.map((entry) => (
                          <tr
                            key={entry.typeVar}
                            className={entry.isNewAtCurrentStep ? 'fx-subst-new' : undefined}
                          >
                            <td className="fx-type-tvar">{entry.typeVar}</td>
                            <td>
                              <RenderedType text={entry.directTarget} />
                            </td>
                            <td>
                              <RenderedType text={entry.resolvedTarget} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Full clickable Trace Log */}
                <div style={{ margin: '0 10px 10px' }} className="fx-card">
                  <div className="fx-card__head">
                    <span>Inference Trace Log</span>
                    <span className="fx-dim">click any step</span>
                  </div>
                  <table className="fx-table">
                    <thead>
                      <tr>
                        <th style={{ width: 38 }}>#</th>
                        <th style={{ width: 88 }}>Event</th>
                        <th>Detail</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredTrace.map((st, i) => (
                        <tr
                          key={st.id}
                          className={`fx-row ${i === clampedStepIdx ? 'fx-row--selected' : ''}`}
                          onClick={() => {
                            setPlaying(false);
                            setStepIdx(i);
                          }}
                        >
                          <td className="fx-dim">{i + 1}</td>
                          <td>
                            <span className={stepPillClass(st.kind)}>{st.kind}</span>
                          </td>
                          <td>
                            {st.left && st.right ? (
                              <span>
                                <RenderedType text={st.left} /> <span className="fx-trace-op">~</span>{' '}
                                <RenderedType text={st.right} />
                              </span>
                            ) : st.before && st.after ? (
                              <span>
                                <RenderedType text={st.before} />{' '}
                                <span className="fx-trace-op">⇒</span>{' '}
                                <RenderedType text={st.after} />
                              </span>
                            ) : (
                              st.note
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
