import React from 'react';
import { inspectorStore } from '../store';
import type { ValueView } from '../types';

interface ValueChipProps {
  value: ValueView;
  onSelectRef?: (heapId: number) => void;
}

export const ValueChip: React.FC<ValueChipProps> = ({ value, onSelectRef }) => {
  const hasRef = typeof value.ref === 'number';
  const handleClick = () => {
    if (!hasRef || value.ref === undefined) return;
    inspectorStore.setFocusedHeapId(value.ref);
    onSelectRef?.(value.ref);
  };

  if (hasRef) {
    return (
      <button
        type="button"
        className={`fx-val fx-val--${value.kind} fx-val--ref`}
        onClick={handleClick}
        title={`Inspect heap object #${value.ref}: ${value.text}`}
      >
        <span>{value.text}</span>
        <span className="fx-val__ref-badge">#{value.ref}</span>
      </button>
    );
  }

  return (
    <span className={`fx-val fx-val--${value.kind}`} title={`${value.kind}: ${value.text}`}>
      {value.text}
    </span>
  );
};
