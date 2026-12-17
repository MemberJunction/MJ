# S3-Explorer Slice 1: MJ UI Primitives CSS Wiring & JSX/TSX Back-Compat Verification

- **Packages:** `@memberjunction/ng-explorer-app` (`packages/Angular/Explorer/explorer-app`, `"mjUILayer": "shell"`), `@memberjunction/ng-react` (`packages/Angular/Generic/react`, `"mjUILayer": "widgets"`)
- **Primary Docs:** [Explorer App README](../../../packages/Angular/Explorer/explorer-app/README.md) · [UI Primitives Core README](../../../packages/UI/primitives-core/README.md) · [Wave S1 Primitives Spec](../one-contract-s1-primitives/README.md) · [Wave S1 Sandbox Spec](../one-contract-s1-sandbox/README.md) · [Wave S1 TSX Spec](../one-contract-s1-tsx/README.md)

## Scope & Architecture

### 1. Explorer Shell CSS Wiring (`@memberjunction/ng-explorer-app`)

- **Package Dependency & Lockfile:** `packages/Angular/Explorer/explorer-app/package.json` declares `"@memberjunction/ui-primitives-core": "6.3.0-edge.2"` in `dependencies`, synced into `pnpm-lock.yaml`.
- **Self-Contained Stylesheet Bundling:** `copy-assets` copies `styles/tokens.css` and `styles/primitives.css` from `@memberjunction/ui-primitives-core` into `dist/styles/ui-primitives/` (mirroring the Font Awesome asset bundling pattern so consuming apps such as `MJExplorer` do not require direct package dependencies under strict `pnpm` resolution).
- **Cascade Layer Ordering:** `packages/Angular/Explorer/explorer-app/src/lib/styles.scss` declares `@layer reset, tokens, primitives, components, utilities;` and imports `./styles/ui-primitives/tokens` and `./styles/ui-primitives/primitives` without `.css` extensions so Dart Sass inlines both stylesheets directly inside the cascade with zero raw hex/rgb/hsl color literals.

### 2. Legacy JSX + Explicit JSX + TSX Coexistence Verification (`@memberjunction/ng-react`)

`packages/Angular/Generic/react/src/__tests__/legacy-jsx-and-tsx-backcompat.test.ts` deterministically verifies the Wave S0–S2 host and compiler contract without modifying runtime implementation files:

1. **Omitted `codeLanguage` / `language` Defaults to `'jsx'`:**
   - Legacy `ComponentSpec` payloads omitting `language`/`codeLanguage` resolve to `'jsx'` via `ResolveComponentLanguage` and `ResolveSpecCodeLanguage`, compile via `ComponentCompiler` + `@babel/standalone` with `['react']` presets, render cleanly via React 19 `createRoot`, and mount inside `ComponentFrameHost` with `Language: 'jsx'` and empty `AllowedOperations`.
   - `MJReactComponent` preserves default `'in-realm'` mode when `SandboxMode` is omitted.
2. **Explicit `'jsx'` with Isolated `props.primitives` and `utilities.ops` Allowlist:**
   - Explicit `language: 'jsx'` components receive host-controlled `props.primitives` (`Surface`, `Card`, `Badge`, `Metric`, `Icon`) isolated from colliding user `props.components` entries.
   - `utilities.ops.Execute` succeeds for allowlisted operations (`Tasks.Reassign`) and fails closed for undeclared (`Admin.DropWorkspace`), wildcard (`Tasks.*`), and unpreflighted raw RPC operations (`Admin.BypassPreflight`), emitting `FrameError` with `Source: 'policy'` and `Code: 'OPERATION_NOT_ALLOWED'`.
3. **TSX with TypeScript Interfaces & Generics Coexisting with Legacy JSX:**
   - `language: 'tsx'` specs using `interface`, `type` aliases, `as const`, parameter/return annotations, and generic helper components compile via `ComponentCompiler` + `TSX_BABEL_PRESET` (while rejecting the same source under `'jsx'`).
   - Sequential remounts inside the same `ComponentFrameHost` instance (omitted legacy JSX → TSX → explicit JSX) cleanly tear down prior channels, isolate per-spec `ComponentAccessPolicy` allowlists with zero cross-spec policy bleed, and transition `Language` (`'jsx'` ↔ `'tsx'`) reliably.

## Verification Commands

```bash
pnpm --filter @memberjunction/ng-explorer-app build
pnpm --filter @memberjunction/ng-explorer-app test
pnpm --filter @memberjunction/ng-react build
pnpm --filter @memberjunction/ng-react test:types
pnpm --filter @memberjunction/ng-react test
npm run check:ui
npm run check:guards
npm run check:standards
npm run check:changeset
```
