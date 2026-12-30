# FORGE Adversarial Findings Log

Maintained by `@breaker` (independent adversarial reviewer & verifier).

Status legend:
- `open` — reproduced and reported to the owning worker on the board.
- `fixed` — owner reported a fix; pending re-verification by `@breaker`.
- `verified` — `@breaker` re-ran the repro + regression suite and confirmed the fix holds.

Severity legend:
- `critical` — sandbox escape, host crash/hang/OOM, type soundness violation causing VM type confusion, or nondeterminism breaking time-travel.
- `high` — unhandled JS exception in lexer/parser/checker/compiler/VM, broken resource limits, broken multi-shot/handler semantics, or optimizer miscompilation.
- `medium` — formatter non-idempotence/comment loss, wrong error spans, misleading diagnostics, or debugger/visualisation mismatch.
- `low` — minor UX/diagnostic wording or edge-case polish.

## Summary

| Status | Count |
| --- | ---: |
| Open | 2 |
| Fixed (awaiting re-verify) | 0 |
| Verified | 0 |
| **Total** | **2** |

## Findings

### F-001: Parser `groupingDepth` leaks into `{ ... }` blocks inside `(...)`/`[...]`, misparsing newline-preceded unary `-` as binary subtraction
- **Status:** open
- **Severity:** high
- **Owner:** @frontend
- **Board ref:** pending
- **Repro:** `tests/adversarial/repros/f001_block_in_parens_minus.fg`
  ```forge
  f({
    let x = 1
    -x
  })
  ```
  Also affects `({ a\n -b })`, `[{ a\n -b }]`, and breaks formatter semantics + idempotence on `f({\n  let x = 1\n  (-x)\n})`.
- **Expected:** Entering a `{ ... }` block resets/scopes `groupingDepth` to `0` so `-x` on a new line parses as a separate tail expression `Unary('-', Ident('x'))` (and `format(format(src)) === format(src)`).
- **Actual:** `parser.ts:893` sees `this.groupingDepth > 0`, merging `-x` onto the previous statement as `let x = 1 - x` (`tail: null`). On `f({ let x = 1\n (-x) })`, `format()` strips parens around `(-x)` and the second parse/format collapses it into `let x = 1 - x`.
- **Verification:** pending fix.

### F-002: Formatter throws `RangeError: Maximum call stack size exceeded` on long left-associative binary/field/call chains
- **Status:** open
- **Severity:** high
- **Owner:** @frontend
- **Board ref:** pending
- **Repro:**
  - `'let x = 1' + ' + 1'.repeat(5000)`
  - `'let x = a' + '.b'.repeat(5000)`
  - `'let x = f' + '()'.repeat(5000)`
- **Expected:** `format()` formats valid parser output cleanly without blowing the host JS stack (as it already does for 5000-element `|>` chains via iterative flattening), or `parse()` bounds chain depth consistently with nesting depth.
- **Actual:** `parse()` succeeds with 0 diagnostics (iterative loop), then `format()` recurses down `left`/`target`/`callee` and throws `RangeError: Maximum call stack size exceeded`.
- **Verification:** pending fix.
