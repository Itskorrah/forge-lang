// Public API of @forge/core.
//
// Pure TypeScript (ES2022, no DOM/Node dependencies).
// Exposes the full FORGE language pipeline:
//   compile(), run(), createVM(), format(), lex(), parse(), parseTypeExpr(), check(),
//   disasmChunk(), disasmProgram(), formatDisasm(), optimizeProgram(), plus all types.

export * from './span.js';
export * from './diagnostics.js';
export * from './syntax/index.js';
export * from './types/index.js';
export * from './stdlib/index.js';
export * from './compiler/index.js';
export * from './vm/index.js';
export * from './pipeline.js';
