// FORGE standard prelude — written in FORGE itself.
//
// Compiled implicitly before user modules so that:
//   1. Built-in ADTs (Option, Result) and host effects (Console, Random, Clock, Fail)
//      are ordinary FORGE declarations.
//   2. Higher-order collection functions (map, filter, fold, flat_map, sort_by, etc.)
//      run as real FORGE bytecode, so algebraic effects (`perform` / multi-shot `resume`),
//      step/heap limits, and the debugger work seamlessly inside user callbacks.

export const PRELUDE_FILE = 'prelude.fg';

export const PRELUDE_SOURCE = `// FORGE Standard Prelude

type Option[T] =
  | Some(T)
  | None

type Result[T, E] =
  | Ok(T)
  | Err(E)

effect Console {
  print(String) -> ()
  read() -> String
}

effect Random {
  int(Int, Int) -> Int
}

effect Clock {
  now() -> Int
}

effect Fail {
  fail[T](String) -> T
}

fn print[T](x: T) -> () = perform Console.print(show(x))

fn read_line() -> String = perform Console.read()

fn fail[T](msg: String) -> T = perform Fail.fail(msg)

fn assert(cond: Bool, msg: String) -> () {
  if !cond {
    fail(msg)
  }
}

fn id[T](x: T) -> T = x

fn unwrap_or[T](opt: Option[T], default: T) -> T = match opt {
  Some(v) => v,
  None => default,
}

fn is_some[T](opt: Option[T]) -> Bool = match opt {
  Some(_) => true,
  None => false,
}

fn is_none[T](opt: Option[T]) -> Bool = match opt {
  Some(_) => false,
  None => true,
}

fn map_option[A, B](opt: Option[A], f: fn(A) -> B) -> Option[B] = match opt {
  Some(v) => Some(f(v)),
  None => None,
}

fn is_ok[T, E](res: Result[T, E]) -> Bool = match res {
  Ok(_) => true,
  Err(_) => false,
}

fn is_err[T, E](res: Result[T, E]) -> Bool = match res {
  Ok(_) => false,
  Err(_) => true,
}

fn unwrap_result[T, E](res: Result[T, E], default: T) -> T = match res {
  Ok(v) => v,
  Err(_) => default,
}

fn map[A, B](xs: List[A], f: fn(A) -> B) -> List[B] {
  var out = []
  var i = 0
  let n = len(xs)
  while i < n {
    out = push(out, f(list_get(xs, i)))
    i = i + 1
  }
  out
}

fn filter[T](xs: List[T], pred: fn(T) -> Bool) -> List[T] {
  var out = []
  var i = 0
  let n = len(xs)
  while i < n {
    let item = list_get(xs, i)
    if pred(item) {
      out = push(out, item)
    }
    i = i + 1
  }
  out
}

fn fold[A, B](xs: List[A], init: B, f: fn(B, A) -> B) -> B {
  var acc = init
  var i = 0
  let n = len(xs)
  while i < n {
    acc = f(acc, list_get(xs, i))
    i = i + 1
  }
  acc
}

fn flat_map[A, B](xs: List[A], f: fn(A) -> List[B]) -> List[B] {
  var out = []
  var i = 0
  let n = len(xs)
  while i < n {
    let sub = f(list_get(xs, i))
    var j = 0
    let m = len(sub)
    while j < m {
      out = push(out, list_get(sub, j))
      j = j + 1
    }
    i = i + 1
  }
  out
}

fn any[T](xs: List[T], pred: fn(T) -> Bool) -> Bool {
  var i = 0
  let n = len(xs)
  var found = false
  while i < n && !found {
    if pred(list_get(xs, i)) {
      found = true
    }
    i = i + 1
  }
  found
}

fn all[T](xs: List[T], pred: fn(T) -> Bool) -> Bool {
  var i = 0
  let n = len(xs)
  var ok = true
  while i < n && ok {
    if !pred(list_get(xs, i)) {
      ok = false
    }
    i = i + 1
  }
  ok
}

fn find[T](xs: List[T], pred: fn(T) -> Bool) -> Option[T] {
  var i = 0
  let n = len(xs)
  var res = None
  var done = false
  while i < n && !done {
    let item = list_get(xs, i)
    if pred(item) {
      res = Some(item)
      done = true
    }
    i = i + 1
  }
  res
}

fn sum(xs: List[Int]) -> Int {
  var total = 0
  var i = 0
  let n = len(xs)
  while i < n {
    total = total + list_get(xs, i)
    i = i + 1
  }
  total
}

fn sort_by[T, K](xs: List[T], key: fn(T) -> K) -> List[T] {
  let keyed = map(xs, fn(x) => (key(x), x))
  __sort_keyed(keyed)
}
`;

/** Names of built-in effects handled by the host sandbox. */
export const HOST_EFFECTS: ReadonlySet<string> = new Set([
  'Console',
  'Random',
  'Clock',
  'Fail',
]);
