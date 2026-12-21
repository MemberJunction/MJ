# @memberjunction/ng-explorer-core

Core components and infrastructure for the MemberJunction Explorer application. Provides the shell, routing, resource wrappers, command palette, user menu system, authentication guards, and single-entity/record/dashboard view components.

## Overview

Explorer Core is the central package that implements the Explorer application's runtime. It provides the `ShellComponent` (the main application frame with header, app switcher, navigation, and tab container), resource wrapper components for each resource type, route guards, validation services, and an extensible user menu plugin system.

```mermaid
graph TD
    SHELL["ShellComponent\n(<mj-shell>)"] --> HEAD["AppNavComponent\n(Header + Nav)"]
    SHELL --> TABS["TabContainerComponent\n(Golden Layout)"]
    SHELL --> AS["AppSwitcherComponent"]
    SHELL --> CMD["CommandPaletteComponent"]
    SHELL --> UM["User Menu Plugin System"]

    TABS --> RW["Resource Wrappers"]

    subgraph "Resource Wrappers"
        RR["RecordResource"]
        DR["DashboardResource"]
        VR["ViewResource"]
        QR["QueryResource"]
        CR["ChatResource"]
        AR["ArtifactResource"]
    end

    subgraph "Route Guards"
        AG["AuthGuardService"]
        EG["EntitiesGuard"]
    end

    subgraph "Validation"
        SVS["SystemValidationService"]
        STVS["StartupValidationService"]
        SVB["ValidationBannerComponent"]
    end

    style SHELL fill:#7c5295,stroke:#563a6b,color:#fff
    style HEAD fill:#2d6a9f,stroke:#1a4971,color:#fff
    style TABS fill:#2d6a9f,stroke:#1a4971,color:#fff
    style AS fill:#2d8659,stroke:#1a5c3a,color:#fff
    style CMD fill:#2d8659,stroke:#1a5c3a,color:#fff
    style UM fill:#2d8659,stroke:#1a5c3a,color:#fff
    style RR fill:#b8762f,stroke:#8a5722,color:#fff
    style DR fill:#b8762f,stroke:#8a5722,color:#fff
    style VR fill:#b8762f,stroke:#8a5722,color:#fff
    style QR fill:#b8762f,stroke:#8a5722,color:#fff
    style CR fill:#b8762f,stroke:#8a5722,color:#fff
    style AR fill:#b8762f,stroke:#8a5722,color:#fff
    style AG fill:#2d6a9f,stroke:#1a4971,color:#fff
    style EG fill:#2d6a9f,stroke:#1a4971,color:#fff
    style SVS fill:#2d8659,stroke:#1a5c3a,color:#fff
    style STVS fill:#2d8659,stroke:#1a5c3a,color:#fff
    style SVB fill:#2d8659,stroke:#1a5c3a,color:#fff
```

## Features

- **Shell Component**: App-centric header with app switcher, nav items, Golden Layout tab container, loading animations, and notification badges
- **Resource Wrappers**: Specialized `BaseResourceComponent` wrappers for Records, Dashboards, Views (`UserViewResource`), Queries, Lists, Search Results, Conversations, Artifacts, Meetings (`MeetingsResource`, `HumanHandoffConsoleResource`, `LiveKitRoomResource`), `FileBrowserResource` (relocated from L2 `@memberjunction/ng-file-storage`), and `ConversationFeedbackResource` (`<mj-page-layout>`, agent context & client tools)
- **Retired App & Moved Nav Redirects**: `MOVED_NAV_ITEM_REDIRECT_ROUTE` and `RETIRED_APP_REDIRECT_ROUTE` transparently forward legacy links from consolidated or retired applications while preserving query parameters and fragments
- **Command Palette**: Global keyboard-driven command search (Ctrl+K / Cmd+K)
- **User Menu Plugin System**: Extensible via `BaseUserMenu` with `@RegisterClass` overrides
- **Generic User Impersonation**: Authorization-gated `"View As User..."` flow under the user avatar menu, responsive searchable dialog, active session banner, and per-app `MJImpersonationAppAdapter` extension hook
- **Route Guards**: `AuthGuardService` for authentication, `EntitiesGuard` for entity route validation
- **System Validation**: Startup validation services with visual banner for configuration issues
- **OAuth Module**: OAuth callback handling for external service integrations
- **Single-entity views**: `SingleRecordComponent`, `SingleDashboardComponent`, `SingleQueryComponent`, `SingleListDetailComponent`, `SingleSearchResultComponent`, and `UserViewResource` (`mj-userview-resource` with `<mj-view-workspace>`, Pin-to-Home, and Add-to-Dashboard support)
- **Dashboard management**: Add/edit/delete dashboard items, preferences dialog
- **User profile**: Profile viewing and notification components

## Installation

```bash
npm install @memberjunction/ng-explorer-core
```

## Key Dependencies

| Dependency | Purpose |
|---|---|
| `@memberjunction/ng-base-application` | ApplicationManager, WorkspaceStateManager, GoldenLayoutManager |
| `@memberjunction/ng-auth-services` | MJAuthBase for authentication |
| `@memberjunction/ng-shared`, `@memberjunction/ng-shared-generic` | Shared services, NavigationService |
| `@memberjunction/ng-dashboards` | Dashboard components |
| `@memberjunction/ng-entity-form-dialog` | Entity form dialogs |
| `@memberjunction/ng-conversations` | Chat conversation components |
| `@memberjunction/ng-artifacts` | Artifact viewer |
| `golden-layout` | Tab container layout engine |
| `@memberjunction/ng-ui-components` | MJ UI components |

## Usage

### Module Import

```typescript
import { ExplorerCoreModule, ShellModule } from '@memberjunction/ng-explorer-core';

@NgModule({
  imports: [ExplorerCoreModule, ShellModule]
})
export class AppModule {}
```

### Shell Component

```html
<mj-shell></mj-shell>
```

The shell handles everything: header navigation, app switching, tab management, workspace state persistence, loading animations, and user menu.

### Custom Resource Types

```typescript
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

@RegisterClass(BaseResourceComponent, 'MyCustomResource')
@Component({ selector: 'mj-custom-resource', template: '...' })
export class CustomResource extends BaseResourceComponent {
  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return `Custom: ${data.Name}`;
  }
  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return 'fa-solid fa-star';
  }
}
```

### User Menu Customization

```typescript
import { RegisterClass } from '@memberjunction/global';
import { BaseUserMenu, UserMenuItem } from '@memberjunction/ng-explorer-core';

@RegisterClass(BaseUserMenu)
export class CustomUserMenu extends BaseUserMenu {
  public GetMenuItems(): UserMenuItem[] {
    const items = super.GetMenuItems();
    items.push({
      id: 'my-action', label: 'My Action', icon: 'fa-solid fa-star',
      group: 'primary', order: 50, developerOnly: false,
      visible: true, enabled: true
    });
    return items;
  }
}
```

### Generic User Impersonation ("View As User...")

Explorer includes a built-in, dual-key, Read-Only-by-default user impersonation experience backed by `MJUserImpersonationService` and `UserImpersonationResolver` on `MJServer`.

- **Dual-key locked down by default**: After sign-in, `ShellComponent` calls `MJUserImpersonationService.CheckCanImpersonate()`. Impersonation requires **BOTH** `MJ_ENABLE_USER_IMPERSONATION=true` on `MJServer` **AND** an explicit `Allow` grant on `User Impersonation` (`0` roles granted by default), so `"View As User..."` is hidden for every user until both keys are enabled.
- **Read-Only (`ViewAs`) by default + mode visibility**: Sessions default to server-enforced Read-Only (`15m` default TTL, `60m` max). `<mj-user-impersonation-dialog>` and `<mj-user-impersonation-banner>` clearly surface `[Read-Only]` vs high-visibility `[Write Mode Enabled]` (shown only when triple-gated `ActAs` write mode is permitted on the server and granted via `User Impersonation: Act As (Allow Writes)`).
- **No IdP logout, storage leaks, or shell teardown**: `MJUserImpersonationService` serializes switches through an async transition mutex, preserves the original Bearer-JWT `GraphQLDataProvider` for control-plane calls, holds `rawApiKey` only transiently during `GraphQLDataProvider(true)` creation (zero browser storage/DOM retention), flushes actor `UserInfoEngine` settings before switching, suppresses background `UserInfoEngine.SetSetting*` writes while in Read-Only mode, auto-exits at `ExpiresAt`, sends a best-effort `keepalive` revocation on `window.pagehide`, closes stale tabs, and raises `MJEventType.TenantChanged`.

#### App-Specific Extension Hook (`MJImpersonationAppAdapter`)

Any MemberJunction application can register an `MJImpersonationAppAdapter` to customize the dialog title/subtitle, add one-click Quick Switch presets, add category filter pills, enrich candidates with organization/badges (or hide service accounts), and run custom post-switch navigation:

```typescript
import { Injectable, inject } from '@angular/core';
import {
  MJUserImpersonationService,
  type MJImpersonationAppAdapter,
  type MJImpersonationCandidate,
} from '@memberjunction/ng-explorer-core';
import { NavigationService } from '@memberjunction/ng-shared';

@Injectable({ providedIn: 'root' })
export class CrmImpersonationRegistration {
  private readonly impersonation = inject(MJUserImpersonationService);
  private readonly navigation = inject(NavigationService);

  public Register(): () => void {
    const adapter: MJImpersonationAppAdapter = {
      id: 'crm-impersonation',
      appPaths: ['crm'],
      priority: 10,
      title: 'View CRM As User',
      subtitle: 'Inspect territory RLS, pipeline visibility, and account access as any CRM user.',
      categories: [
        { key: 'reps', label: 'Sales Reps', icon: 'fa-solid fa-briefcase' },
        { key: 'managers', label: 'Regional Managers', icon: 'fa-solid fa-users' },
      ],
      quickPresets: [
        {
          key: 'west-rep',
          label: 'West Territory Rep',
          description: 'Restricted to West region accounts',
          icon: 'fa-solid fa-compass',
          resolveCandidate: (users) =>
            users.find((u) => u.email.toLowerCase() === 'west.rep@example.com'),
        },
      ],
      enrichCandidates: async (users: readonly MJImpersonationCandidate[]) => {
        const territoryMap = await this.loadUserTerritories();
        return users.map((u) => {
          const info = territoryMap.get(u.userId);
          return {
            ...u,
            organization: info?.region ?? null,
            categoryKey: info?.isManager ? 'managers' : 'reps',
            badges: info
              ? [{ label: info.region, tone: 'info', icon: 'fa-solid fa-map-pin' }]
              : [],
          };
        });
      },
      afterSwitch: async (_activeTarget) => {
        // Optional: return to the app's landing dashboard after every user switch or exit
        await this.navigation.SwitchToAppByPath('crm', 'Overview');
      },
    };

    return this.impersonation.RegisterAppAdapter(adapter);
  }
}
```

For the full security model, authorization setup, and audit queries, see [guides/USER_IMPERSONATION_GUIDE.md](../../../../guides/USER_IMPERSONATION_GUIDE.md).

### Shell Chrome Policy

Instance Config decides the platform-wide chrome (`Shell.SearchBar.Enabled`, `Shell.Notifications.Enabled`, `Shell.AppSwitcher.*`, `Shell.AppNav.Enabled`, `Shell.ChatOverlay.Enabled`) and is the ceiling. A host that needs a narrower answer for some users — a white-label product hiding the search bar for organizations whose plan does not include browsing the knowledge base, say — registers a `BaseShellChromePolicy` subclass. The shell consults it every time it resolves its flags and re-resolves when the policy fires `Changed`. Booleans can only be narrowed: a `true` from the policy never re-enables something Instance Config turned off. The resolved set is readable on `ShellComponent.ChromeFlags`; explorer-app reads `chatOverlay` from there to gate the floating chat bubble.

```typescript
import { BaseShellChromePolicy, ShellChromeFlags } from '@memberjunction/ng-explorer-core';

@RegisterClass(BaseShellChromePolicy)
export class PlanChromePolicy extends BaseShellChromePolicy {
  public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
    return {
      ...flags,
      searchBar: flags.searchBar && this.currentOrgHasKnowledgePlus(),
      // the floating chat bubble, for an audience whose app owns its own AI surface
      chatOverlay: flags.chatOverlay && !this.currentUserIsLearnerOnly(),
    };
  }
  // call this.Changed.next() when the organization or plan switches
}
```

Booleans can only be narrowed (a `true` from the policy never re-enables what Instance Config turned off); `recordOpenStyle` is resolved at startup and is not the policy's to change; `appSwitcherStyle` may be replaced.

`navBarApps` gates the header icon buttons for applications whose `TopNavLocation` places them in the header, separately from `appSwitcher` (the full app list). A host can hide the switcher and keep those buttons, for example a two-app product whose admins toggle between its member and admin views. It has no Instance Config key, since each application opts in through its own `TopNavLocation`, so turning `Shell.AppSwitcher.Enabled` off no longer hides these buttons. A policy whose answer leaves the field out keeps the buttons; one that sets it narrows it like any other flag. `ShellChromePolicyService` has the matching `showNavBarApps` for role rules and user preferences, separate from `showAppSwitcher`; restricted participants default to off for both, and a role rule that gives them the switcher must also set `showNavBarApps` to give them the buttons.

### Application Shell Layout

An application can supply its own shell chrome while it is active by overriding `BaseApplication.GetShellLayout()` (from `@memberjunction/ng-base-application`). Returning `null` (the default) keeps the stock Explorer header, mobile drawer, and workspace tab strip unchanged.

`AppShellLayout` has three optional keys; any omitted key uses stock Explorer for that piece:

- `TopRegion`: ClassFactory key of a `BaseAppShellRegion` subclass that replaces the stock header, its search popup, and the stock mobile navigation drawer.
- `BottomRegion`: ClassFactory key of a `BaseAppShellRegion` subclass rendered after the main content region (for example, a mobile tab bar or a footer).
- `TabStrip`: `'workspace'` (default) or `'hidden'`. `'hidden'` hides the workspace tab strip while keeping open tabs intact when the user switches to another application.

```typescript
import { Component } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { AppShellLayout, BaseApplication } from '@memberjunction/ng-base-application';
import { BaseAppShellRegion } from '@memberjunction/ng-explorer-core';

@RegisterClass(BaseAppShellRegion, 'PortalApp.Top')
@Component({
  standalone: true,
  selector: 'portal-top-region',
  template: `
    <header class="portal-header">
      <nav aria-label="Primary">
        @for (item of Shell?.NavItems ?? []; track item.Label) {
          <button
            type="button"
            [attr.aria-current]="item === Shell?.ActiveNavItem ? 'page' : null"
            (click)="Shell?.NavigateToNavItem(item)">
            {{ item.Label }}
          </button>
        }
      </nav>
      <button type="button" (click)="Shell?.SignOut()">Sign out</button>
    </header>
  `,
})
export class PortalTopRegion extends BaseAppShellRegion {}

@RegisterClass(BaseApplication, 'PortalApplication')
export class PortalApplication extends BaseApplication {
  public override async GetShellLayout(): Promise<AppShellLayout | null> {
    return {
      TopRegion: 'PortalApp.Top',
      TabStrip: 'hidden',
    };
  }
}
```

#### Shell Context

The shell passes an `AppShellContext` into each mounted region's `Shell` input and replaces the object whenever a value changes (`OnShellContextChanged()` fires on each new object):

- Data: `ActiveApp`, `NavItems` (Status `'Active'` only), `ActiveNavItem`, `UserName`, `UserEmail`, `UserImageURL`, `ChromeFlags`, `CanShowAppSwitcher`, `CanShowNavBarApps`, `UnreadNotificationCount`.
- Commands: `NavigateToNavItem(item, forceNewTab?)`, `SwitchToApp(appId)`, `OpenSearch()`, `OpenNotifications()`, `GetUserMenuElements()`, `InvokeUserMenuItem(itemId)`, `SignOut()`.

Regions must honor `ChromeFlags`: do not render search or notifications when the corresponding flag is false, gate a full application list or switcher menu on `CanShowAppSwitcher`, and gate curated app-switch buttons on `CanShowNavBarApps`.

#### Accessibility Contract

- A `TopRegion` must render exactly one banner landmark (a top-level `<header>` not nested inside an `article`, `aside`, `main`, `nav`, or `section`).
- A `BottomRegion` must not render a banner landmark; a bottom bar is normally `<nav aria-label="...">`.
- Neither region may render a `main` landmark. The shell owns `<mj-tab-container id="mj-main-content" role="main">`, keeps the skip link as the first focusable element, and moves focus to `#mj-main-content` when chrome is swapped while focus is inside the outgoing header, drawer, or region. In dev mode, the shell logs landmark violations via `LogError`.

#### Chrome Policy, Records, and Fallbacks

- **Chrome policy vs. layout:** `BaseShellChromePolicy` decides which capabilities are available for a user; `GetShellLayout()` decides which component draws the chrome while an application is active.
- **Open records:** Embed `<mj-records-hub-pill>` (exported from `@memberjunction/ng-explorer-core`) inside your region so open records stay reachable under the records-style record-open mode. The pill is standalone and hides itself when no record is open.
- **Fallbacks:** If `GetShellLayout()` throws, the shell logs an error with the application name and renders the stock shell. If a `TopRegion` or `BottomRegion` key has no `BaseAppShellRegion` registration, the shell logs an error and falls back to stock for that slot.

#### Known Limits

- The floating chat overlay in `explorer-app` assumes a 60px header height. Turn `chatOverlay` off through `BaseShellChromePolicy` if your custom regions use a different layout.
- With `Shell.RecordOpen.Style = classic`, opening a record files the tab under the Home application, so stock chrome returns while that record is active.
- Side regions (left or right) are not supported in this version.

### Command Palette

The command palette is available globally via Ctrl+K (Cmd+K on Mac). Custom commands can be registered via `CommandPaletteService`.

### Dashboard Tab

`DashboardResource` shows one dashboard in a workspace tab. A Config dashboard shows in `mj-dashboard-editor` from `@memberjunction/ng-dashboards`, which owns the header, edit mode, the part dialog and saving; the Dashboard Studio AI pane sits beside it. A Code dashboard and the Data Explorer show in the tab's own container.

- `ConfigDashboard`, `IsEditMode` and `DashboardPermissions` read the editor and are read-only.
- `ToggleEditMode`, `CancelEdit`, `SaveDashboard`, `OpenAddPartDialog`, `EditingName`, `EditingDescription` and `DashboardPermissions`, and their camelCase aliases, are deprecated and call the editor. Before a dashboard loads, `DashboardPermissions` allows nothing.

A link to the old Data Explorer Dashboards page (`/app/data-explorer/Dashboards`) opens the Library of the Dashboards app, with the link's query parameters, when the user's Data Explorer has no Dashboards page and the user has the Dashboards app. Otherwise the link goes to Data Explorer like any other app link.

## Exported API

Key exports include:

| Export | Type | Description |
|---|---|---|
| `ShellComponent` | Component | Main application shell |
| `ShellModule` | NgModule | Shell module with all shell-related components |
| `ExplorerCoreModule` | NgModule | Core module with routes and common components |
| `ResourceContainerComponent` | Component | Dynamic resource loading container |
| `DashboardResource` | Component | The dashboard tab; see [Dashboard Tab](#dashboard-tab) |
| `CommandPaletteComponent` | Component | Global command search |
| `CommandPaletteService` | Service | Programmatic command palette control |
| `AuthGuardService` | Guard | Authentication route guard |
| `EntitiesGuard` | Guard | Entity route validation guard |
| `SystemValidationService` | Service | System configuration validation |
| `StartupValidationService` | Service | Startup validation checks |
| `SystemValidationBannerComponent` | Component | Validation issue banner |
| `BaseUserMenu` | Class | Extensible user menu base class |
| `MJUserImpersonationService` | Service | Authorization-gated user impersonation coordinator + `RegisterAppAdapter()` extension hook |
| `UserImpersonationDialogComponent` | Component | Responsive searchable `"View As User..."` modal / bottom sheet (`<mj-user-impersonation-dialog>`) |
| `UserImpersonationBannerComponent` | Component | Persistent active-impersonation banner with Switch / Exit controls (`<mj-user-impersonation-banner>`) |
| `MJImpersonationAppAdapter`, `MJImpersonationCandidate`, `MJImpersonationQuickPreset` | Interfaces | App extension hook types for customizing the impersonation dialog and post-switch flow |
| `BaseShellChromePolicy` | Class | Host hook narrowing the shell chrome per user/tenant (`ShellChromeFlags`, `ApplyShellChromePolicy`) |
| `BaseAppShellRegion` | Class | Base class for application-supplied shell regions (`AppShellContext`, `ResolveAppShellLayout`) |
| `RecordsHubPillComponent` | Component | Standalone pill (`<mj-records-hub-pill>`) for resuming open records from custom shell regions |
| `MeetFloatingPipComponent` | Component | Global Floating Picture-in-Picture mini-controller (`<mj-meet-floating-pip>`) with Document PiP popout |
| `MeetingsResource` (`LoadMeetingsResource`) | Resource Component | Unified **Meet Home** hub composing L2 Meet widgets (`<mj-meet-quick-launch-widget>`, `<mj-meet-schedule-panel>`, `<mj-meet-embed-card>`, `<mj-meeting-replay>`), runtime zero-compile-dep BizApps Meetings merge & deduplication (`CoreMeetingID` / `VideoMeetingID`), 1-click **Open Business Meeting** / **Save to BizApps Meetings**, and `< 768px` responsive 44px touch targets |
| `PublicMeetingGuestComponent` | Component | Standalone unauthenticated guest meeting entry component for `/meet/:code` and `/guest/meet` routes (preview, passcode/MagicLink admission, pre-JWT Waiting Room lobby, and post-admission room mount) |
| `UserMenuItem`, `UserMenuContext` | Interfaces | User menu type definitions |
| `DashboardPreferencesDialogComponent` | Component | Dashboard preferences editor |
| `SingleRecordComponent` | Component | Single record viewer/editor |
| `SingleDashboardComponent` | Component | Single dashboard viewer |
| `SingleQueryComponent` | Component | Single query viewer |
| `OAuthModule` | NgModule | OAuth callback handling |
| `AppRoutingModule` | NgModule | Application routing configuration |

### Embedded-App Shell Hooks (Related to #7805)

All six typed hooks preserve existing default behavior out of the box:

1. **`ShellChromeFlags` additions**: Narrow-only, backward-compatible boolean flags `activity`, `mobileNavActions`, `tabStrip`, and `appConfigure` (all default `true`). Hidden surfaces are removed from the DOM via `@if` (`.activity-wrap`, `.mobile-nav-footer`, `.launcher-configure` via `<mj-app-switcher [ShowConfigure]>`) and tab-strip classes omit `tabs-visible` / add `hide-tab-bar` when `tabStrip` is `false`.
2. **`NavigationService.ObserveTabQueryParams(tabId, owner)`**: Owner-scoped visibility tracking prevents lost re-emissions across shared tab reuse while preserving deduplication for identical visible emissions (see `@memberjunction/ng-shared`).
3. **`ShellChromeFlags.shiftClickOpensNewTab`**: Narrow-only boolean flag (default `true`) synced to `NavigationService.ShiftClickOpensNewTab` on startup and policy change, honoring explicit `options.forceNewTab` overrides.
4. **`ServerConnectivityService.DisconnectGraceMs`**: Optional grace period in milliseconds (default `0`, immediate). Repeated `'disconnected'` events do not reset a pending grace timer; recovery, `Stop()`, and `ngOnDestroy()` cancel it cleanly.
5. **Clickable, accessible header logo (`LogoClicked`)**: `<button type="button" class="mj-logo" [attr.aria-label]="LogoAriaLabel">` with token-based `:focus-visible` styling. Emits cancelable `LogoClickedEvent` (`Cancel`, `AppId`, `OriginalEvent`), checks `NavigationService.BeforeNavigate$` with `Kind: 'logo'`, and opens the active app's default nav item via `OpenNavItem` when allowed.
6. **Cancelable `BeforeNavigate` wiring**: Shell navigation, user-menu, mobile-nav footer, nav-bar new-tab, and logo click paths flow through `NavigationService.BeforeNavigate$` / `CheckBeforeNavigate(...)` so hosts can intercept and cancel navigation synchronously.

### Comment-Thread Deep-Links & Anchor Routing

`explorer-core` wires end-to-end query-param deep-links from `Comment Mention` notifications, shared links, and header popovers straight into the target record field, MJ Doc block, MJ Sheet range, or MJ Slide region:

- **`artifact-navigation-anchor.ts` (`ArtifactCommentNavigationAnchor`)**: Extends `ArtifactNavigationAnchor` with `OpenComments`, `ConversationID`, `ConversationDetailID`, and `SuggestionID`, parsing typed `anchorType`/`anchorKey` pairs (`docblock`, `sheetrange` including bare `A1:B5` ranges, and `slideregion`) for `<mj-artifact-viewer-panel [NavigationAnchor]>`.
- **`record-comment-deep-link.ts` (`RecordCommentDeepLink`, `BuildRecordCommentDeepLink`, `RecordCommentDeepLinksEqual`)**: Extracts canonical comment-anchor params (`conversationId`, `conversationDetailId`, `anchorType`, `anchorKey`, `suggestionId`) from tab URLs and forwards them to `<mj-single-record>` and `<mj-entity-form-host>`.
- **`user-notifications/notification-action.helpers.ts`**: Routes clicked notifications (including `Comment Mention`) to the corresponding record or artifact resource tab with preserved anchor query parameters.

## Related Guides

- [Navigation & Routing Guide](../../../../guides/NAVIGATION_AND_ROUTING_GUIDE.md)
- [Anchored Conversations & Record Comments Guide](../../../../guides/ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md)
- [MJ Docs, Comments & Notes Guide](../../../../guides/MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md)
- [Docs, Slides & Sheets Architecture](../../../../guides/DOCS_SLIDES_SHEETS_ARCHITECTURE.md)
- [Home App & Dashboards Guide](../../../../guides/HOME_APP_AND_DASHBOARDS_GUIDE.md)
- [UI Layering Guide](../../../../guides/UI_LAYERING_GUIDE.md)

## Build

```bash
cd packages/Angular/Explorer/explorer-core && npm run build
```

## License

Business Source License 1.1 — see [LICENSE](../../../../LICENSE) for details.
