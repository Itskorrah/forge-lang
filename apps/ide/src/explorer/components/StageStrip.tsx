import React from 'react';
import type { CompileSnapshot, ExplorerStage, VmSnapshot } from '../../debugger/types';

interface StageStripProps {
  activeStage: ExplorerStage;
  compile: CompileSnapshot | null;
  vm: VmSnapshot | null;
  onSelect: (stage: ExplorerStage) => void;
}

const STAGES: Array<{ id: ExplorerStage; label: string }> = [
  { id: 'source', label: 'Source' },
  { id: 'tokens', label: 'Tokens' },
  { id: 'ast', label: 'AST' },
  { id: 'types', label: 'Types' },
  { id: 'bytecode', label: 'Bytecode' },
  { id: 'execution', label: 'Execution' },
];

export const StageStrip: React.FC<StageStripProps> = ({
  activeStage,
  compile,
  vm,
  onSelect,
}) => {
  const stageMeta = (id: ExplorerStage): { dotClass: string; count: string | null } => {
    if (id === 'execution') {
      if (!vm || vm.status === 'idle') return { dotClass: 'fx-stage-dot', count: null };
      if (vm.status === 'error') return { dotClass: 'fx-stage-dot fx-stage-dot--error', count: `${vm.step}` };
      return { dotClass: 'fx-stage-dot fx-stage-dot--effect', count: `${vm.step}` };
    }
    const st = compile?.stages[id];
    if (!st || !st.available) return { dotClass: 'fx-stage-dot', count: null };
    return {
      dotClass: st.ok ? 'fx-stage-dot fx-stage-dot--ok' : 'fx-stage-dot fx-stage-dot--error',
      count: String(st.count),
    };
  };

  return (
    <nav className="fx-stage-strip" aria-label="Compiler pipeline stages">
      {STAGES.map((stage, idx) => {
        const isActive = activeStage === stage.id;
        const meta = stageMeta(stage.id);
        const activeClass = isActive
          ? stage.id === 'execution'
            ? 'fx-stage-tab fx-stage-tab--active fx-stage-tab--effect-active'
            : 'fx-stage-tab fx-stage-tab--active'
          : 'fx-stage-tab';

        return (
          <React.Fragment key={stage.id}>
            {idx > 0 && (
              <span className="fx-stage-arrow" aria-hidden="true">
                →
              </span>
            )}
            <button
              type="button"
              className={activeClass}
              aria-current={isActive ? 'step' : undefined}
              onClick={() => onSelect(stage.id)}
            >
              <span className={meta.dotClass} />
              <span>{stage.label}</span>
              {meta.count !== null && <span className="fx-stage-count">{meta.count}</span>}
            </button>
          </React.Fragment>
        );
      })}
    </nav>
  );
};
