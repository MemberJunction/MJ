# S2-Mobile: Mobile Component Dashboard Part, WidgetHostProps, Bridge Normalization & `ops.Execute`, Local React 19 WebView Bundle, RN Primitives (G3) & P18 `expo-updates` UX

- **Packages:** `@memberjunction/mobile-app` (`packages/MobileApp`)
- **Primary Docs:** [MobileApp README](../../../packages/MobileApp/README.md) · [UI Primitives Core](../../../packages/UI/primitives-core/README.md) · [Architecture](../../../packages/MobileApp/docs/ARCHITECTURE.md) · [Rendering](../../../packages/MobileApp/docs/RENDERING.md)

## Scope & Architecture

1. **Component Dashboard Part & Card Grid Layout Compatibility (`AC-MOB-1`):**
   - `packages/MobileApp/src/dashboards/dashboard-config.ts` exports `COMPONENT_PART_TYPE_ID` (`D853C60E-B179-4B80-BFF3-B3BAF7A6559F`) and `KindFromPartType(name, partTypeId)` alongside `VIEW_PART_TYPE_ID`, `QUERY_PART_TYPE_ID`, `ARTIFACT_PART_TYPE_ID`, and `WEB_URL_PART_TYPE_ID`.
   - `BuildDashboardConfig` and `ParseDashboardConfig` support both Golden Layout (`{ layout: { root } }`) and layered Card Grid (`{ layoutMode: 'card-grid', cardGrid: { ... } }`) configs with `roleLayouts` priority/UUID tie-breaking and flat `userOverrides` keyed by `placementId`.
   - `packages/MobileApp/src/data/services/explorer.ts` (`LoadDashboard`, `LoadDashboardComponentSpec`) and `packages/MobileApp/src/components/dashboard/DashboardView.tsx` (`ComponentPart`) resolve `Component` dashboard panels as first-class native/DOM widgets instead of falling back to `'unknown'` or desktop-only notices.
2. **`WidgetHostProps`, P11 Bridge Normalization & Closed `ops.Execute` Allowlist (`AC-MOB-2`):**
   - `packages/MobileApp/src/interactive/widget-host-bridge.ts`, `InteractiveComponentRenderer.tsx`, and `dom-host/DomComponentHost.tsx` accept and forward `WidgetHostProps` (`sizeClass`, `placementId`, `surfaceKind`, `settings`, `onRecordOpenRequested`, `onActionRequested`).
   - `packages/MobileApp/src/interactive/dom-host/bridge-protocol.ts` and `DomComponentHost.tsx` normalize `RunView` ISO/Date cells across `postMessage` via explicit `__mjBridgeDateIso` envelopes back into `Date` instances inside the WebView, while `RunQuery` date/datetime cells normalize cleanly to ISO strings.
   - `ops.Execute` (`ExecuteAllowlistedRemoteOperation` and `ServeDomBridgeRequest`) strictly enforces `spec.dataRequirements.remoteOperations` as a closed allowlist and rejects undeclared Remote Operation invocations across both native Hermes and WebView DOM host boundaries.
3. **P7 Local React 19 Asset Resolution, Gate G10 SRI & `props.primitives` (`AC-MOB-3`):**
   - `packages/MobileApp/src/interactive/dom-host/library-definitions.ts` and `packages/MobileApp/src/interactive/dom-host/host-page.ts` contain zero hardcoded public-CDN React 18 or legacy runtime URLs.
   - `ResolveDomHostCoreAssets` and `BuildHostPage` resolve React 19, Babel Standalone, `@memberjunction/react-runtime`, `tokens.css`, `primitives.css`, and Gate G10 SRI metadata strictly through `@memberjunction/react-runtime` (`GetCoreRuntimeLibrariesForHost`, `ResolveLibraryAssetUrl`, `ValidateSriHash`), injecting host-controlled `props.primitives` separately from user `props.components`.
4. **Cross-Platform Design Tokens & 10 RN Widget Primitives with Native Swap-In (`AC-MOB-4`):**
   - `packages/MobileApp/src/theme/tokens.ts` derives `Colors`, `ColorsDark`, `ChatColors`, `Spacing`, `Radius`, `Type`, `ControlHeights`, `IconSizes`, and `BuildNativeTokenTheme` from `@memberjunction/ui-primitives-core/core` (`MJ_RESOLVED_TOKENS_LIGHT` / `MJ_RESOLVED_TOKENS_DARK` / `MJ_SPACING` / `MJ_RADII` / `MJ_TYPOGRAPHY` / `MJ_CONTROL_HEIGHTS` / `MJ_ICON_SIZES`) while preserving legacy exports.
   - `packages/MobileApp/src/interactive/rn-primitives.ts` provides all 10 core RN widget primitives (`surface`, `row`, `badge`, `metric`, `card`, `stat-tile`, `icon`, `empty-state`, `progress-ring`, `button`) + `CreateMobileUIPrimitiveRegistry` (`props.primitives`), `DetectPrimitiveOnlySpec`, and `ShouldUseNativePrimitivesRenderer` wired into `AssessSpec` in `mobile-safety.ts`.
5. **P18 `expo-updates` Host Adapter & One-Tap Update UX (`AC-MOB-5`):**
   - `packages/MobileApp/src/updates/mobile-update-host-adapter.ts`, `update-banner-controller.ts`, `UpdateBanner.tsx`, and `app/_layout.tsx` implement `UpdateHostAdapter` across `idle`, `checking`, `downloading`, `ready-to-apply`, and `store-upgrade-required`, enforce SemVer `minSupportedClientVersion` checks, drive `expo-updates` `checkForUpdateAsync` / `fetchUpdateAsync` / `reloadAsync`, and render the dismissible one-tap reload pill or non-dismissible store-upgrade gate.

## Verification

```bash
pnpm --filter @memberjunction/mobile-app typecheck
pnpm --filter @memberjunction/mobile-app test
pnpm --filter @memberjunction/mobile-app exec vitest run src/__tests__/bridge-normalization-and-ops.test.ts
```
