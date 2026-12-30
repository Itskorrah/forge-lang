// Stdlib & prelude catalog for autocomplete, hover fallback, and Docs panel.
// Automatically merges with @forge/core's live NATIVE_SIGNATURES when available.

export type StdlibCategory =
  | 'Core & I/O'
  | 'Effects'
  | 'Lists'
  | 'Strings'
  | 'Math'
  | 'Maps'
  | 'Option & Result';

export interface StdlibEntry {
  name: string;
  sig: string;
  doc: string;
  category: StdlibCategory;
  example?: string;
}

export const BUILTIN_STDLIB: StdlibEntry[] = [
  // Core & I/O
  {
    name: 'print',
    sig: 'fn[T](T) -> Unit',
    doc: 'Formats a value with show() and emits Console.print with a trailing newline.',
    category: 'Core & I/O',
    example: 'print("hello {1 + 2}")',
  },
  {
    name: 'show',
    sig: 'fn[T](T) -> String',
    doc: 'Converts any FORGE value into its canonical string representation.',
    category: 'Core & I/O',
    example: 'show([1, 2, 3]) // "[1, 2, 3]"',
  },
  {
    name: 'fail',
    sig: 'fn[T](String) -> T',
    doc: 'Performs Fail.fail(msg). Catchable with try { ... } catch msg => ... or a Fail handler.',
    category: 'Core & I/O',
    example: 'if n < 0 { fail("must be non-negative") } else { n }',
  },
  {
    name: 'assert',
    sig: 'fn(Bool, String) -> Unit',
    doc: 'Performs Fail.fail(msg) if the condition evaluates to false.',
    category: 'Core & I/O',
    example: 'assert(x > 0, "x must be positive")',
  },

  // Built-in Host Effects
  {
    name: 'Console.print',
    sig: 'effect op (String) -> Unit',
    doc: 'Host effect operation that writes a string to stdout (can be intercepted by a custom Console handler).',
    category: 'Effects',
    example: 'perform Console.print("raw output\\n")',
  },
  {
    name: 'Console.read',
    sig: 'effect op () -> String',
    doc: 'Host effect operation that reads the next line from stdin (or IDE Stdin buffer).',
    category: 'Effects',
    example: 'let line = perform Console.read()',
  },
  {
    name: 'Random.int',
    sig: 'effect op (Int, Int) -> Int',
    doc: 'Host effect operation returning a deterministic seeded random integer in [lo, hi].',
    category: 'Effects',
    example: 'let roll = perform Random.int(1, 6)',
  },
  {
    name: 'Clock.now',
    sig: 'effect op () -> Int',
    doc: 'Host effect operation returning a deterministic virtual clock timestamp in ms (advances per call).',
    category: 'Effects',
    example: 'let t0 = perform Clock.now()',
  },
  {
    name: 'Fail.fail',
    sig: 'effect op [T](String) -> T',
    doc: 'Built-in failure effect. Unhandled at top level raises a structured runtime error with stack trace.',
    category: 'Effects',
    example: 'perform Fail.fail("invalid input")',
  },

  // Lists
  {
    name: 'len',
    sig: 'fn[T](List[T]) -> Int',
    doc: 'Returns the number of elements in a list.',
    category: 'Lists',
    example: 'len([10, 20, 30]) // 3',
  },
  {
    name: 'range',
    sig: 'fn(Int, Int) -> List[Int]',
    doc: 'Builds a list of integers from start (inclusive) to end (exclusive).',
    category: 'Lists',
    example: 'range(1, 5) // [1, 2, 3, 4]',
  },
  {
    name: 'map',
    sig: 'fn[A, B](List[A], fn(A) -> B) -> List[B]',
    doc: 'Applies f to each element in order, returning a new list. Effects inside f propagate naturally.',
    category: 'Lists',
    example: '[1, 2, 3] |> map(fn(x) => x * 2)',
  },
  {
    name: 'filter',
    sig: 'fn[T](List[T], fn(T) -> Bool) -> List[T]',
    doc: 'Returns a new list containing elements for which the predicate returns true.',
    category: 'Lists',
    example: '[1, 2, 3, 4] |> filter(fn(x) => x % 2 == 0)',
  },
  {
    name: 'fold',
    sig: 'fn[A, B](List[A], B, fn(B, A) -> B) -> B',
    doc: 'Left-folds a list from an initial accumulator value.',
    category: 'Lists',
    example: '[1, 2, 3] |> fold(0, fn(acc, x) => acc + x)',
  },
  {
    name: 'flat_map',
    sig: 'fn[A, B](List[A], fn(A) -> List[B]) -> List[B]',
    doc: 'Maps each element to a list and flattens the results into a single list.',
    category: 'Lists',
    example: '[1, 2] |> flat_map(fn(x) => [x, x * 10])',
  },
  {
    name: 'sum',
    sig: 'fn(List[Int]) -> Int',
    doc: 'Returns the sum of all integers in a list (0 for empty list).',
    category: 'Lists',
    example: 'range(1, 11) |> sum // 55',
  },
  {
    name: 'reverse',
    sig: 'fn[T](List[T]) -> List[T]',
    doc: 'Returns a new list with elements in reverse order.',
    category: 'Lists',
    example: 'reverse([1, 2, 3]) // [3, 2, 1]',
  },
  {
    name: 'sort',
    sig: 'fn[T](List[T]) -> List[T]',
    doc: 'Returns a sorted copy of a list of comparable elements (Int, Float, or String).',
    category: 'Lists',
    example: 'sort([3, 1, 2]) // [1, 2, 3]',
  },
  {
    name: 'sort_by',
    sig: 'fn[T, K](List[T], fn(T) -> K) -> List[T]',
    doc: 'Returns a stably sorted copy of a list ordered by the extracted key.',
    category: 'Lists',
    example: 'words |> sort_by(fn(w) => str_len(w))',
  },
  {
    name: 'any',
    sig: 'fn[T](List[T], fn(T) -> Bool) -> Bool',
    doc: 'Returns true if any element satisfies the predicate (short-circuits).',
    category: 'Lists',
  },
  {
    name: 'all',
    sig: 'fn[T](List[T], fn(T) -> Bool) -> Bool',
    doc: 'Returns true if all elements satisfy the predicate (short-circuits).',
    category: 'Lists',
  },
  {
    name: 'find',
    sig: 'fn[T](List[T], fn(T) -> Bool) -> Option[T]',
    doc: 'Returns Some(x) for the first matching element, or None.',
    category: 'Lists',
  },
  {
    name: 'zip',
    sig: 'fn[A, B](List[A], List[B]) -> List[(A, B)]',
    doc: 'Pairs elements from two lists up to the length of the shorter list.',
    category: 'Lists',
  },
  {
    name: 'take',
    sig: 'fn[T](List[T], Int) -> List[T]',
    doc: 'Returns up to the first n elements of a list.',
    category: 'Lists',
  },
  {
    name: 'drop',
    sig: 'fn[T](List[T], Int) -> List[T]',
    doc: 'Drops the first n elements of a list and returns the remainder.',
    category: 'Lists',
  },
  {
    name: 'contains',
    sig: 'fn[T](List[T], T) -> Bool',
    doc: 'Returns true if the list contains a value structurally equal to x.',
    category: 'Lists',
  },
  {
    name: 'head',
    sig: 'fn[T](List[T]) -> Option[T]',
    doc: 'Returns Some(first) or None for an empty list.',
    category: 'Lists',
  },
  {
    name: 'tail',
    sig: 'fn[T](List[T]) -> List[T]',
    doc: 'Returns all elements except the first, or [] if the list is empty.',
    category: 'Lists',
  },
  {
    name: 'nth',
    sig: 'fn[T](List[T], Int) -> Option[T]',
    doc: 'Safe 0-based indexing returning Some(elem) or None when out of bounds.',
    category: 'Lists',
  },
  {
    name: 'list_get',
    sig: 'fn[T](List[T], Int) -> T',
    doc: 'Direct 0-based indexing; raises IndexOutOfBounds if out of range.',
    category: 'Lists',
  },
  {
    name: 'push',
    sig: 'fn[T](List[T], T) -> List[T]',
    doc: 'Returns a new list with an element appended at the end.',
    category: 'Lists',
  },
  {
    name: 'concat',
    sig: 'fn[T](List[List[T]]) -> List[T]',
    doc: 'Concatenates a list of lists into a single flat list.',
    category: 'Lists',
  },
  {
    name: 'enumerate',
    sig: 'fn[T](List[T]) -> List[(Int, T)]',
    doc: 'Pairs each element with its 0-based index.',
    category: 'Lists',
  },

  // Strings
  {
    name: 'str_len',
    sig: 'fn(String) -> Int',
    doc: 'Returns the length of a string.',
    category: 'Strings',
  },
  {
    name: 'join',
    sig: 'fn(List[String], String) -> String',
    doc: 'Joins a list of strings with a separator.',
    category: 'Strings',
    example: '["a", "b", "c"] |> join(", ")',
  },
  {
    name: 'split',
    sig: 'fn(String, String) -> List[String]',
    doc: 'Splits a string on every occurrence of a separator.',
    category: 'Strings',
  },
  {
    name: 'chars',
    sig: 'fn(String) -> List[String]',
    doc: 'Splits a string into single-character strings.',
    category: 'Strings',
  },
  {
    name: 'substring',
    sig: 'fn(String, Int, Int) -> String',
    doc: 'Extracts the slice [start, end) of a string.',
    category: 'Strings',
  },
  {
    name: 'trim',
    sig: 'fn(String) -> String',
    doc: 'Removes leading and trailing whitespace.',
    category: 'Strings',
  },
  {
    name: 'upper',
    sig: 'fn(String) -> String',
    doc: 'Converts a string to uppercase.',
    category: 'Strings',
  },
  {
    name: 'lower',
    sig: 'fn(String) -> String',
    doc: 'Converts a string to lowercase.',
    category: 'Strings',
  },
  {
    name: 'starts_with',
    sig: 'fn(String, String) -> Bool',
    doc: 'Returns true if string s starts with prefix.',
    category: 'Strings',
  },
  {
    name: 'ends_with',
    sig: 'fn(String, String) -> Bool',
    doc: 'Returns true if string s ends with suffix.',
    category: 'Strings',
  },
  {
    name: 'str_contains',
    sig: 'fn(String, String) -> Bool',
    doc: 'Returns true if string s contains needle.',
    category: 'Strings',
  },
  {
    name: 'replace',
    sig: 'fn(String, String, String) -> String',
    doc: 'Replaces all occurrences of target with replacement.',
    category: 'Strings',
  },
  {
    name: 'parse_int',
    sig: 'fn(String) -> Option[Int]',
    doc: 'Parses a decimal integer string, returning Some(n) or None.',
    category: 'Strings',
  },
  {
    name: 'parse_float',
    sig: 'fn(String) -> Option[Float]',
    doc: 'Parses a floating-point string, returning Some(f) or None.',
    category: 'Strings',
  },

  // Math
  {
    name: 'to_float',
    sig: 'fn(Int) -> Float',
    doc: 'Converts an Int to an IEEE-754 Float.',
    category: 'Math',
  },
  {
    name: 'floor',
    sig: 'fn(Float) -> Int',
    doc: 'Largest integer less than or equal to x.',
    category: 'Math',
  },
  {
    name: 'ceil',
    sig: 'fn(Float) -> Int',
    doc: 'Smallest integer greater than or equal to x.',
    category: 'Math',
  },
  {
    name: 'round',
    sig: 'fn(Float) -> Int',
    doc: 'Rounds a Float to the nearest Int.',
    category: 'Math',
  },
  {
    name: 'trunc',
    sig: 'fn(Float) -> Int',
    doc: 'Truncates the fractional part of a Float toward zero.',
    category: 'Math',
  },
  {
    name: 'sqrt',
    sig: 'fn(Float) -> Float',
    doc: 'Square root of a Float.',
    category: 'Math',
  },
  {
    name: 'pow',
    sig: 'fn(Float, Float) -> Float',
    doc: 'Raises base to exponent (Float).',
    category: 'Math',
  },
  {
    name: 'abs',
    sig: 'fn(Int) -> Int',
    doc: 'Absolute value of an Int.',
    category: 'Math',
  },
  {
    name: 'fabs',
    sig: 'fn(Float) -> Float',
    doc: 'Absolute value of a Float.',
    category: 'Math',
  },
  {
    name: 'min',
    sig: 'fn(Int, Int) -> Int',
    doc: 'Returns the smaller of two Int values.',
    category: 'Math',
  },
  {
    name: 'max',
    sig: 'fn(Int, Int) -> Int',
    doc: 'Returns the larger of two Int values.',
    category: 'Math',
  },
  {
    name: 'fmin',
    sig: 'fn(Float, Float) -> Float',
    doc: 'Returns the smaller of two Float values.',
    category: 'Math',
  },
  {
    name: 'fmax',
    sig: 'fn(Float, Float) -> Float',
    doc: 'Returns the larger of two Float values.',
    category: 'Math',
  },

  // Maps
  {
    name: 'map_empty',
    sig: 'fn[K, V]() -> Map[K, V]',
    doc: 'Creates an empty persistent Map.',
    category: 'Maps',
  },
  {
    name: 'map_insert',
    sig: 'fn[K, V](Map[K, V], K, V) -> Map[K, V]',
    doc: 'Returns a new Map with key k mapped to value v.',
    category: 'Maps',
  },
  {
    name: 'map_get',
    sig: 'fn[K, V](Map[K, V], K) -> Option[V]',
    doc: 'Looks up key k, returning Some(v) or None.',
    category: 'Maps',
  },
  {
    name: 'map_remove',
    sig: 'fn[K, V](Map[K, V], K) -> Map[K, V]',
    doc: 'Returns a new Map without key k.',
    category: 'Maps',
  },
  {
    name: 'map_has',
    sig: 'fn[K, V](Map[K, V], K) -> Bool',
    doc: 'Returns true if key k is present in the Map.',
    category: 'Maps',
  },
  {
    name: 'map_keys',
    sig: 'fn[K, V](Map[K, V]) -> List[K]',
    doc: 'Returns all keys in deterministic sorted order.',
    category: 'Maps',
  },
  {
    name: 'map_values',
    sig: 'fn[K, V](Map[K, V]) -> List[V]',
    doc: 'Returns all values ordered by their keys.',
    category: 'Maps',
  },
  {
    name: 'map_size',
    sig: 'fn[K, V](Map[K, V]) -> Int',
    doc: 'Returns the number of entries in the Map.',
    category: 'Maps',
  },
  {
    name: 'map_from_list',
    sig: 'fn[K, V](List[(K, V)]) -> Map[K, V]',
    doc: 'Builds a Map from a list of (key, value) pairs.',
    category: 'Maps',
  },
  {
    name: 'map_to_list',
    sig: 'fn[K, V](Map[K, V]) -> List[(K, V)]',
    doc: 'Converts a Map into a sorted list of (key, value) pairs.',
    category: 'Maps',
  },

  // Option & Result
  {
    name: 'unwrap_or',
    sig: 'fn[T](Option[T], T) -> T',
    doc: 'Extracts the value from Some(v) or returns the fallback default.',
    category: 'Option & Result',
    example: 'head([]) |> unwrap_or(0)',
  },
  {
    name: 'is_some',
    sig: 'fn[T](Option[T]) -> Bool',
    doc: 'Returns true if the Option is Some(_).',
    category: 'Option & Result',
  },
  {
    name: 'is_none',
    sig: 'fn[T](Option[T]) -> Bool',
    doc: 'Returns true if the Option is None.',
    category: 'Option & Result',
  },
  {
    name: 'map_option',
    sig: 'fn[A, B](Option[A], fn(A) -> B) -> Option[B]',
    doc: 'Transforms the inner value of Some(v), preserving None.',
    category: 'Option & Result',
  },
  {
    name: 'is_ok',
    sig: 'fn[T, E](Result[T, E]) -> Bool',
    doc: 'Returns true if the Result is Ok(_).',
    category: 'Option & Result',
  },
  {
    name: 'is_err',
    sig: 'fn[T, E](Result[T, E]) -> Bool',
    doc: 'Returns true if the Result is Err(_).',
    category: 'Option & Result',
  },
];

export function categorizeStdlibName(name: string): StdlibCategory {
  if (name.startsWith('map_')) return 'Maps';
  if (
    name.startsWith('str_') ||
    ['join', 'split', 'chars', 'substring', 'trim', 'upper', 'lower', 'starts_with', 'ends_with', 'replace', 'parse_int', 'parse_float'].includes(name)
  ) {
    return 'Strings';
  }
  if (['to_float', 'floor', 'ceil', 'round', 'trunc', 'sqrt', 'pow', 'abs', 'fabs', 'min', 'max', 'fmin', 'fmax'].includes(name)) {
    return 'Math';
  }
  if (['unwrap_or', 'is_some', 'is_none', 'map_option', 'is_ok', 'is_err'].includes(name)) {
    return 'Option & Result';
  }
  if (name.includes('.')) return 'Effects';
  if (['print', 'show', 'fail', 'assert'].includes(name)) return 'Core & I/O';
  return 'Lists';
}

export function mergeStdlibEntries(
  live: Array<{ name: string; sig: string; doc: string; category?: string }>,
): StdlibEntry[] {
  const byName = new Map<string, StdlibEntry>();
  for (const item of BUILTIN_STDLIB) {
    byName.set(item.name, item);
  }
  for (const item of live) {
    const existing = byName.get(item.name);
    byName.set(item.name, {
      name: item.name,
      sig: item.sig,
      doc: item.doc || existing?.doc || '',
      category: (item.category as StdlibCategory) ?? existing?.category ?? categorizeStdlibName(item.name),
      example: existing?.example,
    });
  }
  return Array.from(byName.values());
}
