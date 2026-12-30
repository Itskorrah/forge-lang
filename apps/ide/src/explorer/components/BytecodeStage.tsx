import React, { useMemo, useState } from 'react';
import { inspectorStore } from '../../debugger/store';
import type {
  ChunkDisasmView,
  DisasmRowView,
  EditorCursor,
  OptimizerPassView,
} from '../../debugger/types';
import { diffDisasmRows } from '../diff';

interface BytecodeStageProps {
  activeFile: string;
  chunks: ChunkDisasmView[];
  passes: OptimizerPassView[];
  cursor: EditorCursor | null;
  followCursor: boolean;
  activeVmFn?: string;
  activeVmPc?: number;
}

type BytecodeMode = 'disasm' | 'passes';

export const BytecodeStage: React.FC<BytecodeStageProps> = ({
  activeFile,
  chunks,
  passes,
  cursor,
  followCursor,
  activeVmFn,
  activeVmPc,
}) => {
  const [mode, setMode] = useState<BytecodeMode>('disasm');
  const [selectedChunkIdx, setSelectedChunkIdx] = useState(0);
  const [selectedPassIdx, setSelectedPassIdx] = useState(0);
  const [selectedPc, setSelectedPc] = useState<number | null>(null);
  const [showConstants, setShowConstants] = useState(false);

  const clampedChunkIdx =
    chunks.length === 0 ? 0 : Math.max(0, Math.min(selectedChunkIdx, chunks.length - 1));
  const activeChunk = chunks[clampedChunkIdx] ?? null;

  const clampedPassIdx =
    passes.length === 0 ? 0 : Math.max(0, Math.min(selectedPassIdx, passes.length - 1));
  const activePass = passes[clampedPassIdx] ?? null;

  const passChunkDiff = useMemo(() => {
    if (!activePass) return null;
    const target =
      (activeChunk ? activePass.chunks.find((c) => c.name === activeChunk.name) : undefined) ??
      activePass.chunks.find((c) => c.changed) ??
      activePass.chunks[0];
    if (!target) return null;
    return {
      chunkName: target.name,
      diff: diffDisasmRows(target.before, target.after),
    };
  }, [activePass, activeChunk]);

  const highlightRowSource = (row: DisasmRowView, pin: boolean) => {
    const file = row.file ?? activeChunk?.file ?? activeFile;
    const span =
      row.span ??
      (row.line !== undefined
        ? { start: 0, end: 0, line: row.line, col: 1, endLine: row.line, endCol: 1 }
        : undefined);
    if (!span) return;
    const hl = { file, span, source: 'bytecode' as const, label: `${row.pc}: ${row.text}` };
    if (pin) inspectorStore.setPinnedHighlight(hl);
    else inspectorStore.setHoverHighlight(hl);
  };

  if (chunks.length === 0 && passes.length === 0) {
    return (
      <div className="fx-empty">
        <div className="fx-empty__title">No bytecode generated</div>
        <div className="fx-empty__desc">
          Fix any compile errors (or wait for the compiler backend) to inspect per-function bytecode
          disassembly, source-line mappings, and optimizer pass before/after diffs.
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
            className={`fx-seg__item ${mode === 'disasm' ? 'fx-seg__item--active' : ''}`}
            onClick={() => setMode('disasm')}
          >
            Disassembly ({chunks.length})
          </button>
          <button
            type="button"
            className={`fx-seg__item ${mode === 'passes' ? 'fx-seg__item--active' : ''}`}
            onClick={() => setMode('passes')}
          >
            Optimizer Passes ({passes.length})
          </button>
        </div>

        {mode === 'disasm' && activeChunk && (
          <>
            <span className="fx-pill">{activeChunk.rows.length} instr</span>
            <span className="fx-pill">
              arity {activeChunk.arity} · {activeChunk.localsCount} loc · {activeChunk.upvaluesCount} up
            </span>
            <button
              type="button"
              className={`fx-btn ${showConstants ? 'fx-btn--active' : ''}`}
              onClick={() => setShowConstants((v) => !v)}
            >
              Constants ({activeChunk.constants.length})
            </button>
          </>
        )}

        {mode === 'passes' && activePass && (
          <>
            <span className={`fx-pill ${activePass.changed ? 'fx-pill--ok' : ''}`}>
              {activePass.beforeCount} → {activePass.afterCount} instr (
              {activePass.afterCount - activePass.beforeCount >= 0
                ? `+${activePass.afterCount - activePass.beforeCount}`
                : activePass.afterCount - activePass.beforeCount}
              )
            </span>
          </>
        )}
      </div>

      {mode === 'disasm' ? (
        <div className="fx-split">
          {/* Function Chunk Sidebar */}
          <div className="fx-sidebar">
            <div className="fx-sidebar__header">Functions ({chunks.length})</div>
            {chunks.map((ch, idx) => (
              <button
                key={`${ch.id}-${ch.name}-${idx}`}
                type="button"
                className={`fx-chunk-btn ${idx === clampedChunkIdx ? 'fx-chunk-btn--active' : ''}`}
                onClick={() => {
                  setSelectedChunkIdx(idx);
                  setSelectedPc(null);
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{ch.name}</span>
                <span className="fx-dim">{ch.rows.length}</span>
              </button>
            ))}
          </div>

          {/* Disassembly Table + Optional Constants Drawer */}
          <div className="fx-body">
            {showConstants && activeChunk && (
              <div
                style={{
                  padding: '6px 10px',
                  background: 'var(--bg, #0c0e11)',
                  borderBottom: '1px solid var(--border, #232a35)',
                  maxHeight: 110,
                  overflowY: 'auto',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 6,
                }}
              >
                {activeChunk.constants.length === 0 ? (
                  <span className="fx-dim fx-mono">No constants in {activeChunk.name}</span>
                ) : (
                  activeChunk.constants.map((c, idx) => (
                    <span key={idx} className="fx-val">
                      <span className="fx-dim">K[{idx}]</span> {c}
                    </span>
                  ))
                )}
              </div>
            )}

            <div className="fx-scroll">
              {activeChunk && activeChunk.rows.length > 0 ? (
                <table className="fx-table">
                  <thead>
                    <tr>
                      <th style={{ width: 52 }}>PC</th>
                      <th style={{ width: 130 }}>Opcode</th>
                      <th>Operands</th>
                      <th style={{ width: 56 }}>Line</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeChunk.rows.map((row) => {
                      const isVmExec = activeVmFn === activeChunk.name && activeVmPc === row.pc;
                      const isCursorLine =
                        followCursor &&
                        cursor !== null &&
                        (row.file ?? activeChunk.file) === cursor.file &&
                        row.line === cursor.line;
                      const isSelected = selectedPc === row.pc;

                      return (
                        <tr
                          key={row.pc}
                          className={`fx-row ${isVmExec ? 'fx-row--exec' : isSelected ? 'fx-row--selected' : ''} ${isCursorLine && !isVmExec ? 'fx-row--cursor' : ''}`}
                          onMouseEnter={() => highlightRowSource(row, false)}
                          onMouseLeave={() => inspectorStore.setHoverHighlight(null)}
                          onClick={() => {
                            setSelectedPc(row.pc);
                            highlightRowSource(row, true);
                          }}
                        >
                          <td className="fx-dim">{String(row.pc).padStart(4, '0')}</td>
                          <td className={`fx-op--${row.category}`}>{row.op}</td>
                          <td>
                            <span>{row.operands}</span>
                            {row.comment && (
                              <span className="fx-dim" style={{ marginLeft: 8 }}>
                                ; {row.comment}
                              </span>
                            )}
                          </td>
                          <td className="fx-dim">{row.line !== undefined ? `L${row.line}` : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <div className="fx-empty">
                  <div className="fx-empty__title">No instructions in {activeChunk?.name ?? 'chunk'}</div>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : passes.length === 0 ? (
        <div className="fx-empty">
          <div className="fx-empty__title">No optimizer passes recorded</div>
          <div className="fx-empty__desc">
            When the compiler runs optimization passes (constant folding, dead-code elimination,
            peephole), their before/after diffs appear here.
          </div>
        </div>
      ) : (
        <div className="fx-split">
          {/* Pass selector sidebar */}
          <div className="fx-sidebar">
            <div className="fx-sidebar__header">Passes ({passes.length})</div>
            {passes.map((p, idx) => {
              const delta = p.afterCount - p.beforeCount;
              return (
                <button
                  key={`${p.name}-${idx}`}
                  type="button"
                  className={`fx-chunk-btn ${idx === clampedPassIdx ? 'fx-chunk-btn--active' : ''}`}
                  onClick={() => setSelectedPassIdx(idx)}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</span>
                  <span
                    className={`fx-pill ${p.changed ? 'fx-pill--ok' : ''}`}
                    style={{ fontSize: 9.5 }}
                  >
                    {p.changed ? (delta === 0 ? 'mod' : `${delta > 0 ? '+' : ''}${delta}`) : '0'}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Before / After Diff View */}
          <div className="fx-body">
            {activePass && activePass.chunks.length > 1 && (
              <div className="fx-toolbar" style={{ background: 'var(--bg, #0c0e11)' }}>
                <span className="fx-muted">Chunk:</span>
                {activePass.chunks.map((c) => {
                  const matchIdx = chunks.findIndex((ch) => ch.name === c.name);
                  const isCur = passChunkDiff?.chunkName === c.name;
                  return (
                    <button
                      key={c.name}
                      type="button"
                      className={`fx-btn ${isCur ? 'fx-btn--active' : ''}`}
                      onClick={() => {
                        if (matchIdx >= 0) setSelectedChunkIdx(matchIdx);
                      }}
                    >
                      {c.name}
                      {c.changed ? ' •' : ''}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="fx-scroll">
              {passChunkDiff ? (
                <table className="fx-table">
                  <thead>
                    <tr>
                      <th style={{ width: 28 }}>±</th>
                      <th style={{ width: 46 }}>Old</th>
                      <th style={{ width: 46 }}>New</th>
                      <th>Instruction</th>
                      <th style={{ width: 52 }}>Line</th>
                    </tr>
                  </thead>
                  <tbody>
                    {passChunkDiff.diff.rows.map((d, idx) => {
                      const row = d.after ?? d.before!;
                      const cls =
                        d.kind === 'removed'
                          ? 'fx-diff-removed'
                          : d.kind === 'added'
                            ? 'fx-diff-added'
                            : '';
                      return (
                        <tr
                          key={idx}
                          className={`fx-row ${cls}`}
                          onMouseEnter={() => highlightRowSource(row, false)}
                          onMouseLeave={() => inspectorStore.setHoverHighlight(null)}
                          onClick={() => highlightRowSource(row, true)}
                        >
                          <td style={{ fontWeight: 700 }}>
                            {d.kind === 'removed' ? '−' : d.kind === 'added' ? '+' : ' '}
                          </td>
                          <td className="fx-dim">{d.before ? d.before.pc : ''}</td>
                          <td className="fx-dim">{d.after ? d.after.pc : ''}</td>
                          <td>
                            <span className={d.kind === 'equal' ? `fx-op--${row.category}` : undefined}>
                              {row.op}
                            </span>{' '}
                            <span>{row.operands}</span>
                          </td>
                          <td className="fx-dim">{row.line !== undefined ? `L${row.line}` : ''}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <div className="fx-empty">
                  <div className="fx-empty__title">No diff data for this pass</div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
