# One-Contract S1-TSX: Typed TSX Compilation, Server Type-Checking, and Accessibility Auditing

## Overview

The **S1-TSX** slice adds full end-to-end support for strongly-typed interactive components authored with `codeLanguage: 'tsx'` while preserving bit-for-bit compilation parity for existing JavaScript/JSX components (Gate G9) and enforcing strict TypeScript diagnostics on the server (Gate G8).

## Implemented Capabilities

### 1. TSX Compilation & Theme Token Surface Mapping (`@memberjunction/react-runtime`, `@memberjunction/mobile-app`)

- **Gate G9 Compilation Parity**: `ResolveSpecCodeLanguage`, `ResolveBabelPresetsForLanguage`, and `ResolveBabelFilename` route `'tsx'` specs through Babel with `['typescript', { isTSX: true, allExtensions: true }]` before React JSX transform, stripping type annotations cleanly while producing bit-for-bit identical compiled output when `codeLanguage` is `'jsx'` or omitted.
- **Hermes Mobile Parity**: `HERMES_COMPILER_CONFIG` in `packages/MobileApp/src/interactive/hermes-babel.ts` keeps `ComponentCompiler`'s base `DEFAULT_PRESETS` (`['react']`) alongside Hermes `transform-async-to-generator` so legacy JSX specs compile identically to pre-S1-TSX behavior while `ComponentCompiler` resolves `TSX_BABEL_PRESET` per-call when `codeLanguage === 'tsx'` (`CreateHermesCompilerConfig(basePresets, language)` also supports explicit per-language resolution).
- **Non-Color & Container Contrast Tokens**: `BuildStylesFromTheme(source?)` maps typography (`fontFamily`, `typeScale`, `fontWeights`, `lineHeights`), border radii (`radii`), elevation shadows (`shadows`), spacing (`spacing`), and container-scoped surface contrast tokens for `DataGrid` and `SimpleChart` elements.

### 2. Spec Declaration Generator & Server Type-Check Service (`@memberjunction/react-linter`)

- **`GenerateComponentSpecDeclarations(spec, options)`** generates a self-contained virtual `spec-contract.d.ts` ambient contract resolving:
  - Missing inline `fieldMetadata` via caller-supplied `entityMetadataResolver` (server/metadata registry fallback) before falling back to open `Record<string, unknown>` shapes.
  - Exact wire date semantics: `RunView` entity date fields typed as `Date`, and `RunQuery` date columns typed as ISO `string`.
  - Dependencies lacking inline `properties` arrays, non-TS property type descriptors (`Entity`, `Enum`, `Object`, etc.) paired with `spec.typeDefinitions`, and deterministic prop vs event callback name collisions (`events.<eventName>` + collision diagnostics).
  - Dedicated `props.primitives: UIPrimitiveRegistry` typed cleanly from `@memberjunction/ui-primitives-core` without polluting `props.components`.
  - `dataRequirements.queries` bindings and `dataRequirements.operations` / `remoteOperations` mapped onto `utilities.ops`.
- **Gate G8 (`TypeCheckTsxComponentSpec`)**: Compiles the generated declarations together with the component TSX source using the TypeScript compiler API with `strict: true` and `erasableSyntaxOnly: true`, returning line/column-mapped diagnostics and a deterministic SHA-256 `contractHash`.

### 3. TSX Mode Linting & Security Rules (`@memberjunction/react-linter`)

- When linting a `'tsx'` spec, `ComponentLinter` bypasses the 20 legacy AST type-inference and schema type-guess rules (relying on `TypeCheckTsxComponentSpec` instead) while keeping all structural, data-access, hook, best-practice, and security rules enabled — leaving legacy `type-inference-engine.ts` completely untouched.
- Added `no-unsafe-eval-or-dom` (`NoUnsafeEvalOrDomRule`) to block `eval()`, `new Function()` / `Function()`, string/template-literal `setTimeout`/`setInterval`, `dangerouslySetInnerHTML`, `.innerHTML`/`.outerHTML` writes, `document.write()`/`writeln()`/`document.cookie`, and `localStorage`/`sessionStorage` (including bracket access `['...']`, optional chaining `?.`, and `window`/`globalThis` paths), and updated `no-window-access` to block `globalThis` alongside `window` across dot, bracket, and optional-chaining accesses.
- Updated `single-function-only` to permit top-level TypeScript `interface` and `type` declarations in TSX specs.

### 4. Accessibility Audit Harness (`@memberjunction/react-test-harness`)

- **`RunAccessibilityAudit(page, options)`** (with `@deprecated runAccessibilityAudit` alias) injects the local `axe-core` bundle offline via `page.addScriptTag` (or delegates to a pluggable `axeRunner`), executes WCAG 2.0/2.1 A/AA audits by default, sorts findings deterministically, fails on `'serious'` and `'critical'` impacts by default (`failOnImpacts`), and optionally throws `AccessibilityAuditError` or attaches results directly onto `ComponentExecutionResult.accessibilityAudit`.

## Verification Commands

```bash
pnpm --filter @memberjunction/react-runtime build && pnpm --filter @memberjunction/react-runtime test
pnpm --filter @memberjunction/mobile-app exec vitest run src/__tests__/hermes-babel.test.ts
pnpm --filter @memberjunction/react-linter build && pnpm --filter @memberjunction/react-linter test
pnpm --filter @memberjunction/react-test-harness build && pnpm --filter @memberjunction/react-test-harness test
```
