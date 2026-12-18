---
"@memberjunction/global": patch
---

Prevent `ClassFactory`, `AreClassesRelated`, `IsMemberOverridden`, and `BaseSingleton` from colliding on mangled constructor `.name` identifiers under production script minification (such as Angular/esbuild `optimization.scripts: true`) or on anonymous subclasses (`class extends Base {}`). Unstamped classes in mangled builds and anonymous classes now resolve via per-constructor `WeakMap` identity tokens stored on `GetGlobalObjectStore()` (so duplicate physical copies of `@memberjunction/global` share one token table, probe list, and stamp version), while preserving name-based cross-copy matching for stamped (`StampClassName`) and unmangled named classes, ignoring unminified bundler lowering prefixes/suffixes (`_ClassFactory` / `ClassFactory2`), skipping no-op `StampClassName` re-indexes, and fixing `GetClassName` returning `'extends'` for anonymous subclasses.
