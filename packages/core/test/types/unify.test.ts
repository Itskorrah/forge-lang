import { describe, expect, it } from 'vitest';
import { DUMMY_SPAN } from '../../src/span.js';
import { didYouMean, editDistance, suggestNames } from '../../src/types/suggest.js';
import {
  T_BOOL,
  T_ERROR,
  T_FLOAT,
  T_INT,
  T_NEVER,
  T_STRING,
  T_UNIT,
  formatScheme,
  formatType,
  tFn,
  tGen,
  tList,
  tMap,
  tNominal,
  tTuple,
} from '../../src/types/types.js';
import { TypeContext } from '../../src/types/unify.js';
import type { AdtDef, RecordTypeDef } from '../../src/types/types.js';

const origin = (context?: string, nodeId = 1) => ({
  file: 'test.fg',
  nodeId,
  span: DUMMY_SPAN,
  context,
});

describe('types & formatting', () => {
  it('formats primitive, compound, and polymorphic schemes idiomatically', () => {
    expect(formatType(T_INT)).toBe('Int');
    expect(formatType(tList(T_STRING))).toBe('List[String]');
    expect(formatType(tMap(T_STRING, T_INT))).toBe('Map[String, Int]');
    expect(formatType(tTuple([T_INT, T_BOOL]))).toBe('(Int, Bool)');
    expect(formatType(tFn([T_INT, T_FLOAT], T_UNIT))).toBe('fn(Int, Float) -> Unit');
    expect(
      formatScheme({
        vars: [{ id: 0, name: 'a', constraints: ['Num'] }],
        body: tFn([tGen(0, 'a')], tGen(0, 'a')),
      }),
    ).toBe('fn[a: Num](a) -> a');
    expect(
      formatScheme({
        vars: [{ id: 0, name: 'T', constraints: [] }],
        body: tNominal(1, 'Option', 'prelude.fg', [tGen(0, 'T')]),
      }),
    ).toBe('forall [T]. Option[T]');
  });
});

describe('suggest / didYouMean', () => {
  it('computes Damerau-Levenshtein distance including transpositions', () => {
    expect(editDistance('count', 'cuont')).toBe(1);
    expect(editDistance('area', 'area')).toBe(0);
    expect(editDistance('print', 'prnt')).toBe(1);
  });

  it('suggests close matches and prefers case-only fixes', () => {
    expect(didYouMean('some', ['Some', 'sum', 'sort'])).toBe('did you mean `Some`?');
    expect(didYouMean('cuont', ['count', 'add', 'map'])).toBe('did you mean `count`?');
    expect(suggestNames('zzzzz', ['count', 'add', 'map'])).toEqual([]);
  });
});

describe('TypeContext unification, occurs check, constraints, and trace', () => {
  it('unifies variables and propagates substitutions deeply', () => {
    const ctx = new TypeContext();
    const a = ctx.freshVar(1);
    const b = ctx.freshVar(1);

    expect(ctx.unify(tFn([a], tList(b)), tFn([T_INT], tList(T_STRING)), origin('call'))).toBe(true);
    expect(ctx.format(a)).toBe('Int');
    expect(ctx.format(b)).toBe('String');
    expect(ctx.diagnostics).toEqual([]);
    expect(ctx.trace.length).toBe(1);
    expect(ctx.trace[0]!.kind).toBe('unify');
    expect(ctx.trace[0]!.subst).toEqual({ '?t0': 'Int', '?t1': 'String' });
  });

  it('rejects infinite types via occurs check (E0302)', () => {
    const ctx = new TypeContext();
    const a = ctx.freshVar(1);
    const b = ctx.freshVar(1);

    expect(ctx.unify(a, tFn([a], b), origin('self-application'))).toBe(false);
    expect(ctx.diagnostics.length).toBe(1);
    expect(ctx.diagnostics[0]!.code).toBe('E0302');
    expect(ctx.diagnostics[0]!.message).toContain('infinite type');
  });

  it('produces human-friendly error messages with Int/Float hint', () => {
    const ctx = new TypeContext();
    expect(ctx.unify(T_INT, T_FLOAT, origin('in argument 2 of `add`'))).toBe(false);
    expect(ctx.diagnostics[0]!.code).toBe('E0301');
    expect(ctx.diagnostics[0]!.message).toBe('expected Int but found Float in argument 2 of `add`');
    expect(ctx.diagnostics[0]!.hint).toContain('to_float()');
  });

  it('absorbs TError without cascading or poisoning open type vars', () => {
    const ctx = new TypeContext();
    const a = ctx.freshVar(1);

    expect(ctx.unify(a, T_ERROR, origin('branch 1'))).toBe(true);
    expect(ctx.unify(a, T_INT, origin('branch 2'))).toBe(true);
    expect(ctx.format(a)).toBe('Int');
    expect(ctx.diagnostics).toEqual([]);
  });

  it('handles Never bottom type without poisoning open type vars', () => {
    const ctx = new TypeContext();
    const a = ctx.freshVar(1);

    expect(ctx.unify(a, T_NEVER, origin('then branch'))).toBe(true);
    expect(ctx.unify(a, T_STRING, origin('else branch'))).toBe(true);
    expect(ctx.format(a)).toBe('String');
    expect(ctx.diagnostics).toEqual([]);
  });

  it('enforces Num, Ord, Concat, MapKey, and recursive Eq constraints', () => {
    const ctx = new TypeContext();

    // Num: allows Int and Float, rejects String
    const n1 = ctx.freshVar(1);
    expect(ctx.addConstraint(n1, 'Num', origin('+'))).toBe(true);
    expect(ctx.unify(n1, T_FLOAT, origin('+'))).toBe(true);

    const n2 = ctx.freshVar(1);
    expect(ctx.addConstraint(n2, 'Num', origin('+'))).toBe(true);
    expect(ctx.unify(n2, T_STRING, origin('+'))).toBe(false);
    expect(ctx.diagnostics.at(-1)!.code).toBe('E0304');

    // Ord: allows String, rejects Bool
    expect(ctx.addConstraint(T_STRING, 'Ord', origin('<'))).toBe(true);
    expect(ctx.addConstraint(T_BOOL, 'Ord', origin('<'))).toBe(false);

    // Concat: allows String and List[Int], rejects Int
    expect(ctx.addConstraint(T_STRING, 'Concat', origin('++'))).toBe(true);
    expect(ctx.addConstraint(tList(T_INT), 'Concat', origin('++'))).toBe(true);
    expect(ctx.addConstraint(T_INT, 'Concat', origin('++'))).toBe(false);

    // MapKey: allows Int/String/Bool, rejects Float and List
    expect(ctx.addConstraint(T_INT, 'MapKey', origin('Map'))).toBe(true);
    expect(ctx.addConstraint(T_STRING, 'MapKey', origin('Map'))).toBe(true);
    expect(ctx.addConstraint(T_BOOL, 'MapKey', origin('Map'))).toBe(true);
    expect(ctx.addConstraint(T_FLOAT, 'MapKey', origin('Map'))).toBe(false);

    // Eq: rejects functions and structures containing functions, allows recursive ADTs of Int
    expect(ctx.addConstraint(tFn([T_INT], T_INT), 'Eq', origin('=='))).toBe(false);
    expect(ctx.addConstraint(tList(tFn([T_INT], T_INT)), 'Eq', origin('=='))).toBe(false);

    const listDefId = ctx.allocDefId();
    const listParamId = ctx.freshGenId();
    const listAdt: AdtDef = {
      kind: 'ADT',
      id: listDefId,
      name: 'MyList',
      module: 'test.fg',
      typeParams: [{ id: listParamId, name: 'T' }],
      variants: [
        { name: 'Nil', tagIndex: 0, fields: [], nodeId: 10, span: DUMMY_SPAN },
        {
          name: 'Cons',
          tagIndex: 1,
          fields: [tGen(listParamId, 'T'), tNominal(listDefId, 'MyList', 'test.fg', [tGen(listParamId, 'T')])],
          nodeId: 11,
          span: DUMMY_SPAN,
        },
      ],
      nodeId: 9,
      span: DUMMY_SPAN,
    };
    ctx.registerTypeDef(listAdt);

    expect(ctx.addConstraint(tNominal(listDefId, 'MyList', 'test.fg', [T_INT]), 'Eq', origin('=='))).toBe(true);
    expect(
      ctx.addConstraint(tNominal(listDefId, 'MyList', 'test.fg', [tFn([T_INT], T_INT)]), 'Eq', origin('==')),
    ).toBe(false);

    const recDefId = ctx.allocDefId();
    const recDef: RecordTypeDef = {
      kind: 'Record',
      id: recDefId,
      name: 'Callback',
      module: 'test.fg',
      typeParams: [],
      fields: [{ name: 'run', index: 0, type: tFn([T_INT], T_UNIT), nodeId: 21, span: DUMMY_SPAN }],
      nodeId: 20,
      span: DUMMY_SPAN,
    };
    ctx.registerTypeDef(recDef);
    expect(ctx.addConstraint(tNominal(recDefId, 'Callback', 'test.fg'), 'Eq', origin('=='))).toBe(false);
  });

  it('generalizes and instantiates with level-based escape prevention and constraint preservation', () => {
    const ctx = new TypeContext();
    // Outer var at level 1
    const outer = ctx.freshVar(1);
    // Inner var at level 2
    const inner = ctx.freshVar(2);
    ctx.addConstraint(inner, 'Num', origin('+'));

    // Unify outer with List[inner] -> inner's level drops to 1, must NOT generalize at outerLevel 1!
    ctx.unify(outer, tList(inner), origin('escape'));
    const escapedScheme = ctx.generalize(tFn([inner], inner), 1);
    expect(escapedScheme.vars.length).toBe(0);

    // Independent var at level 2 SHOULD generalize with its Num constraint
    const local = ctx.freshVar(2);
    ctx.addConstraint(local, 'Num', origin('+'));
    const polyScheme = ctx.generalize(
      tFn([local], local),
      1,
      new Set(),
      { file: 'test.fg', nodeId: 5, span: DUMMY_SPAN },
      'double',
    );
    expect(formatScheme(polyScheme)).toBe('fn[a: Num](a) -> a');

    // Instantiate twice at Int and Float
    const inst1 = ctx.instantiate(polyScheme, 1, { file: 'test.fg', nodeId: 6 }, 'double');
    const inst2 = ctx.instantiate(polyScheme, 1, { file: 'test.fg', nodeId: 7 }, 'double');
    expect(ctx.unify(inst1, tFn([T_INT], T_INT), origin('call 1'))).toBe(true);
    expect(ctx.unify(inst2, tFn([T_FLOAT], T_FLOAT), origin('call 2'))).toBe(true);
    expect(ctx.diagnostics).toEqual([]);
  });

  it('defaults remaining unconstrained Num vars to Int', () => {
    const ctx = new TypeContext();
    const x = ctx.freshVar(1);
    ctx.addConstraint(x, 'Num', origin('+'));
    ctx.defaultNumVars({ file: 'test.fg', nodeId: 10, span: DUMMY_SPAN });
    expect(ctx.format(x)).toBe('Int');
    expect(ctx.trace.some((s) => s.kind === 'default')).toBe(true);
  });

  it('keeps rigid type parameters non-unifiable with concrete types and generalizes them', () => {
    const ctx = new TypeContext();
    const T = ctx.freshRigid('T');
    expect(ctx.unify(T_INT, T, origin('return'))).toBe(false);
    expect(ctx.diagnostics[0]!.message).toContain('expected Int but found T');

    const scheme = ctx.generalize(tFn([T], T), 0, new Set([T.id]));
    expect(formatScheme(scheme)).toBe('fn[T](T) -> T');
  });
});
