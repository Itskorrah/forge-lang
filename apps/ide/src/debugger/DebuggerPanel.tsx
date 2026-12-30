import React, { useEffect, useState } from 'react';
import type { InspectorProps } from '../inspectorContract';
import { ExecutionView } from './components/ExecutionView';
import { ValueChip } from './components/ValueChip';
import { inspectorStore, useInspectorState } from './store';
import type { Breakpoint, FrameView, RuntimeErrorView } from './types';
import './styles.css';

type DebuggerTab = 'execution' | 'variables' | 'breakpoints';

export const DebuggerPanel: React.FC<InspectorProps> = (props) => {
  const state = useInspectorState();
  const [tab, setTab] = useState<DebuggerTab>('execution');
  const [newBpLine, setNewBpLine] = useState('');

  // Keep compiler snapshot warm so disassembly / span info is ready for debugging
  useEffect(() => {
    inspectorStore.requestCompile(props.files, props.entry);
  }, [props.files, props.entry]);

  const vm = state.vm;
  const isIdle = !vm || vm.status === 'idle';
  const isRunning = vm?.status === 'running';
  const isPaused = vm?.status === 'paused';
  const isHalted = vm?.status === 'halted';
  const isError = vm?.status === 'error';
  const canStepForward = isPaused || isIdle;
  const canStepBack = Boolean(vm && !isIdle && !isRunning && vm.step > 0);

  const activeFrameIdx =
    vm && state.selectedFrameIndex !== null && state.selectedFrameIndex < vm.frames.length
      ? state.selectedFrameIndex
      : vm
        ? vm.frames.length - 1
        : -1;
  const activeFrame: FrameView | undefined = vm && activeFrameIdx >= 0 ? vm.frames[activeFrameIdx] : undefined;

  const handleAddBreakpoint = (e: React.FormEvent) => {
    e.preventDefault();
    const lineNum = Number.parseInt(newBpLine.trim(), 10);
    if (!Number.isFinite(lineNum) || lineNum < 1) return;
    inspectorStore.toggleBreakpoint(props.activeFile, lineNum);
    setNewBpLine('');
  };

  const renderErrorBanner = (err: RuntimeErrorView) => (
    <div className="fx-error-banner" role="alert">
      <div className="fx-error-banner__top">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="fx-pill fx-pill--error">{err.code}</span>
          <strong style={{ color: 'var(--error, #f87171)' }}>{err.kind}</strong>
          {err.unhandledEffect && (
            <span className="fx-pill fx-pill--effect">
              {err.unhandledEffect.effect}.{err.unhandledEffect.op}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {canStepBack && (
            <button
              type="button"
              className="fx-btn fx-btn--effect"
              onClick={() => inspectorStore.stepBack('instr')}
              title="Time-travel back 1 step to inspect the VM right before the error"
            >
              ↶ Step Back Before Fault
            </button>
          )}
          {err.span && (
            <button
              type="button"
              className="fx-btn"
              onClick={() =>
                inspectorStore.setPinnedHighlight({
                  file: err.file,
                  span: err.span!,
                  source: 'error',
                  label: err.code,
                })
              }
            >
              Jump to Fault ({err.file}:{err.line ?? err.span.line})
            </button>
          )}
        </div>
      </div>
      <div className="fx-error-banner__msg">{err.message}</div>
      {err.trace.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span className="fx-muted" style={{ fontSize: 10, fontWeight: 600, textTransform: 'uppercase' }}>
            FORGE Stack Trace
          </span>
          {err.trace.map((entry, idx) => (
            <button
              key={`${entry.fn}-${entry.pc}-${idx}`}
              type="button"
              className="fx-btn"
              style={{
                justifyContent: 'space-between',
                height: 22,
                fontFamily: 'var(--font-mono, monospace)',
              }}
              onClick={() => {
                const frameMatch = vm?.frames.findIndex(
                  (f) => f.fn === entry.fn && f.file === entry.file && f.pc === entry.pc,
                );
                if (frameMatch !== undefined && frameMatch >= 0) {
                  inspectorStore.setSelectedFrameIndex(frameMatch);
                } else if (entry.span) {
                  inspectorStore.setPinnedHighlight({
                    file: entry.file,
                    span: entry.span,
                    source: 'error',
                    label: entry.fn,
                  });
                }
              }}
            >
              <span>
                #{idx} {entry.fn}
              </span>
              <span className="fx-muted">
                {entry.file}:{entry.line ?? '?'} (pc {entry.pc})
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const statusPill = () => {
    if (!vm || isIdle) return <span className="fx-pill">IDLE</span>;
    if (isRunning) return <span className="fx-pill fx-pill--accent">RUNNING</span>;
    if (isError) return <span className="fx-pill fx-pill--error">ERROR · step {vm.step}</span>;
    if (isHalted) return <span className="fx-pill fx-pill--ok">HALTED · {vm.step} steps</span>;
    return (
      <span className="fx-pill fx-pill--warn">
        PAUSED · {vm.fn}
        {vm.line !== undefined ? `:${vm.line}` : ''} · step {vm.step}
      </span>
    );
  };

  return (
    <div className="fx-root" data-testid="forge-debugger-panel">
      {/* Transport Controls Bar */}
      <div className="fx-toolbar" role="toolbar" aria-label="Debugger controls">
        {isRunning ? (
          <button
            type="button"
            className="fx-btn fx-btn--primary"
            onClick={() => inspectorStore.pauseDebug()}
            title="Pause execution"
          >
            ❚❚ Pause
          </button>
        ) : (
          <button
            type="button"
            className="fx-btn fx-btn--primary"
            onClick={() => inspectorStore.continueDebug(props)}
            title={isIdle || isHalted || isError ? 'Start debugging' : 'Continue to next breakpoint'}
          >
            ▶ {isIdle || isHalted || isError ? 'Debug' : 'Continue'}
          </button>
        )}

        <button
          type="button"
          className="fx-btn"
          disabled={!canStepForward || isRunning}
          onClick={() => inspectorStore.stepOver(props)}
          title="Step Over (next line in current frame)"
        >
          ⤵ Over
        </button>
        <button
          type="button"
          className="fx-btn"
          disabled={!canStepForward || isRunning}
          onClick={() => inspectorStore.stepInto(props)}
          title="Step Into (enter function call or handler)"
        >
          ↓ Into
        </button>
        <button
          type="button"
          className="fx-btn"
          disabled={!isPaused}
          onClick={() => inspectorStore.stepOut()}
          title="Step Out (return from current frame)"
        >
          ↑ Out
        </button>
        <button
          type="button"
          className="fx-btn"
          disabled={!canStepForward || isRunning}
          onClick={() => inspectorStore.stepInstr(props)}
          title="Step 1 VM bytecode instruction"
        >
          → Instr
        </button>

        <span className="fx-toolbar__sep" />

        <button
          type="button"
          className="fx-btn fx-btn--effect"
          disabled={!canStepBack}
          onClick={() => inspectorStore.stepBack('line')}
          title="Step Back (deterministic time travel to previous line)"
        >
          ↶ Back
        </button>
        <button
          type="button"
          className="fx-btn"
          disabled={isIdle && !state.compile?.hasRuntime}
          onClick={() => inspectorStore.restartDebug(props, true)}
          title="Restart session paused at step 0"
        >
          ↺ Restart
        </button>
        <button
          type="button"
          className="fx-btn fx-btn--danger"
          disabled={isIdle}
          onClick={() => inspectorStore.stopDebug()}
          title="Stop & terminate debug worker"
        >
          ■ Stop
        </button>

        <span className="fx-toolbar__spacer" />
        {statusPill()}
      </div>

      {/* Worker error alert if any */}
      {state.workerError && (
        <div className="fx-error-banner" role="alert">
          <div className="fx-error-banner__msg">Worker error: {state.workerError}</div>
        </div>
      )}

      {/* Runtime Error Investigation */}
      {vm?.error && renderErrorBanner(vm.error)}

      {/* Sub-navigation Tabs */}
      <div className="fx-subtabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'execution'}
          className={`fx-subtab ${tab === 'execution' ? 'fx-subtab--active' : ''}`}
          onClick={() => setTab('execution')}
        >
          Execution &amp; Effects
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'variables'}
          className={`fx-subtab ${tab === 'variables' ? 'fx-subtab--active' : ''}`}
          onClick={() => setTab('variables')}
        >
          Variables &amp; Call Stack
          {vm && vm.frames.length > 0 ? ` (${vm.frames.length})` : ''}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'breakpoints'}
          className={`fx-subtab ${tab === 'breakpoints' ? 'fx-subtab--active' : ''}`}
          onClick={() => setTab('breakpoints')}
        >
          Breakpoints ({state.breakpoints.length})
        </button>
      </div>

      {/* Tab Body */}
      {tab === 'execution' && <ExecutionView props={props} />}

      {tab === 'variables' && (
        <div className="fx-scroll" style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {!vm || isIdle ? (
            <div className="fx-empty">
              <div className="fx-empty__title">No active debug session</div>
              <div className="fx-empty__desc">
                Click Debug or Step Into to inspect call frames, locals, and captured upvalues.
              </div>
            </div>
          ) : (
            <>
              {/* Call Stack Pane */}
              <div className="fx-card">
                <div className="fx-card__head">
                  <span>Call Stack</span>
                  <span className="fx-pill">{vm.frames.length} frames</span>
                </div>
                <table className="fx-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Function</th>
                      <th>Location</th>
                      <th>PC</th>
                      <th>Locals</th>
                    </tr>
                  </thead>
                  <tbody>
                    {vm.frames
                      .slice()
                      .reverse()
                      .map((frame, revIdx) => {
                        const realIdx = vm.frames.length - 1 - revIdx;
                        const isSelected = realIdx === activeFrameIdx;
                        return (
                          <tr
                            key={`${frame.index}-${realIdx}`}
                            className={`fx-row ${isSelected ? 'fx-row--selected' : ''} ${frame.isFaulting ? 'fx-diff-removed' : ''}`}
                            onClick={() => inspectorStore.setSelectedFrameIndex(realIdx)}
                          >
                            <td className="fx-dim">{realIdx}</td>
                            <td>
                              {frame.fn}
                              {frame.isFaulting && (
                                <span className="fx-pill fx-pill--error" style={{ marginLeft: 6 }}>
                                  FAULT
                                </span>
                              )}
                            </td>
                            <td className="fx-muted">
                              {frame.file}
                              {frame.line !== undefined ? `:${frame.line}` : ''}
                            </td>
                            <td className="fx-dim">{frame.pc}</td>
                            <td className="fx-dim">{frame.locals.length}</td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>

              {/* Variables Pane for Selected Frame */}
              <div className="fx-card">
                <div className="fx-card__head">
                  <span>Variables {activeFrame ? `· ${activeFrame.fn}` : ''}</span>
                  <span className="fx-dim">
                    {activeFrame
                      ? `${activeFrame.locals.length} locals · ${activeFrame.upvalues.length} upvalues`
                      : ''}
                  </span>
                </div>
                {!activeFrame || (activeFrame.locals.length === 0 && activeFrame.upvalues.length === 0) ? (
                  <div className="fx-card__body">
                    <span className="fx-dim fx-mono">No bindings in selected frame</span>
                  </div>
                ) : (
                  <table className="fx-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Scope</th>
                        <th>Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeFrame.locals.map((loc, i) => (
                        <tr key={`loc-${loc.name}-${i}`}>
                          <td>{loc.name}</td>
                          <td className="fx-muted">{loc.mutable ? 'var (local)' : 'let (local)'}</td>
                          <td>
                            <ValueChip
                              value={loc.value}
                              onSelectRef={() => setTab('execution')}
                            />
                          </td>
                        </tr>
                      ))}
                      {activeFrame.upvalues.map((up, i) => (
                        <tr key={`up-${up.name}-${i}`}>
                          <td className="fx-tok--type">{up.name}</td>
                          <td className="fx-muted">upvalue</td>
                          <td>
                            <ValueChip
                              value={up.value}
                              onSelectRef={() => setTab('execution')}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'breakpoints' && (
        <div className="fx-body">
          <form className="fx-toolbar" onSubmit={handleAddBreakpoint}>
            <span className="fx-muted">Add in {props.activeFile}:</span>
            <input
              type="number"
              min={1}
              className="fx-input fx-mono"
              style={{ width: 84 }}
              placeholder="Line #"
              value={newBpLine}
              onChange={(e) => setNewBpLine(e.target.value)}
              aria-label="Breakpoint line number"
            />
            <button type="submit" className="fx-btn">
              + Add
            </button>
            <span className="fx-toolbar__spacer" />
            <button
              type="button"
              className="fx-btn"
              disabled={state.breakpoints.length === 0}
              onClick={() => inspectorStore.clearBreakpoints()}
            >
              Clear All
            </button>
          </form>

          <div className="fx-scroll" style={{ padding: 8 }}>
            {state.breakpoints.length === 0 ? (
              <div className="fx-empty">
                <div className="fx-empty__title">No breakpoints set</div>
                <div className="fx-empty__desc">
                  Click the left gutter margin next to any line in the editor (or enter a line
                  number above) to toggle a breakpoint.
                </div>
              </div>
            ) : (
              <table className="fx-table">
                <thead>
                  <tr>
                    <th>On</th>
                    <th>Location</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {state.breakpoints.map((bp: Breakpoint) => (
                    <tr key={`${bp.file}:${bp.line}`} className="fx-row">
                      <td style={{ width: 32 }}>
                        <input
                          type="checkbox"
                          checked={bp.enabled}
                          onChange={() => inspectorStore.toggleBreakpointEnabled(bp.file, bp.line)}
                          aria-label={`Toggle breakpoint at ${bp.file}:${bp.line}`}
                        />
                      </td>
                      <td
                        onClick={() =>
                          inspectorStore.revealSpan(bp.file, {
                            start: 0,
                            end: 0,
                            line: bp.line,
                            col: 1,
                            endLine: bp.line,
                            endCol: 1,
                          })
                        }
                      >
                        <span style={{ color: 'var(--bp-color, #ef4444)', marginRight: 6 }}>●</span>
                        {bp.file}:{bp.line}
                      </td>
                      <td style={{ width: 44, textAlign: 'right' }}>
                        <button
                          type="button"
                          className="fx-btn fx-btn--icon"
                          onClick={() => inspectorStore.removeBreakpoint(bp.file, bp.line)}
                          title="Remove breakpoint"
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
