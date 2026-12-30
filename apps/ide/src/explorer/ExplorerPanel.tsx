import React, { useEffect } from 'react';
import type { InspectorProps } from '../inspectorContract';
import { ExecutionView } from '../debugger/components/ExecutionView';
import { inspectorStore, useInspectorState } from '../debugger/store';
import '../debugger/styles.css';
import { AstStage } from './components/AstStage';
import { BytecodeStage } from './components/BytecodeStage';
import { SourceStage } from './components/SourceStage';
import { StageStrip } from './components/StageStrip';
import { TokensStage } from './components/TokensStage';
import { TypesStage } from './components/TypesStage';

export const ExplorerPanel: React.FC<InspectorProps> = (props) => {
  const state = useInspectorState();

  useEffect(() => {
    inspectorStore.requestCompile(props.files, props.entry);
  }, [props.files, props.entry]);

  const compile = state.compile;
  const vm = state.vm;
  const activeSource = props.files[props.activeFile] ?? props.files[props.entry] ?? '';
  const activeTokens =
    compile?.tokensByFile[props.activeFile] ?? compile?.tokensByFile[props.entry] ?? [];
  const activeAst =
    compile?.astByFile[props.activeFile] ?? compile?.astByFile[props.entry] ?? null;

  return (
    <div className="fx-root" data-testid="forge-explorer-panel">
      <StageStrip
        activeStage={state.activeStage}
        compile={compile}
        vm={vm}
        onSelect={(stage) => inspectorStore.setActiveStage(stage)}
      />

      {/* Compact Explorer Utility Strip */}
      <div
        className="fx-toolbar"
        style={{
          padding: '4px 10px',
          background: 'var(--bg-elevated, #111419)',
        }}
      >
        <span className="fx-mono fx-muted" style={{ fontSize: 10.5 }}>
          {props.activeFile}
        </span>
        {compile && (
          <span className={`fx-pill ${compile.ok ? 'fx-pill--ok' : 'fx-pill--warn'}`}>
            {compile.ok
              ? 'compiled'
              : `${compile.diagnostics.filter((d) => d.severity === 'error').length} err`}
          </span>
        )}
        <span className="fx-toolbar__spacer" />
        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 10.5,
            color: 'var(--fg-muted, #939eae)',
            cursor: 'pointer',
          }}
          title="Highlight matching Token, AST node, Type, or Bytecode instruction as you move the editor cursor"
        >
          <input
            type="checkbox"
            checked={state.followCursor}
            onChange={(e) => inspectorStore.setFollowCursor(e.target.checked)}
          />
          <span>Follow cursor</span>
        </label>
        <button
          type="button"
          className="fx-btn"
          style={{ height: 20, fontSize: 10.5, padding: '0 6px' }}
          onClick={() => inspectorStore.requestCompile(props.files, props.entry, 0)}
          title="Re-run compiler pipeline now"
        >
          ↻ Refresh
        </button>
      </div>

      {state.activeStage === 'source' && (
        <SourceStage
          activeFile={props.activeFile}
          source={activeSource}
          compile={compile}
          onJumpStage={(s) => inspectorStore.setActiveStage(s)}
        />
      )}

      {state.activeStage === 'tokens' && (
        <TokensStage
          activeFile={props.activeFile}
          tokens={activeTokens}
          cursor={state.cursor}
          followCursor={state.followCursor}
        />
      )}

      {state.activeStage === 'ast' && (
        <AstStage
          activeFile={props.activeFile}
          ast={activeAst}
          cursor={state.cursor}
          followCursor={state.followCursor}
        />
      )}

      {state.activeStage === 'types' && (
        <TypesStage
          activeFile={props.activeFile}
          ast={activeAst}
          bindings={compile?.bindings ?? []}
          hoverByNodeId={compile?.hoverByNodeId ?? {}}
          trace={compile?.trace ?? []}
          cursor={state.cursor}
          followCursor={state.followCursor}
        />
      )}

      {state.activeStage === 'bytecode' && (
        <BytecodeStage
          activeFile={props.activeFile}
          chunks={compile?.chunks ?? []}
          passes={compile?.passes ?? []}
          cursor={state.cursor}
          followCursor={state.followCursor}
          activeVmFn={vm && (vm.status === 'paused' || vm.status === 'error') ? vm.fn : undefined}
          activeVmPc={vm && (vm.status === 'paused' || vm.status === 'error') ? vm.pc : undefined}
        />
      )}

      {state.activeStage === 'execution' && <ExecutionView props={props} />}
    </div>
  );
};
