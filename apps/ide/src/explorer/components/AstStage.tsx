import React, { useEffect, useMemo, useRef, useState } from 'react';
import { inspectorStore } from '../../debugger/store';
import type { AstCategory, AstNodeView, EditorCursor } from '../../debugger/types';
import {
  countAstNodes,
  findAstNodeAtOffset,
  findAstPathById,
  layoutAstDiagram,
  searchAstNodes,
} from '../astLayout';

interface AstStageProps {
  activeFile: string;
  ast: AstNodeView | null;
  cursor: EditorCursor | null;
  followCursor: boolean;
}

type AstViewMode = 'tree' | 'diagram';

function collectCollapsibleIds(root: AstNodeView): Set<number> {
  const ids = new Set<number>();
  const walk = (n: AstNodeView) => {
    if (n.children.length > 0 && n.kind !== 'Module') ids.add(n.id);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return ids;
}

function diagramStrokeForCategory(cat: AstCategory, isSelected: boolean): string {
  if (isSelected) return 'var(--accent, #f0a34a)';
  switch (cat) {
    case 'effect':
      return 'var(--effect, #38bdf8)';
    case 'error':
      return 'var(--error, #f87171)';
    case 'decl':
      return 'var(--syn-fn, #f0c674)';
    case 'pattern':
      return 'var(--syn-string, #86efac)';
    case 'type':
      return 'var(--syn-type, #7dd3fc)';
    default:
      return 'var(--border-strong, #343e4e)';
  }
}

export const AstStage: React.FC<AstStageProps> = ({
  activeFile,
  ast,
  cursor,
  followCursor,
}) => {
  const [mode, setMode] = useState<AstViewMode>('tree');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const [selectedId, setSelectedId] = useState<number | null>(null);

  // Pan & zoom state for SVG Diagram
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const totalNodes = useMemo(() => countAstNodes(ast), [ast]);
  const searchMatches = useMemo(() => searchAstNodes(ast, query), [ast, query]);

  // Editor cursor -> highlight innermost AST node & expand its ancestors
  const cursorNode = useMemo(() => {
    if (!followCursor || !ast || !cursor || cursor.file !== activeFile) return null;
    return findAstNodeAtOffset(ast, cursor.offset);
  }, [ast, cursor, activeFile, followCursor]);

  useEffect(() => {
    if (!cursorNode || !ast) return;
    const path = findAstPathById(ast, cursorNode.id);
    if (!path) return;
    setCollapsed((prev) => {
      let changed = false;
      for (const id of path) {
        if (prev.has(id)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set(prev);
      for (const id of path) next.delete(id);
      return next;
    });
  }, [cursorNode, ast]);

  const effectiveSelectedId = selectedId ?? cursorNode?.id ?? null;

  const diagramLayout = useMemo(() => {
    if (mode !== 'diagram') return null;
    return layoutAstDiagram(ast, collapsed);
  }, [mode, ast, collapsed]);

  const toggleCollapse = (id: number) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectNode = (node: AstNodeView) => {
    setSelectedId(node.id);
    inspectorStore.setPinnedHighlight({
      file: node.file,
      span: node.span,
      source: 'ast',
      label: node.detail ? `${node.kind} ${node.detail}` : node.kind,
    });
  };

  const handleHoverNode = (node: AstNodeView | null) => {
    if (!node) {
      inspectorStore.setHoverHighlight(null);
      return;
    }
    inspectorStore.setHoverHighlight({
      file: node.file,
      span: node.span,
      source: 'ast',
      label: node.detail ? `${node.kind} ${node.detail}` : node.kind,
    });
  };

  if (!ast) {
    return (
      <div className="fx-empty">
        <div className="fx-empty__title">No AST for {activeFile}</div>
        <div className="fx-empty__desc">
          The AST explorer renders the genuine node tree produced by the FORGE parser in @forge/core,
          with bidirectional span cross-highlighting.
        </div>
      </div>
    );
  }

  const renderTreeNode = (node: AstNodeView, depth: number): React.ReactNode => {
    const hasChildren = node.children.length > 0;
    const isCollapsed = collapsed.has(node.id);
    const isSelected = effectiveSelectedId === node.id;
    const isMatch = searchMatches.has(node.id);

    return (
      <div key={node.id}>
        <div
          className={`fx-ast-row ${isSelected ? 'fx-ast-row--selected' : ''} ${isMatch && !isSelected ? 'fx-ast-row--match' : ''}`}
          style={{ paddingLeft: 6 + depth * 15 }}
          onMouseEnter={() => handleHoverNode(node)}
          onMouseLeave={() => handleHoverNode(null)}
          onClick={() => handleSelectNode(node)}
        >
          {hasChildren ? (
            <button
              type="button"
              className="fx-ast-toggle"
              aria-label={isCollapsed ? `Expand ${node.kind}` : `Collapse ${node.kind}`}
              onClick={(e) => {
                e.stopPropagation();
                toggleCollapse(node.id);
              }}
            >
              {isCollapsed ? '▸' : '▾'}
            </button>
          ) : (
            <span className="fx-ast-toggle" aria-hidden="true">
              ·
            </span>
          )}

          {node.edgeLabel && <span className="fx-ast-edge">{node.edgeLabel}:</span>}
          <span className={`fx-ast-kind fx-ast-kind--${node.category}`}>{node.kind}</span>
          {node.detail && <span className="fx-ast-detail">{node.detail}</span>}
          {node.typeText && <span className="fx-ast-type">: {node.typeText}</span>}
          {isCollapsed && hasChildren && (
            <span className="fx-dim" style={{ fontSize: 10 }}>
              ({node.children.length})
            </span>
          )}
          <span className="fx-ast-span">
            #{node.id} · {node.span.line}:{node.span.col}
          </span>
        </div>

        {hasChildren && !isCollapsed && node.children.map((c) => renderTreeNode(c, depth + 1))}
      </div>
    );
  };

  return (
    <div className="fx-body">
      <div className="fx-toolbar">
        <div className="fx-seg">
          <button
            type="button"
            className={`fx-seg__item ${mode === 'tree' ? 'fx-seg__item--active' : ''}`}
            onClick={() => setMode('tree')}
          >
            Tree
          </button>
          <button
            type="button"
            className={`fx-seg__item ${mode === 'diagram' ? 'fx-seg__item--active' : ''}`}
            onClick={() => setMode('diagram')}
          >
            SVG Diagram
          </button>
        </div>

        <input
          type="search"
          className="fx-input"
          placeholder="Search kind / name / type…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: 150 }}
          aria-label="Search AST nodes"
        />

        <button
          type="button"
          className="fx-btn"
          onClick={() => setCollapsed(new Set())}
          title="Expand all AST nodes"
        >
          Expand
        </button>
        <button
          type="button"
          className="fx-btn"
          onClick={() => setCollapsed(collectCollapsibleIds(ast))}
          title="Collapse all AST nodes"
        >
          Collapse
        </button>

        <span className="fx-toolbar__spacer" />
        {query.trim() && (
          <span className="fx-pill fx-pill--accent">{searchMatches.size} matches</span>
        )}
        <span className="fx-pill">{totalNodes} nodes</span>
      </div>

      {mode === 'tree' ? (
        <div className="fx-scroll">
          <div className="fx-ast-tree" role="tree" aria-label={`AST for ${activeFile}`}>
            {renderTreeNode(ast, 0)}
          </div>
        </div>
      ) : (
        <div
          className="fx-svg-viewport"
          onWheel={(e) => {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.12 : 0.9;
            setZoom((z) => Math.max(0.25, Math.min(2.5, Number((z * factor).toFixed(2)))));
          }}
          onMouseDown={(e) => {
            dragRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origX: pan.x,
              origY: pan.y,
            };
          }}
          onMouseMove={(e) => {
            if (!dragRef.current) return;
            setPan({
              x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
              y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
            });
          }}
          onMouseUp={() => {
            dragRef.current = null;
          }}
          onMouseLeave={() => {
            dragRef.current = null;
          }}
        >
          <div className="fx-svg-controls">
            <button
              type="button"
              className="fx-btn fx-btn--icon"
              onClick={() => setZoom((z) => Math.min(2.5, Number((z * 1.2).toFixed(2))))}
              title="Zoom in"
            >
              +
            </button>
            <button
              type="button"
              className="fx-btn fx-btn--icon"
              onClick={() => setZoom((z) => Math.max(0.25, Number((z / 1.2).toFixed(2))))}
              title="Zoom out"
            >
              −
            </button>
            <button
              type="button"
              className="fx-btn"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              title="Reset view"
            >
              {Math.round(zoom * 100)}%
            </button>
          </div>

          {diagramLayout && (
            <svg
              width="100%"
              height="100%"
              role="img"
              aria-label={`AST diagram for ${activeFile}`}
            >
              <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
                {diagramLayout.edges.map((edge) => (
                  <g key={`${edge.fromId}-${edge.toId}`}>
                    <path
                      d={edge.path}
                      fill="none"
                      stroke="var(--border-strong, #343e4e)"
                      strokeWidth={1.25}
                    />
                    {edge.label && (
                      <text
                        x={edge.labelX}
                        y={edge.labelY}
                        textAnchor="middle"
                        fill="var(--fg-dim, #5d677a)"
                        fontSize={9}
                        fontFamily="var(--font-mono, monospace)"
                      >
                        {edge.label}
                      </text>
                    )}
                  </g>
                ))}

                {diagramLayout.nodes.map((dn) => {
                  const isSelected = effectiveSelectedId === dn.node.id;
                  const isMatch = searchMatches.has(dn.node.id);
                  const stroke = diagramStrokeForCategory(dn.node.category, isSelected);
                  const fill = isSelected
                    ? 'var(--accent-soft, rgba(240, 163, 74, 0.16))'
                    : isMatch
                      ? 'var(--effect-soft, rgba(56, 189, 248, 0.16))'
                      : dn.node.category === 'effect'
                        ? 'var(--effect-soft, rgba(56, 189, 248, 0.1))'
                        : 'var(--bg-panel, #161a21)';

                  return (
                    <g
                      key={dn.node.id}
                      transform={`translate(${dn.x}, ${dn.y})`}
                      style={{ cursor: 'pointer' }}
                      onMouseEnter={() => handleHoverNode(dn.node)}
                      onMouseLeave={() => handleHoverNode(null)}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectNode(dn.node);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        if (dn.node.children.length > 0) toggleCollapse(dn.node.id);
                      }}
                    >
                      <rect
                        width={dn.width}
                        height={dn.height}
                        rx={5}
                        fill={fill}
                        stroke={stroke}
                        strokeWidth={isSelected || dn.node.category === 'effect' ? 1.6 : 1}
                      />
                      <text
                        x={8}
                        y={16}
                        fill={
                          dn.node.category === 'effect'
                            ? 'var(--effect, #38bdf8)'
                            : dn.node.category === 'decl'
                              ? 'var(--syn-fn, #f0c674)'
                              : 'var(--fg, #e7ebf1)'
                        }
                        fontSize={10.5}
                        fontWeight={600}
                        fontFamily="var(--font-mono, monospace)"
                      >
                        {dn.node.label}
                        {dn.node.detail ? ` ${dn.node.detail.slice(0, 16)}` : ''}
                      </text>
                      <text
                        x={8}
                        y={32}
                        fill={dn.node.typeText ? 'var(--syn-type, #7dd3fc)' : 'var(--fg-dim, #5d677a)'}
                        fontSize={9.5}
                        fontFamily="var(--font-mono, monospace)"
                      >
                        {dn.node.typeText
                          ? dn.node.typeText.slice(0, 26)
                          : `#${dn.node.id} · ${dn.node.span.line}:${dn.node.span.col}`}
                      </text>
                      {dn.collapsed && dn.hiddenChildrenCount > 0 && (
                        <text
                          x={dn.width - 6}
                          y={16}
                          textAnchor="end"
                          fill="var(--accent, #f0a34a)"
                          fontSize={9.5}
                          fontWeight={700}
                          fontFamily="var(--font-mono, monospace)"
                        >
                          +{dn.hiddenChildrenCount}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>
          )}
        </div>
      )}
    </div>
  );
};
