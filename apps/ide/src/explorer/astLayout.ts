import type { Span } from '@forge/core';
import type { AstCategory, AstNodeView, HoverInfoView } from '../debugger/types';

// Duck-typed AST node input matching packages/core/src/syntax/ast.ts so the
// converter works seamlessly with both direct imports and structured-cloned ASTs.
interface RawAstNode {
  kind: string;
  id: number;
  span: Span;
  [key: string]: unknown;
}

const DECL_KINDS = new Set([
  'FnDecl',
  'TypeDecl',
  'VariantsDef',
  'Variant',
  'RecordDef',
  'FieldDef',
  'UseDecl',
  'Param',
]);

const EFFECT_KINDS = new Set([
  'EffectDecl',
  'EffectOp',
  'EffectOpParam',
  'Perform',
  'Handle',
  'HandlerClause',
  'ReturnClause',
  'Try',
]);

const STMT_KINDS = new Set(['LetStmt', 'AssignStmt', 'ExprStmt']);

const PATTERN_KINDS = new Set([
  'WildcardPat',
  'BindPat',
  'LitPat',
  'CtorPat',
  'TuplePat',
  'ListPat',
  'RecordPat',
  'FieldPat',
]);

const TYPE_KINDS = new Set(['NamedType', 'FnType', 'TupleType', 'UnitType']);

export function classifyAstKind(kind: string): AstCategory {
  if (kind === 'Module') return 'module';
  if (kind === 'Error') return 'error';
  if (kind === 'Name') return 'name';
  if (EFFECT_KINDS.has(kind)) return 'effect';
  if (DECL_KINDS.has(kind)) return 'decl';
  if (STMT_KINDS.has(kind)) return 'stmt';
  if (PATTERN_KINDS.has(kind)) return 'pattern';
  if (TYPE_KINDS.has(kind)) return 'type';
  return 'expr';
}

function asNode(v: unknown): RawAstNode | null {
  if (v && typeof v === 'object' && typeof (v as RawAstNode).kind === 'string' && typeof (v as RawAstNode).id === 'number') {
    return v as RawAstNode;
  }
  return null;
}

function asNodeArray(v: unknown): RawAstNode[] {
  if (!Array.isArray(v)) return [];
  const out: RawAstNode[] = [];
  for (const x of v) {
    const n = asNode(x);
    if (n) out.push(n);
  }
  return out;
}

function nameText(v: unknown): string | undefined {
  const n = asNode(v);
  if (n && typeof n.name === 'string') return n.name;
  if (typeof v === 'string') return v;
  return undefined;
}

function summarizeNode(n: RawAstNode): string | undefined {
  switch (n.kind) {
    case 'Module':
      return typeof n.file === 'string' ? n.file : undefined;
    case 'Name':
    case 'Ident':
    case 'BindPat':
      return typeof n.name === 'string' ? n.name : undefined;
    case 'IntLit':
    case 'FloatLit':
      return typeof n.raw === 'string' ? n.raw : String(n.value ?? '');
    case 'StringLit': {
      const s = typeof n.value === 'string' ? n.value : '';
      const truncated = s.length > 24 ? `${s.slice(0, 21)}...` : s;
      return JSON.stringify(truncated);
    }
    case 'InterpString': {
      const exprs = asNodeArray(n.exprs);
      return `${exprs.length} expr${exprs.length === 1 ? '' : 's'}`;
    }
    case 'BoolLit':
      return String(Boolean(n.value));
    case 'UnitLit':
    case 'UnitType':
      return '()';
    case 'WildcardPat':
      return '_';
    case 'FnDecl':
      return nameText(n.name);
    case 'TypeDecl':
    case 'Variant':
    case 'FieldDef':
    case 'EffectDecl':
    case 'EffectOp':
    case 'Param':
    case 'Field':
    case 'FieldInit':
    case 'FieldPat':
      return nameText(n.name);
    case 'LetStmt':
      return n.mutable ? 'var' : 'let';
    case 'Unary':
    case 'Binary':
      return typeof n.op === 'string' ? n.op : undefined;
    case 'Pipe':
      return '|>';
    case 'Perform':
    case 'HandlerClause': {
      const eff = nameText(n.effect);
      const op = nameText(n.op);
      return eff && op ? `${eff}.${op}` : eff ?? op;
    }
    case 'Try': {
      const catchName = nameText(n.catchName);
      return catchName ? `catch ${catchName}` : 'try';
    }
    case 'UseDecl': {
      const path = asNodeArray(n.path).map((p) => nameText(p) ?? '').filter(Boolean);
      return path.join('.');
    }
    case 'RecordLit':
    case 'RecordPat': {
      const q = nameText(n.qualifier);
      const t = nameText(n.typeName);
      return q && t ? `${q}.${t}` : t;
    }
    case 'CtorPat':
    case 'NamedType': {
      const q = nameText(n.qualifier);
      const t = nameText(n.name);
      return q && t ? `${q}.${t}` : t;
    }
    default:
      return undefined;
  }
}

interface LabeledChild {
  edgeLabel: string;
  node: RawAstNode;
}

function labeledChildren(n: RawAstNode): LabeledChild[] {
  const out: LabeledChild[] = [];
  const one = (edgeLabel: string, v: unknown) => {
    const child = asNode(v);
    if (child) out.push({ edgeLabel, node: child });
  };
  const many = (prefix: string, v: unknown) => {
    const arr = asNodeArray(v);
    for (let i = 0; i < arr.length; i++) {
      out.push({ edgeLabel: arr.length === 1 ? prefix : `${prefix}[${i}]`, node: arr[i]! });
    }
  };

  switch (n.kind) {
    case 'Module':
      many('item', n.items);
      break;
    case 'UseDecl':
      many('path', n.path);
      many('import', n.imports);
      break;
    case 'Param':
      one('name', n.name);
      one('type', n.type);
      break;
    case 'FnDecl':
      one('name', n.name);
      many('typeParam', n.typeParams);
      many('param', n.params);
      one('ret', n.returnType);
      one('body', n.body);
      break;
    case 'TypeDecl':
      one('name', n.name);
      many('typeParam', n.typeParams);
      one('def', n.def);
      break;
    case 'VariantsDef':
      many('variant', n.variants);
      break;
    case 'Variant':
      one('name', n.name);
      many('field', n.fields);
      break;
    case 'RecordDef':
      many('field', n.fields);
      break;
    case 'FieldDef':
      one('name', n.name);
      one('type', n.type);
      break;
    case 'EffectDecl':
      one('name', n.name);
      many('typeParam', n.typeParams);
      many('op', n.ops);
      break;
    case 'EffectOp':
      one('name', n.name);
      many('typeParam', n.typeParams);
      many('param', n.params);
      one('ret', n.returnType);
      break;
    case 'EffectOpParam':
      one('name', n.name);
      one('type', n.type);
      break;
    case 'LetStmt':
      one('pat', n.pattern);
      one('type', n.type);
      one('value', n.value);
      break;
    case 'AssignStmt':
      one('target', n.target);
      one('value', n.value);
      break;
    case 'ExprStmt':
      one('expr', n.expr);
      break;
    case 'InterpString':
      many('expr', n.exprs);
      break;
    case 'ListLit':
    case 'TupleLit':
    case 'TuplePat':
    case 'TupleType':
      many('el', n.elements);
      break;
    case 'RecordLit':
      one('qual', n.qualifier);
      one('type', n.typeName);
      many('field', n.fields);
      break;
    case 'FieldInit':
      one('name', n.name);
      if (!n.shorthand) one('value', n.value);
      break;
    case 'RecordUpdate':
      one('base', n.base);
      many('field', n.fields);
      break;
    case 'Field':
      one('target', n.target);
      one('name', n.name);
      break;
    case 'Call':
      one('callee', n.callee);
      many('arg', n.args);
      break;
    case 'Unary':
      one('operand', n.operand);
      break;
    case 'Binary':
      one('left', n.left);
      one('right', n.right);
      break;
    case 'Pipe':
      one('value', n.value);
      one('target', n.target);
      break;
    case 'If':
      one('cond', n.cond);
      one('then', n.then);
      one('else', n.elseBranch);
      break;
    case 'Match':
      one('scrutinee', n.scrutinee);
      many('arm', n.arms);
      break;
    case 'MatchArm':
      one('pat', n.pattern);
      one('guard', n.guard);
      one('body', n.body);
      break;
    case 'Block':
      many('stmt', n.stmts);
      one('tail', n.tail);
      break;
    case 'Lambda':
      many('param', n.params);
      one('ret', n.returnType);
      one('body', n.body);
      break;
    case 'Perform':
      one('effect', n.effect);
      one('op', n.op);
      many('arg', n.args);
      break;
    case 'Handle':
      one('body', n.body);
      many('clause', n.clauses);
      one('return', n.returnClause);
      break;
    case 'HandlerClause':
      one('effect', n.effect);
      one('op', n.op);
      many('param', n.params);
      one('body', n.body);
      break;
    case 'ReturnClause':
      one('param', n.param);
      one('body', n.body);
      break;
    case 'Try':
      one('body', n.body);
      one('catch', n.catchName);
      one('handler', n.handler);
      break;
    case 'While':
      one('cond', n.cond);
      one('body', n.body);
      break;
    case 'For':
      one('pat', n.pattern);
      one('iter', n.iterable);
      one('body', n.body);
      break;
    case 'LitPat':
      one('value', n.value);
      break;
    case 'CtorPat':
      one('qual', n.qualifier);
      one('name', n.name);
      many('arg', n.args);
      break;
    case 'ListPat':
      many('el', n.elements);
      one('rest', n.rest);
      break;
    case 'RecordPat':
      one('qual', n.qualifier);
      one('type', n.typeName);
      many('field', n.fields);
      break;
    case 'FieldPat':
      one('name', n.name);
      if (!n.shorthand) one('pat', n.pattern);
      break;
    case 'NamedType':
      one('qual', n.qualifier);
      one('name', n.name);
      many('arg', n.args);
      break;
    case 'FnType':
      many('typeParam', n.typeParams);
      many('param', n.params);
      one('ret', n.ret);
      break;
    default:
      break;
  }

  return out;
}

/**
 * Converts a `@forge/core` AST node tree into an `AstNodeView` enriched with
 * parent edge labels, categories, concise summaries, and inferred type strings.
 */
export function buildAstNodeView(
  raw: unknown,
  file: string,
  hoverByNodeId?: Record<number, HoverInfoView>,
  edgeLabel?: string,
): AstNodeView | null {
  const n = asNode(raw);
  if (!n) return null;
  const hover = hoverByNodeId?.[n.id];
  const children = labeledChildren(n)
    .map((c) => buildAstNodeView(c.node, file, hoverByNodeId, c.edgeLabel))
    .filter((c): c is AstNodeView => c !== null);

  return {
    id: n.id,
    kind: n.kind,
    category: classifyAstKind(n.kind),
    label: n.kind,
    detail: summarizeNode(n),
    edgeLabel,
    file,
    span: n.span,
    typeText: hover?.type,
    children,
  };
}

/** Total node count in an AST view subtree. */
export function countAstNodes(root: AstNodeView | null): number {
  if (!root) return 0;
  let total = 0;
  const stack: AstNodeView[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    total++;
    for (const c of cur.children) stack.push(c);
  }
  return total;
}

/** Finds the innermost AST node whose span contains `offset`. */
export function findAstNodeAtOffset(root: AstNodeView | null, offset: number): AstNodeView | null {
  if (!root) return null;
  let best: AstNodeView | null = null;
  const visit = (n: AstNodeView) => {
    if (offset < n.span.start || offset > n.span.end) return;
    if (!best || n.span.end - n.span.start <= best.span.end - best.span.start) {
      best = n;
    }
    for (const c of n.children) visit(c);
  };
  visit(root);
  return best;
}

/** Returns the list of node ids from `root` down to `targetId` (inclusive), or `null`. */
export function findAstPathById(root: AstNodeView | null, targetId: number): number[] | null {
  if (!root) return null;
  if (root.id === targetId) return [root.id];
  for (const c of root.children) {
    const sub = findAstPathById(c, targetId);
    if (sub) return [root.id, ...sub];
  }
  return null;
}

/** Collects all node ids that match a search query (matches kind, detail, typeText, or #id). */
export function searchAstNodes(root: AstNodeView | null, query: string): Set<number> {
  const matches = new Set<number>();
  const q = query.trim().toLowerCase();
  if (!root || !q) return matches;
  const stack: AstNodeView[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const hay = `${cur.kind} ${cur.detail ?? ''} ${cur.typeText ?? ''} #${cur.id}`.toLowerCase();
    if (hay.includes(q)) matches.add(cur.id);
    for (const c of cur.children) stack.push(c);
  }
  return matches;
}

// ---------------------------------------------------------------- SVG Tidy-Tree Layout

export interface AstDiagramNode {
  node: AstNodeView;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  collapsed: boolean;
  hiddenChildrenCount: number;
}

export interface AstDiagramEdge {
  fromId: number;
  toId: number;
  label?: string;
  path: string;
  labelX: number;
  labelY: number;
}

export interface AstDiagramLayout {
  nodes: AstDiagramNode[];
  edges: AstDiagramEdge[];
  width: number;
  height: number;
}

const NODE_HEIGHT = 42;
const H_GAP = 18;
const V_GAP = 54;
const PADDING = 24;

function measureNodeWidth(n: AstNodeView): number {
  const mainLen = n.label.length + (n.detail ? n.detail.length + 2 : 0);
  const typeLen = n.typeText ? Math.min(n.typeText.length, 24) : 0;
  const chars = Math.max(mainLen, typeLen, 8);
  return Math.max(92, Math.min(230, chars * 7.2 + 26));
}

interface SubtreeBox {
  node: AstNodeView;
  width: number;
  height: number;
  subtreeWidth: number;
  depth: number;
  collapsed: boolean;
  children: SubtreeBox[];
}

function buildSubtreeBox(
  node: AstNodeView,
  depth: number,
  collapsedIds: ReadonlySet<number>,
): SubtreeBox {
  const width = measureNodeWidth(node);
  const collapsed = collapsedIds.has(node.id) && node.children.length > 0;
  const childBoxes = collapsed
    ? []
    : node.children.map((c) => buildSubtreeBox(c, depth + 1, collapsedIds));

  const childrenTotalWidth =
    childBoxes.length === 0
      ? 0
      : childBoxes.reduce((acc, c) => acc + c.subtreeWidth, 0) +
        H_GAP * (childBoxes.length - 1);

  return {
    node,
    width,
    height: NODE_HEIGHT,
    subtreeWidth: Math.max(width, childrenTotalWidth),
    depth,
    collapsed,
    children: childBoxes,
  };
}

/**
 * Computes a deterministic, collision-free top-down SVG tree layout for an AST.
 */
export function layoutAstDiagram(
  root: AstNodeView | null,
  collapsedIds: ReadonlySet<number> = new Set(),
): AstDiagramLayout {
  if (!root) return { nodes: [], edges: [], width: 0, height: 0 };

  const tree = buildSubtreeBox(root, 0, collapsedIds);
  const nodes: AstDiagramNode[] = [];
  const edges: AstDiagramEdge[] = [];
  let maxX = 0;
  let maxY = 0;

  const place = (box: SubtreeBox, leftX: number) => {
    const centerX = leftX + box.subtreeWidth / 2;
    const x = centerX - box.width / 2;
    const y = PADDING + box.depth * (NODE_HEIGHT + V_GAP);

    nodes.push({
      node: box.node,
      x,
      y,
      width: box.width,
      height: box.height,
      depth: box.depth,
      collapsed: box.collapsed,
      hiddenChildrenCount: box.collapsed ? box.node.children.length : 0,
    });

    if (x + box.width > maxX) maxX = x + box.width;
    if (y + box.height > maxY) maxY = y + box.height;

    if (box.children.length === 0) return;

    const childrenWidth =
      box.children.reduce((acc, c) => acc + c.subtreeWidth, 0) +
      H_GAP * (box.children.length - 1);
    let cursorX = centerX - childrenWidth / 2;

    for (const child of box.children) {
      const childCenterX = cursorX + child.subtreeWidth / 2;
      const childTopY = PADDING + child.depth * (NODE_HEIGHT + V_GAP);
      const startX = centerX;
      const startY = y + box.height;
      const midY = startY + (childTopY - startY) * 0.5;
      const path = `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${startX.toFixed(1)} ${midY.toFixed(1)}, ${childCenterX.toFixed(1)} ${midY.toFixed(1)}, ${childCenterX.toFixed(1)} ${childTopY.toFixed(1)}`;

      edges.push({
        fromId: box.node.id,
        toId: child.node.id,
        label: child.node.edgeLabel,
        path,
        labelX: (startX + childCenterX) / 2,
        labelY: midY - 4,
      });

      place(child, cursorX);
      cursorX += child.subtreeWidth + H_GAP;
    }
  };

  place(tree, PADDING);

  return {
    nodes,
    edges,
    width: Math.ceil(maxX + PADDING),
    height: Math.ceil(maxY + PADDING),
  };
}
