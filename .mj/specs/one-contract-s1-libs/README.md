# One Contract — Wave S1-Libs (`one-contract-s1-libs`)

**Packages:** `@memberjunction/react-runtime` (`packages/React/runtime`), `@memberjunction/core-entities` (`packages/MJCoreEntities`)  
**Scope:** Wave S1 Slice 3 (`P7` Host Asset Base Resolver, `G10` SRI Integrity Verification & Pinned SemVer, React 19 Host Runtime Config, `ComponentMetadataEngine.FindComponent` Version/Approval Filtering)

---

## 1. Purpose & Architectural Invariants

Wave S1-Libs eliminates mandatory reliance on public CDNs (`unpkg.com`, `cdn.jsdelivr.net`) for packaged/air-gapped hosts, enforces supply-chain Subresource Integrity (SRI) and exact pinned versioning under Gate G10, introduces React 19 host-resolved runtime defaults without breaking React 18 or `GetCoreRuntimeLibraries(debug)` consumers, and adds strongly-typed `Version` / `VersionSequence` / `ApprovalStatus` filtering to `ComponentMetadataEngine.FindComponent`.

### Non-Negotiable Rules

1. **Zero Public CDN Calls When Host Asset Base Is Configured (`P7`)**: `ResolveLibraryAssetUrl` and `GetCoreRuntimeLibrariesForHost` resolve `https://`, `/relative`, and `app://` bases deterministically with `fallbackCdnUrls: []`, rejecting public CDN hosts and path traversal sequences (`..`, `%2e`, `\`, `\0`, `//`, `javascript:`, `data:`).
2. **Gate G10 Supply-Chain Integrity**: `ValidatePinnedLibraryVersion` rejects floating semver ranges (`^`, `~`, `*`, `x`, `>=`, `||`, `latest`), while `ValidateSriHash` and `VerifyLibraryAssetIntegrity` enforce `sha256-`/`sha384-`/`sha512-` W3C SRI digests using SubtleCrypto (`SHA-384` default) and fail closed on any byte-level tampering.
3. **100% Backward Compatibility**: `GetCoreRuntimeLibraries(debug)` continues returning React 18.2.0 CDN URLs unchanged; `axios` is marked `deprecated: true` and pruned from new host defaults without breaking legacy callers; `ComponentMetadataEngine.FindComponent` preserves positional `(name, namespace?, registry?, contextUser?)` arguments alongside `FindComponentOptions`.
4. **Strong Typing & MJ Standards**: Zero `any`, zero lazy `unknown` casts, entity-derived `ComponentApprovalFilter = MJComponentEntity['ApprovalStatus'] | 'Any'`, SQL escaping via `EscapeSQLString`, and zero cross-package re-exports.

---

## 2. Implemented Capabilities

### 2.1 `library-asset-resolver.ts` (`packages/React/runtime/src/utilities/library-asset-resolver.ts`)

| Export | Responsibility |
|---|---|
| `IsAllowedAssetBaseUrl` / `NormalizeAssetBaseUrl` | Validates `https://`, single-slash `/relative`, `app://`, and loopback `http://localhost` bases; rejects traversal, query/hash, credentials, and public CDN hosts. |
| `SanitizeRelativeAssetPath` / `ResolveLibraryAssetUrl` | Rejects `..`, `%2e`, `\`, `\0`, scheme prefixes, and joins relative paths deterministically onto `assetBaseUrl`. |
| `IsPinnedSemVer` / `ValidatePinnedLibraryVersion` | Gate G10 exact `MAJOR.MINOR.PATCH` semver validation; rejects `^`, `~`, `*`, `x`, range operators, and `latest`. |
| `ValidateSriHash` / `ParseSriIntegrity` / `IsValidSriHash` | Validates W3C SRI tokens (`sha256-`, `sha384-`, `sha512-`) with exact base64 byte-length verification. |
| `ComputeSriDigest` / `VerifyLibraryAssetIntegrity` / `AssertLibraryAssetIntegrity` | Computes and verifies cryptographic SRI digests via `globalThis.crypto.subtle` (SHA-384 default) using constant-time digest comparison and fail-closed error results. |
| `MULTI_ASSET_LIBRARY_SPECS` / `GetMultiAssetLibrarySpec` / `BuildLibraryAssetManifest` / `ResolveLibraryManifest` | Models and resolves multi-asset JS, paired CSS, static assets, and Web Worker manifests (`ApexCharts`, `ag-grid`, `leaflet`, `mapbox-gl`). |

### 2.2 `core-libraries.ts` (`packages/React/runtime/src/utilities/core-libraries.ts`)

- `GetCoreRuntimeLibrariesForHost(options?: CoreLibraryHostOptions)`:
  - Defaults to `reactVersion: '19'` (`19.1.0`) resolved under `assetBaseUrl` (defaulting to `/assets/mj-libs` for React 19 when `assetBaseUrl` is omitted) with zero public CDN calls and `fallbackCdnUrls: []`.
  - Supports `reactVersion: '18'` (`18.2.0`) via `assetBaseUrl` or legacy CDN fallback when `assetBaseUrl` is omitted.
  - Validates `pinnedVersions` and `integrityByLibraryId` against Gate G10.
  - Prunes `axios` by default; exports `DEPRECATED_AXIOS_LIBRARY_CONFIG` and `GetDeprecatedAxiosLibraryConfig` with `deprecated: true` and `includeDeprecatedAxios` escape hatch.
- `GetCoreRuntimeLibraries(debug)` and `getCoreRuntimeLibraries(debug)` remain 100% backward-compatible.

### 2.3 `ComponentMetadataEngine.FindComponent` (`packages/MJCoreEntities/src/engines/component-metadata.ts`)

- Adds `FindComponentOptions`:
  - `namespace?: string`
  - `registry?: string`
  - `version?: string` — exact `Version` match filter
  - `approvalStatus?: ComponentApprovalFilter` (`MJComponentEntity['ApprovalStatus'] | 'Any'`) — P10 approval status filter
  - `orderByLatestVersion?: boolean` — orders by `VersionSequence DESC` (defaults to `true` in options mode when `version` is omitted) and deterministically picks the highest `VersionSequence`
  - `contextUser?: UserInfo`
  - `provider?: IMetadataProvider` — routes through `RunView.FromMetadataProvider(provider)` for multi-provider isolation
- Preserves positional `FindComponent(name, namespace?, registry?, contextUser?)` overload 100% unchanged.

### 2.4 World Integration Fixture & Cross-Stack Check

- `packages/IntegrationTests/world/s1-libs-component-world.mjs`: Seeds 27 realistic records across 3 `Company` organizations, 3 `Role`s + 3 `EntityPermission` grants (`MJ: Components`), 4 `User`s + 4 `UserRole` assignments, 2 `ComponentRegistry` records, 4 `ComponentLibrary` records (`ApexCharts`, `ag-grid`, `leaflet`, `mapbox-gl`), and 4 `Component` versions (`Approved` v1.0.0 & v2.0.0, `Pending` v3.0.0-rc.1, `Rejected` v4.0.0-alpha).
- `packages/IntegrationTests/checks/s1-libs-component-resolution.check.mjs` (registered in `test-harnesses/integration.mjs` as `s1-libs-component-resolution`): Executes `ComponentMetadataEngine.Instance.FindComponent` version/approval/registry resolution, fail-closed RLS permission enforcement, React 19 `app://mj-libs` Gate G10 SHA-384 verification (including byte-tamper rejection), and multi-asset manifest resolution across both SQL Server and PostgreSQL dialects.

---

## 3. Verification Commands

```bash
cd packages/MJCoreEntities && pnpm run build
cd packages/React/runtime && pnpm run build
cd packages/React/runtime && pnpm test
cd packages/MJCoreEntities && npx vitest run src/__tests__/component-metadata.test.ts src/__tests__/ComponentMetadataEngine.test.ts
node test-harnesses/integration.mjs --check s1-libs-component-resolution
npm run check:guards
npm run check:standards
npm run check:esm
npm run check:changeset
```
