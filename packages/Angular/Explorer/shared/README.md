# @memberjunction/ng-shared

Shared services, base classes, and utility components used across all MemberJunction Explorer Angular packages. This is the foundational shared layer that most other Explorer packages depend on.

## Overview

This package provides the core services and abstractions that enable MemberJunction Explorer's component ecosystem. The `SharedService` singleton manages application startup, metadata loading, resource types, and engine pre-warming. The `NavigationService` centralizes all tab and record navigation with shift-key detection for power users. Base classes like `BaseNavigationComponent` and `BaseResourceComponent` define the contracts for routable and resource-bound components.

```mermaid
graph TD
    SS["SharedService\n(Singleton)"] --> MD["Metadata Loading"]
    SS --> RT["ResourceType Management"]
    SS --> EW["Engine Pre-warming"]
    SS --> EVT["Event System"]

    NS["NavigationService"] --> WSM["WorkspaceStateManager"]
    NS --> AM["ApplicationManager"]
    NS --> SK["Shift-Key Detection"]

    BNC["BaseNavigationComponent"] --> BRC["BaseResourceComponent"]
    BRC --> RD["ResourceData"]

    TS["TitleService"] --> DT["Document Title"]
    DMS["DeveloperModeService"] --> US["User Settings\n(Persistence)"]

    style SS fill:#7c5295,stroke:#563a6b,color:#fff
    style NS fill:#2d6a9f,stroke:#1a4971,color:#fff
    style BNC fill:#2d6a9f,stroke:#1a4971,color:#fff
    style BRC fill:#2d8659,stroke:#1a5c3a,color:#fff
    style TS fill:#b8762f,stroke:#8a5722,color:#fff
    style DMS fill:#b8762f,stroke:#8a5722,color:#fff
    style MD fill:#2d8659,stroke:#1a5c3a,color:#fff
    style RT fill:#2d8659,stroke:#1a5c3a,color:#fff
    style EW fill:#2d8659,stroke:#1a5c3a,color:#fff
    style EVT fill:#2d8659,stroke:#1a5c3a,color:#fff
    style WSM fill:#b8762f,stroke:#8a5722,color:#fff
    style AM fill:#b8762f,stroke:#8a5722,color:#fff
    style SK fill:#b8762f,stroke:#8a5722,color:#fff
    style RD fill:#b8762f,stroke:#8a5722,color:#fff
    style DT fill:#b8762f,stroke:#8a5722,color:#fff
    style US fill:#b8762f,stroke:#8a5722,color:#fff
```

## Features

- **SharedService**: Application startup, metadata refresh, resource type registry, event broadcast, notification helpers, engine pre-warming (AIEngineBase, DashboardEngine, ArtifactMetadataEngine)
- **NavigationService**: Centralized navigation with auto shift-key detection for "open in new tab" behavior, Home app integration, entity/record/dashboard/query/view/search tab creation, `MOVED_NAV_ITEMS` / `ResolveRetiredApplication` redirect resolution across consolidated applications (supporting `FromApplicationRetired` and `ToQueryParams`), and owner-scoped `ObserveTabQueryParams(tabId, owner)` (deduplicates consecutive identical params for the same visible owner while re-emitting on resource switches back to the owner even when params are unchanged, except skipping a transient empty `{}` on return when the owner previously had non-empty params so the tab container's `savedQueryParams` restore supplies the value without resetting cached state; clearing params while visible still emits `{}` and `SwitchToAppHome` still force-resets via `NotifyQueryParamsChanged(tabId, {}, true)`)
- **User Preference Helpers**: `ReadUserJsonSetting`, `WriteUserJsonSetting`, `WriteUserJsonSettingDebounced`, and `FlushPendingUserJsonSetting` persist dashboard and split-pane layout state through `UserInfoEngine.Instance` without browser storage
- **BaseNavigationComponent**: Base class for all routable Explorer components
- **BaseResourceComponent**: Base class for resource-bound components (dashboards, views, custom resources) with lifecycle events (LoadStarted, LoadComplete, ResourceRecordSaved)
- **EventCodes**: Standardized event code constants for component communication
- **TitleService**: Manages the browser document title based on active tab
- **DeveloperModeService**: Toggleable developer mode persisted to User Settings, with role-based access (Developer, Admin, System Administrator, Integration roles)
- **SYSTEM_APP_ID**: System-level application identifier constant

## Installation

```bash
npm install @memberjunction/ng-shared
```

## Key Dependencies

| Dependency | Purpose |
|---|---|
| `@memberjunction/core` | Metadata, StartupManager, CompositeKey |
| `@memberjunction/core-entities` | ResourceTypeEntity, ResourceData, DashboardEngine, UserNotificationEntity |
| `@memberjunction/global` | MJGlobal event system, InvokeManualResize |
| `@memberjunction/graphql-dataprovider` | GraphQLDataProvider |
| `@memberjunction/ai-engine-base` | AIEngineBase (pre-warming) |
| `@memberjunction/ng-base-application` | WorkspaceStateManager, ApplicationManager, TabService |
| `@memberjunction/ng-base-types` | BaseAngularComponent |
| `@memberjunction/ng-notifications` | MJNotificationService |
| `rxjs` | Observables, BehaviorSubject |

## Usage

### SharedService

```typescript
import { SharedService } from '@memberjunction/ng-shared';

@Component({ /* ... */ })
export class MyComponent {
  constructor(private shared: SharedService) {}

  async ngOnInit() {
    // Refresh metadata
    await SharedService.RefreshData(true);

    // Access resource types
    const resourceTypes = SharedService.ResourceTypes;

    // Show notification
    this.shared.CreateSimpleNotification('Record saved!', 'success', 2000);
  }
}
```

### NavigationService

```typescript
import { NavigationService } from '@memberjunction/ng-shared';

@Component({ /* ... */ })
export class MyComponent {
  constructor(private nav: NavigationService) {}

  openRecord(entityName: string, pkey: CompositeKey) {
    // Automatically detects shift-key for new tab behavior
    this.nav.NavigateToRecord(entityName, pkey);
  }

  openDashboard(dashboardId: string) {
    this.nav.NavigateToDashboard(dashboardId);
  }
}
```

#### Embedded-App Shell Hooks (Related to #7805)

- **`ObserveTabQueryParams(tabId, owner)`**: Tracks owner visibility inside `distinctUntilChanged` before filtering so returning to a shared tab re-emits its params (skipping transient empty `{}` placeholders when returning to an owner that previously had non-empty params).
- **`ShiftClickOpensNewTab` / `protected shouldForceNewTab(options)`**: Defaults to `true`. When set to `false` (synced from `ShellChromeFlags.shiftClickOpensNewTab`), Shift-clicking navigates in place while explicit `options.forceNewTab` overrides still win.
- **`BeforeNavigate$` / `CheckBeforeNavigate(target)` / `protected allowNavigation(event)`**: Synchronous cancelable navigation guard (`BeforeNavigateEvent` with typed `BeforeNavigateTarget` union `BeforeNavigateTargetKind`). Wired into all 10 `Open*` methods (`OpenNavItem`, `OpenEntityRecord`, `OpenView`, `OpenDashboard`, `OpenArtifact`, `OpenDynamicView`, `OpenQuery`, `OpenNewEntityRecord`, `OpenSearch`, `OpenNavItemByName`) and emitted once per navigation (`OpenNavItemByName` delegates through a private helper). Set `event.Cancel = true` (and optional `event.Reason`) to abort navigation without mutating workspace tabs.

### BaseResourceComponent

```typescript
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

@RegisterClass(BaseResourceComponent, 'MyResource')
@Component({ selector: 'my-resource', template: '...' })
export class MyResource extends BaseResourceComponent {
  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return data.Name;
  }
  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return 'fa-solid fa-chart-bar';
  }
}
```

### DeveloperModeService

```typescript
import { DeveloperModeService } from '@memberjunction/ng-shared';

@Component({ /* ... */ })
export class MyComponent {
  constructor(private devMode: DeveloperModeService) {}

  ngOnInit() {
    this.devMode.IsEnabled$.subscribe(enabled => {
      this.showDevTools = enabled;
    });
  }
}
```

### DeveloperModeService
Toggle developer mode features with `UserInfoEngine` persistence.

### User Preference Helpers

Typed JSON preference persistence backed exclusively by `UserInfoEngine.Instance` (never `localStorage` or `sessionStorage`):

```typescript
import {
  ReadUserJsonSetting,
  WriteUserJsonSetting,
  WriteUserJsonSettingDebounced,
  FlushPendingUserJsonSetting,
} from '@memberjunction/ng-shared';

const prefs = ReadUserJsonSetting('mj.dataExplorer.layout.v1', DEFAULT_PREFS);
WriteUserJsonSettingDebounced('mj.dataExplorer.layout.v1', { ...prefs, navWidth: 320 });
await FlushPendingUserJsonSetting('mj.dataExplorer.layout.v1');
```

## Exported API

| Export | Type | Description |
|---|---|---|
| `SharedService` | Service | Core singleton for app state, metadata, resource types |
| `NavigationService` | Service | Centralized navigation with shift-key detection |
| `TitleService` | Service | Browser document title management |
| `DeveloperModeService` | Service | Developer mode toggle with persistence |
| `ReadUserJsonSetting` | Function | Parse typed JSON settings via `UserInfoEngine.Instance` |
| `WriteUserJsonSetting` | Function | Persist JSON settings immediately via `UserInfoEngine.Instance` |
| `WriteUserJsonSettingDebounced` | Function | Debounce rapid preference updates per key |
| `FlushPendingUserJsonSetting` | Function | Flush queued debounced preference writes on teardown |
| `CancelPendingUserJsonSetting` | Function | Cancel queued debounced preference writes |
| `BaseNavigationComponent` | Abstract Class | Base for routable components |
| `BaseResourceComponent` | Abstract Class | Base for resource-bound components |
| `EventCodes` | Constants | Standardized event codes |
| `SYSTEM_APP_ID` | Constant | System-level application identifier |
| `SharedModule` | NgModule | Module declaration |

## Build

```bash
cd packages/Angular/Explorer/shared && npm run build
```

## License

Business Source License 1.1 — see [LICENSE](../../../../LICENSE) for details.

## Related Guides

- [Navigation & Routing Guide](../../../../guides/NAVIGATION_AND_ROUTING_GUIDE.md)
- [Building UI on MJ](../../../../guides/BUILDING_UI_ON_MJ.md)
- [UI Layering Guide](../../../../guides/UI_LAYERING_GUIDE.md)
