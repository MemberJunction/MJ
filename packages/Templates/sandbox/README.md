# @memberjunction/nunjucks-sandbox

Compile-time and render-time hardening for [Nunjucks](https://mozilla.github.io/nunjucks/), shared by every
MemberJunction package that renders templates.

**No `@memberjunction/*` dependencies.** The only runtime dependency is `nunjucks` itself, so any package —
including low-level ones that cannot depend on `@memberjunction/templates` — can use it.

## Overview

Nunjucks has no sandbox mode. Templates in MemberJunction can be written by users and agents, so every
package that renders one needs the same guarantees: a template can read the data it is given, and nothing
else in the process. This package provides those guarantees in one place.

It works at two points:

- **Compile time.** Nunjucks copies names from the template into the JavaScript it generates. The parsed
  template is checked before it compiles (`AssertTemplateTreeIsSafe`), and the code generator's handling of
  dictionary keys and keyword arguments is guarded, so a name in a template cannot change the generated code.
- **Render time.** Every compiled template resolves bare names, member access and calls through a few
  functions on Nunjucks' shared runtime module. `HardenNunjucksRuntime` wraps them so a template:
  - resolves bare names only to template variables, own keys of the render data, or own environment globals
  - reads `constructor`, `prototype`, `__proto__` and similar inherited members as `undefined`
  - cannot reach `Function`, `eval`, `Object`, `Reflect`, `globalThis` or `process`
  - cannot read the render context, the environment, loaders, frames or the Nunjucks modules
  - resolves filters, tests and globals only to names the environment registered itself

The parser, code generator, runtime module and `Environment` prototype are shared by every Nunjucks
environment in the process, so one call covers all of them, including templates loaded through `include`
and `import`.

## Installation

```bash
pnpm add @memberjunction/nunjucks-sandbox
```

## API

| Export | Description |
|---|---|
| `HardenNunjucksRuntime(): void` | Installs the compile-time and render-time guards on the process's Nunjucks module. Safe to call any number of times; a hook that already carries the guard is left as it is. Call it before compiling or rendering templates. |
| `AssertTemplateTreeIsSafe(tree: unknown): void` | Checks a parsed Nunjucks template (the root node the Nunjucks parser returns) and throws `TemplateSandboxError` if a name in it could change the generated code. `HardenNunjucksRuntime` already runs this on every parse; call it directly only when you parse templates yourself. |
| `ResolveSafeMemberLookup(obj: unknown, key: string): unknown` | Resolves one member access (`obj[key]`) under the same rules as the hardened runtime. For code that evaluates simple interpolations without compiling a template. |
| `ResolveSafeRootBinding(data, globals, name): unknown` | Resolves a bare name (`{{ name }}`) against the own keys of `data`, then the own keys of `globals`, under the same rules as the hardened runtime. |
| `IsInheritedMemberName(name: string): boolean` | True for a name every plain object inherits (such as `constructor`, `toString`, `__proto__`) or `prototype`. Templates may not use these as keys, argument names, variable names, or filter and test names. |
| `TemplateSandboxError` | The error thrown when a template uses a name, value or call the sandbox does not allow. |

## Usage

```typescript
import nunjucks from 'nunjucks';
import { HardenNunjucksRuntime } from '@memberjunction/nunjucks-sandbox';

// Once, before any template is compiled or rendered.
HardenNunjucksRuntime();

const env = new nunjucks.Environment();

env.renderString('Hello {{ user.name }}', { user: { name: 'Ada' } }); // 'Hello Ada'
env.renderString('{{ user.constructor }}', { user: {} });             // '' (inherited member reads as undefined)
env.renderString('{{ make("x") }}', { make: Function });              // throws
```

When a compiled template is refused, Nunjucks reports it as its own render error, whose message includes
`TemplateSandboxError`. The resolver functions throw `TemplateSandboxError` itself:

```typescript
import { ResolveSafeMemberLookup, ResolveSafeRootBinding, TemplateSandboxError } from '@memberjunction/nunjucks-sandbox';

const data = { user: { name: 'Ada' } };
const user = ResolveSafeRootBinding(data, undefined, 'user');
ResolveSafeMemberLookup(user, 'name');        // 'Ada'
ResolveSafeMemberLookup(user, 'constructor'); // undefined

try {
    ResolveSafeRootBinding({ make: Function }, undefined, 'make');
} catch (e) {
    if (e instanceof TemplateSandboxError) {
        // The value is one the sandbox does not allow.
    }
}
```

Fast paths that resolve simple `{{ a.b.c }}` interpolations without compiling a template should use
`ResolveSafeRootBinding` and `ResolveSafeMemberLookup`, so they apply exactly the same rules as compiled
templates.

## Relationship to `@memberjunction/templates`

`@memberjunction/templates` uses this package for its template engine. It still exports
`TemplateSandboxError`, `HardenNunjucksRuntime`, `AssertTemplateTreeIsSafe`, `ResolveSafeMemberLookup` and
`ResolveSafeRootBinding` for existing callers; those exports are deprecated, and new code should import them
from `@memberjunction/nunjucks-sandbox`.
