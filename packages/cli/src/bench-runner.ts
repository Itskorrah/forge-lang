import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { CoreApi, RunOptions } from './core-bridge.js';
import { loadEntryFile } from './loader.js';
import { findRepoRoot } from './suite.js';

export interface BenchmarkMetric {
  name: string;
  file: string;
  mode: 'optimized' | 'unoptimized';
  ok: boolean;
  error?: string;
  iterations: number;
  compileMs: { median: number; min: number; max: number; mean: number };
  runMs: { median: number; min: number; max: number; mean: number };
  steps: number;
  maxDepth: number;
  heap: number;
  nodeHeapUsedDeltaBytes: number;
  nodeRssBytes: number;
  sourceBytes: number;
  sourceLines: number;
  stdoutPreview?: string;
}

export interface BenchmarkReport {
  timestamp: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  iterations: number;
  warmup: number;
  benchmarks: BenchmarkMetric[];
}

export interface BenchRunConfig {
  paths?: string[];
  iterations?: number;
  warmup?: number;
  optimize?: boolean;
  compareOpt?: boolean;
  filter?: string;
  outPath?: string;
  includeLargeCompile?: boolean;
  largeCompileFns?: number;
}

function summarizeNumbers(xs: number[]): { median: number; min: number; max: number; mean: number } {
  if (xs.length === 0) return { median: 0, min: 0, max: 0, mean: 0 };
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    median: round3(median),
    min: round3(sorted[0]!),
    max: round3(sorted[sorted.length - 1]!),
    mean: round3(sum / sorted.length),
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Generates a large valid FORGE source file deterministically for compile-time benchmarking.
 */
export function generateLargeCompileSource(numFunctions = 250): string {
  const lines: string[] = [
    '// Auto-generated large FORGE source file for compile-time benchmarking',
    'type BenchRec = { a: Int, b: Int, c: Int }',
    'type BenchChoice = | Left(Int) | Right(Int)',
    '',
  ];
  for (let i = 0; i < numFunctions; i++) {
    const prevCall = i > 0 ? `f_${i - 1}(x - 1)` : 'x + 1';
    lines.push(
      `fn f_${i}(x: Int) -> Int {`,
      `  let r = BenchRec { a: x + ${i}, b: x * 2 + 1, c: ${i % 17} }`,
      `  let tag = if x % 2 == 0 { Left(r.a + r.c) } else { Right(r.b - r.c) }`,
      `  let v = match tag {`,
      `    Left(n) => n + ${(i % 7) + 1},`,
      `    Right(n) => n - ${(i % 5) + 1},`,
      `  }`,
      `  if x <= 0 { v } else { (v + ${prevCall}) % 1000003 }`,
      `}`,
      '',
    );
  }
  lines.push(`let result = f_${numFunctions - 1}(8)`);
  lines.push('print(result)');
  return lines.join('\n') + '\n';
}

export function discoverBenchmarkFiles(repoRoot: string, paths?: string[]): Array<{ name: string; file: string; files: Record<string, string>; entry: string; runOpts: RunOptions }> {
  const targets: string[] = [];
  if (paths && paths.length > 0) {
    for (const p of paths) {
      const abs = resolve(p);
      if (!existsSync(abs)) throw new Error(`Benchmark path not found: ${p}`);
      if (abs.endsWith('.fg')) targets.push(abs);
      else {
        for (const e of readdirSync(abs).sort()) {
          if (e.endsWith('.fg')) targets.push(join(abs, e));
        }
      }
    }
  } else {
    const benchDir = join(repoRoot, 'bench');
    if (existsSync(benchDir)) {
      for (const e of readdirSync(benchDir).sort()) {
        if (e.endsWith('.fg')) targets.push(join(benchDir, e));
      }
    }
  }

  return targets.map((abs) => {
    const loaded = loadEntryFile(abs, repoRoot);
    return {
      name: basename(abs, '.fg'),
      file: abs,
      files: loaded.files,
      entry: loaded.entry,
      runOpts: {
        ...(loaded.directives.maxSteps !== undefined ? { maxSteps: loaded.directives.maxSteps } : { maxSteps: 5_000_000 }),
        ...(loaded.directives.maxHeap !== undefined ? { maxHeap: loaded.directives.maxHeap } : { maxHeap: 2_000_000 }),
        ...(loaded.directives.maxDepth !== undefined ? { maxDepth: loaded.directives.maxDepth } : {}),
        ...(loaded.directives.seed !== undefined ? { seed: loaded.directives.seed } : { seed: 42 }),
        ...(loaded.directives.stdin !== undefined ? { stdin: loaded.directives.stdin } : {}),
      },
    };
  });
}

function measureSingle(
  api: CoreApi,
  item: { name: string; file: string; files: Record<string, string>; entry: string; runOpts: RunOptions },
  mode: 'optimized' | 'unoptimized',
  iterations: number,
  warmup: number,
): BenchmarkMetric {
  const src = item.files[item.entry] ?? '';
  const sourceBytes = Buffer.byteLength(src, 'utf8');
  const sourceLines = src.split('\n').length;

  if (typeof api.compile !== 'function' || typeof api.run !== 'function') {
    return {
      name: item.name,
      file: item.file,
      mode,
      ok: false,
      error: '@forge/core does not export compile() and run() yet.',
      iterations,
      compileMs: summarizeNumbers([]),
      runMs: summarizeNumbers([]),
      steps: 0,
      maxDepth: 0,
      heap: 0,
      nodeHeapUsedDeltaBytes: 0,
      nodeRssBytes: process.memoryUsage().rss,
      sourceBytes,
      sourceLines,
    };
  }

  const opts: RunOptions = {
    ...item.runOpts,
    optimize: mode === 'optimized',
    noOptimize: mode === 'unoptimized',
  };

  for (let w = 0; w < warmup; w++) {
    const c = api.compile(item.files, item.entry, opts);
    if (!c.ok) {
      return {
        name: item.name,
        file: item.file,
        mode,
        ok: false,
        error: c.diagnostics.map((d) => `[${d.code}] ${d.message}`).join('; '),
        iterations,
        compileMs: summarizeNumbers([]),
        runMs: summarizeNumbers([]),
        steps: 0,
        maxDepth: 0,
        heap: 0,
        nodeHeapUsedDeltaBytes: 0,
        nodeRssBytes: process.memoryUsage().rss,
        sourceBytes,
        sourceLines,
      };
    }
    const r = api.run(item.files, item.entry, opts);
    if (!r.ok) {
      return {
        name: item.name,
        file: item.file,
        mode,
        ok: false,
        error: r.error ? `[${r.error.code}] ${r.error.kind}: ${r.error.message}` : 'Runtime failure',
        iterations,
        compileMs: summarizeNumbers([]),
        runMs: summarizeNumbers([]),
        steps: r.stats?.steps ?? 0,
        maxDepth: r.stats?.maxDepth ?? 0,
        heap: r.stats?.heap ?? 0,
        nodeHeapUsedDeltaBytes: 0,
        nodeRssBytes: process.memoryUsage().rss,
        sourceBytes,
        sourceLines,
      };
    }
  }

  const compileTimes: number[] = [];
  const runTimes: number[] = [];
  let lastSteps = 0;
  let lastMaxDepth = 0;
  let lastHeap = 0;
  let lastStdout = '';

  const memBefore = process.memoryUsage().heapUsed;
  for (let i = 0; i < iterations; i++) {
    const tc0 = performance.now();
    const c = api.compile(item.files, item.entry, opts);
    const tc1 = performance.now();
    if (!c.ok) {
      return {
        name: item.name,
        file: item.file,
        mode,
        ok: false,
        error: c.diagnostics.map((d) => `[${d.code}] ${d.message}`).join('; '),
        iterations: i,
        compileMs: summarizeNumbers(compileTimes),
        runMs: summarizeNumbers(runTimes),
        steps: lastSteps,
        maxDepth: lastMaxDepth,
        heap: lastHeap,
        nodeHeapUsedDeltaBytes: process.memoryUsage().heapUsed - memBefore,
        nodeRssBytes: process.memoryUsage().rss,
        sourceBytes,
        sourceLines,
      };
    }
    compileTimes.push(tc1 - tc0);

    const tr0 = performance.now();
    const r = api.run(item.files, item.entry, opts);
    const tr1 = performance.now();
    if (!r.ok) {
      return {
        name: item.name,
        file: item.file,
        mode,
        ok: false,
        error: r.error ? `[${r.error.code}] ${r.error.kind}: ${r.error.message}` : 'Runtime failure',
        iterations: i,
        compileMs: summarizeNumbers(compileTimes),
        runMs: summarizeNumbers(runTimes),
        steps: r.stats?.steps ?? 0,
        maxDepth: r.stats?.maxDepth ?? 0,
        heap: r.stats?.heap ?? 0,
        nodeHeapUsedDeltaBytes: process.memoryUsage().heapUsed - memBefore,
        nodeRssBytes: process.memoryUsage().rss,
        sourceBytes,
        sourceLines,
      };
    }
    // Prefer VM-reported runMs if provided (excludes re-compile time inside run())
    runTimes.push(r.stats?.runMs !== undefined ? r.stats.runMs : tr1 - tr0);
    lastSteps = r.stats?.steps ?? 0;
    lastMaxDepth = r.stats?.maxDepth ?? 0;
    lastHeap = r.stats?.heap ?? 0;
    lastStdout = r.stdout.trim().slice(0, 80);
  }
  const memAfter = process.memoryUsage();

  return {
    name: item.name,
    file: item.file,
    mode,
    ok: true,
    iterations,
    compileMs: summarizeNumbers(compileTimes),
    runMs: summarizeNumbers(runTimes),
    steps: lastSteps,
    maxDepth: lastMaxDepth,
    heap: lastHeap,
    nodeHeapUsedDeltaBytes: Math.max(0, memAfter.heapUsed - memBefore),
    nodeRssBytes: memAfter.rss,
    sourceBytes,
    sourceLines,
    stdoutPreview: lastStdout,
  };
}

export function runBenchmarks(api: CoreApi, config: BenchRunConfig = {}): { report: BenchmarkReport; savedPath?: string } {
  const repoRoot = findRepoRoot();
  const iterations = config.iterations ?? 5;
  const warmup = config.warmup ?? 1;

  const items = discoverBenchmarkFiles(repoRoot, config.paths);
  if (config.includeLargeCompile !== false && (!config.paths || config.paths.length === 0)) {
    const genSrc = generateLargeCompileSource(config.largeCompileFns ?? 250);
    items.push({
      name: 'compile_large_generated',
      file: '<generated:250-fns>',
      files: { 'compile_large_generated.fg': genSrc },
      entry: 'compile_large_generated.fg',
      runOpts: { maxSteps: 5_000_000, maxHeap: 2_000_000, seed: 42 },
    });
  }

  const filtered = config.filter
    ? items.filter((it) => it.name.toLowerCase().includes(config.filter!.toLowerCase()))
    : items;

  const modes: Array<'optimized' | 'unoptimized'> = config.compareOpt
    ? ['unoptimized', 'optimized']
    : [config.optimize === false ? 'unoptimized' : 'optimized'];

  const benchmarks: BenchmarkMetric[] = [];
  for (const item of filtered) {
    for (const mode of modes) {
      benchmarks.push(measureSingle(api, item, mode, iterations, warmup));
    }
  }

  const report: BenchmarkReport = {
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    iterations,
    warmup,
    benchmarks,
  };

  let savedPath: string | undefined;
  const targetOut =
    config.outPath ??
    join(repoRoot, 'bench', 'results', `bench-${report.timestamp.replace(/[:.]/g, '-')}.json`);
  try {
    mkdirSync(resolve(targetOut, '..'), { recursive: true });
    writeFileSync(targetOut, JSON.stringify(report, null, 2) + '\n', 'utf8');
    savedPath = targetOut;
  } catch {
    // Non-fatal if results dir isn't writable in sandboxed tests
  }

  return { report, savedPath };
}

export function formatBenchmarkTable(report: BenchmarkReport): string {
  const header = [
    'Benchmark'.padEnd(28),
    'Mode'.padEnd(11),
    'Compile(ms)'.padStart(12),
    'Run(ms)'.padStart(10),
    'Steps'.padStart(11),
    'Heap'.padStart(10),
    'RSS(MB)'.padStart(9),
    'Status'.padStart(8),
  ].join(' ');
  const sep = '-'.repeat(header.length);
  const rows = report.benchmarks.map((b) =>
    [
      b.name.slice(0, 28).padEnd(28),
      b.mode.slice(0, 11).padEnd(11),
      b.compileMs.median.toFixed(2).padStart(12),
      b.runMs.median.toFixed(2).padStart(10),
      String(b.steps).padStart(11),
      String(b.heap).padStart(10),
      (b.nodeRssBytes / (1024 * 1024)).toFixed(1).padStart(9),
      (b.ok ? 'OK' : 'FAIL').padStart(8),
    ].join(' '),
  );
  return [header, sep, ...rows].join('\n');
}

export function readLatestBenchResult(repoRoot: string): BenchmarkReport | null {
  const dir = join(repoRoot, 'bench', 'results');
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  if (files.length === 0) return null;
  return JSON.parse(readFileSync(join(dir, files[files.length - 1]!), 'utf8')) as BenchmarkReport;
}
