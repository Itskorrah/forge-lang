import React from 'react';
import type { TimelineMarker, VmSnapshot } from '../types';

interface TimelineScrubberProps {
  vm: VmSnapshot;
  onSeekStep: (step: number) => void;
  onStepBack: (granularity: 'line' | 'instr') => void;
  onStepForwardInstr: () => void;
}

export const TimelineScrubber: React.FC<TimelineScrubberProps> = ({
  vm,
  onSeekStep,
  onStepBack,
  onStepForwardInstr,
}) => {
  const maxStep = Math.max(vm.maxReachedStep, vm.step, 1);
  const canScrub = vm.vmAvailable && vm.status !== 'idle' && vm.status !== 'running';

  // Deduplicate markers visually when dense so timeline pins stay crisp
  const markers: TimelineMarker[] = vm.timeline.filter(
    (m) => m.kind === 'perform' || m.kind === 'resume' || m.kind === 'handler' || m.kind === 'breakpoint' || m.kind === 'error',
  );

  return (
    <div className="fx-timeline">
      <div className="fx-timeline__header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontWeight: 600, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Time Travel
          </span>
          <span className="fx-pill fx-pill--accent">
            step {vm.step} / {vm.maxReachedStep}
          </span>
          {vm.currentInstruction && (
            <span className="fx-mono fx-muted" style={{ fontSize: 10.5 }}>
              pc:{vm.pc} {vm.currentInstruction.text}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="fx-btn fx-btn--icon"
            disabled={!canScrub || vm.step <= 0}
            onClick={() => onSeekStep(0)}
            title="Rewind to step 0"
          >
            |&lt;
          </button>
          <button
            type="button"
            className="fx-btn fx-btn--icon"
            disabled={!canScrub || vm.step <= 0}
            onClick={() => onStepBack('instr')}
            title="Step back 1 VM instruction"
          >
            -1
          </button>
          <button
            type="button"
            className="fx-btn fx-btn--icon"
            disabled={!canScrub || (vm.status === 'halted' || vm.status === 'error') && vm.step >= vm.maxReachedStep}
            onClick={() => {
              if (vm.step < vm.maxReachedStep) onSeekStep(vm.step + 1);
              else onStepForwardInstr();
            }}
            title="Step forward 1 VM instruction"
          >
            +1
          </button>
          <button
            type="button"
            className="fx-btn fx-btn--icon"
            disabled={!canScrub || vm.step >= vm.maxReachedStep}
            onClick={() => onSeekStep(vm.maxReachedStep)}
            title="Jump to latest reached step"
          >
            &gt;|
          </button>
        </div>
      </div>

      <div className="fx-timeline__track-wrap">
        <div className="fx-timeline__markers" aria-hidden="true">
          {markers.map((m, idx) => {
            const pct = Math.max(0, Math.min(100, (m.step / maxStep) * 100));
            return (
              <span
                key={`${m.step}-${m.kind}-${idx}`}
                className={`fx-timeline__pin fx-timeline__pin--${m.kind}`}
                style={{ left: `${pct}%` }}
                title={`Step ${m.step}: ${m.label}`}
                onClick={() => canScrub && onSeekStep(m.step)}
              />
            );
          })}
        </div>
        <input
          type="range"
          className="fx-timeline__range"
          aria-label="Execution step timeline"
          min={0}
          max={Math.max(vm.maxReachedStep, vm.step)}
          value={vm.step}
          disabled={!canScrub || vm.maxReachedStep === 0}
          onChange={(e) => onSeekStep(Number(e.target.value))}
        />
      </div>

      {markers.length > 0 && (
        <div style={{ display: 'flex', gap: 10, fontSize: 10, color: 'var(--fg-dim, #5d677a)' }}>
          <span>◆ cyan: perform</span>
          <span>◆ green: resume</span>
          <span>● red: breakpoint/error</span>
        </div>
      )}
    </div>
  );
};
