#!/usr/bin/env node
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.endsWith('.js') && context.parentURL?.startsWith('file:')) {
        try {
          return nextResolve(specifier.slice(0, -3) + '.ts', context);
        } catch {
          // fall through to original error
        }
      }
      throw err;
    }
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.ts')) {
      const filename = fileURLToPath(url);
      const code = readFileSync(filename, 'utf8');
      const out = transformSync(code, {
        loader: 'ts',
        format: 'esm',
        sourcemap: 'inline',
        sourcefile: filename,
      });
      return { format: 'module', source: out.code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { runCli } = await import('../src/index.ts');
const code = await runCli(process.argv.slice(2));
process.exitCode = code;
