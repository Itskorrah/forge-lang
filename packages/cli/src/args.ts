export interface ParsedFlags {
  positional: string[];
  booleans: Record<string, boolean>;
  values: Record<string, string>;
}

const VALUE_FLAGS = new Set([
  'max-steps',
  'max-heap',
  'max-depth',
  'seed',
  'stdin',
  'stdin-file',
  'filter',
  'iterations',
  'warmup',
  'out',
  'size',
]);

const BOOL_FLAGS = new Set([
  'check',
  'write',
  'w',
  'json',
  'verbose',
  'v',
  'fail-fast',
  'no-opt',
  'opt',
  'compare-opt',
  'passes',
  'trivia',
  'stats',
  'conformance',
  'examples',
  'help',
  'h',
  'version',
  'V',
  'no-color',
]);

export function parseArgs(argv: readonly string[]): { ok: true; flags: ParsedFlags } | { ok: false; error: string } {
  const positional: string[] = [];
  const booleans: Record<string, boolean> = {};
  const values: Record<string, string> = {};

  let stopFlags = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (stopFlags) {
      positional.push(arg);
      continue;
    }
    if (arg === '--') {
      stopFlags = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const eq = body.indexOf('=');
      if (eq !== -1) {
        const name = body.slice(0, eq);
        const val = body.slice(eq + 1);
        if (!VALUE_FLAGS.has(name)) {
          return { ok: false, error: `Unknown or non-value option: --${name}` };
        }
        values[name] = val;
      } else if (VALUE_FLAGS.has(body)) {
        const next = argv[i + 1];
        if (next === undefined) {
          return { ok: false, error: `Option --${body} requires a value` };
        }
        values[body] = next;
        i++;
      } else if (BOOL_FLAGS.has(body)) {
        booleans[body] = true;
      } else {
        return { ok: false, error: `Unknown option: --${body}` };
      }
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      const short = arg.slice(1);
      if (BOOL_FLAGS.has(short)) {
        booleans[short] = true;
      } else {
        return { ok: false, error: `Unknown short option: -${short}` };
      }
      continue;
    }
    positional.push(arg);
  }

  return { ok: true, flags: { positional, booleans, values } };
}

export function parsePositiveIntFlag(
  values: Record<string, string>,
  name: string,
  allowZero = false,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const raw = values[name];
  if (raw === undefined) return { ok: true, value: undefined };
  const n = Number(raw);
  if (!Number.isInteger(n) || (allowZero ? n < 0 : n <= 0)) {
    return {
      ok: false,
      error: `Invalid value for --${name}: expected ${allowZero ? 'non-negative' : 'positive'} integer, got ${JSON.stringify(raw)}`,
    };
  }
  return { ok: true, value: n };
}

export function parseIntFlag(
  values: Record<string, string>,
  name: string,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const raw = values[name];
  if (raw === undefined) return { ok: true, value: undefined };
  const n = Number(raw);
  if (!Number.isInteger(n)) {
    return {
      ok: false,
      error: `Invalid value for --${name}: expected integer, got ${JSON.stringify(raw)}`,
    };
  }
  return { ok: true, value: n };
}
