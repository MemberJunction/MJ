# One Contract — Wave S1 Dashboards (`one-contract-s1-dashboards`)

**Package:** `@memberjunction/ng-dashboard-viewer` (`packages/Angular/Generic/dashboard-viewer`, `"mjUILayer": "widgets"`)  
**Scope:** Wave S1 Slice 1 (`P8`, `P10`, `P13`, `G11`)

---

## 1. Purpose & Architectural Invariants

Wave S1 Dashboards extends `@memberjunction/ng-dashboard-viewer` with layered Card Grid layouts, cached `MJ: Components` specification loading, P10 transitive approval enforcement, P13 unified compiled + runtime widget mounting, and full TypeScript expression parsing in `ComponentTypeToValueType` while keeping existing Golden Layout dashboards 100% backward compatible.

### Non-Negotiable Engineering Rules

1. **Zero `any`, Zero Lazy `unknown`, Zero `.Get()`/`.Set()`**: All layout layers, cache rows, discovery metadata, and `WidgetHostProps` bindings use strongly typed interfaces and `@memberjunction/interactive-component-types` (`JsonObject`, `JsonValue`, `WidgetHostProps`, `WidgetSurface`, `WidgetSizeClass`).
2. **Zero `localStorage` / `sessionStorage`**: Per-placement widget `userSettings` and per-user Card Grid placement overrides persist exclusively via `UserInfoEngine` (`MJ: User Settings`) with deterministic cleanup on placement removal and `ResetToDefault`.
3. **Zero Cross-Package Re-Exports**: All symbols defined in `@memberjunction/ng-dashboard-viewer` export directly from `src/public-api.ts`; widget host types are imported directly from `@memberjunction/interactive-component-types`.
4. **100% Golden Layout Backward Compatibility**: `DashboardConfig.layoutMode` defaults to `'golden-layout'` when omitted; existing layouts, properties, mappings, and wires continue operating unchanged.

---

## 2. Implemented Capabilities

### 2.1 `ComponentTypeToValueType` TypeScript Expression Parser (`src/lib/models/dashboard-properties.ts`)

| TypeScript Expression | Resolved `DashboardValueType` |
|---|---|
| `''`, `null`, `undefined`, `'any'` | `'any'` |
| `'string'`, `'sm' \| 'md' \| 'lg'`, `"asc" \| "desc"`, `string \| 'custom'` | `'string'` |
| `'number'`, `'bigint'`, `1 \| 2 \| 3`, `number \| 0` | `'number'` |
| `'boolean'`, `true \| false` | `'boolean'` |
| `'Date'`, `'date'` | `'date'` |
| `'UUID'`, `'Guid'` | `'uuid'` |
| `T \| null`, `T \| undefined`, `T \| null \| undefined` | Resolved scalar type of `T` |
| Objects, `Record<K, V>`, `Array<T>`, `T[]`, tuples, functions `(...) => ...`, mixed scalar unions | `'unsupported'` |

### 2.2 Card Grid Layout Mode, Layered Resolution & Gate G11 (`src/lib/models/dashboard-types.ts`, `src/lib/models/card-grid-layout.ts`)

- `DashboardConfig` adds optional `layoutMode?: 'golden-layout' | 'card-grid'` (default `'golden-layout'`) and `cardGrid?: CardGridLayoutConfig`.
- `ResolveLayeredCardGridLayout(config, options)`:
  - Selects **one** winning base layout: highest-priority matching `roleLayouts` entry (compared via `UUIDsEqual`, ordinal tie-broken on normalized `roleId`) or else `globalLayout` / `placements`. Placements are **never** merged across roles.
  - Applies flat user overrides keyed by `placementId` (`colSpan`, `rowSpan`, `order`, `hidden`, `config`).
  - Preserves `locked: true` placements untouched and records ignored override attempts in `IgnoredLockedOverrides`.
- `ResetCardGridToDefault(config, options)` + `ClearCardGridUserOverrides(...)`:
  - Restores the winning base layout and deletes stale per-user overrides and unlocked per-placement widget settings via `UserInfoEngine`.
- `ValidateCardGridLayout(layout, context)` (**Gate G11**):
  - Validates grid column bounds, unique `placementId`s, valid `WidgetSurface`, widget existence (`componentName` or `compiledWidgetClassName`), `inputMappings`, static `config.props` types against `ComponentTypeToValueType`, and required properties without defaults.

### 2.3 Keyed Component Spec Cache & P10 Transitive Approval (`src/lib/services/component-spec-cache.service.ts`)

- `ComponentSpecCacheService` / `ComponentSpecCacheStore`:
  - Provider-isolated in-memory cache (`WeakMap<IMetadataProvider, ...>`) using `RunView` with `ResultType: 'simple'`, `SkipTotalRowCount: true`, and batched `Name IN (...)` queries (`GetComponentRecordsBatch`).
  - Deduplicates concurrent in-flight lookups per key.
  - Automatically invalidates on `MJGlobal` `BaseEntityEvent` (`save` / `delete` / `remote-invalidate`) for `MJ: Components`, and supports explicit `Invalidate(name, namespace?)`.
- `EvaluateTransitiveApproval(rootNode, context)` (**P10**):
  - Enforces `ApprovalStatus === 'Approved'` across root and all transitive child dependencies (with cycle detection and diamond DAG memoization).
  - Permits `AllowAuthorPreview` **solely** when `CurrentUserId` matches `rootNode.AuthorUserId` (`UUIDsEqual`) AND all transitive child dependencies are `'Approved'`.
  - Returns structured `TransitiveApprovalDenialReason[]` (`ROOT_NOT_APPROVED`, `DEPENDENCY_NOT_APPROVED`, `AUTHOR_MISMATCH`, `CYCLE_DETECTED`) when denied.

### 2.4 Unified P13 Widget Renderer, `WidgetHostProps` & `WidgetDiscoveryMetadata` (`src/lib/parts/component-part.component.ts`, `src/lib/models/widget-discovery.ts`)

- `ComponentPartComponent` (`@RegisterClass(BaseDashboardPart, 'ComponentPanelRenderer')`) mounts either:
  - Runtime TSX/JSX `ComponentSpec` loaded via `ComponentSpecCacheService`, or
  - Compiled Angular widget classes resolved via `MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, compiledWidgetClassName)` (zero new `DashboardPartType` rows).
- Builds strongly-typed `WidgetHostProps` (`componentRole: 'widget'`, `surface`, `placementId`, `sizeClass`, `hostContext`, `userSettings`, `onOpenRecord`, `onInvokeAction`, `onNotify`, `onSaveUserSettings`).
- Persists per-placement `userSettings` exclusively via `UserInfoEngine` under `InteractiveComponents_UserState_Root/dashboard-widget-placement/<dashboardId>/<placementId>` and cleans up entries on placement removal or `ResetToDefault`.
- Exports `WidgetDiscoveryMetadata`, `BuildWidgetDiscoveryFromSpec`, `BuildWidgetDiscoveryFromCompiledClass`, and `DiscoverCompiledWidgets`.

---

## 3. Verification Commands

```bash
pnpm --filter @memberjunction/ng-dashboard-viewer build
pnpm --filter @memberjunction/ng-dashboard-viewer test:types
pnpm --filter @memberjunction/ng-dashboard-viewer test
npm run check:guards
npm run check:ui
npm run check:naming
npm run check:changeset
```
