// Default starter multi-file workspace showcasing FORGE's core identity:
// algebraic effects (single & multi-shot), ADTs, pipelines, and modules (`use`).

export const DEFAULT_ENTRY = 'main.fg';

export const DEFAULT_FILES: Record<string, string> = {
  'main.fg': `// FORGE — "Shape data. Handle effects. See everything."
// Press Ctrl+Enter (Cmd+Enter) to run in the sandboxed VM worker.

use geometry.{Shape, Circle, Rect, area, describe}

// 1. Declare a custom algebraic effect
effect Trace {
  emit(String) -> Unit
}

// 2. Pure pipeline + effectful instrumentation
fn analyze(shapes: List[Shape]) -> Float {
  let areas = shapes |> map(fn(s) {
    let a = area(s)
    perform Trace.emit("{describe(s)} => area {a}")
    a
  })
  areas |> fold(0.0, fn(acc, x) => acc + x)
}

let catalog = [
  Circle(2.0),
  Rect(3.0, 3.0),
  Rect(4.0, 2.5),
]

// 3. Handle the effect — intercept every Trace.emit and resume
print("=== Shape Analysis (with Trace handler) ===")
let total = handle analyze(catalog) {
  Trace.emit(msg) => {
    print("  [trace] {msg}")
    resume(())
  },
}
print("Total area: {total}")

// 4. Multi-shot effect: Choose explores both branches via resume()
effect Choose {
  flip() -> Bool
}

fn find_pairs(target: Int) -> List[(Int, Int)] {
  handle {
    let a = if perform Choose.flip() { 2 } else { 4 }
    let b = if perform Choose.flip() { 3 } else { 5 }
    if a + b == target { [(a, b)] } else { [] }
  } {
    Choose.flip() => resume(true) ++ resume(false),
  }
}

print("")
print("=== Multi-shot Backtracking (target = 7) ===")
print("Solutions: {find_pairs(7)}")
`,
  'geometry.fg': `// Module imported by main.fg via \`use geometry.{...}\`

type Shape =
  | Circle(Float)
  | Rect(Float, Float)

fn area(s: Shape) -> Float = match s {
  Circle(r) => 3.14159 * r * r,
  Rect(w, h) if w == h => w * w,
  Rect(w, h) => w * h,
}

fn describe(s: Shape) -> String = match s {
  Circle(r) => "Circle(r={r})",
  Rect(w, h) if w == h => "Square({w}x{h})",
  Rect(w, h) => "Rect({w}x{h})",
}
`,
};
