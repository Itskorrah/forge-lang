import React from 'react';
import type { InspectorProps } from '../../inspectorContract';
import { inspectorStore, useInspectorState } from '../store';
import type { FrameView, HeapObjectView, VmSnapshot } from '../types';
import { EffectStackDiagram } from './EffectStackDiagram';
import { TimelineScrubber } from './TimelineScrubber';
import { ValueChip } from './ValueChip';

interface ExecutionViewProps {
  props: InspectorProps;
  compact?: boolean;
}

export const ExecutionView: React.FC<ExecutionViewProps> = ({ props, compact = false }) => {
  const state = useInspectorState();
  const vm: VmSnapshot | null = state.vm;

  if (!vm || vm.status === 'idle') {
    const canRun = state.compile?.hasRuntime ?? false;
    return (
      <div className="fx-empty">
        <div className="fx-empty__title">Live VM &amp; Algebraic Effects Inspector</div>
        <div className="fx-empty__desc">
          {canRun
            ? 'Start a debug session to inspect the operand stack, call frames, handler stack, captured continuations, heap allocations, and time-travel through every step.'
            : 'The Execution view connects directly to @forge/core createVM(). Once the runtime compiles your program, start stepping or run to inspect live VM state.'}
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
          <button
            type="button"
            className="fx-btn fx-btn--primary"
            onClick={() => inspectorStore.startDebug(props, true)}
          >
            Start Paused (Step 0)
          </button>
          <button
            type="button"
            className="fx-btn fx-btn--effect"
            onClick={() => inspectorStore.startDebug(props, false)}
          >
            Run to Breakpoint / End
          </button>
        </div>
      </div>
    );
  }

  const activeFrameIdx =
    state.selectedFrameIndex !== null && state.selectedFrameIndex < vm.frames.length
      ? state.selectedFrameIndex
      : vm.frames.length - 1;
  const activeFrame: FrameView | undefined = vm.frames[activeFrameIdx];

  const heapPct = vm.maxHeap > 0 ? Math.min(100, Math.round((vm.heapUsed / vm.maxHeap) * 100)) : 0;
  const heapBarClass =
    heapPct >= 90 ? 'fx-meter__fill fx-meter__fill--error' : heapPct >= 70 ? 'fx-meter__fill fx-meter__fill--warn' : 'fx-meter__fill';

  return (
    <div className="fx-body">
      <TimelineScrubber
        vm={vm}
        onSeekStep={(step) => inspectorStore.seekStep(step)}
        onStepBack={(g) => inspectorStore.stepBack(g)}
        onStepForwardInstr={() => inspectorStore.stepInstr(props)}
      />

      <div className="fx-scroll">
        <div className="fx-exec-grid" style={compact ? { gridTemplateColumns: '1fr' } : undefined}>
          {/* Left column: Signature Effects & Continuations Diagram + Heap */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
            <EffectStackDiagram
              vm={vm}
              selectedFrameIndex={activeFrameIdx}
              onSelectFrame={(idx) => inspectorStore.setSelectedFrameIndex(idx)}
              onSeekStep={(step) => inspectorStore.seekStep(step)}
            />

            {/* Heap Objects Inspector */}
            <div className="fx-card">
              <div className="fx-card__head">
                <span>Heap Objects</span>
                <span className="fx-mono">
                  {vm.heapUsed} / {vm.maxHeap} units ({vm.heap.length} obj)
                </span>
              </div>
              <div style={{ padding: '6px 10px 0' }}>
                <div className="fx-meter" title={`Heap usage: ${heapPct}%`}>
                  <div className={heapBarClass} style={{ width: `${heapPct}%` }} />
                </div>
              </div>
              <div className="fx-card__body" style={{ maxHeight: 220, overflowY: 'auto' }}>
                {vm.heap.length === 0 ? (
                  <span className="fx-dim fx-mono">No heap allocations yet</span>
                ) : (
                  vm.heap.map((obj: HeapObjectView) => {
                    const isFocused = state.focusedHeapId === obj.id;
                    return (
                      <div
                        key={obj.id}
                        style={{
                          padding: '5px 8px',
                          borderRadius: 'var(--radius-sm, 4px)',
                          border: `1px solid ${isFocused ? 'var(--accent, #f0a34a)' : 'var(--border, #232a35)'}`,
                          background: isFocused ? 'var(--accent-soft, rgba(240, 163, 74, 0.12))' : 'var(--bg, #0c0e11)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <span className="fx-mono" style={{ fontWeight: 600 }}>
                            <span style={{ color: 'var(--accent, #f0a34a)' }}>#{obj.id}</span>{' '}
                            <span className="fx-muted">{obj.kind}</span>
                          </span>
                          <span className="fx-dim fx-mono" style={{ fontSize: 10 }}>
                            {obj.size}u
                          </span>
                        </div>
                        <div className="fx-mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                          {obj.preview}
                        </div>
                        {obj.fields && obj.fields.length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                            {obj.fields.map((f) => (
                              <span
                                key={f.key}
                                className="fx-mono"
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10.5 }}
                              >
                                <span className="fx-dim">{f.key}:</span>
                                <ValueChip value={f.value} />
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* Right column: Live Operand Stack + Active Frame Locals/Upvalues + Stdout */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
            {/* Operand Stack */}
            <div className="fx-card">
              <div className="fx-card__head">
                <span>Operand Stack</span>
                <span className="fx-pill">{vm.stack.length} slots</span>
              </div>
              <div className="fx-card__body" style={{ maxHeight: 210, overflowY: 'auto' }}>
                {vm.stack.length === 0 ? (
                  <span className="fx-dim fx-mono">(empty operand stack)</span>
                ) : (
                  vm.stack
                    .slice()
                    .reverse()
                    .map((val, revIdx) => {
                      const slot = vm.stack.length - 1 - revIdx;
                      const isTos = revIdx === 0;
                      const frameAtBase = vm.frames.find((f) => f.stackBase === slot);
                      return (
                        <div
                          key={slot}
                          className={`fx-stack-slot ${isTos ? 'fx-stack-slot--tos' : ''}`}
                        >
                          <span className="fx-dim" style={{ minWidth: 26 }}>
                            [{slot}]
                          </span>
                          <ValueChip value={val} />
                          <span style={{ marginLeft: 'auto', fontSize: 9.5 }} className="fx-muted">
                            {isTos ? 'TOS' : frameAtBase ? `base:${frameAtBase.fn}` : ''}
                          </span>
                        </div>
                      );
                    })
                )}
              </div>
            </div>

            {/* Selected Frame Locals & Upvalues */}
            <div className="fx-card">
              <div className="fx-card__head">
                <span>Frame Scope {activeFrame ? `· ${activeFrame.fn}` : ''}</span>
                {activeFrame?.line !== undefined && (
                  <span className="fx-mono">
                    {activeFrame.file}:{activeFrame.line}
                  </span>
                )}
              </div>
              <div className="fx-card__body">
                {!activeFrame ? (
                  <span className="fx-dim fx-mono">No active call frame</span>
                ) : (
                  <>
                    <div className="fx-muted" style={{ fontSize: 10, fontWeight: 600, textTransform: 'uppercase' }}>
                      Locals ({activeFrame.locals.length})
                    </div>
                    {activeFrame.locals.length === 0 ? (
                      <span className="fx-dim fx-mono">(none)</span>
                    ) : (
                      activeFrame.locals.map((loc, i) => (
                        <div
                          key={`${loc.name}-${i}`}
                          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                        >
                          <span className="fx-mono">
                            {loc.mutable && <span className="fx-tok--keyword">var </span>}
                            {loc.name}
                          </span>
                          <ValueChip value={loc.value} />
                        </div>
                      ))
                    )}

                    {activeFrame.upvalues.length > 0 && (
                      <>
                        <div
                          className="fx-muted"
                          style={{ fontSize: 10, fontWeight: 600, textTransform: 'uppercase', marginTop: 4 }}
                        >
                          Captured Upvalues ({activeFrame.upvalues.length})
                        </div>
                        {activeFrame.upvalues.map((up, i) => (
                          <div
                            key={`${up.name}-${i}`}
                            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                          >
                            <span className="fx-mono fx-tok--type">{up.name}</span>
                            <ValueChip value={up.value} />
                          </div>
                        ))}
                      </>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Live Stdout & Return Value */}
            <div className="fx-card">
              <div className="fx-card__head">
                <span>Console Output</span>
                {vm.value && <ValueChip value={vm.value} />}
              </div>
              <div className="fx-card__body">
                <pre className="fx-stdout">{vm.stdout || '(no stdout yet)'}</pre>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
