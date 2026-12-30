import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { InspectorProps } from '../inspectorContract';
import { DebuggerPanel, inspectorExtensions, inspectorStore, setInspectorHost } from '../debugger';
import { ExplorerPanel } from './index';

const SAMPLE_PROPS: InspectorProps = {
  files: {
    'main.fg': 'let x = 42\nlet y = x + 1\nprint(y)\n',
  },
  entry: 'main.fg',
  activeFile: 'main.fg',
  settings: { maxSteps: 50_000, maxHeap: 50_000, seed: 1 },
  stdin: '',
};

afterEach(() => {
  cleanup();
  inspectorStore.resetForTest();
});

describe('ExplorerPanel & DebuggerPanel UI', () => {
  it('renders all 6 compiler pipeline stages and switches stages cleanly', () => {
    render(<ExplorerPanel {...SAMPLE_PROPS} />);
    expect(screen.getByTestId('forge-explorer-panel')).toBeTruthy();

    for (const label of ['Source', 'Tokens', 'AST', 'Types', 'Bytecode', 'Execution']) {
      expect(screen.getByRole('button', { name: new RegExp(label) })).toBeTruthy();
    }

    fireEvent.click(screen.getByRole('button', { name: /Source/ }));
    expect(screen.getByText('let x = 42')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Execution/ }));
    expect(screen.getByText(/Live VM & Algebraic Effects Inspector/)).toBeTruthy();
  });

  it('renders DebuggerPanel transport controls and manages breakpoints', () => {
    const openFile = vi.fn();
    setInspectorHost({ openFile });

    render(<DebuggerPanel {...SAMPLE_PROPS} />);
    expect(screen.getByTestId('forge-debugger-panel')).toBeTruthy();
    expect(screen.getByRole('toolbar', { name: /Debugger controls/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /Breakpoints/ }));
    const input = screen.getByLabelText('Breakpoint line number');
    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));

    expect(inspectorStore.getState().breakpoints).toEqual([
      { file: 'main.fg', line: 2, enabled: true },
    ]);
    expect(screen.getByText('main.fg:2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clear All' }));
    expect(inspectorStore.getState().breakpoints).toHaveLength(0);
  });

  it('mounts CodeMirror 6 inspectorExtensions and synchronizes cursor & breakpoints', () => {
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    const view = new EditorView({
      state: EditorState.create({
        doc: SAMPLE_PROPS.files['main.fg'],
        extensions: inspectorExtensions(() => 'main.fg'),
      }),
      parent,
    });

    try {
      expect(inspectorStore.getState().cursor?.file).toBe('main.fg');
      expect(inspectorStore.getState().cursor?.line).toBe(1);

      // Move cursor to line 2
      view.dispatch({ selection: { anchor: 13 } });
      expect(inspectorStore.getState().cursor?.line).toBe(2);

      // Toggle breakpoint through store; gutter should stay intact without errors
      inspectorStore.toggleBreakpoint('main.fg', 2);
      expect(inspectorStore.getState().breakpoints).toHaveLength(1);
    } finally {
      view.destroy();
      parent.remove();
    }
  });
});
