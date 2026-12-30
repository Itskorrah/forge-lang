import React, { useMemo, useState } from 'react';
import { inspectorStore } from '../../debugger/store';
import type { EditorCursor, TokenCategory, TokenView } from '../../debugger/types';

interface TokensStageProps {
  activeFile: string;
  tokens: TokenView[];
  cursor: EditorCursor | null;
  followCursor: boolean;
}

type TokenDisplayMode = 'table' | 'chips';

const CATEGORIES: Array<{ id: 'all' | TokenCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'effect', label: 'Effects' },
  { id: 'keyword', label: 'Keywords' },
  { id: 'ident', label: 'Idents' },
  { id: 'number', label: 'Numbers' },
  { id: 'string', label: 'Strings' },
  { id: 'operator', label: 'Ops' },
  { id: 'comment', label: 'Comments' },
  { id: 'error', label: 'Errors' },
];

function formatVisibleText(text: string): string {
  return text
    .replace(/\n/g, '↵')
    .replace(/\r/g, '␍')
    .replace(/\t/g, '→')
    .replace(/^ +$/, (m) => '·'.repeat(m.length));
}

export const TokensStage: React.FC<TokensStageProps> = ({
  activeFile,
  tokens,
  cursor,
  followCursor,
}) => {
  const [mode, setMode] = useState<TokenDisplayMode>('table');
  const [showTrivia, setShowTrivia] = useState(false);
  const [category, setCategory] = useState<'all' | TokenCategory>('all');
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tokens.filter((t) => {
      if (!showTrivia && t.isTrivia && category !== 'comment') return false;
      if (category !== 'all' && t.category !== category) return false;
      if (q && !t.kind.toLowerCase().includes(q) && !t.text.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [tokens, showTrivia, category, query]);

  const cursorTokenIndex = useMemo(() => {
    if (!followCursor || !cursor || cursor.file !== activeFile) return null;
    const hit = tokens.find(
      (t) =>
        !t.isTrivia &&
        cursor.offset >= t.span.start &&
        cursor.offset <= Math.max(t.span.end, t.span.start),
    );
    return hit ? hit.index : null;
  }, [tokens, cursor, activeFile, followCursor]);

  const selectedToken =
    selectedIndex !== null ? tokens.find((t) => t.index === selectedIndex) ?? null : null;

  if (tokens.length === 0) {
    return (
      <div className="fx-empty">
        <div className="fx-empty__title">No tokens for {activeFile}</div>
        <div className="fx-empty__desc">
          Token stream is produced directly by the real FORGE lexer in @forge/core.
        </div>
      </div>
    );
  }

  return (
    <div className="fx-body">
      <div className="fx-toolbar">
        <div className="fx-seg">
          <button
            type="button"
            className={`fx-seg__item ${mode === 'table' ? 'fx-seg__item--active' : ''}`}
            onClick={() => setMode('table')}
          >
            Table
          </button>
          <button
            type="button"
            className={`fx-seg__item ${mode === 'chips' ? 'fx-seg__item--active' : ''}`}
            onClick={() => setMode('chips')}
          >
            Stream
          </button>
        </div>

        <input
          type="search"
          className="fx-input"
          placeholder="Filter kind or text…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: 135 }}
          aria-label="Filter tokens"
        />

        <select
          className="fx-input"
          value={category}
          onChange={(e) => setCategory(e.target.value as 'all' | TokenCategory)}
          aria-label="Token category filter"
        >
          {CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={showTrivia}
            onChange={(e) => setShowTrivia(e.target.checked)}
          />
          <span>Trivia</span>
        </label>

        <span className="fx-toolbar__spacer" />
        <span className="fx-pill">
          {filtered.length} / {tokens.length}
        </span>
      </div>

      <div className="fx-scroll">
        {mode === 'table' ? (
          <table className="fx-table">
            <thead>
              <tr>
                <th style={{ width: 42 }}>#</th>
                <th>Kind</th>
                <th>Lexeme</th>
                <th>Span</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((tok) => {
                const isSelected = selectedIndex === tok.index;
                const isCursor = cursorTokenIndex === tok.index;
                return (
                  <tr
                    key={tok.index}
                    className={`fx-row ${isSelected ? 'fx-row--selected' : ''} ${isCursor ? 'fx-row--cursor' : ''}`}
                    style={tok.isTrivia ? { opacity: 0.65 } : undefined}
                    onMouseEnter={() =>
                      inspectorStore.setHoverHighlight({
                        file: tok.file,
                        span: tok.span,
                        source: 'token',
                        label: tok.kind,
                      })
                    }
                    onMouseLeave={() => inspectorStore.setHoverHighlight(null)}
                    onClick={() => {
                      setSelectedIndex(tok.index);
                      inspectorStore.setPinnedHighlight({
                        file: tok.file,
                        span: tok.span,
                        source: 'token',
                        label: tok.kind,
                      });
                    }}
                  >
                    <td className="fx-dim">{tok.index}</td>
                    <td className={`fx-tok--${tok.category}`}>{tok.kind}</td>
                    <td className={`fx-tok--${tok.category}`}>
                      {tok.text ? formatVisibleText(tok.text) : <span className="fx-dim">(empty)</span>}
                    </td>
                    <td className="fx-dim">
                      {tok.span.line}:{tok.span.col}–{tok.span.endLine}:{tok.span.endCol}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <div className="fx-tok-grid">
            {filtered.map((tok) => {
              const isSelected = selectedIndex === tok.index || cursorTokenIndex === tok.index;
              return (
                <button
                  key={tok.index}
                  type="button"
                  className={`fx-tok-chip ${isSelected ? 'fx-tok-chip--selected' : ''} ${tok.isTrivia ? 'fx-tok-chip--trivia' : ''}`}
                  onMouseEnter={() =>
                    inspectorStore.setHoverHighlight({
                      file: tok.file,
                      span: tok.span,
                      source: 'token',
                      label: tok.kind,
                    })
                  }
                  onMouseLeave={() => inspectorStore.setHoverHighlight(null)}
                  onClick={() => {
                    setSelectedIndex(tok.index);
                    inspectorStore.setPinnedHighlight({
                      file: tok.file,
                      span: tok.span,
                      source: 'token',
                      label: tok.kind,
                    });
                  }}
                >
                  <span className="fx-dim" style={{ fontSize: 9.5 }}>
                    {tok.kind}
                  </span>
                  <span className={`fx-tok--${tok.category}`}>
                    {tok.text ? formatVisibleText(tok.text) : '∅'}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {selectedToken && (
        <div className="fx-toolbar" style={{ borderTop: '1px solid var(--border, #232a35)', borderBottom: 'none' }}>
          <span className={`fx-pill ${selectedToken.category === 'effect' ? 'fx-pill--effect' : 'fx-pill--accent'}`}>
            {selectedToken.kind}
          </span>
          <span className="fx-mono">
            bytes {selectedToken.span.start}..{selectedToken.span.end}
          </span>
          <span className="fx-mono fx-muted">
            L{selectedToken.span.line}:C{selectedToken.span.col} → L{selectedToken.span.endLine}:C
            {selectedToken.span.endCol}
          </span>
          {selectedToken.isTrivia && <span className="fx-pill">trivia</span>}
        </div>
      )}
    </div>
  );
};
