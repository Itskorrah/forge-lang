import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

export interface FileDirectives {
  maxSteps?: number;
  maxHeap?: number;
  maxDepth?: number;
  seed?: number;
  stdin?: string;
}

export interface LoadedProject {
  files: Record<string, string>;
  entry: string;
  rootDir: string;
  entryAbsPath: string;
  directives: FileDirectives;
}

const USE_RE = /^\s*use\s+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)(?:\.\{[^}]*\})?/gm;

/**
 * Parse top-of-file test/run directives from comments such as:
 *   // @max-steps: 500
 *   // @max-heap: 100
 *   // @max-depth: 16
 *   // @seed: 42
 *   // @stdin: Alice\n10
 */
export function parseDirectives(source: string): FileDirectives {
  const out: FileDirectives = {};
  const lines = source.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === '') continue;
    if (!line.startsWith('//')) break;
    const m = /^\/\/\s*@([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const val = m[2]!.trim();
    switch (key) {
      case 'max-steps':
      case 'maxsteps': {
        const n = Number(val);
        if (Number.isFinite(n) && n >= 0) out.maxSteps = Math.floor(n);
        break;
      }
      case 'max-heap':
      case 'maxheap': {
        const n = Number(val);
        if (Number.isFinite(n) && n >= 0) out.maxHeap = Math.floor(n);
        break;
      }
      case 'max-depth':
      case 'maxdepth': {
        const n = Number(val);
        if (Number.isFinite(n) && n >= 0) out.maxDepth = Math.floor(n);
        break;
      }
      case 'seed': {
        const n = Number(val);
        if (Number.isFinite(n)) out.seed = Math.floor(n);
        break;
      }
      case 'stdin': {
        out.stdin = unescapeDirectiveString(val);
        break;
      }
    }
  }
  return out;
}

function unescapeDirectiveString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\r/g, '\r')
    .replace(/\\\\/g, '\\');
}

function toPosixPath(p: string): string {
  return sep === '\\' ? p.replace(/\\/g, '/') : p;
}

/**
 * Extract module path segments referenced by `use` declarations in FORGE source.
 * Strips line/block comments first to avoid false matches in comments.
 */
export function extractUsePaths(source: string): string[][] {
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  const paths: string[][] = [];
  USE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = USE_RE.exec(stripped)) !== null) {
    paths.push(match[1]!.split('.'));
  }
  return paths;
}

/**
 * Host-side file loader for `forge run`, `forge check`, etc.
 * Loads the entry `.fg` file and recursively loads any local modules referenced
 * by `use` statements (checking current file's directory first, then entry root).
 * FORGE programs themselves never receive filesystem access.
 */
export function loadEntryFile(filePath: string, cwd: string = process.cwd()): LoadedProject {
  const entryAbsPath = resolve(cwd, filePath);
  if (!existsSync(entryAbsPath)) {
    throw new Error(`File not found: ${filePath}`);
  }
  const st = statSync(entryAbsPath);
  if (!st.isFile()) {
    throw new Error(`Not a file: ${filePath}`);
  }

  const rootDir = dirname(entryAbsPath);
  const entryKey = toPosixPath(relative(rootDir, entryAbsPath));
  const files: Record<string, string> = {};
  const queue: Array<{ key: string; absPath: string }> = [{ key: entryKey, absPath: entryAbsPath }];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur.key)) continue;
    visited.add(cur.key);

    const src = readFileSync(cur.absPath, 'utf8');
    files[cur.key] = src;

    const curDir = dirname(cur.absPath);
    for (const segs of extractUsePaths(src)) {
      const relMod = segs.join('/') + '.fg';
      const candidates = [
        resolve(curDir, relMod),
        resolve(rootDir, relMod),
      ];
      for (const cand of candidates) {
        // Stay within rootDir so imports don't accidentally traverse up outside project
        const relFromRoot = relative(rootDir, cand);
        if (relFromRoot.startsWith('..') || relFromRoot.startsWith('/')) continue;
        if (existsSync(cand) && statSync(cand).isFile()) {
          const key = toPosixPath(relFromRoot);
          if (!visited.has(key)) {
            queue.push({ key, absPath: cand });
          }
          break;
        }
      }
    }
  }

  const entrySource = files[entryKey]!;
  return {
    files,
    entry: entryKey,
    rootDir,
    entryAbsPath,
    directives: parseDirectives(entrySource),
  };
}

/**
 * Load all `.fg` files in a directory tree (used for multi-file module conformance tests).
 */
export function loadDirectoryProject(
  dirPath: string,
  entryFile: string = 'main.fg',
): LoadedProject {
  const rootDir = resolve(dirPath);
  const files: Record<string, string> = {};

  function walk(cur: string): void {
    const entries = readdirSync(cur, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const e of entries) {
      const full = join(cur, e.name);
      if (e.isDirectory()) {
        walk(full);
      } else if (e.isFile() && e.name.endsWith('.fg')) {
        const key = toPosixPath(relative(rootDir, full));
        files[key] = readFileSync(full, 'utf8');
      }
    }
  }

  walk(rootDir);
  if (!(entryFile in files)) {
    throw new Error(`Entry file ${entryFile} not found in ${dirPath}`);
  }
  return {
    files,
    entry: entryFile,
    rootDir,
    entryAbsPath: join(rootDir, entryFile),
    directives: parseDirectives(files[entryFile]!),
  };
}

/**
 * Collect `.fg` files from a list of file/directory paths (used by `forge fmt`).
 */
export function collectForgeFiles(paths: string[], cwd: string = process.cwd()): string[] {
  const out: string[] = [];
  function walk(target: string): void {
    const st = statSync(target);
    if (st.isFile()) {
      out.push(target);
      return;
    }
    if (st.isDirectory()) {
      const entries = readdirSync(target, { withFileTypes: true }).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      );
      for (const e of entries) {
        if (e.name === 'node_modules' || e.name === '.git' || e.name === 'dist') continue;
        const full = join(target, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.isFile() && e.name.endsWith('.fg')) out.push(full);
      }
    }
  }
  for (const p of paths) {
    const abs = resolve(cwd, p);
    if (!existsSync(abs)) {
      throw new Error(`Path not found: ${p}`);
    }
    walk(abs);
  }
  return out;
}
