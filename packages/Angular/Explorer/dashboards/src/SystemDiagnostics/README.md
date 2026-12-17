# System Diagnostics, Admin & Health Observatory Dashboards

Operational monitoring, engine registry inspection, local cache diagnostics, OpenTelemetry / health probes, and pluggable runtime health widgets in `@memberjunction/ng-dashboards`.

## Components & UI Primitives (Wave S5 Slice 3)

All surfaces compose verified standalone `@memberjunction/ui-primitives-core/angular` elements (`<mj-surface>`, `<mj-card>`, `<mj-stat-tile>`, `<mj-metric>`, `<mj-badge>`, `<mj-row>`, `<mj-icon>`) styled exclusively with semantic `--mj-*` design tokens and preserve `BaseResourceComponent` / `NotifyLoadComplete()` lifecycles:

### 1. `SystemHealthWidgetComponent` (`src/SystemDiagnostics/system-health-widget.component.*`)
- **Registration & Retention**: Standalone `BaseDashboardPart` decorated with `@RegisterClass(BaseDashboardPart, 'SystemHealthWidget')`, exported and tree-shake retained via `src/core-dashboards.module.ts` (`LoadSystemHealthWidget()`).
- **Widget Discovery**: Exposes `static readonly WidgetDiscoveryMetadata` with `SupportedSurfaces: ['home', 'dashboard', 'tray']`, `DefaultSizeClass: 'md'`, `DefaultColSpan: 6`, `DefaultRowSpan: 2`, typed properties (`showCacheStats`, `maxSignals`), and JSON `SettingsSchema`.
- **Runtime Data Sources**: Reads live telemetry from `BaseEngineRegistry.Instance.GetMemoryStats()`, `LocalCacheManager.Instance.IsInitialized`/`GetStats()`, `TelemetryManager.Instance.GetStats()`/`GetInsights()`, and queries recent `MJ: Error Logs` (`ResultType: 'simple'`).
- **Host Contract**: Persists `showCacheStats` via `WidgetHostProps.onSaveUserSettings` and `UserSettingsChanged`; emits `NavigationRequested` (`open-nav-item` to `Monitoring` / `section: 'diagnostics'`).

### 2. Upgraded Dashboards
- **`SystemDiagnosticsComponent`**: Engine Registry summary strip and cards (`<mj-surface>`, `<mj-card>`, `<mj-badge>`, `<mj-row>`), Performance Overview (`<mj-stat-tile>`), and Local Cache Efficiency (`<mj-surface>`, `<mj-stat-tile>`, `<mj-card>` + `<mj-metric>`).
- **`AdminContainer` (`AdminMonitoringComponent` & sibling admin containers)**: Header active section `<mj-badge>` indicator and `<mj-surface Level="base" Padding="none" Radius="none">` content host wrapper.
- **`HealthObservatoryComponent`**: Hero status and duration pills (`<mj-badge>` using `'GREEN' | 'YELLOW' | 'RED'`), probe/telemetry/OTel/share-layer section containers (`<mj-surface>`), and KPI/probe/panel cards (`<mj-card>`).

## Verification

```bash
cd packages/Angular/Explorer/dashboards
pnpm run test:types
pnpm run build
pnpm test
```
