import { describe, expect, it } from 'vitest';
import type { DisasmRowView, InferenceStepView } from '../debugger/types';
import {
  buildAstNodeView,
  countAstNodes,
  findAstNodeAtOffset,
  findAstPathById,
  layoutAstDiagram,
  searchAstNodes,
} from './astLayout';
import { diffDisasmRows } from './diff';
import { applySubstToTypeString, buildSubstitutionAtStep, tokenizeTypeString } from './hmTrace';

const span = (start: number, end: number, line = 1) => ({
  start,
  end,
  line,
  col: start + 1,
  endLine: line,
  endCol: end + 1,
});

describe('astLayout', () => {
  const sampleAst = {
    kind: 'Module',
    id: 1,
    file: 'main.fg',
    span: span(0, 60, 1),
    items: [
      {
        kind: 'FnDecl',
        id: 2,
        span: span(0, 58, 1),
        name: { kind: 'Name', id: 3, name: 'program', span: span(3, 10, 1) },
        typeParams: [],
        params: [],
        returnType: { kind: 'NamedType', id: 4, qualifier: null, name: { kind: 'Name', id: 5, name: 'Int', span: span(16, 19, 1) }, args: [], span: span(16, 19, 1) },
        exprBody: true,
        body: {
          kind: 'Binary',
          id: 6,
          op: '+',
          span: span(22, 58, 1),
          left: {
            kind: 'Perform',
            id: 7,
            span: span(22, 52, 1),
            effect: { kind: 'Name', id: 8, name: 'Ask', span: span(30, 33, 1) },
            op: { kind: 'Name', id: 9, name: 'ask', span: span(34, 37, 1) },
            args: [{ kind: 'StringLit', id: 10, value: 'n', span: span(38, 41, 1) }],
          },
          right: { kind: 'IntLit', id: 11, value: 1, raw: '1', span: span(55, 56, 1) },
        },
      },
    ],
  };

  it('converts AST nodes with categories, edge labels, and hover types', () => {
    const view = buildAstNodeView(sampleAst, 'main.fg', {
      7: { nodeId: 7, file: 'main.fg', span: span(22, 52, 1), type: 'Int' },
    });
    expect(view).not.toBeNull();
    expect(countAstNodes(view)).toBe(11);

    const fnDecl = view!.children[0]!;
    expect(fnDecl.kind).toBe('FnDecl');
    expect(fnDecl.detail).toBe('program');
    expect(fnDecl.category).toBe('decl');

    const body = fnDecl.children.find((c) => c.edgeLabel === 'body')!;
    const performNode = body.children.find((c) => c.edgeLabel === 'left')!;
    expect(performNode.kind).toBe('Perform');
    expect(performNode.detail).toBe('Ask.ask');
    expect(performNode.category).toBe('effect');
    expect(performNode.typeText).toBe('Int');
  });

  it('finds innermost AST node by offset and ancestor path', () => {
    const view = buildAstNodeView(sampleAst, 'main.fg')!;
    const hit = findAstNodeAtOffset(view, 39);
    expect(hit?.kind).toBe('StringLit');
    expect(hit?.id).toBe(10);

    const path = findAstPathById(view, 10);
    expect(path).toEqual([1, 2, 6, 7, 10]);

    const matches = searchAstNodes(view, 'Ask.ask');
    expect(matches.has(7)).toBe(true);
  });

  it('lays out a collision-free SVG diagram and respects collapsed subtrees', () => {
    const view = buildAstNodeView(sampleAst, 'main.fg')!;
    const full = layoutAstDiagram(view);
    expect(full.nodes).toHaveLength(11);
    expect(full.edges).toHaveLength(10);
    expect(full.width).toBeGreaterThan(200);
    expect(full.height).toBeGreaterThan(200);

    // Verify siblings on the same depth never horizontally overlap
    const byDepth = new Map<number, typeof full.nodes>();
    for (const n of full.nodes) {
      const list = byDepth.get(n.depth) ?? [];
      list.push(n);
      byDepth.set(n.depth, list);
    }
    for (const row of byDepth.values()) {
      const sorted = row.slice().sort((a, b) => a.x - b.x);
      for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1]!;
        const curr = sorted[i]!;
        expect(curr.x).toBeGreaterThanOrEqual(prev.x + prev.width);
      }
    }

    const collapsed = layoutAstDiagram(view, new Set([7]));
    expect(collapsed.nodes.length).toBeLessThan(full.nodes.length);
    const collapsedPerform = collapsed.nodes.find((n) => n.node.id === 7)!;
    expect(collapsedPerform.collapsed).toBe(true);
    expect(collapsedPerform.hiddenChildrenCount).toBe(3);
  });
});

describe('diffDisasmRows', () => {
  const row = (pc: number, op: string, operands = ''): DisasmRowView => ({
    pc,
    op,
    category: 'stack',
    operands,
    text: operands ? `${op} ${operands}` : op,
  });

  it('computes minimal LCS diff across constant folding pass despite shifted PCs', () => {
    const before = [
      row(0, 'CONST', '1'),
      row(1, 'CONST', '2'),
      row(2, 'ADD'),
      row(3, 'RET'),
    ];
    const after = [
      row(0, 'CONST', '3'),
      row(1, 'RET'),
    ];
    const res = diffDisasmRows(before, after);
    expect(res.changed).toBe(true);
    expect(res.removed).toBe(3);
    expect(res.added).toBe(1);
    expect(res.unchanged).toBe(1);
    expect(res.rows.map((r) => r.kind)).toEqual(['removed', 'removed', 'removed', 'added', 'equal']);
    expect(res.rows[4]!.before?.op).toBe('RET');
    expect(res.rows[4]!.after?.pc).toBe(1);
  });

  it('reports unchanged when sequences match', () => {
    const seq = [row(0, 'LOAD_LOCAL', '0'), row(1, 'RET')];
    const res = diffDisasmRows(seq, seq);
    expect(res.changed).toBe(false);
    expect(res.unchanged).toBe(2);
  });
});

describe('hmTrace', () => {
  const trace: InferenceStepView[] = [
    { id: 0, kind: 'bind', note: 'fn id(x)', subst: { t0: 't1' } },
    { id: 1, kind: 'unify', left: 't1', right: 'List[t2]', note: 'arg 1', subst: { t1: 'List[t2]' } },
    { id: 2, kind: 'unify', left: 't2', right: 'Int', note: 'element', subst: { t2: 'Int' } },
  ];

  it('accumulates transitive substitutions up to a given trace step', () => {
    const at1 = buildSubstitutionAtStep(trace, 1);
    expect(at1.find((e) => e.typeVar === 't0')?.resolvedTarget).toBe('List[t2]');
    expect(at1.find((e) => e.typeVar === 't1')?.isNewAtCurrentStep).toBe(true);
    expect(at1.find((e) => e.typeVar === 't0')?.isNewAtCurrentStep).toBe(false);

    const at2 = buildSubstitutionAtStep(trace, 2);
    expect(at2.find((e) => e.typeVar === 't0')?.resolvedTarget).toBe('List[Int]');
    expect(at2.find((e) => e.typeVar === 't1')?.resolvedTarget).toBe('List[Int]');
    expect(at2.find((e) => e.typeVar === 't2')?.isNewAtCurrentStep).toBe(true);
  });

  it('resolves cyclic substitutions safely without infinite looping', () => {
    const cyclic = new Map([
      ['t0', 't1'],
      ['t1', 't0'],
    ]);
    expect(applySubstToTypeString('t0', cyclic)).toBeTypeOf('string');
  });

  it('tokenizes polymorphic HM signatures accurately', () => {
    const toks = tokenizeTypeString('forall a. fn(List[a]) -> Int');
    expect(toks.some((t) => t.kind === 'forall' && t.text === 'forall')).toBe(true);
    expect(toks.some((t) => t.kind === 'ctor' && t.text === 'List')).toBe(true);
    expect(toks.some((t) => t.kind === 'tvar' && t.text === 'a')).toBe(true);
    expect(toks.some((t) => t.kind === 'arrow' && t.text === '->')).toBe(true);
    expect(toks.some((t) => t.kind === 'prim' && t.text === 'Int')).toBe(true);
  });
});
