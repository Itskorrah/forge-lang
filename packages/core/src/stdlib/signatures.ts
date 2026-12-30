// Native function signature table for FORGE's standard library.
//
// Each entry provides a FORGE type signature string parsed by the frontend's
// `parseTypeExpr`, consumed by the type checker and IDE autocomplete/docs,
// and implemented by the VM's native registry (`src/vm/natives.ts`).

export interface NativeSignature {
  readonly name: string;
  readonly sig: string;
  readonly arity: number;
  readonly category: 'general' | 'list' | 'string' | 'math' | 'map' | 'internal';
  readonly doc: string;
}

export const NATIVE_SIGNATURES: readonly NativeSignature[] = [
  // ---- general ----
  {
    name: 'show',
    sig: 'fn[T](T) -> String',
    arity: 1,
    category: 'general',
    doc: 'Convert any FORGE value to its canonical string representation (raw text for String).',
  },

  // ---- list ----
  {
    name: 'len',
    sig: 'fn[T](List[T]) -> Int',
    arity: 1,
    category: 'list',
    doc: 'Return the number of elements in a list.',
  },
  {
    name: 'list_get',
    sig: 'fn[T](List[T], Int) -> T',
    arity: 2,
    category: 'list',
    doc: 'Return the element at index i, or raise IndexOutOfBounds if out of range.',
  },
  {
    name: 'nth',
    sig: 'fn[T](List[T], Int) -> Option[T]',
    arity: 2,
    category: 'list',
    doc: 'Return Some(element) at index i, or None if out of bounds.',
  },
  {
    name: 'push',
    sig: 'fn[T](List[T], T) -> List[T]',
    arity: 2,
    category: 'list',
    doc: 'Return a new list with the element appended to the end.',
  },
  {
    name: 'range',
    sig: 'fn(Int, Int) -> List[Int]',
    arity: 2,
    category: 'list',
    doc: 'Create a list of integers from start (inclusive) to end (exclusive).',
  },
  {
    name: 'reverse',
    sig: 'fn[T](List[T]) -> List[T]',
    arity: 1,
    category: 'list',
    doc: 'Return a new list with elements in reverse order.',
  },
  {
    name: 'sort',
    sig: 'fn[T](List[T]) -> List[T]',
    arity: 1,
    category: 'list',
    doc: 'Return a stably sorted copy of a list of comparable values (Int, Float, String, Bool, Tuple).',
  },
  {
    name: '__sort_keyed',
    sig: 'fn[T, K](List[(K, T)]) -> List[T]',
    arity: 1,
    category: 'internal',
    doc: 'Internal helper: stably sort (key, value) pairs by key and return the values.',
  },
  {
    name: 'concat',
    sig: 'fn[T](List[List[T]]) -> List[T]',
    arity: 1,
    category: 'list',
    doc: 'Flatten a list of lists into a single list.',
  },
  {
    name: 'take',
    sig: 'fn[T](List[T], Int) -> List[T]',
    arity: 2,
    category: 'list',
    doc: 'Return the first n elements of a list (clamped to list bounds).',
  },
  {
    name: 'drop',
    sig: 'fn[T](List[T], Int) -> List[T]',
    arity: 2,
    category: 'list',
    doc: 'Return the list without its first n elements (clamped to list bounds).',
  },
  {
    name: 'list_slice',
    sig: 'fn[T](List[T], Int, Int) -> List[T]',
    arity: 3,
    category: 'list',
    doc: 'Return the sublist from start (inclusive) to end (exclusive), clamped to list bounds.',
  },
  {
    name: 'head',
    sig: 'fn[T](List[T]) -> Option[T]',
    arity: 1,
    category: 'list',
    doc: 'Return Some(first) element of the list, or None if empty.',
  },
  {
    name: 'tail',
    sig: 'fn[T](List[T]) -> List[T]',
    arity: 1,
    category: 'list',
    doc: 'Return all elements after the first, or [] if the list is empty.',
  },
  {
    name: 'contains',
    sig: 'fn[T](List[T], T) -> Bool',
    arity: 2,
    category: 'list',
    doc: 'Return true if the list contains an element structurally equal to the target.',
  },
  {
    name: 'zip',
    sig: 'fn[A, B](List[A], List[B]) -> List[(A, B)]',
    arity: 2,
    category: 'list',
    doc: 'Combine two lists element-wise into pairs up to the length of the shorter list.',
  },
  {
    name: 'enumerate',
    sig: 'fn[T](List[T]) -> List[(Int, T)]',
    arity: 1,
    category: 'list',
    doc: 'Pair each element with its 0-based index.',
  },

  // ---- string ----
  {
    name: 'str_len',
    sig: 'fn(String) -> Int',
    arity: 1,
    category: 'string',
    doc: 'Return the number of Unicode code points in a string.',
  },
  {
    name: 'join',
    sig: 'fn(List[String], String) -> String',
    arity: 2,
    category: 'string',
    doc: 'Join a list of strings using a separator.',
  },
  {
    name: 'split',
    sig: 'fn(String, String) -> List[String]',
    arity: 2,
    category: 'string',
    doc: 'Split a string on a separator string.',
  },
  {
    name: 'chars',
    sig: 'fn(String) -> List[String]',
    arity: 1,
    category: 'string',
    doc: 'Split a string into a list of single-code-point strings.',
  },
  {
    name: 'substring',
    sig: 'fn(String, Int, Int) -> String',
    arity: 3,
    category: 'string',
    doc: 'Return the substring from start (inclusive) to end (exclusive) in code-point indices, clamped to bounds.',
  },
  {
    name: 'trim',
    sig: 'fn(String) -> String',
    arity: 1,
    category: 'string',
    doc: 'Strip leading and trailing whitespace from a string.',
  },
  {
    name: 'upper',
    sig: 'fn(String) -> String',
    arity: 1,
    category: 'string',
    doc: 'Convert a string to uppercase.',
  },
  {
    name: 'lower',
    sig: 'fn(String) -> String',
    arity: 1,
    category: 'string',
    doc: 'Convert a string to lowercase.',
  },
  {
    name: 'starts_with',
    sig: 'fn(String, String) -> Bool',
    arity: 2,
    category: 'string',
    doc: 'Return true if the string starts with the given prefix.',
  },
  {
    name: 'ends_with',
    sig: 'fn(String, String) -> Bool',
    arity: 2,
    category: 'string',
    doc: 'Return true if the string ends with the given suffix.',
  },
  {
    name: 'str_contains',
    sig: 'fn(String, String) -> Bool',
    arity: 2,
    category: 'string',
    doc: 'Return true if the string contains the given substring.',
  },
  {
    name: 'replace',
    sig: 'fn(String, String, String) -> String',
    arity: 3,
    category: 'string',
    doc: 'Replace all occurrences of a pattern substring with a replacement string.',
  },
  {
    name: 'parse_int',
    sig: 'fn(String) -> Option[Int]',
    arity: 1,
    category: 'string',
    doc: 'Parse a base-10 integer string within ±(2^53-1), returning Some(n) or None.',
  },
  {
    name: 'parse_float',
    sig: 'fn(String) -> Option[Float]',
    arity: 1,
    category: 'string',
    doc: 'Parse a finite floating-point number string, returning Some(x) or None.',
  },

  // ---- math ----
  {
    name: 'to_float',
    sig: 'fn(Int) -> Float',
    arity: 1,
    category: 'math',
    doc: 'Convert an Int to a Float.',
  },
  {
    name: 'floor',
    sig: 'fn(Float) -> Int',
    arity: 1,
    category: 'math',
    doc: 'Round a Float downward to the nearest Int (errors on NaN/Infinity/overflow).',
  },
  {
    name: 'ceil',
    sig: 'fn(Float) -> Int',
    arity: 1,
    category: 'math',
    doc: 'Round a Float upward to the nearest Int (errors on NaN/Infinity/overflow).',
  },
  {
    name: 'round',
    sig: 'fn(Float) -> Int',
    arity: 1,
    category: 'math',
    doc: 'Round a Float to the nearest Int (errors on NaN/Infinity/overflow).',
  },
  {
    name: 'trunc',
    sig: 'fn(Float) -> Int',
    arity: 1,
    category: 'math',
    doc: 'Truncate a Float toward zero to an Int (errors on NaN/Infinity/overflow).',
  },
  {
    name: 'sqrt',
    sig: 'fn(Float) -> Float',
    arity: 1,
    category: 'math',
    doc: 'Return the square root of a Float.',
  },
  {
    name: 'abs',
    sig: 'fn(Int) -> Int',
    arity: 1,
    category: 'math',
    doc: 'Return the absolute value of an Int.',
  },
  {
    name: 'fabs',
    sig: 'fn(Float) -> Float',
    arity: 1,
    category: 'math',
    doc: 'Return the absolute value of a Float.',
  },
  {
    name: 'min',
    sig: 'fn(Int, Int) -> Int',
    arity: 2,
    category: 'math',
    doc: 'Return the smaller of two Ints.',
  },
  {
    name: 'max',
    sig: 'fn(Int, Int) -> Int',
    arity: 2,
    category: 'math',
    doc: 'Return the larger of two Ints.',
  },
  {
    name: 'fmin',
    sig: 'fn(Float, Float) -> Float',
    arity: 2,
    category: 'math',
    doc: 'Return the smaller of two Floats.',
  },
  {
    name: 'fmax',
    sig: 'fn(Float, Float) -> Float',
    arity: 2,
    category: 'math',
    doc: 'Return the larger of two Floats.',
  },
  {
    name: 'pow',
    sig: 'fn(Float, Float) -> Float',
    arity: 2,
    category: 'math',
    doc: 'Raise a Float base to a Float exponent.',
  },

  // ---- persistent map ----
  {
    name: 'map_empty',
    sig: 'fn[K, V]() -> Map[K, V]',
    arity: 0,
    category: 'map',
    doc: 'Create an empty persistent Map.',
  },
  {
    name: 'map_insert',
    sig: 'fn[K, V](Map[K, V], K, V) -> Map[K, V]',
    arity: 3,
    category: 'map',
    doc: 'Return a new Map with key associated with value.',
  },
  {
    name: 'map_get',
    sig: 'fn[K, V](Map[K, V], K) -> Option[V]',
    arity: 2,
    category: 'map',
    doc: 'Look up key in a Map, returning Some(value) or None.',
  },
  {
    name: 'map_remove',
    sig: 'fn[K, V](Map[K, V], K) -> Map[K, V]',
    arity: 2,
    category: 'map',
    doc: 'Return a new Map with key removed (if present).',
  },
  {
    name: 'map_has',
    sig: 'fn[K, V](Map[K, V], K) -> Bool',
    arity: 2,
    category: 'map',
    doc: 'Return true if key is present in the Map.',
  },
  {
    name: 'map_keys',
    sig: 'fn[K, V](Map[K, V]) -> List[K]',
    arity: 1,
    category: 'map',
    doc: 'Return all keys of the Map in deterministic sorted order.',
  },
  {
    name: 'map_values',
    sig: 'fn[K, V](Map[K, V]) -> List[V]',
    arity: 1,
    category: 'map',
    doc: 'Return all values of the Map ordered by their sorted keys.',
  },
  {
    name: 'map_size',
    sig: 'fn[K, V](Map[K, V]) -> Int',
    arity: 1,
    category: 'map',
    doc: 'Return the number of entries in the Map.',
  },
  {
    name: 'map_from_list',
    sig: 'fn[K, V](List[(K, V)]) -> Map[K, V]',
    arity: 1,
    category: 'map',
    doc: 'Build a Map from a list of (key, value) pairs (later duplicates win).',
  },
  {
    name: 'map_to_list',
    sig: 'fn[K, V](Map[K, V]) -> List[(K, V)]',
    arity: 1,
    category: 'map',
    doc: 'Return all (key, value) pairs in deterministic sorted key order.',
  },
];

export const NATIVE_BY_NAME: ReadonlyMap<string, NativeSignature> = new Map(
  NATIVE_SIGNATURES.map((s) => [s.name, s]),
);

export const NATIVE_NAMES: ReadonlySet<string> = new Set(NATIVE_SIGNATURES.map((s) => s.name));
