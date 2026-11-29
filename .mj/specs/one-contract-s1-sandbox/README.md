# One Contract — Wave S1-Sandbox (`one-contract-s1-sandbox`)

**Package:** `@memberjunction/ng-react` (`packages/Angular/Generic/react`)  
**Scope:** Wave S1 Slice 2 (`#5257`, `P11` Opaque-Origin Sandboxed Component Host, `BridgeDataProvider` Date Normalization & `utilities.ops` Allowlist)

---

## 1. Purpose & Architectural Invariants

Wave S1-Sandbox introduces an opt-in, defense-in-depth opaque-origin execution host (`'iframe-opaque'`) inside `@memberjunction/ng-react` so untrusted or third-party interactive components run isolated from host cookies, storage, and DOM while preserving 100% backward compatibility for existing `'in-realm'` consumers.

### Non-Negotiable Rules

1. **Strict Sandbox & CSP (`SandboxFrameConfig`)**:
   - `<iframe sandbox>` strictly emits `'allow-scripts'` and rejects `allow-same-origin`, `allow-top-navigation`, `allow-forms`, and every other privilege-widening token.
   - CSP enforces `default-src 'none'`, `connect-src 'none'`, `frame-src 'none'`, `form-action 'none'`, `base-uri 'none'`, `object-src 'none'`, accepting only validated `https://` and packaged `app://` Desktop/Mobile origins plus explicit nonces.
2. **Versioned Protocol & Pluggable Transports (`SandboxProtocol`)**:
   - Protocol v1 (`SANDBOX_PROTOCOL_VERSION = 1`) defines discriminated envelopes (`init`, `ready`, `rpc-request`, `rpc-response`, `event`, `height`, `error`, `destroy`) validated on both send and receive.
   - Supports `MessagePortSandboxTransport` (Web/Electron `MessageChannel`) and `WebViewSandboxTransport` (JSON-string Mobile WebView bridge).
3. **Fail-Closed Access Policy (`ComponentAccessPolicy`) & Field-Level Security**:
   - Default-deny when `ComponentDataRequirements` is missing or empty.
   - Enforces exact entity read/create/update/delete permissions, declared query names/categories, and exact `utilities.ops` `ComponentOperationDataRequirement` allowlist keys (rejecting wildcards and optional rate-limit violations) before invoking any host provider.
   - Enforces `AssertClientInputWritableForUser` (including `OldValues___` keys) before `SetMany`/`Save` in `BridgeHostDispatcher.handleSaveEntity` alongside `BaseEntity` `Update-Deny` checks.
4. **P11 Row Date Parity (`BridgeDataProvider` & `BridgeHostDispatcher`)**:
   - `RunView` simple-mode date/datetime fields deserialize into real `Date` instances using entity field metadata (`EntityFieldTSType.Date` / `TypeScriptTypeFromSQLType`), leaving `null`, empty strings, and unparseable values untouched (`ProviderBase.NormalizeSimpleRowTypes` parity).
   - `RunQuery` date/datetime values remain ISO strings across both `MessagePort` and `WebView` transports.
5. **Multi-Window Electron Safety & Opt-In Compatibility (`ComponentFrameHost` & `MJReactComponent`)**:
   - `ComponentFrameHost` uses `inject(DOCUMENT)` and `doc.defaultView` with zero bare global `document` or `window` references.
   - `<mj-react-component>` defaults `SandboxMode` to `'in-realm'` and provides opt-in `'iframe-opaque'` delegation.
6. **Code Hygiene**:
   - Zero `any`, zero lazy `unknown` casts, zero `localStorage`, zero cross-package re-exports, zero hardcoded CSS colors (semantic `--mj-*` tokens only), and zero legacy codename references.

---

## 2. Implemented Modules (`packages/Angular/Generic/react/src/lib/sandbox/`)

| File | Key Exports |
|---|---|
| `sandbox-protocol.ts` | `SANDBOX_PROTOCOL_VERSION`, `SandboxMessage`, `ValidateSandboxMessage`, discriminated guards, `MessagePortSandboxTransport`, `WebViewSandboxTransport` |
| `component-access-policy.ts` | `ComponentAccessPolicy`, `ComponentAccessPolicyError`, `AccessPolicyDecision` |
| `sandbox-frame-config.ts` | `REQUIRED_SANDBOX_ATTRIBUTE`, `ResolveSandboxAttribute`, `ParseAndValidateSandboxOrigin`, `GenerateSandboxNonce`, `BuildSandboxCspString`, `BuildSandboxFrameConfig`, `BuildSandboxSrcDocHtml` |
| `bridge-data-provider.ts` | `BridgeDataProvider`, `BridgeHostDispatcher`, `NormalizeBridgeRunViewResult`, `NormalizeBridgeRunQueryResult`, `CreateDefaultOperationExecutor` |
| `component-frame-host.ts` | `ComponentFrameHost` (`<mj-component-frame-host>`), `SandboxTransportFactory` |
| `mj-react-component.component.ts` | `SandboxMode` (`'iframe-opaque' \| 'in-realm'`), opt-in delegation to `<mj-component-frame-host>` |

---

## 3. Verification Commands

```bash
pnpm --filter @memberjunction/ng-react build
pnpm --filter @memberjunction/ng-react test:types
pnpm --filter @memberjunction/ng-react test
npm run check:guards
npm run check:standards
npm run check:ui
npm run check:changeset
```
