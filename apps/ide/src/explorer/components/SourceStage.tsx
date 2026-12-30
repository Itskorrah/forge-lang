import React from 'react';
import { inspectorStore } from '../../debugger/store';
import type { CompileSnapshot, ExplorerStage } from '../../debugger/types';

interface SourceStageProps {
  activeFile: string;
  source: string;
  compile: CompileSnapshot | null;
  onJumpStage: (stage: ExplorerStage) => void;
}

export const SourceStage: React.FC<SourceStageProps> = ({
  activeFile,
  source,
  compile,
  onJumpStage,
}) => {
  const lines = source.split(/\r?\n/);
  const fileBindings = (compile?.bindings ?? []).filter((b) => b.file === activeFile);
  const fileDiagnostics = (compile?.diagnostics ?? []).filter((d) => d.file === activeFile);
  const fileTokens = compile?.tokensByFile[activeFile] ?? [];
  const fileChunks = (compile?.chunks ?? []).filter((c) => c.file === activeFile);

  const bindingsByLine = new Map<number, typeof fileBindings>();
  for (const b of fileBindings) {
    const list = bindingsByLine.get(b.span.line) ?? [];
    list.push(b);
    bindingsByLine.set(b.span.line, list);
  }

  const diagsByLine = new Map<number, typeof fileDiagnostics>();
  for (const d of fileDiagnostics) {
    const list = diagsByLine.get(d.span.line) ?? [];
    list.push(d);
    diagsByLine.set(d.span.line, list);
  }

  // Compute line start offsets for cross-highlighting
  const lineOffsets: number[] = [];
  let off = 0;
  for (const l of lines) {
    lineOffsets.push(off);
    off += l.length + 1;
  }

  return (
    <div className="fx-body">
      {/* Pipeline Telemetry Summary */}
      <div className="fx-toolbar">
        <span className="fx-mono" style={{ fontWeight: 600 }}>
          {activeFile}
        </span>
        <span className="fx-pill">{lines.length} lines</span>
        <span className="fx-pill">{fileTokens.filter((t) => !t.isTrivia).length} tokens</span>
        <span className="fx-pill">{fileBindings.length} typed bindings</span>
        <span className="fx-pill">{fileChunks.length} chunks</span>
        {compile?.stages.source.ms !== undefined && (
          <span className="fx-pill fx-pill--ok">{compile.stages.source.ms} ms</span>
        )}
        <span className="fx-toolbar__spacer" />
        <button type="button" className="fx-btn" onClick={() => onJumpStage('tokens')}>
          Tokens →
        </button>
        <button type="button" className="fx-btn" onClick={() => onJumpStage('ast')}>
          AST →
        </button>
        <button type="button" className="fx-btn" onClick={() => onJumpStage('types')}>
          Types →
        </button>
        <button type="button" className="fx-btn" onClick={() => onJumpStage('bytecode')}>
          Bytecode →
        </button>
      </div>

      {/* Annotated Source Lines Table */}
      <div className="fx-scroll">
        <table className="fx-table">
          <thead>
            <tr>
              <th style={{ width: 42 }}>Line</th>
              <th>Source</th>
              <th>Inferred Types / Diagnostics</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((lineText, idx) => {
              const lineNum = idx + 1;
              const start = lineOffsets[idx] ?? 0;
              const end = start + lineText.length;
              const span = {
                start,
                end,
                line: lineNum,
                col: 1,
                endLine: lineNum,
                endCol: lineText.length + 1,
              };
              const lineBinds = bindingsByLine.get(lineNum) ?? [];
              const lineDiags = diagsByLine.get(lineNum) ?? [];
              const hasErr = lineDiags.some((d) => d.severity === 'error');

              return (
                <tr
                  key={lineNum}
                  className={`fx-row ${hasErr ? 'fx-diff-removed' : ''}`}
                  onMouseEnter={() =>
                    inspectorStore.setHoverHighlight({
                      file: activeFile,
                      span,
                      source: 'token',
                      label: `Line ${lineNum}`,
                    })
                  }
                  onMouseLeave={() => inspectorStore.setHoverHighlight(null)}
                  onClick={() =>
                    inspectorStore.setPinnedHighlight({
                      file: activeFile,
                      span,
                      source: 'token',
                      label: `Line ${lineNum}`,
                    })
                  }
                >
                  <td className="fx-dim">{lineNum}</td>
                  <td style={{ whiteSpace: 'pre' }}>{lineText || ' '}</td>
                  <td>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {lineBinds.map((b, bi) => (
                        <span
                          key={`${b.name}-${bi}`}
                          className="fx-pill fx-pill--accent"
                          title={`${b.name}: ${b.type}`}
                        >
                          {b.name}: {b.type}
                        </span>
                      ))}
                      {lineDiags.map((d, di) => (
                        <span
                          key={`${d.code}-${di}`}
                          className={`fx-pill ${d.severity === 'error' ? 'fx-pill--error' : 'fx-pill--warn'}`}
                          title={d.message}
                        >
                          {d.code}: {d.message.length > 44 ? `${d.message.slice(0, 41)}…` : d.message}
                        </span>
                      ))}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
