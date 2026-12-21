# @memberjunction/ng-base-application

Base application class system for app-centric navigation in MemberJunction Explorer. Provides extensible application classes, workspace configuration types, tab management, and state persistence.

## Overview

This package defines the foundational architecture for MemberJunction's multi-application workspace. Each "application" in MJ Explorer is an instance of `BaseApplication` (or a subclass) that provides its own navigation items, color theme, lifecycle hooks, and default dashboard. The `ApplicationManager` service handles loading, ordering, and switching between applications, while `WorkspaceStateManager` and `GoldenLayoutManager` handle tab state and layout persistence.

```mermaid
graph TD
    AM["ApplicationManager\n(Singleton Service)"] --> BA["BaseApplication\nInstances"]
    AM --> WSM["WorkspaceStateManager"]
    WSM --> GLM["GoldenLayoutManager"]
    WSM --> TS["TabService"]
    BA --> NI["NavItem[]"]
    BA --> TR["TabRequest"]
    BA --> DE["DashboardEngine\n(Default Tab)"]

    style AM fill:#7c5295,stroke:#563a6b,color:#fff
    style BA fill:#2d6a9f,stroke:#1a4971,color:#fff
    style WSM fill:#2d6a9f,stroke:#1a4971,color:#fff
    style GLM fill:#2d8659,stroke:#1a5c3a,color:#fff
    style TS fill:#2d8659,stroke:#1a5c3a,color:#fff
    style NI fill:#b8762f,stroke:#8a5722,color:#fff
    style TR fill:#b8762f,stroke:#8a5722,color:#fff
    style DE fill:#b8762f,stroke:#8a5722,color:#fff
```

## Features

- **BaseApplication class**: Extensible via `@RegisterClass` for custom app behavior
- **ApplicationManager**: Loads user applications, manages active app state, handles `UserApplication` records
- **WorkspaceStateManager**: Persists and restores tab state across sessions
- **GoldenLayoutManager**: Manages the Golden Layout tab container
- **TabService**: Programmatic tab creation, switching, and closing
- **Type-safe interfaces**: `NavItem`, `TabRequest`, `WorkspaceConfiguration`
- **Dashboard integration**: Auto-loads default dashboards for apps with no nav items
- **Lifecycle hooks**: `OnActivate()` / `OnDeactivate()` for custom initialization and cleanup

## Installation

```bash
npm install @memberjunction/ng-base-application
```

## Key Dependencies

| Dependency | Purpose |
|---|---|
| `@memberjunction/core` | Metadata, entity access |
| `@memberjunction/core-entities` | DashboardEngine, UserApplicationEntity |
| `@memberjunction/global` | RegisterClass, ClassFactory |
| `golden-layout` | Tab container layout engine |
| `rxjs` | Observable state management |

## Usage

### Extending BaseApplication

```typescript
import { RegisterClass } from '@memberjunction/global';
import { BaseApplication } from '@memberjunction/ng-base-application';

@RegisterClass(BaseApplication, 'CRMApplication')
export class CRMApplication extends BaseApplication {
  override GetNavItems(): NavItem[] {
    const items = super.GetNavItems();
    // Add dynamic items based on permissions
    return items;
  }

  override async OnActivate(): Promise<void> {
    // Custom initialization when app becomes active
  }
}
```

### Using ApplicationManager

```typescript
import { ApplicationManager } from '@memberjunction/ng-base-application';

@Component({ /* ... */ })
export class AppSwitcherComponent {
  constructor(private appManager: ApplicationManager) {}

  ngOnInit() {
    this.appManager.Applications.subscribe(apps => {
      this.apps = apps; // User's active applications
    });
  }

  switchApp(app: BaseApplication) {
    this.appManager.SetActiveApp(app);
  }
}
```

### Hostname-Based Default Landing (`LandingHostnames`)

A single MJExplorer deployment serving multiple custom domains (for example, an internal Explorer domain and a public portal domain) can route bare-root (`/`) visits to a specific application using app-scoped rows in **`MJ: Application Settings`** (no schema migration required):

| Setting Name | Scope | Value | Behavior |
|---|---|---|---|
| `LandingHostnames` | App-scoped (`ApplicationID` required; global `NULL` rows are ignored) | JSON string array (`["portal.example.com", "*.portal.example.com"]`) or comma-/whitespace-separated list (`portal.example.com, *.portal.example.com`) | Matches `window.location.hostname` to select the landing application. Exact matches outrank `*.` wildcards; ties break by lowest `DefaultSequence`. |
| `LandingHostnamesOverrideWorkspace` | App-scoped (optional) | `'true'` (default) or `'false'` / `'0'` / `'no'` / `'off'` | When `true`, a hostname match on `/` takes precedence over saved workspace tabs from other apps (while still restoring any saved tab on the matched app itself, and leaving other apps' saved tabs intact). Set to `'false'` on internal Explorer domains that should restore the user's saved workspace across domains. |

**Matching details:**
- `*.example.com` matches subdomains (`portal.example.com`, `a.b.example.com`) and does **not** match the apex (`example.com`) or suffix look-alikes (`notexample.com`).
- Patterns are compared against `window.location.hostname`, which excludes port numbers, uses punycode for IDN domains (`xn--...`), and keeps brackets on IPv6 literals (`[::1]`).
- Deep links (such as `/app/data-explorer/...`) always take precedence over `LandingHostnames`.

## Exported API

| Export | Type | Description |
|---|---|---|
| `BaseApplication` | Class | Base class for application definitions |
| `ApplicationManager` | Service | Manages application instances and active state |
| `WorkspaceStateManager` | Service | Persists and restores workspace tab state |
| `GoldenLayoutManager` | Service | Manages Golden Layout tab container |
| `TabService` | Service | Programmatic tab management |
| `MeetActiveSessionService` | Service | Tracks active MJ Meet LiveKit calls across Explorer tab/app navigation |
| `MEET_APPLICATION_ID` | Constant | Stable `MJ: Applications.ID` of the Meet application |
| `FormatMeetCallElapsed` | Function | Formats elapsed call seconds as `MM:SS` or `H:MM:SS` |
| `NavItem` | Interface | Navigation item configuration |
| `TabRequest` | Interface | Tab creation request |
| `WorkspaceConfiguration` | Interface | Complete workspace state |
| `UserAppConfig` | Interface | User application configuration |
| `APPLICATION_LANDING_HOSTNAMES_SETTING` | Constant | `MJ: Application Settings` key (`'LandingHostnames'`) for hostname-based landing |
| `APPLICATION_LANDING_HOSTNAMES_OVERRIDE_WORKSPACE_SETTING` | Constant | Optional app-scoped setting (`'LandingHostnamesOverrideWorkspace'`) controlling workspace override on `/` |
| `ParseLandingHostnamePatterns` / `MatchLandingHostname` / `BestLandingHostnameMatch` | Functions | Pure hostname pattern parser and specificity matcher |

## Build

```bash
cd packages/Angular/Explorer/base-application && npm run build
```

## License

Business Source License 1.1 — see [LICENSE](../../../../LICENSE) for details.
