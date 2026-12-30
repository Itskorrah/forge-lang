import React from 'react';
import { inspectorStore } from '../store';
import type {
  ContinuationView,
  EffectEventView,
  FrameView,
  HandlerFrameView,
  VmSnapshot,
} from '../types';
import { ValueChip } from './ValueChip';

interface EffectStackDiagramProps {
  vm: VmSnapshot;
  selectedFrameIndex: number | null;
  onSelectFrame: (idx: number) => void;
  onSeekStep: (step: number) => void;
}

const FRAME_H = 44;
const FRAME_GAP = 10;
const HOST_H = 38;
const TOP_PAD = 18;
const BOT_PAD = 14;
const FRAME_X = 24;
const FRAME_W = 198;
const HANDLER_X = 248;
const HANDLER_W = 166;
const CONT_X = 434;
const SVG_W = 590;

/**
 * FORGE's signature visualization: live Call Stack + Handler Stack + Captured
 * Continuations diagram showing `perform` searching down the handler stack,
 * the captured continuation segment, and `resume` re-installing it.
 */
export const EffectStackDiagram: React.FC<EffectStackDiagramProps> = ({
  vm,
  selectedFrameIndex,
  onSelectFrame,
  onSeekStep,
}) => {
  const frames: FrameView[] = vm.frames;
  const handlers: HandlerFrameView[] = vm.handlers;
  const continuations: ContinuationView[] = vm.continuations;
  const activeEvent: EffectEventView | undefined = vm.activeEffectEvent;

  const isRecentEvent =
    activeEvent !== undefined && Math.abs(vm.step - activeEvent.step) <= 6;

  // Layout frames bottom-to-top (index 0 at bottom above Host Sandbox, top frame at top)
  const frameCount = Math.max(frames.length, 1);
  const stackHeight = frameCount * FRAME_H + Math.max(0, frameCount - 1) * FRAME_GAP;
  const hostY = TOP_PAD + stackHeight + 18;
  const svgHeight = hostY + HOST_H + BOT_PAD;

  const frameY = (index: number): number => {
    const rev = Math.max(0, frames.length - 1 - index);
    return TOP_PAD + rev * (FRAME_H + FRAME_GAP);
  };

  // Map each handler to the y-position of the frame where it was installed
  const handlerY = (h: HandlerFrameView): number => {
    if (frames.length === 0) return TOP_PAD;
    const clampedIdx = Math.max(0, Math.min(frames.length - 1, h.frameIndex));
    return frameY(clampedIdx);
  };

  // Compute SVG search path for perform/unhandled events
  const renderEffectSearchOverlay = () => {
    if (!isRecentEvent || !activeEvent || frames.length === 0) return null;

    if (activeEvent.kind === 'perform' || activeEvent.kind === 'unhandled') {
      const topY = frameY(frames.length - 1) + FRAME_H / 2;
      const startX = FRAME_X + FRAME_W;
      let targetY = hostY + HOST_H / 2;
      let targetX = HANDLER_X;
      let targetLabel = activeEvent.kind === 'unhandled' ? 'UNHANDLED' : 'HOST';
      const isUnhandled = activeEvent.kind === 'unhandled' || activeEvent.matchedHandler === null;

      if (typeof activeEvent.matchedHandler === 'number') {
        const matched = handlers.find((h) => h.id === activeEvent.matchedHandler);
        if (matched) {
          targetY = handlerY(matched) + FRAME_H / 2;
          targetX = HANDLER_X;
          targetLabel = `MATCH ${matched.effect}`;
        }
      } else if (activeEvent.matchedHandler === 'host') {
        targetY = hostY + HOST_H / 2;
        targetX = FRAME_X + FRAME_W;
        targetLabel = 'HOST HANDLER';
      }

      const laneX = FRAME_X + FRAME_W + 14;
      const stroke = isUnhandled ? 'var(--error, #f87171)' : 'var(--effect, #38bdf8)';
      const markerId = isUnhandled ? 'fx-arrow-error' : 'fx-arrow-effect';
      const path = `M ${startX} ${topY} L ${laneX} ${topY} L ${laneX} ${targetY} L ${targetX} ${targetY}`;

      // Captured continuation bracket spans from top frame down to above matched handler
      const showBracket =
        !isUnhandled &&
        activeEvent.matchedHandler !== 'host' &&
        (activeEvent.capturedFrames?.length ?? 0) > 0;
      const bracketTop = TOP_PAD;
      const bracketBot = Math.max(bracketTop + FRAME_H, targetY - 6);

      return (
        <g className="fx-effect-overlay">
          <path
            d={path}
            fill="none"
            stroke={stroke}
            strokeWidth={2}
            strokeDasharray={isUnhandled ? '4 3' : undefined}
            markerEnd={`url(#${markerId})`}
          />
          <rect
            x={laneX - 4}
            y={(topY + targetY) / 2 - 10}
            width={Math.max(82, targetLabel.length * 6.5 + 14)}
            height={18}
            rx={3}
            fill="var(--bg, #0c0e11)"
            stroke={stroke}
            strokeWidth={1}
          />
          <text
            x={laneX + 3}
            y={(topY + targetY) / 2 + 2}
            fill={stroke}
            fontSize={9.5}
            fontFamily="var(--font-mono, monospace)"
            fontWeight={700}
          >
            {targetLabel}
          </text>

          {showBracket && (
            <g>
              <path
                d={`M ${CONT_X - 8} ${bracketTop} L ${CONT_X} ${bracketTop} L ${CONT_X} ${bracketBot} L ${CONT_X - 8} ${bracketBot}`}
                fill="none"
                stroke="var(--effect, #38bdf8)"
                strokeWidth={1.75}
                strokeDasharray="4 2"
              />
              <rect
                x={CONT_X + 6}
                y={(bracketTop + bracketBot) / 2 - 22}
                width={136}
                height={44}
                rx={4}
                fill="var(--effect-soft, rgba(56, 189, 248, 0.14))"
                stroke="var(--effect, #38bdf8)"
                strokeWidth={1.25}
              />
              <text
                x={CONT_X + 14}
                y={(bracketTop + bracketBot) / 2 - 6}
                fill="var(--effect, #38bdf8)"
                fontSize={10}
                fontFamily="var(--font-mono, monospace)"
                fontWeight={700}
              >
                captured k#{activeEvent.continuationId ?? 1}
              </text>
              <text
                x={CONT_X + 14}
                y={(bracketTop + bracketBot) / 2 + 10}
                fill="var(--fg-muted, #939eae)"
                fontSize={9.5}
                fontFamily="var(--font-mono, monospace)"
              >
                {activeEvent.capturedFrames?.length ?? 0} frame(s),{' '}
                {activeEvent.capturedStackCount ?? 0} slot(s)
              </text>
            </g>
          )}
        </g>
      );
    }

    if (activeEvent.kind === 'resume') {
      const topY = frameY(frames.length - 1) + FRAME_H / 2;
      const startX = CONT_X + 8;
      const endX = FRAME_X + FRAME_W + 2;
      const midX = (startX + endX) / 2;
      const path = `M ${startX} ${topY + 26} C ${midX} ${topY + 26}, ${midX} ${topY}, ${endX} ${topY}`;
      return (
        <g className="fx-effect-overlay">
          <path
            d={path}
            fill="none"
            stroke="var(--ok, #4ade80)"
            strokeWidth={2}
            markerEnd="url(#fx-arrow-ok)"
          />
          <rect
            x={CONT_X + 6}
            y={topY + 6}
            width={136}
            height={38}
            rx={4}
            fill="var(--ok-soft, rgba(74, 222, 128, 0.13))"
            stroke="var(--ok, #4ade80)"
            strokeWidth={1.25}
          />
          <text
            x={CONT_X + 14}
            y={topY + 21}
            fill="var(--ok, #4ade80)"
            fontSize={10}
            fontFamily="var(--font-mono, monospace)"
            fontWeight={700}
          >
            resume k#{activeEvent.continuationId ?? 1}
          </text>
          <text
            x={CONT_X + 14}
            y={topY + 35}
            fill="var(--fg, #e7ebf1)"
            fontSize={9.5}
            fontFamily="var(--font-mono, monospace)"
          >
            val={activeEvent.resumeValue?.text ?? '()'}{' '}
            {activeEvent.resumeCount ? `(×${activeEvent.resumeCount})` : ''}
          </text>
        </g>
      );
    }

    return null;
  };

  return (
    <div className="fx-card fx-card--effect">
      <div className="fx-card__head">
        <span>Call Stack · Handler Stack · Continuations</span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <span className="fx-pill">{frames.length} frames</span>
          <span className="fx-pill fx-pill--effect">{handlers.length} handlers</span>
          {continuations.length > 0 && (
            <span className="fx-pill fx-pill--effect">{continuations.length} cont</span>
          )}
        </div>
      </div>

      {/* Live algebraic-effect event banner */}
      {activeEvent && (
        <div
          style={{
            padding: '6px 10px',
            background:
              activeEvent.kind === 'unhandled'
                ? 'var(--error-soft, rgba(248, 113, 113, 0.14))'
                : activeEvent.kind === 'resume'
                  ? 'var(--ok-soft, rgba(74, 222, 128, 0.12))'
                  : 'var(--effect-soft, rgba(56, 189, 248, 0.12))',
            borderBottom: '1px solid var(--border, #232a35)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            fontSize: 11,
          }}
        >
          <span
            className={`fx-pill ${
              activeEvent.kind === 'unhandled'
                ? 'fx-pill--error'
                : activeEvent.kind === 'resume'
                  ? 'fx-pill--ok'
                  : 'fx-pill--effect'
            }`}
          >
            {activeEvent.kind.toUpperCase()}
          </span>
          <span className="fx-mono">
            {activeEvent.effect}
            {activeEvent.op ? `.${activeEvent.op}` : ''}
          </span>
          {activeEvent.args && activeEvent.args.length > 0 && (
            <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
              <span className="fx-dim">(</span>
              {activeEvent.args.map((a, i) => (
                <ValueChip key={i} value={a} />
              ))}
              <span className="fx-dim">)</span>
            </span>
          )}
          {activeEvent.resumeValue && (
            <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
              <span className="fx-muted">with</span>
              <ValueChip value={activeEvent.resumeValue} />
            </span>
          )}
          <span className="fx-muted fx-mono" style={{ marginLeft: 'auto', fontSize: 10 }}>
            step #{activeEvent.step}
            {activeEvent.matchedHandler === 'host'
              ? ' → Host Sandbox'
              : typeof activeEvent.matchedHandler === 'number'
                ? ` → Handler #${activeEvent.matchedHandler}`
                : activeEvent.kind === 'unhandled'
                  ? ' → Unhandled!'
                  : ''}
          </span>
        </div>
      )}

      {/* Technical SVG Stack + Handler + Continuation Diagram */}
      <div style={{ overflowX: 'auto', padding: '6px 4px', background: 'var(--bg, #0c0e11)' }}>
        <svg
          width="100%"
          viewBox={`0 0 ${SVG_W} ${svgHeight}`}
          style={{ minWidth: 460, maxHeight: 360, display: 'block' }}
          role="img"
          aria-label="FORGE VM call frames, algebraic effect handler stack, and captured continuations"
        >
          <defs>
            <marker
              id="fx-arrow-effect"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--effect, #38bdf8)" />
            </marker>
            <marker
              id="fx-arrow-ok"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--ok, #4ade80)" />
            </marker>
            <marker
              id="fx-arrow-error"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--error, #f87171)" />
            </marker>
          </defs>

          {/* Column headers */}
          <text
            x={FRAME_X}
            y={12}
            fill="var(--fg-dim, #5d677a)"
            fontSize={9}
            fontWeight={600}
            letterSpacing="0.06em"
          >
            CALL FRAMES (TOP → BASE)
          </text>
          <text
            x={HANDLER_X}
            y={12}
            fill="var(--effect, #38bdf8)"
            fontSize={9}
            fontWeight={600}
            letterSpacing="0.06em"
          >
            HANDLER STACK
          </text>
          <text
            x={CONT_X + 6}
            y={12}
            fill="var(--fg-dim, #5d677a)"
            fontSize={9}
            fontWeight={600}
            letterSpacing="0.06em"
          >
            CONTINUATIONS
          </text>

          {/* Call Frames */}
          {frames.length === 0 ? (
            <g>
              <rect
                x={FRAME_X}
                y={TOP_PAD}
                width={FRAME_W}
                height={FRAME_H}
                rx={5}
                fill="var(--bg-panel, #161a21)"
                stroke="var(--border, #232a35)"
                strokeDasharray="4 3"
              />
              <text
                x={FRAME_X + 12}
                y={TOP_PAD + 26}
                fill="var(--fg-dim, #5d677a)"
                fontSize={11}
                fontFamily="var(--font-mono, monospace)"
              >
                (stack empty — {vm.status})
              </text>
            </g>
          ) : (
            frames.map((frame, idx) => {
              const y = frameY(idx);
              const isTop = idx === frames.length - 1;
              const isSelected = selectedFrameIndex === idx;
              const border = frame.isFaulting
                ? 'var(--error, #f87171)'
                : isTop
                  ? 'var(--accent, #f0a34a)'
                  : isSelected
                    ? 'var(--effect, #38bdf8)'
                    : 'var(--border-strong, #343e4e)';
              const fill = frame.isFaulting
                ? 'var(--error-soft, rgba(248, 113, 113, 0.14))'
                : isTop
                  ? 'var(--accent-soft, rgba(240, 163, 74, 0.12))'
                  : 'var(--bg-panel, #161a21)';

              return (
                <g
                  key={`${frame.index}-${frame.fn}-${idx}`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => onSelectFrame(idx)}
                  onMouseEnter={() => {
                    if (frame.span) {
                      inspectorStore.setHoverHighlight({
                        file: frame.file,
                        span: frame.span,
                        source: 'frame',
                        label: frame.fn,
                      });
                    }
                  }}
                  onMouseLeave={() => inspectorStore.setHoverHighlight(null)}
                >
                  <rect
                    x={FRAME_X}
                    y={y}
                    width={FRAME_W}
                    height={FRAME_H}
                    rx={5}
                    fill={fill}
                    stroke={border}
                    strokeWidth={isTop || isSelected || frame.isFaulting ? 1.6 : 1}
                  />
                  <text
                    x={FRAME_X + 10}
                    y={y + 18}
                    fill="var(--fg, #e7ebf1)"
                    fontSize={11.5}
                    fontWeight={600}
                    fontFamily="var(--font-mono, monospace)"
                  >
                    #{idx} {frame.fn.length > 18 ? `${frame.fn.slice(0, 17)}…` : frame.fn}
                  </text>
                  <text
                    x={FRAME_X + 10}
                    y={y + 34}
                    fill="var(--fg-muted, #939eae)"
                    fontSize={9.5}
                    fontFamily="var(--font-mono, monospace)"
                  >
                    pc:{frame.pc}
                    {frame.line !== undefined ? ` · L${frame.line}` : ''} · {frame.locals.length} loc
                    {frame.upvalues.length > 0 ? ` · ${frame.upvalues.length} up` : ''}
                  </text>
                  {isTop && (
                    <text
                      x={FRAME_X + FRAME_W - 8}
                      y={y + 17}
                      textAnchor="end"
                      fill={frame.isFaulting ? 'var(--error, #f87171)' : 'var(--accent, #f0a34a)'}
                      fontSize={9}
                      fontWeight={700}
                      fontFamily="var(--font-mono, monospace)"
                    >
                      {frame.isFaulting ? 'FAULT' : 'ACTIVE'}
                    </text>
                  )}
                </g>
              );
            })
          )}

          {/* Handler Stack Frames */}
          {handlers.map((h, hIdx) => {
            const y = handlerY(h) + (hIdx % 2 === 1 && handlers.some((o, i) => i < hIdx && o.frameIndex === h.frameIndex) ? 8 : 0);
            const isMatched = h.status === 'matched';
            const isSkipped = h.status === 'skipped';
            const stroke = isMatched
              ? 'var(--effect, #38bdf8)'
              : isSkipped
                ? 'var(--fg-dim, #5d677a)'
                : 'var(--effect, #38bdf8)';
            const fill = isMatched
              ? 'var(--effect-soft, rgba(56, 189, 248, 0.22))'
              : 'var(--bg-panel, #161a21)';

            return (
              <g
                key={h.id}
                style={{ cursor: h.span ? 'pointer' : 'default' }}
                onClick={() => {
                  if (h.span && h.file) {
                    inspectorStore.setPinnedHighlight({
                      file: h.file,
                      span: h.span,
                      source: 'frame',
                      label: `handle ${h.effect}`,
                    });
                  }
                }}
              >
                {/* Dynamic extent anchor connector to call frame */}
                <line
                  x1={FRAME_X + FRAME_W}
                  y1={y + FRAME_H / 2}
                  x2={HANDLER_X}
                  y2={y + FRAME_H / 2}
                  stroke={stroke}
                  strokeWidth={1}
                  strokeDasharray="3 2"
                  opacity={0.65}
                />
                <rect
                  x={HANDLER_X}
                  y={y}
                  width={HANDLER_W}
                  height={FRAME_H}
                  rx={5}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={isMatched ? 2 : 1.1}
                  strokeDasharray={isSkipped ? '4 2' : undefined}
                />
                <text
                  x={HANDLER_X + 10}
                  y={y + 17}
                  fill={isSkipped ? 'var(--fg-dim, #5d677a)' : 'var(--effect, #38bdf8)'}
                  fontSize={11}
                  fontWeight={700}
                  fontFamily="var(--font-mono, monospace)"
                >
                  handle {h.effect}
                </text>
                <text
                  x={HANDLER_X + 10}
                  y={y + 33}
                  fill="var(--fg-muted, #939eae)"
                  fontSize={9.5}
                  fontFamily="var(--font-mono, monospace)"
                >
                  {h.ops.slice(0, 2).join(', ') || 'clauses'}
                  {h.hasReturnClause ? ' + ret' : ''}
                </text>
                {isSkipped && (
                  <text
                    x={HANDLER_X + HANDLER_W - 8}
                    y={y + 16}
                    textAnchor="end"
                    fill="var(--fg-dim, #5d677a)"
                    fontSize={8.5}
                    fontWeight={700}
                    fontFamily="var(--font-mono, monospace)"
                  >
                    SKIP
                  </text>
                )}
              </g>
            );
          })}

          {/* Outermost Host Sandbox Handler Base */}
          <rect
            x={FRAME_X}
            y={hostY}
            width={HANDLER_X + HANDLER_W - FRAME_X}
            height={HOST_H}
            rx={5}
            fill="var(--bg-panel, #161a21)"
            stroke={
              isRecentEvent && activeEvent?.matchedHandler === 'host'
                ? 'var(--effect, #38bdf8)'
                : 'var(--border-strong, #343e4e)'
            }
            strokeWidth={isRecentEvent && activeEvent?.matchedHandler === 'host' ? 2 : 1}
          />
          <text
            x={FRAME_X + 12}
            y={hostY + 16}
            fill="var(--effect, #38bdf8)"
            fontSize={10}
            fontWeight={700}
            fontFamily="var(--font-mono, monospace)"
          >
            HOST SANDBOX (OUTERMOST HANDLER)
          </text>
          <text
            x={FRAME_X + 12}
            y={hostY + 30}
            fill="var(--fg-muted, #939eae)"
            fontSize={9.5}
            fontFamily="var(--font-mono, monospace)"
          >
            Console.print/read · Random.int · Clock.now · Fail.fail
          </text>

          {/* Perform / Resume overlay */}
          {renderEffectSearchOverlay()}
        </svg>
      </div>

      {/* Captured Continuations Cards */}
      {continuations.length > 0 && (
        <div className="fx-card__body" style={{ borderTop: '1px solid var(--border, #232a35)' }}>
          <div className="fx-muted" style={{ fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase' }}>
            Captured Continuations
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {continuations.map((c) => (
              <div
                key={c.id}
                style={{
                  flex: '1 1 180px',
                  padding: '6px 8px',
                  background: 'var(--bg, #0c0e11)',
                  border: `1px solid ${c.reinstalled ? 'var(--ok, #4ade80)' : 'var(--effect, #38bdf8)'}`,
                  borderRadius: 'var(--radius-sm, 4px)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span className="fx-mono" style={{ color: 'var(--effect, #38bdf8)', fontWeight: 600 }}>
                    k#{c.id} · {c.effect}.{c.op}
                  </span>
                  <span className={`fx-pill ${c.resumeCount > 1 ? 'fx-pill--accent' : c.resumeCount === 1 ? 'fx-pill--ok' : 'fx-pill--effect'}`}>
                    {c.resumeCount === 0
                      ? 'suspended'
                      : c.resumeCount === 1
                        ? 'resumed ×1'
                        : `multi-shot ×${c.resumeCount}`}
                  </span>
                </div>
                <div className="fx-mono fx-muted" style={{ fontSize: 10.5 }}>
                  {c.capturedFrames.length > 0
                    ? c.capturedFrames.map((f) => f.fn).join(' → ')
                    : `${c.capturedFrames.length} frames`}
                  {' · '}
                  {c.capturedStackCount} stack slot{c.capturedStackCount === 1 ? '' : 's'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Clickable Effect Events History */}
      {vm.effectEvents.length > 0 && (
        <div
          className="fx-card__body"
          style={{
            borderTop: '1px solid var(--border, #232a35)',
            maxHeight: 130,
            overflowY: 'auto',
          }}
        >
          <div className="fx-muted" style={{ fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase' }}>
            Effect Event Log (click to time-travel)
          </div>
          {vm.effectEvents
            .slice()
            .reverse()
            .slice(0, 15)
            .map((ev) => (
              <button
                key={ev.id}
                type="button"
                className="fx-btn"
                style={{
                  justifyContent: 'space-between',
                  width: '100%',
                  height: 'auto',
                  padding: '3px 7px',
                  fontFamily: 'var(--font-mono, monospace)',
                }}
                onClick={() => onSeekStep(ev.step)}
              >
                <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <span className="fx-dim">#{ev.step}</span>
                  <span
                    style={{
                      color:
                        ev.kind === 'resume'
                          ? 'var(--ok, #4ade80)'
                          : ev.kind === 'unhandled'
                            ? 'var(--error, #f87171)'
                            : 'var(--effect, #38bdf8)',
                      fontWeight: 600,
                    }}
                  >
                    {ev.kind}
                  </span>
                  <span>
                    {ev.effect}
                    {ev.op ? `.${ev.op}` : ''}
                  </span>
                </span>
                <span className="fx-dim">
                  {ev.matchedHandler === 'host'
                    ? 'host'
                    : typeof ev.matchedHandler === 'number'
                      ? `H#${ev.matchedHandler}`
                      : ev.resumeValue
                        ? `val=${ev.resumeValue.text}`
                        : ''}
                </span>
              </button>
            ))}
        </div>
      )}
    </div>
  );
};
