// Shared interface contract between `ide` (shell/editor/layout) and `explorer`
// (compiler explorer + VM debugger panels). Owned by `ide`; agreed in board #9/#15/#16.

export interface InspectorSettings {
  maxSteps: number;
  maxHeap: number;
  seed: number;
}

export interface InspectorProps {
  files: Record<string, string>;
  entry: string;
  activeFile: string;
  settings: InspectorSettings;
  stdin: string;
}

export interface InspectorHost {
  openFile(path: string): void;
  focusPanel?(panel: 'explorer' | 'debugger'): void;
}
