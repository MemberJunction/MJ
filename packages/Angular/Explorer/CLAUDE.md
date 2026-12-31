# Angular Explorer Development Guide

## 🚨 CRITICAL: BaseResourceComponent.NotifyLoadComplete() 🚨

**Every** class extending `BaseResourceComponent` MUST call `this.NotifyLoadComplete()` when its initial load completes. This is required for the shell loading screen to clear when users navigate directly to a URL (e.g., `/app/knowledge-hub/Search`).

- `BaseDashboard` subclasses get this automatically (base class calls it after `loadData()`)
- All other `BaseResourceComponent` subclasses must call it explicitly in `ngOnInit()` or `ngAfterViewInit()`

See [packages/Angular/CLAUDE.md](../CLAUDE.md) for the full pattern and examples.

## 🚨 CRITICAL: Routing — NavigationService Only 🚨

Explorer components **MUST** use `NavigationService` for all routing operations. **NEVER** import `Router`, `ActivatedRoute`, or `NavigationEnd` directly.

**Allowed exceptions:** Shell component, app-routing module, AuthGuard, OAuth callback, NavigationService itself.

### Query Param Sub-Navigation Pattern

For components that need URL-synced state (e.g., selected entity, active tab), use the framework's query param lifecycle instead of subscribing to Router events:

```typescript
// 1. Read initial params
async initDashboard() {
    const params = this.GetQueryParams();
    if (params['entity']) this.selectEntity(params['entity']);
}

// 2. React to back/forward
protected override OnQueryParamsChanged(params: Record<string, string>, source: 'popstate' | 'deeplink'): void {
    this.applyParams(params);
}

// 3. Push state changes to URL
onEntitySelected(entity: EntityInfo): void {
    this.UpdateQueryParams({ entity: entity.Name, record: null });
}
```

**NEVER** subscribe to `Router.events` / `NavigationEnd` in resource components. The shell handles all URL synchronization.

### super.ngOnInit() / super.ngOnDestroy() Required

`BaseResourceComponent` now has `ngOnInit` (sets up query param subscription) and `ngOnDestroy` (completes destroy$ Subject). **All subclasses that override these MUST call `super.ngOnInit()` / `super.ngOnDestroy()`** as the first line.

## Agent Context & Client Tools

[Agent-aware widgets](../../../guides/AGENT_AWARE_UI_GUIDE.md) expose shared operations through `ComponentUI`.
Use the surface API for domain state and additional operations. Register each browser tool once. Explorer
routes both WebSocket requests and realtime calls through the agent client SDK.

Resource components can report their state to the AI agent and register tools the agent can invoke. See **[packages/AI/Agents/AGENT_CONTEXT_GUIDE.md](../../AI/Agents/AGENT_CONTEXT_GUIDE.md)** for the full guide.

Quick reference:
```typescript
// Report dashboard state to the agent
this.navigationService.SetAgentContext(this, { ActiveTab: this.ActiveTab, ItemCount: 42 });

// Register an operation specific to this surface
this.navigationService.SetAgentClientTools(this, [
    { Name: 'PreviewReport', Description: '...', ParameterSchema: {...}, Handler: async (params) => { ... } }
]);
```

## 🚨 Explorer Surfaces Are `L4A` — Keep Them Thin (`L5A` for Shells) 🚨

An Explorer surface (`L4A`) resolves its data, hands it to a widget (`L1A`–`L3A`), and translates
the widget's events into `NavigationService` calls and notifications. It holds **no domain logic
and no markup a widget should own**. If a form's template is 200 lines of table markup, that markup
belongs in a `Generic/**` (or app widgets) package; if the class computes totals, that math belongs
in a pure-TS package (`L0`–`L3`).

Surface packages here declare `{ "mjUILayer": "L4A" }` (legacy `"surface"` remains accepted for
downstream OpenApps) and are checked by `mj standards check`, which bans imperative `Router` /
`ActivatedRoute` / `NavigationEnd` bindings (`RouterModule` for declarative `routerLink` chrome is
fine). The navigation/host shell packages (`ng-explorer-app`, `ng-explorer-core`, `ng-shared`,
`ng-public-host`) declare `{ "mjUILayer": "L5A" }`.

Read **[/guides/UI_LAYERING_GUIDE.md](../../../guides/UI_LAYERING_GUIDE.md)** for the full `L0–L5`
framework-suffix model, `"mjUILayerExports"`, and the `MJCancellableEventArgs` (`Before*`/`After*`)
event contract (audited mapping: [UI_LAYER_MIGRATION_TABLE.md](../../../plans/archive/UI_LAYER_MIGRATION_TABLE.md)).

## Navigation & Routing Guide

See **[/guides/NAVIGATION_AND_ROUTING_GUIDE.md](../../../guides/NAVIGATION_AND_ROUTING_GUIDE.md)** for comprehensive documentation of how navigation, URL sync, and back/forward work in MJ Explorer.

## Package Structure

- **base-application/** — ApplicationManager, TabService, WorkspaceStateManager
- **explorer-app/** — Branded entry point component
- **explorer-core/** — Shell, routing, ResourceResolver, tab container, navigation
- **dashboards/** — All admin/feature dashboard resource components (see [dashboards/CLAUDE.md](dashboards/CLAUDE.md))
- **explorer-settings/** — Settings panel components
- **core-entity-forms/** — Generated + custom entity forms
- **shared/** — BaseResourceComponent, BaseDashboard, NavigationService, SharedService
- **auth-services/** — Authentication providers (Auth0, MSAL, Okta)
