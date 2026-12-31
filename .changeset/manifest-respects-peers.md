---
"@memberjunction/codegen-lib": patch
---

`mj codegen manifest` no longer adds a package to `dependencies` when it is already declared in `peerDependencies`. Doing so gave an Open App its own copy of a package the host provides, which splits the class-factory registry.
