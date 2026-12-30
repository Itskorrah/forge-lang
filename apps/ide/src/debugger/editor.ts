import {
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  GutterMarker,
  ViewPlugin,
  gutter,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import type { Span } from '@forge/core';
import { inspectorStore } from './store';
import type { Breakpoint, CrossHighlight } from './types';

// ---------------------------------------------------------------- Gutter markers

class BreakpointMarker extends GutterMarker {
  constructor(readonly enabled: boolean) {
    super();
  }

  override toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = this.enabled ? 'fx-bp-dot fx-bp-dot--enabled' : 'fx-bp-dot fx-bp-dot--disabled';
    el.title = this.enabled ? 'Breakpoint (click to remove)' : 'Disabled breakpoint (click to remove)';
    el.setAttribute('aria-label', el.title);
    return el;
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof BreakpointMarker && other.enabled === this.enabled;
  }
}

const enabledBpMarker = new BreakpointMarker(true);
const disabledBpMarker = new BreakpointMarker(false);

// ---------------------------------------------------------------- State effects & fields

interface SyncPayload {
  file: string;
  breakpoints: Breakpoint[];
  execLine: number | null;
  execSpan: Span | null;
  execIsError: boolean;
  crossHighlight: CrossHighlight | null;
}

const syncInspectorEffect = StateEffect.define<SyncPayload>();

function clampOffset(docLen: number, offset: number): number {
  return Math.max(0, Math.min(docLen, offset));
}

const breakpointField = StateField.define<RangeSet<GutterMarker>>({
  create() {
    return RangeSet.empty;
  },
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const eff of tr.effects) {
      if (eff.is(syncInspectorEffect)) {
        const { file, breakpoints } = eff.value;
        const builder = new RangeSetBuilder<GutterMarker>();
        const matching = breakpoints
          .filter((b) => b.file === file)
          .sort((a, b) => a.line - b.line);
        const doc = tr.state.doc;
        for (const bp of matching) {
          if (bp.line >= 1 && bp.line <= doc.lines) {
            const lineInfo = doc.line(bp.line);
            builder.add(lineInfo.from, lineInfo.from, bp.enabled ? enabledBpMarker : disabledBpMarker);
          }
        }
        next = builder.finish();
      }
    }
    return next;
  },
});

const execLineDeco = Decoration.line({ class: 'fx-exec-line' });
const errorLineDeco = Decoration.line({ class: 'fx-error-line' });
const execSpanDeco = Decoration.mark({ class: 'fx-exec-span' });
const errorSpanDeco = Decoration.mark({ class: 'fx-error-span' });
const crossHighlightDeco = Decoration.mark({ class: 'fx-cross-hl' });

const decorationField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const eff of tr.effects) {
      if (eff.is(syncInspectorEffect)) {
        const { file, execLine, execSpan, execIsError, crossHighlight } = eff.value;
        const doc = tr.state.doc;
        const ranges: Array<{ from: number; to: number; deco: Decoration }> = [];

        if (execLine !== null && execLine >= 1 && execLine <= doc.lines) {
          const lineInfo = doc.line(execLine);
          ranges.push({
            from: lineInfo.from,
            to: lineInfo.from,
            deco: execIsError ? errorLineDeco : execLineDeco,
          });
        }

        if (execSpan && execSpan.end > execSpan.start) {
          const from = clampOffset(doc.length, execSpan.start);
          const to = clampOffset(doc.length, execSpan.end);
          if (to > from) {
            ranges.push({
              from,
              to,
              deco: execIsError ? errorSpanDeco : execSpanDeco,
            });
          }
        }

        if (crossHighlight && crossHighlight.file === file) {
          const from = clampOffset(doc.length, crossHighlight.span.start);
          const to = clampOffset(doc.length, Math.max(crossHighlight.span.end, crossHighlight.span.start + 1));
          if (to > from) {
            ranges.push({
              from,
              to,
              deco: crossHighlightDeco,
            });
          }
        }

        ranges.sort((a, b) => a.from - b.from || a.to - b.to);
        const builder = new RangeSetBuilder<Decoration>();
        for (const r of ranges) {
          builder.add(r.from, r.to, r.deco);
        }
        next = builder.finish();
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

function buildSyncPayload(file: string): SyncPayload {
  const s = inspectorStore.getState();
  const vm = s.vm;
  let execLine: number | null = null;
  let execSpan: Span | null = null;
  let execIsError = false;

  if (vm && (vm.status === 'paused' || vm.status === 'error')) {
    const selectedFrame =
      s.selectedFrameIndex !== null ? vm.frames[s.selectedFrameIndex] : vm.frames[vm.frames.length - 1];
    const activeFile = selectedFrame?.file ?? vm.file;
    if (activeFile === file) {
      execLine = selectedFrame?.line ?? vm.line ?? null;
      execSpan = selectedFrame?.span ?? vm.span ?? null;
      execIsError = vm.status === 'error' && (selectedFrame?.isFaulting ?? true);
    }
  }

  return {
    file,
    breakpoints: s.breakpoints,
    execLine,
    execSpan,
    execIsError,
    crossHighlight: s.hoverHighlight ?? s.pinnedHighlight,
  };
}

/**
 * CodeMirror 6 extensions providing clickable breakpoint gutter, current
 * execution / error line highlight, compiler-explorer span cross-highlighting,
 * and cursor synchronization back to the Explorer.
 */
export function inspectorExtensions(getFile: () => string): Extension[] {
  const bpGutter = gutter({
    class: 'fx-bp-gutter',
    markers: (view) => view.state.field(breakpointField),
    initialSpacer: () => enabledBpMarker,
    domEventHandlers: {
      mousedown(view, line) {
        const file = getFile();
        const lineNum = view.state.doc.lineAt(line.from).number;
        inspectorStore.toggleBreakpoint(file, lineNum);
        return true;
      },
    },
  });

  const bridgePlugin = ViewPlugin.fromClass(
    class {
      private unregister: () => void;
      private lastFile: string;
      private syncing = false;

      constructor(private readonly view: EditorView) {
        this.lastFile = getFile();
        this.unregister = inspectorStore.registerEditor({
          getFile: () => getFile(),
          sync: () => this.scheduleSync(),
          reveal: (span: Span) => this.revealSpan(span),
        });
        this.publishCursor(view);
      }

      update(update: ViewUpdate): void {
        const curFile = getFile();
        if (curFile !== this.lastFile) {
          this.lastFile = curFile;
          this.scheduleSync();
          inspectorStore.notifyEditorFileChanged(curFile);
        }
        if (update.selectionSet || update.docChanged) {
          this.publishCursor(update.view);
        }
      }

      private publishCursor(view: EditorView): void {
        const offset = view.state.selection.main.head;
        const lineObj = view.state.doc.lineAt(offset);
        inspectorStore.setCursor({
          file: getFile(),
          offset,
          line: lineObj.number,
          col: offset - lineObj.from + 1,
        });
      }

      private scheduleSync(): void {
        if (this.syncing) return;
        this.syncing = true;
        queueMicrotask(() => {
          this.syncing = false;
          try {
            const payload = buildSyncPayload(getFile());
            this.view.dispatch({
              effects: syncInspectorEffect.of(payload),
            });
          } catch {
            // Editor may already be destroyed before microtask flushes
          }
        });
      }

      private revealSpan(span: Span): void {
        queueMicrotask(() => {
          try {
            const docLen = this.view.state.doc.length;
            const from = clampOffset(docLen, span.start);
            this.view.dispatch({
              effects: EditorView.scrollIntoView(from, { y: 'center' }),
            });
          } catch {
            // Editor may already be destroyed
          }
        });
      }

      destroy(): void {
        this.unregister();
      }
    },
  );

  const theme = EditorView.baseTheme({
    '.fx-bp-gutter': {
      width: '18px',
      cursor: 'pointer',
    },
    '.fx-bp-gutter .cm-gutterElement': {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '0 2px',
    },
    '.fx-bp-dot': {
      display: 'inline-block',
      width: '9px',
      height: '9px',
      borderRadius: '50%',
      transition: 'transform 100ms ease',
    },
    '.fx-bp-dot--enabled': {
      backgroundColor: 'var(--bp-color, #ef4444)',
      boxShadow: '0 0 0 2px rgba(239, 68, 68, 0.25)',
    },
    '.fx-bp-dot--disabled': {
      border: '1.5px solid var(--bp-color, #ef4444)',
      backgroundColor: 'transparent',
      opacity: '0.65',
    },
    '.fx-exec-line': {
      backgroundColor: 'var(--hl-exec, rgba(240, 163, 74, 0.16))',
      boxShadow: 'inset 2px 0 0 var(--accent, #f0a34a)',
    },
    '.fx-error-line': {
      backgroundColor: 'var(--error-soft, rgba(239, 68, 68, 0.16))',
      boxShadow: 'inset 2px 0 0 var(--error, #ef4444)',
    },
    '.fx-exec-span': {
      backgroundColor: 'var(--accent-soft, rgba(240, 163, 74, 0.26))',
      borderRadius: '2px',
    },
    '.fx-error-span': {
      backgroundColor: 'var(--error-soft, rgba(239, 68, 68, 0.28))',
      borderBottom: '1px solid var(--error, #ef4444)',
      borderRadius: '2px',
    },
    '.fx-cross-hl': {
      backgroundColor: 'var(--hl-cross, rgba(56, 189, 248, 0.22))',
      outline: '1px solid var(--effect, #38bdf8)',
      borderRadius: '2px',
    },
  });

  return [breakpointField, decorationField, bpGutter, bridgePlugin, theme];
}
