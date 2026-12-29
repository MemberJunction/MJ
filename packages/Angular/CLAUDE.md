# Angular Development Guidelines

## 🚨 CRITICAL: Multi-Provider Support — `@Input() Provider` Pattern 🚨

The browser is **not inherently single-provider**. A single Angular app may connect to multiple MJ servers in parallel (different `IMetadataProvider` instances), and even within one app a component tree can be embedded under a non-default provider. **Every Angular component that touches metadata, RunView, RunQuery, RunReport, or BaseEntity MUST accept an optional `Provider` input and thread it through.**

### The Convention

Extend `BaseAngularComponent` from `@memberjunction/ng-base-types` — it provides the standard input + accessors:

```typescript
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

@Component({ ... })
export class MyComponent extends BaseAngularComponent {
    // Inherits:
    //   @Input() Provider: IMetadataProvider | null = null;
    //   public get ProviderToUse(): IMetadataProvider          // → Provider ?? Metadata.Provider
    //   public get RunViewToUse(): IRunViewProvider
    //   public get RunQueryToUse(): IRunQueryProvider
    //   public get RunReportToUse(): IRunReportProvider
}
```

When the input is omitted, `ProviderToUse` falls back to `Metadata.Provider` (the global default), so **single-provider apps see no behavior change**. Multi-provider apps pass a specific provider down the tree.

### Threading the Provider Through MJ APIs

Every MJ API call has a way to scope itself to a non-default provider. **Use the scoped form, never the unscoped form.**

| Don't (assumes global) | Do (uses your provider) |
|---|---|
| `new RunView()` | `RunView.FromMetadataProvider(this.ProviderToUse)` |
| `new Metadata().GetEntityObject(...)` | `this.ProviderToUse.GetEntityObject(name, this.ProviderToUse.CurrentUser)` |
| `new Metadata().EntityByName(...)` | `this.ProviderToUse.EntityByName(name)` |
| `Engine.Instance.SomeMethod(...)` (singleton) | `Engine.GetProviderInstance(this.ProviderToUse, Engine).SomeMethod(...)` |
| Reading `Metadata.Provider.Roles` directly | Read `this.ProviderToUse.Roles` |

When loading entities for save/edit, pass the provider's `CurrentUser` so server-side audit/security uses the right session:

```typescript
const p = this.ProviderToUse;
const entity = await p.GetEntityObject<MyEntity>('My Entity', p.CurrentUser);
```

### Passing the Provider to Child Components

Always forward the input to children that also need it:

```html
<mj-data-context [Provider]="Provider"></mj-data-context>
<mj-resource-permissions [Provider]="Provider"></mj-resource-permissions>
```

Don't assume children will fall back to the global — they might, but you'd be silently splitting the tree across two providers, which causes hard-to-diagnose data inconsistencies.

### Reference Implementations (Correct Pattern)

- [BaseAngularComponent](Generic/base-types/src/base-angular-component.ts) — the base class itself
- [DataContextComponent](Generic/data-context/src/lib/ng-data-context.component.ts) — declares `Provider` input + `ProviderToUse` getter, uses `RunView.FromMetadataProvider(p)` for queries
- [DataContextDialogComponent](Generic/data-context/src/lib/ng-data-context-dialog.component.ts) — wrapper that forwards `[Provider]` to its child via template binding
- [ResourcePermissionsComponent](Generic/resource-permissions/src/lib/resource-permissions.component.ts) — extends `BaseAngularComponent`, threads `ProviderToUse` to `RunView.FromMetadataProvider`, `p.GetEntityObject(...)`, and `Engine.GetProviderInstance(...)`

### When `new Metadata()` IS Acceptable in Angular Code

- **Bootstrap** (e.g. `app.module.ts`, app initializers) where there genuinely is one global provider being set up.
- **Static utility helpers** that don't have a component context. Even then, prefer accepting the provider as a parameter.

### Migration Status

There is a known multi-provider migration in flight — many existing Angular components in `packages/Angular/**` still call `new Metadata()` / `new RunView()` blindly and inherit the global provider. These are documented in [/plans/complete/multi-provider-threading.md](../../plans/complete/multi-provider-threading.md) and will be migrated together as part of phase 6 of that effort.

**For new components and any component you touch:** apply the pattern above. Don't add to the migration debt.

---

## 🚨 CRITICAL: Build `L0 → L1 → L5` First (No Angular-Only Monoliths) 🚨

**Every new UI capability — and every existing Angular screen refactored going forward, in both MJ core and downstream BizApps / OpenApps — MUST be built bottom-up from `L0` and `L1` and wrapped cleanly up to `L5`:**

1. **`L0` Pure Headless Core (Zero Angular, Zero DOM, Zero MJ):** Place all calculations, state machines, formatting, filtering, grouping, validation, and data-shaping math in pure TypeScript (unit-tested with plain object literals).
2. **`L1` Framework-Agnostic DOM Widgets (Zero MJ):** Build reusable interactive rendering, keyboard navigation, WCAG 2.1 AA a11y, and CSS-token styling as vanilla DOM controllers/widgets (e.g., `@memberjunction/display-core/dom`) so Angular (`L1A`), React (`L1R`), and future frameworks share one visual implementation with zero duplication.
3. **`L2` MJ-Aware Generic Wrappers (`L2A` / `L2R`):** Thin framework adapters binding `L0`/`L1` to MJ metadata/entities (source-agnostic, emitting cancelable `MJCancellableEventArgs` `Before*`/`After*` events, zero Router).
4. **`L3` Source-Bound & Domain Composites (`L3A` / `L3R`):** Bind User Views, Queries, Forms, and domain workflows via `this.ProviderToUse` — strictly Router-free and Explorer-free so they embed anywhere (dashboards, row expansions, modals, standalone apps).
5. **`L4` Thin Explorer / App Surfaces (`L4A` / `L4R`):** Thin `BaseResourceComponent` / `BaseDashboard` / `BaseFormComponent` wrappers owning ONLY `NavigationService`, `NotifyLoadComplete()`, query-param round-trips, and toasts — zero domain logic or widget rendering.
6. **`L5` Host Shells (`L5A` / `L5R` / `L5RN`):** MJ Explorer, Desktop/Electron, Mobile, and `@memberjunction/react-display-showcase`.

> **Rule of thumb for Angular agents:** Before writing logic or DOM rendering inside `packages/Angular/**` (or an OpenApp's `*-ng` package), ask *"Does this belong in `L0` or `L1` so React, Explorer, and every downstream app inherit it automatically?"* If yes, build it at `L0`/`L1` first and wrap upward. Full specification: **[UI Layering Guide](../../guides/UI_LAYERING_GUIDE.md)**.

### 🚨 True Lift-and-Shift Only (Zero Parallel Clones) 🚨

When pushing existing Angular or `MJCoreEntities` capabilities down to `L0`/`L1` in `packages/UI/*`:

1. **Zero Parallel Clones:** Never ship a new `L0`/`L1` engine or `*Controller` alongside an untouched Angular/host implementation. Every existing Angular consumer **MUST** import/mount/delegate to the lifted `L0`/`L1` code and **delete its old duplicated files in the same PR**. (`mj standards check --check ui-layers` enforces package and `L1` `*Controller` consumer adoption via `requireConsumerIn` and `requireControllerConsumerIn`.)
2. **Production Payload Round-Trip Tests:** Every lifted `L0` engine must test against real serialized payloads from production `MJCoreEntities` / server engines — never synthetic schemas only.
3. **Cross-Vendor Lift-and-Shift Audit:** Before PR approval, verify `git diff --stat` deletion parity in Angular/host consumers (reporting moved, deleted, and newly written prod vs. test LOC separately) and confirm zero unmounted controllers remain. Full rules: [UI Layering Guide §8a](../../guides/UI_LAYERING_GUIDE.md#8a-consumer-adoption--true-lift-and-shift-verification).

---

## 🚨 CRITICAL: Routing Rules 🚨

> These rules are one boundary of MJ's `L0–L5` framework-suffix UX architecture (`L0` pure core →
> `L1`/`L1A`/`L1R`/`L1RN` standalone widgets [zero MJ] → `L2`/`L2A`/`L2R` MJ generic display →
> `L3`/`L3A`/`L3R` composites [Router-free] → `L4A`/`L4R` Explorer/app surfaces → `L5A`/`L5R`/`L5RN`
> shells, plus `"mjUILayerExports"` for multi-entrypoint packages). The full model — including the
> `MJCancellableEventArgs` (`Before*`/`After*`) contract, per-layer data-access rules, and the
> `mj standards check` gate — is in **[/guides/UI_LAYERING_GUIDE.md](../../guides/UI_LAYERING_GUIDE.md)**
> (audited mapping: [UI_LAYER_MIGRATION_TABLE.md](../../plans/archive/UI_LAYER_MIGRATION_TABLE.md)).

### Generic Components MUST NOT Import Router

Components in `packages/Angular/Generic/` are reusable across any Angular application (MJ Explorer, custom apps, embedded widgets). They **MUST NOT** import `Router`, `ActivatedRoute`, or any `@angular/router` types directly.

**Why:** Generic components must be framework-context-agnostic. Different apps may use different routing strategies, and importing Router creates a hard dependency on Angular's router module being configured.

**Instead:** Use `@Input()` properties to receive route-derived state from the parent:
```typescript
// ❌ BAD — Generic component using Router directly
import { Router } from '@angular/router';
export class MyGenericComponent {
    private router = inject(Router);
    private checkRoute() { /* router.url */ }
}

// ✅ GOOD — Generic component receives state via Input
export class MyGenericComponent {
    @Input() IsHidden = false;  // Parent sets based on route
}
```

### Explorer Components MUST Use NavigationService

Components in `packages/Angular/Explorer/` that need routing **MUST** use `NavigationService` from `@memberjunction/ng-explorer-core` — never `Router` directly. `NavigationService` encapsulates all routing logic for consistency and the ability to change routing strategy without touching individual components.

The only exception is `MJExplorerAppComponent` which subscribes to `Router.events` to drive top-level state like the chat overlay visibility.

---

## 🚨 CRITICAL: Query-Param State MUST Round-Trip (Deep Links, Home Pins, Back/Forward) 🚨

Any resource component (`BaseResourceComponent` / `BaseDashboard` subclass) that encodes sub-state in the URL via query params **MUST** be able to restore that state when it changes *after* initial load — not just on first mount. Reading params once in `ngOnInit` / `initDashboard` / a `Data` setter is **not enough**. If you only read on init, deep links, Home pins, and browser back/forward all silently break the moment the tab is **re-focused** instead of freshly created — which is the common case, because Explorer **caches and reuses resource components** (it detaches them from the DOM but keeps the instance alive; see [ComponentCacheManager](Explorer/explorer-core/src/lib/shell/components/tabs/component-cache-manager.ts)).

### The contract: two halves, both required

1. **Read initial params** (first mount): in `ngOnInit` / `initDashboard`, call `this.GetQueryParams()` and apply.
2. **React to later changes** (tab re-focus, pin click, back/forward, deep link): override `OnQueryParamsChanged(params, source)` and apply the same state.

```typescript
// 1. Initial read
protected initDashboard(): void {
    const p = this.GetQueryParams();
    if (p['entity']) this.openEntity(p['entity']);
}

// 2. React to ALL later changes — REQUIRED if you push params to the URL
protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    const entityId = params['entity'] || null;
    if (entityId && entityId !== this.currentEntityId) {
        this.openEntity(entityId);          // openEntity may call UpdateQueryParams — safe, auto-suppressed during delivery
    } else if (!entityId && this.currentEntityId) {
        this.closeEntity();
    }
}
```

**Rule of thumb:** if you ever call `UpdateQueryParams(...)` / `UpdateActiveTabQueryParams(...)`, you owe a matching `OnQueryParamsChanged` that restores that exact state. The two are a pair.

### How delivery works (and why it's reliable)

`OnQueryParamsChanged` is driven by `BaseResourceComponent` from two sources, both funneled through a de-duplicated delivery:
- **Reactive** — `NavigationService.ObserveTabQueryParams(tabId)`, backed by the workspace `BehaviorSubject`. It replays the tab's current params on subscribe **and** emits later changes. This is **plain RxJS, independent of Angular change detection**, so it fires even on a cached/detached component. The first meaningful delivery is labeled `'deeplink'`, later ones `'popstate'`.
- **Explicit** — the shell's popstate path calls `NavigationService.NotifyQueryParamsChanged`.

Because delivery is RxJS-based (not CD-based), you do **not** need the `MJGlobal` event bus for this — the workspace stream already reaches detached components.

### Do NOT use `ActivatedRoute` for this

Some older components inject `ActivatedRoute` and subscribe to `route.queryParams`. This is off-pattern (violates the NavigationService-only rule) **and unreliable for pin clicks**: `UpdateActiveTabQueryParams` updates the tab config and the workspace stream, but does not directly drive the Angular router, so an `ActivatedRoute` subscription may not fire. Use `OnQueryParamsChanged` instead.

### Cached components: navigation intent beats preserved state

When the tab-container reattaches a cached component, an **incoming** navigation's query params (e.g. a Home pin targeting a specific conversation) take precedence over the component's own `savedQueryParams`. For cross-resource navigation that targets specific params, pass them **into** `NavigationService.SwitchToApp(appId, navItem, queryParams)` so they land in the tab config *synchronously* before the cached component reattaches — never via a post-hoc `.then(() => UpdateActiveTabQueryParams(...))`, which races the cache reattach and loses. See [tab-container.component.ts](Explorer/explorer-core/src/lib/shell/components/tabs/tab-container.component.ts) (`loadSingleResourceContent`, cached branch).

---

## 🚨 NPM Workspace and Peer Dependencies (For Downstream Projects)

### Angular framework peers: ranges, never exact pins

**Rule (2026-08-07, MJ#3580):** every `ng-*` library declares its `@angular/*` peerDependencies as a **caret range at the era platform pin** (`"@angular/core": "^21.2.22"`), never an exact version. A peer declaration is a compatibility claim, not an install instruction — an exact pin falsely rejects every other Angular 21.x build, breaks strict peer resolution in consuming workspaces, and turns each Angular security patch into a republish of all ~290 ng-* packages. Exact `@angular/*` versions belong only where installation is decided: application `dependencies` (MJExplorer), build tooling `devDependencies` (`@angular/compiler-cli`), and the era platform manifest in `release-lines.json`. When creating a new ng-* package, copy the peer block from an existing one and keep the carets.

### Shared Singleton Services Pattern

MemberJunction Angular packages use **peer dependencies** for shared singleton services to ensure proper npm deduplication in workspace monorepos. This prevents the "No provider found for MJAuthBase" error caused by multiple copies of `@memberjunction/ng-auth-services` being installed in nested `node_modules` directories.

### Key Peer Dependencies

The following packages are declared as peer dependencies and must be provided by the consuming application:

- `@memberjunction/global` - Core MJ global utilities
- `@memberjunction/core` - Core MJ metadata and entity system
- `@memberjunction/ng-auth-services` - Authentication services (MJAuthBase)

### For Downstream Projects Using MJ Packages

If you're building an application that uses MJ Angular packages in an npm workspace monorepo, you **MUST** declare these packages as direct dependencies in your **root** `package.json`:

```json
{
  "dependencies": {
    "@memberjunction/global": "^4.2.0",
    "@memberjunction/core": "^4.2.0",
    "@memberjunction/ng-auth-services": "^4.2.0"
  }
}
```

This ensures npm hoists these packages to the root `node_modules` where all workspace packages can share them.

### Why This Matters

Without proper hoisting, npm may create nested copies:
```
node_modules/@memberjunction/ng-bootstrap/node_modules/@memberjunction/ng-auth-services
node_modules/@memberjunction/ng-explorer-core/node_modules/@memberjunction/ng-auth-services
```

This causes Angular's dependency injection to fail because the `MJAuthBase` token from `AuthServicesModule.forRoot()` comes from a different module instance than what `APP_INITIALIZER` tries to inject.

### Verification

Run `npm ls @memberjunction/ng-auth-services` to verify only one copy exists at the root level:
```bash
# GOOD - single copy at root
your-project@1.0.0
└── @memberjunction/ng-auth-services@4.2.0

# BAD - nested copies (will cause DI errors)
your-project@1.0.0
├─┬ @memberjunction/ng-bootstrap@4.2.0
│ └── @memberjunction/ng-auth-services@4.2.0
└─┬ @memberjunction/ng-explorer-core@4.2.0
  └── @memberjunction/ng-auth-services@4.2.0
```

---

## 📚 Dashboard Development Guide

**IMPORTANT**: When building dashboards in MemberJunction, always refer to the comprehensive guide at **[/guides/DASHBOARD_BEST_PRACTICES.md](../../guides/DASHBOARD_BEST_PRACTICES.md)**.

This guide covers:
- Architecture patterns (no Angular data services - use MJ Engine classes)
- Naming conventions (PascalCase for public, camelCase for private)
- Navigation patterns within dashboards (left panel, not top nav)
- Getter/setter state management pattern
- User preferences via UserInfoEngine
- Data loading patterns with RunView and local caching
- **Page Chrome** — the shared `<mj-page-layout>` / `<mj-page-header>` / `<mj-page-body>` trio used by every MJ Explorer dashboard. Don't roll bespoke headers, gradients, or sidebars; use the trio and project content into the `[meta]`/`[actions]`/`[toolbar]` slots. Full slot rules + exception list in [/plans/explorer-chrome-conventions.md](../../plans/explorer-chrome-conventions.md).
- Layout patterns using CSS Flexbox/Grid
- Permission checking patterns
- Creating new Engine classes for domain logic

**Read this guide before starting any dashboard work** to ensure consistency with established patterns.

### ⚠️ Page Chrome — exception to be aware of

If you're building an Angular component that gets **dynamically loaded into another resource's left-nav shell** (e.g. the explorer-settings sub-pages inside Admin's `admin-container`, the Dev Tools inspectors, SystemDiagnostics, Database Designer, etc.), do **NOT** wrap it in `<mj-page-layout>` + `<mj-page-header>` — that creates a doubled-header. Use **`<mj-page-header-interior>`** at the top of the body instead: a two-row card with `[Title]` + `[Subtitle]` inputs and `[meta]` / `[actions]` / `[toolbar]` slots (same slot conventions as `<mj-page-header>`, different visual shape). The toolbar row collapses entirely when empty. Full contract in Section 10 of [`plans/explorer-chrome-conventions.md`](../../plans/explorer-chrome-conventions.md). Reference implementations cover all four Admin shells (~15 sub-pages).

---

## Angular Component & Module Strategy

MemberJunction supports both standalone and NgModule-declared components. Choose the right
approach for each situation — this file is the full policy.

### When to Use Standalone Components (Preferred for New Components)
- **New leaf components** (dialogs, panels, small widgets) that don't need to share a module
- **Lazy-loaded route components** — standalone enables direct `loadComponent()` without wrapper modules
- **Simple, self-contained components** with clear dependency lists
- Benefits: better tree-shaking with ESBuild, less boilerplate, explicit dependency graph

### When to Use NgModules
- **Feature modules** grouping many related components (e.g. dashboards, explorer modules)
- **Shared modules** providing common functionality to multiple consumers
- **Existing module-declared components** — don't migrate just for the sake of it
- When a group of components share the same set of imports

### Rules for Both Approaches
- **Standalone components**: declare all dependencies in the component's `imports` array
- **NgModule components**: must use `standalone: false` explicitly (Angular 21 defaults to standalone)
- **Never mix within a single component** — a component is either standalone or module-declared
- When adding to an existing package, **follow the pattern already used in that package**

### Modern Template Syntax (Required for New Code)
- **Use `@if`/`@for`/`@switch`** block syntax instead of `*ngIf`/`*ngFor`/`*ngSwitch`
  - `@for` has 90% better runtime performance than `*ngFor`
  - `*ngIf`/`*ngFor` are heading toward deprecation
  - Works identically with both standalone and NgModule components
  - After migrating templates, the `CommonModule` import can be removed if no other directives are used
- **Use `inject()` function** instead of constructor injection for new components
  - Angular officially recommends `inject()` over constructor DI
  - Better inheritance (no `super()` chains), better types, works with standard decorators
  - Existing constructor injection doesn't need to be migrated unless refactoring

## 🚨 Dialog Button Placement (MJ Convention) 🚨

**Confirm/Submit buttons go on the LEFT, Cancel buttons go on the RIGHT.** This is the opposite of the Windows convention but matches MemberJunction's design system. Apply to all dialogs, modals, popovers, and action button groups.

```html
<!-- ✅ CORRECT — Save (primary) on the LEFT, Cancel on the RIGHT -->
<div class="footer">
  <button class="btn btn--primary">Save</button>
  <button class="btn">Cancel</button>
</div>

<!-- ✅ CORRECT — destructive action far left, then primary, then cancel -->
<div class="footer">
  <button class="btn btn--danger">Sign out</button>
  <span class="spacer"></span>
  <button class="btn btn--primary">Save</button>
  <button class="btn">Cancel</button>
</div>

<!-- ❌ WRONG — Cancel before Save (Windows convention) -->
<div class="footer">
  <button class="btn">Cancel</button>
  <button class="btn btn--primary">Save</button>
</div>
```

The same rule applies to `[Submit] [Cancel]`, `[Update] [Cancel]`, `[Apply] [Discard]`, etc. — the affirmative action is always leftmost (after any far-left destructive actions like Sign Out / Delete).

---

## 🚨 Button Styling: Don't Override `.mj-btn` in Component CSS 🚨

The `mjButton` directive's appearance is owned by **one** stylesheet — `button.scss` in `@memberjunction/ng-ui-components` — and loaded globally by the application. **Don't write component-scoped `.mj-btn` or `.mj-btn-*` rules anywhere else.**

### Why

Angular's emulated encapsulation gives a component-scoped `.mj-btn` rule higher specificity than the global directive's `.mj-btn` rule. The component-scoped override wins inside that component, and the button silently renders differently from how it looks everywhere else in the app — pill instead of rounded, 44px instead of 32px, different padding, whatever the override chose. Two pages with the same `<button mjButton variant="primary" size="sm">` end up looking different. The user-facing symptom is "this button doesn't match the rest of the app."

### How to customize buttons

- **Use the directive's inputs**: `[variant]="..."` (`primary` / `secondary` / `outline` / `flat` / `danger` / `icon` / `success` / `warning`) and `[size]="..."` (`sm` / `md` / `lg`). Together they cover the standard chrome shapes.
- **Variant not covered?** Extend `button.scss` directly in `ng-ui-components` so the new variant is available app-wide. Don't add a variant by overriding `.mj-btn-secondary` in a component's CSS.
- **Truly bespoke one-off?** Wrap the button in a wrapper class and target the wrapper, NOT `.mj-btn`. E.g., `.my-special-row > button { ... }` not `.my-special-row .mj-btn { ... }` — the wrapper-scoped descendant selector still leaves directive defaults intact for any other `.mj-btn` in the same component.

### Legacy single-dash classes (`mj-btn-primary`, `mj-btn-icon-mobile`, etc.)

These predate the mjButton directive. They use single-dash naming (`.mj-btn-primary`) where the directive applies BEM-style modifiers (`.mj-btn--primary`). The legacy classes don't match the directive's selectors and never did — they were always a parallel system. When migrating any component, **strip `class="mj-btn-icon-mobile"` / `class="mj-btn-primary"` / etc. from button elements**; the directive's `[variant]` + `[size]` inputs are the canonical way to express what those classes used to mean.

### Anti-pattern (do not do this)

```css
/* my-component.component.css */
.mj-btn {                              /* ❌ overrides the directive globally inside this component */
  border-radius: var(--mj-radius-full);
  padding: 0.75rem 1.5rem;
  min-height: 44px;
}
.mj-btn-secondary {                    /* ❌ legacy class — doesn't match the directive anyway, just dead code */
  background: var(--mj-bg-page);
}
```

---

## Icon Libraries
- **PRIMARY ICON LIBRARY: Font Awesome** - Use Font Awesome icons throughout all Angular components
- **NEVER use another icon set** - Font Awesome is the only icon library in MJ; there is no `k-icon`/`k-i-*` or other vendor icon font to fall back on
- Font Awesome classes: `fa-solid`, `fa-regular`, `fa-light`, `fa-brands`
- Use semantic icon names that clearly represent their function
- Examples:
  - Close button: `<i class="fa-solid fa-times"></i>` NOT `<span class="k-icon k-i-close"></span>`
  - Search: `<i class="fa-solid fa-search"></i>` NOT `<span class="k-icon k-i-search"></span>`
  - Settings: `<i class="fa-solid fa-cog"></i>` NOT `<span class="k-icon k-i-gear"></span>`

## Template Syntax
- **ALWAYS use modern Angular syntax**: Use `@if`, `@for`, `@switch` instead of `*ngIf`, `*ngFor`, `*ngSwitch`
- **Track by functions**: Always include `track` in `@for` loops for performance
- **Avoid unnecessary ng-containers**: Don't wrap control flow directives in `<ng-container>` unless specifically needed for projection or complex logic

## Examples

### Conditional Rendering
```html
<!-- Preferred -->
@if (condition) {
  <div>Content</div>
}

<!-- Avoid -->
<div *ngIf="condition">Content</div>
```

### Loops
```html
<!-- Preferred -->
@for (item of items; track item.id; let i = $index) {
  <div>{{ item.name }}</div>
}

<!-- Avoid -->
<div *ngFor="let item of items; trackBy: trackByFn; let i = index">
  {{ item.name }}
</div>
```

## 🚨 CRITICAL: Input Change Detection Pattern 🚨

### Use Setter Properties Instead of ngOnChanges/ngDoCheck

**NEVER use `ngOnChanges` or `ngDoCheck` for detecting @Input changes.** Instead, use getter/setter properties which are cleaner, more explicit, and more efficient.

#### Why Setters Are Better
- **Explicit Control**: You know exactly when and why code runs
- **Efficient**: Only runs when the specific property changes, not on every change detection cycle
- **Clean**: No need to check `SimpleChanges` objects or property names as strings
- **Type-Safe**: Full TypeScript support without string-based property lookups
- **Testable**: Easier to unit test individual property changes

#### ❌ DON'T: Use ngOnChanges
```typescript
// BAD: Using ngOnChanges
export class MyComponent implements OnChanges {
  @Input() conversationId: string | null = null;
  @Input() userId: string | null = null;

  ngOnChanges(changes: SimpleChanges) {
    // Messy: checking string property names, dealing with SimpleChanges objects
    if (changes['conversationId'] && !changes['conversationId'].firstChange) {
      this.onConversationChanged(changes['conversationId'].currentValue);
    }
    if (changes['userId']) {
      this.onUserChanged(changes['userId'].currentValue);
    }
  }
}
```

#### ✅ DO: Use Setter Properties
```typescript
// GOOD: Using setter properties
export class MyComponent implements OnInit, OnDestroy {
  private _conversationId: string | null = null;
  private _userId: string | null = null;
  private isInitialized = false;

  @Input()
  set conversationId(value: string | null) {
    if (value !== this._conversationId) {
      const oldValue = this._conversationId;
      this._conversationId = value;
      // Only react to changes after initialization, and when there was a previous value
      if (this.isInitialized && oldValue !== null) {
        this.onConversationChanged(value);
      }
    }
  }
  get conversationId(): string | null {
    return this._conversationId;
  }

  @Input()
  set userId(value: string | null) {
    if (value !== this._userId) {
      this._userId = value;
      if (this.isInitialized) {
        this.onUserChanged(value);
      }
    }
  }
  get userId(): string | null {
    return this._userId;
  }

  ngOnInit() {
    this.isInitialized = true;
    // Initial setup with current values...
  }
}
```

#### Key Pattern Details
1. **Private backing field**: Store the actual value in `_propertyName`
2. **Change detection in setter**: Compare new value with old before reacting
3. **Initialization flag**: Use `isInitialized` to avoid reacting during initial binding
4. **Old value tracking**: Store `oldValue` before updating if you need it for comparison
5. **Getter for access**: Always provide a getter for template and code access

## Component State Management Architecture

### Services for Shared Data, Components for Local State

**CRITICAL PATTERN**: Use services for shared/cached data and cross-component coordination, but components should manage their own selection state and local UI state through @Input/@Output.

#### Why This Pattern Matters
- **Multiple Instances**: Components can be instantiated multiple times - singleton services cause state collision
- **Encapsulation**: Parent components orchestrate state, children receive it via inputs
- **Predictability**: Data flows down (inputs), events flow up (outputs)
- **Testability**: Components are easier to test in isolation
- **Reusability**: Components work in any context when they don't depend on global state

#### ❌ DON'T: Use Singleton Services for Selection State
```typescript
// BAD: Service managing UI selection state
@Injectable({ providedIn: 'root' })
export class ConversationStateService {
  activeConversationId: string | null = null;  // Global state - breaks with multiple instances
  activeThreadId: string | null = null;
  isNewUnsavedConversation = false;
}

// Component directly reading from service
export class ChatAreaComponent {
  constructor(private conversationState: ConversationStateService) {}

  get conversation() {
    // Direct coupling to global state
    return this.conversationState.activeConversation;
  }
}
```

#### ✅ DO: Use Services for Data, Inputs for State
```typescript
// GOOD: Service for shared DATA only (caching, loading)
@Injectable({ providedIn: 'root' })
export class ConversationDataService {
  private conversationsCache = new Map<string, ConversationEntity>();

  async loadConversation(id: string): Promise<ConversationEntity> {
    // Handles caching, API calls, etc.
  }

  async saveConversation(conversation: ConversationEntity): Promise<boolean> {
    // Handles persistence
  }
}

// GOOD: Component receives state through inputs
export class ChatAreaComponent {
  @Input() conversationId: string | null = null;
  @Input() conversation: ConversationEntity | null = null;
  @Input() isNewConversation = false;

  @Output() conversationCreated = new EventEmitter<ConversationEntity>();

  constructor(private conversationData: ConversationDataService) {}

  async onMessageSent(message: string) {
    // Use data service for persistence
    const saved = await this.conversationData.saveConversation(this.conversation);
    // Emit events for parent to handle state changes
    this.conversationCreated.emit(newConversation);
  }
}

// GOOD: Parent component orchestrates state
export class WorkspaceComponent {
  selectedConversationId: string | null = null;
  selectedConversation: ConversationEntity | null = null;
  isNewUnsavedConversation = false;

  onConversationSelected(id: string) {
    this.selectedConversationId = id;
    // Load conversation, update state...
  }

  onConversationCreated(conversation: ConversationEntity) {
    this.selectedConversation = conversation;
    this.isNewUnsavedConversation = false;
  }
}
```

```html
<!-- Parent template passing state down. Which fork is open is the chat area's own state: it has no fork binding. -->
<mj-conversation-chat-area
  [conversationId]="selectedConversationId"
  [conversation]="selectedConversation"
  [isNewConversation]="isNewUnsavedConversation"
  (conversationCreated)="onConversationCreated($event)">
</mj-conversation-chat-area>
```

#### When to Use Services vs Inputs

| Use Services For | Use Inputs/Outputs For |
|-----------------|------------------------|
| Data caching (conversations, users) | Which item is currently selected |
| API communication | UI mode (editing, viewing, creating) |
| Cross-cutting concerns (auth, logging) | Component-specific configuration |
| Shared data that multiple components need | Parent-to-child state passing |
| Heavy computations that should be cached | Events that flow from child to parent |

#### Benefits of This Architecture
1. **No Race Conditions**: Each component instance has its own state via inputs
2. **Clear Data Flow**: Easy to trace where state comes from and how it changes
3. **Proper Encapsulation**: Components don't reach into global state
4. **Framework Alignment**: Works with Angular's change detection naturally
5. **Multiple Instance Support**: Same component can be used multiple times without conflict

## 🚨 Forms as Tabs, Dialogs & Slide-Ins — read the architecture guide first 🚨

Any entity form (generated, custom, or interactive) can be rendered as a **full-page tab, a modal dialog, or a slide-in panel** from one set of forms — no per-surface code, no regeneration. Before building a bespoke "edit a record in a popup/drawer" component, use the generic capability:

- **Declarative:** `<mj-form-dialog [EntityName]="..." [(Visible)]="...">` / `<mj-form-slide-in ...>`
- **Imperative:** `MJFormPresenterService.Open({ EntityName, RecordId, Presentation: 'dialog' | 'slide-in' })`
- **Per-instance control:** `EntityFormConfig` (toolbar/sections/width/links) — bridged through the form reference, so generated forms honor it without re-running CodeGen.

All of it lives in `@memberjunction/ng-base-forms` (`MjEntityFormHostComponent` is the shared headless core; Explorer's `SingleRecordComponent` is now a thin wrapper over it). **Full details:** [/guides/FORMS_ARCHITECTURE_GUIDE.md](../../guides/FORMS_ARCHITECTURE_GUIDE.md).

---

## 🚨 CRITICAL: Extending Entity Forms — Two Valid Patterns 🚨

MemberJunction has **two** patterns for extending generated entity forms. Both are first-class and supported — they exist because they solve different problems. Pick the one that matches your scope.

### Pattern 1: `BaseFormPanel` slots — for adding panels alongside the generated UI

Write a standalone Angular component that extends `BaseFormPanel`, decorate it with `@RegisterClassEx(BaseFormPanel, { metadata: { entity, slot, sortKey } })`, declare it in any module. The next time anyone opens that entity's edit form, the panel renders in your chosen slot via `<mj-form-panel-slot>`. No `*Extended` class. No restating every generated panel. No custom HTML for the existing form.

To **replace** a related-entity grid (or supply one when another OpenApp's relationship was not baked into this form), add `relatedEntity` and optional `relatedJoinField` to the metadata bag. To **replace a field panel** (or drop a hero that is not a collapsible panel), set `slot: 'before-fields'` and `replacesSectionKey: 'details'` (the CodeGen `SectionKey`). The composer hides the baked panel and mounts yours. Highest ClassFactory `Priority` wins when two apps claim the same `contributionKey`.

A contribution does not have to be compiled: a `MJ: Entity Form Contributions` row pointing at a `componentRole: 'form-panel'` Component mounts in the same slots, carries the same registration bag, and competes on the same `contributionKey` — with a compiled registration winning a tie. You do not need to do anything to support this; the collector merges both sources before the composer runs. See [PANELS.md](Generic/base-forms/PANELS.md), [Forms Architecture §7c](../../guides/FORMS_ARCHITECTURE_GUIDE.md#7c-form-contributions--add-replace-or-fill-in-no-regen), and [`/plans/complete/form-contributions.md`](../../plans/complete/form-contributions.md).

Related grids on a parent form follow the chrome stack in [Forms Architecture §7d](../../guides/FORMS_ARCHITECTURE_GUIDE.md#7d-form-chrome--accordion-left-nav-and-more): L1 `EntityRelationship.Configuration.UI.inclusion` (`Primary` / `More` / `None`; omit = Auto), L2 ranker on Auto leftovers (`RelatedRolePolicy`, default `'smart'`), L3 `MJ: Form Chrome Rules` (admin, not app-synced; optional `Title` survives OpenApp upgrades), L4 user rail order. `None` is not a More item and never reaches the ranker. `BaseFormPolicy.DecorateChrome` is cosmetics only.

**Use when** the generated form's layout is fine, you just want to add governance widgets, typed-config panels, type-conditional sections, or any standalone UI. The generated form keeps regenerating freely; your panels mount alongside.

**Full authoring guide**: [`packages/Angular/Generic/base-forms/PANELS.md`](Generic/base-forms/PANELS.md) — slot positions, fallback chain, multiple-panels-per-slot ordering, composition (reusing panels outside the form), CodeGen requirement.

```typescript
@RegisterClassEx(BaseFormPanel, {
    key: 'content-sources:my-extra-panel',
    skipNullKeyWarning: true,
    metadata: { entity: 'MJ: Content Sources', slot: 'after-fields', sortKey: 50 },
})
@Component({ standalone: false, selector: '...', templateUrl: '...' })
export class MyExtraPanel extends BaseFormPanel<MJContentSourceEntity> { /* ... */ }
```

Slot positions (top to bottom): `top-area`, `before-fields`, `after-fields`, `after-related`, `after-everything`. The container always emits `after-everything`, so panels whose preferred slot is missing (downstream consumers running an older CodeGen template) fall through there — no broken state, just a less-ideal position until CodeGen runs against the new template.

### Pattern 2: Full custom form override — for fundamentally different UX

The "extend the generated form" pattern documented below. Use when the generated layout is the wrong shape for what you're building: you need to hide generated panels, restructure the toolbar, embed a non-collapsible-panel UX (a flow editor, a Kanban board, a wizard), or otherwise own the entire form rendering. The canonical example is `AIAgentFormComponentExtended` — its flow editor isn't a "panel alongside fields," it IS the form.

**When in doubt**: if you can describe your extension as "the generated form plus a couple extra sections," use Pattern 1. If your answer is "the generated form is the wrong starting point entirely," use Pattern 2.

### Pattern 2 details (full custom form override)

### The Pattern: Extend the Generated Form

**CRITICAL**: To ensure your custom form takes priority over the generated form, you MUST:
1. **Extend the generated form class** (not `BaseFormComponent` directly)
2. **Use `@RegisterClass(BaseFormComponent, 'Entity Name')`** with the exact entity name
3. **Name your class with `Extended` suffix** (convention)

#### Why Extend the Generated Form?
The `@RegisterClass` system uses registration order to determine priority. Since:
- Generated forms are compiled first (they're in `generated/` folder)
- Custom forms import and extend generated forms (creating a dependency)
- The custom form registers AFTER the generated form it extends

This means the custom form automatically has higher priority and will be used instead of the generated form.

### ❌ DON'T: Extend BaseFormComponent Directly
```typescript
// BAD: Extending BaseFormComponent directly may not ensure priority
@RegisterClass(BaseFormComponent, 'Entities')
@Component({...})
export class EntityFormComponent extends BaseFormComponent {
    // This might not take priority over the generated form!
}
```

### ✅ DO: Extend the Generated Form
```typescript
// GOOD: Extend the generated form to ensure priority
import { EntityFormComponent } from '../../generated/Entities/Entity/entity.form.component';

@RegisterClass(BaseFormComponent, 'Entities')
@Component({
    selector: 'mj-entity-form',
    templateUrl: './entity-form.component.html',
    styleUrls: ['./entity-form.component.css']
})
export class EntityFormComponentExtended extends EntityFormComponent implements OnInit, OnDestroy {
    // Your custom implementation
    public record!: EntityEntity;  // Strongly typed record

    override async ngOnInit(): Promise<void> {
        await super.ngOnInit();
        // Your custom initialization
    }
}

export function LoadEntityFormComponentExtended() {
    // Prevents tree-shaking
}
```

### Complete Custom Form Checklist

1. **Create component files** in `core-entity-forms/src/lib/custom/YourEntity/`:
   - `your-entity-form.component.ts`
   - `your-entity-form.component.html`
   - `your-entity-form.component.css`

2. **Import the generated form**:
   ```typescript
   import { YourEntityFormComponent } from '../../generated/Entities/YourEntity/yourentity.form.component';
   ```

3. **Extend the generated form with RegisterClass**:
   ```typescript
   @RegisterClass(BaseFormComponent, 'Your Entity Name')  // Exact entity name from metadata
   @Component({...})
   export class YourEntityFormComponentExtended extends YourEntityFormComponent {
   ```

4. **Add tree-shaking prevention function**:
   ```typescript
   export function LoadYourEntityFormComponentExtended() {
       // Prevents tree-shaking
   }
   ```

5. **Register in custom-forms.module.ts**:
   ```typescript
   // Import
   import { YourEntityFormComponentExtended, LoadYourEntityFormComponentExtended } from "./YourEntity/your-entity-form.component";

   // Add to declarations and exports arrays
   declarations: [YourEntityFormComponentExtended, ...],
   exports: [YourEntityFormComponentExtended, ...],

   // Call loader in LoadCoreCustomForms()
   export function LoadCoreCustomForms() {
       LoadYourEntityFormComponentExtended();
       // ... other loaders
   }
   ```

### Finding Entity Names
Entity names for `@RegisterClass` must match exactly. Find them in:
- `/packages/MJCoreEntities/src/generated/entity_subclasses.ts` - look at `@RegisterClass` decorator JSDoc comments
- Example: `AIAgentEntity` → `"AI Agents"`, `EntityEntity` → `"Entities"`

### Existing Custom Forms (Examples)
Look at these for reference:
- `AIAgentFormComponentExtended` - extends `AIAgentFormComponent`
- `AIPromptFormComponentExtended` - extends `AIPromptFormComponent`
- `EntityFormComponentExtended` - extends `EntityFormComponent`
- `ActionFormComponentExtended` - extends `ActionFormComponent`
- `ContentSourceFormComponentExtended` - clean reference for the toolbar pattern below

### 🚨 Toolbar Pattern: Use `<mj-record-form-container>`, NOT `<mj-form-toolbar>` directly

For entity forms, **always wrap your content in `<mj-record-form-container>`** rather than dropping in `<mj-form-toolbar>` yourself. The container owns the toolbar AND the panels that the toolbar's buttons open (Record Changes, Add to List, Tags). A raw toolbar only emits events — if nothing wires them up, those features silently break (buttons appear but do nothing).

#### ✅ DO — wrap in the container
```html
@if (record) {
<mj-record-form-container [Record]="record" [FormComponent]="this"
    (Navigate)="OnFormNavigate($event)"
    (DeleteRequested)="OnDeleteRequested()"
    (FavoriteToggled)="OnFavoriteToggled()"
    (HistoryRequested)="OnHistoryRequested()"
    (ListManagementRequested)="OnListManagementRequested()">

    <!-- Your form content — panels, sections, etc. -->

</mj-record-form-container>
}
```

All five handlers (`OnFormNavigate`, `OnDeleteRequested`, `OnFavoriteToggled`, `OnHistoryRequested`, `OnListManagementRequested`) already exist on `BaseFormComponent` — you do not need to implement them.

#### ❌ DON'T — use the raw toolbar for entity forms
```html
<!-- History / Tags / Add-to-List buttons render but do nothing -->
<mj-form-toolbar [Form]="this"></mj-form-toolbar>
```

#### When it's OK to use `<mj-form-toolbar>` directly
Lightweight scenarios where you genuinely don't need Record Changes / Tags / Lists — for example a modal dialog, an embedded widget, or a purpose-built editor. For anything opened from the Explorer's entity-navigation path, use the container.

#### Reference
The canonical working example is `packages/Angular/Explorer/core-entity-forms/src/lib/custom/ContentSources/content-source-form.component.html`. The generated forms under `core-entity-forms/src/lib/generated/` also all follow this pattern — your custom form should too.

### Extending or Overriding Form Toolbar Buttons (`BaseFormToolbarAction`)

Instead of replacing an entire form or modifying `<mj-form-toolbar>` directly to add or customize a toolbar button, register a **`BaseFormToolbarAction`** plugin decorated with **`@RegisterFormToolbarAction(metadata, priority?)`** (from `@memberjunction/ng-base-forms`):

- **Entity Scoping (`EntityScope`)**: Target `'*'` (global), an exact entity name (`'MJ_BizApps_Common: People'`), a glob pattern (`'MJ_BizApps_Orders:*'`), a schema (`'schema:common'`), or an array of patterns.
- **Pin-Aware Lifecycle (`OnPrewarm`)**: Implement `OnPrewarm(ctx)` to prefetch badge counts, and check `if (!ctx.IsPinned) return;` so unpinned buttons in the overflow menu do not run background network queries until pinned (`OnPinStateChanged`) or clicked (`OnExecute`).
- **Subclassing & Prototype Metadata Inheritance**: To customize an existing toolbar button (such as `RecordLinksToolbarAction`), subclass it and decorate with `@RegisterFormToolbarAction({ EntityScope: '...' })`. `ResolveFormToolbarActionsForEntity` automatically inherits `Key`, `Icon`, `Order`, `Pinnable`, and `Mode` from the superclass via the prototype chain and resolves the subclass as the winner for matching entities.
- **Full guide & examples**: [Forms Architecture §7e](../../guides/FORMS_ARCHITECTURE_GUIDE.md#7e-pluggable-form-toolbar-actions-baseformtoolbaraction--registerformtoolbaraction).

---

## ClassFactory Registration Priority

The `@RegisterClass` decorator and `MJGlobal.ClassFactory` are the backbone of MemberJunction's runtime component discovery. Understanding how priority works is essential for custom forms, custom resource components, and entity class overrides.

### How Registrations Are Stored

ClassFactory stores all registrations in an **append-only array** — not a map. When multiple classes register for the same base class + key, **all registrations are kept**. Nothing is replaced or deduplicated.

### Priority Assignment

When `@RegisterClass` is called with the default priority of `0` (which is almost always), priority is **auto-incremented**:

```
Register(BaseEntity, UserEntity, "Users", priority=0)           → assigned priority 1
Register(BaseEntity, UserEntityCustom, "Users", priority=0)     → assigned priority 2
Register(BaseEntity, UserEntityCustomV2, "Users", priority=0)   → assigned priority 3
```

The logic: find the current max priority for this base class + key pair, then set `priority = max + 1`. This means **the last class to register automatically wins**.

### How GetRegistration Picks a Winner

When code calls `ClassFactory.GetRegistration(baseClass, key)`:

1. Filter all registrations matching `baseClass` + `key` (case-insensitive, whitespace-trimmed)
2. Find the highest priority number among matches
3. If multiple registrations share the highest priority, return the **last one registered** (array insertion order)

### Why Import Order Matters

Since decorators execute when their module is imported, and auto-priority increments based on registration order, **the order in which modules are imported determines which class wins**.

This is why the custom form pattern works:
1. The generated form's module is imported first (it's a dependency of the custom form)
2. Generated form registers → gets priority N
3. Custom form registers → gets priority N+1 (auto-incremented)
4. Custom form wins

And it's why manifests are imported in a specific order in `app.module.ts`:
1. `@memberjunction/ng-bootstrap-lite` imports first (framework classes)
2. Local supplemental manifest imports second (user custom classes)
3. User classes get higher auto-priorities, overriding framework defaults

### Explicit Priority

You can pass an explicit priority to `@RegisterClass`:

```typescript
@RegisterClass(BaseEntity, 'Users', 999)  // Explicit priority 999
export class UserEntityOverride extends UserEntity { }
```

If two registrations share the same explicit priority, a console warning is emitted and the **last registered** wins. Explicit priorities are rarely needed — auto-increment handles the vast majority of cases correctly.

### Implications for Lazy Loading

Before a lazy chunk loads, the ClassFactory has **no registration** for classes in that chunk — `GetRegistration()` returns `null`. After the dynamic `import()` pulls in the feature module, decorators execute, registrations appear, and a retry succeeds. No priority conflicts occur because the eager `ng-bootstrap-lite` manifest intentionally excludes lazy-loaded packages.

### Quick Reference

| Scenario | Winner |
|----------|--------|
| Different auto-assigned priorities | Highest number (last registered) |
| Same explicit priority | Last registered + console warning |
| No registration found | `CreateInstance` falls back to instantiating the base class directly |
| Lazy module not yet loaded | `GetRegistration` returns `null` → triggers lazy load → retry succeeds |

---

## MJ UI Components (`@memberjunction/ng-ui-components`)

- **All UI components** should use the MJ UI components package — NOT PrimeNG, Angular Material, or any other third-party UI kit. **Never hand-roll a feature-specific equivalent of anything this package already provides** — check the catalog before building any control, layout region, overlay, or pattern.
- **Canonical catalog with full APIs and usage examples: `packages/Angular/Generic/ui-components/README.md`**
- Component overview:
  - **Controls**: `button[mjButton]`, `mj-dropdown`, `mj-combobox`, `mj-switch`, `mj-numeric-input`, `mj-datepicker`, `[mjClickable]`
  - **Layout & chrome**: `mj-page-layout`, `mj-page-header`, `mj-page-body` (+ `-interior` variants for left-nav shells), `mj-left-nav(-content)`, `mj-tab-nav`, `mj-page-search`, `mj-slide-panel`
  - **Overlays**: `mj-dialog` + `MJDialogService`, `mj-confirm-dialog` + `MJConfirmService` (Promise-based `Confirm`/`ConfirmDelete`), `mj-window`, `mj-filter-popover`
  - **Patterns**: `mj-empty-state`, `mj-stat-badge`, `mj-alert`, `mj-progress-bar`, `mj-view-toggle`, `mj-refresh-button`, `mj-filter-chip`, `mj-filter-field`, `mj-filter-panel`, `mj-applied-filters`, `mj-accordion-panel` (with `mjAccordionTitle`/`mjAccordionActions` and lazy `mjAccordionBody`)
- Splitters: Use `angular-split` (`as-split` + `as-split-area`)
- Grids: Use AG Grid (`ag-grid-angular`)
- CSS classes: `.mj-input`, `.mj-textarea`, `.mj-checkbox` for styled native form elements
- All components are standalone with `inject()` DI, PascalCase inputs/outputs, and `--mj-*` design tokens
- Import from: `import { MJButtonDirective, MJDialogComponent, ... } from '@memberjunction/ng-ui-components'`

## Loading Indicators

- **ALWAYS** use the `<mj-loading>` component from `@memberjunction/ng-shared-generic` for all loading states
- **NEVER** create custom spinners or loading indicators — use the standard MJ loading component
- Import `SharedGenericModule` in your module to access `mj-loading`

```html
<!-- Basic usage -->
<mj-loading></mj-loading>

<!-- With custom text -->
<mj-loading text="Loading records..."></mj-loading>

<!-- With size preset -->
<mj-loading text="Please wait..." size="medium"></mj-loading>

<!-- No text, just the animated logo -->
<mj-loading [showText]="false"></mj-loading>
```

Size presets: `'small'` (40x22px), `'medium'` (80x45px), `'large'` (120x67px), `'auto'` (fills container). The component displays the animated MJ logo with optional text below.

## 🚨 CRITICAL: BaseResourceComponent Subclasses MUST Call NotifyLoadComplete() 🚨

Every class that extends `BaseResourceComponent` (including `BaseDashboard` subclasses) **MUST** call `this.NotifyLoadComplete()` when its initial load is finished. Without this call, the app loading screen will hang indefinitely when navigating directly to a URL that targets that resource.

- **`BaseDashboard` subclasses**: Handled automatically — `BaseDashboard.ngOnInit()` calls `NotifyLoadComplete()` after `loadData()` completes
- **Direct `BaseResourceComponent` subclasses**: You MUST call `this.NotifyLoadComplete()` yourself, typically at the end of `ngOnInit()` or `ngAfterViewInit()`

```typescript
// ✅ CORRECT — NotifyLoadComplete called after initialization
export class MyResourceComponent extends BaseResourceComponent implements OnInit {
    async ngOnInit(): Promise<void> {
        await this.loadMyData();
        this.NotifyLoadComplete(); // REQUIRED — signals the loading screen to clear
    }
}

// ❌ WRONG — missing NotifyLoadComplete causes permanent loading screen
export class MyResourceComponent extends BaseResourceComponent implements OnInit {
    async ngOnInit(): Promise<void> {
        await this.loadMyData();
        // Loading screen will hang forever on direct URL navigation!
    }
}
```

**Why this matters**: The shell's loading screen waits for the first resource component to signal completion via `LoadCompleteEvent`, which is wired to `NotifyLoadComplete()`. If the component never calls it, the loading animation plays indefinitely.

## Change Detection and `ExpressionChangedAfterItHasBeenCheckedError`

When encountering `ExpressionChangedAfterItHasBeenCheckedError` in Angular components:

- Add `ChangeDetectorRef` to the component constructor
- Use `cdr.detectChanges()` after programmatic changes that affect the view
- Replace `setTimeout` with `Promise.resolve().then()` for microtask timing
- Common scenarios: clearing inputs, focus management, dynamic content updates

## GraphQL Parameter Types

Pay attention to GraphQL scalar types — match the schema exactly to avoid type mismatch errors:

- Use `Int` for integer parameters (`topK`, `seed`)
- Use `Float` for decimal parameters (`temperature`, `topP`)

## Null Checking Patterns

- Use `!= null` (not `!== null`) to check for both null and undefined
- This is especially important for optional parameters that could be either
- Example: `if (temperature != null)` handles both null and undefined

## Component Organization

- Group related components in dedicated directories
- Export shared components (like dialogs) for reuse
- Maintain clear separation between container and presentational components

## Component & Engine Cache Lifecycle (No Arbitrary Count Caps)

- **Post-`await` teardown guards**: Whenever an `async` lifecycle hook or loader (`ngOnInit`, `loadData`, polling refresh) awaits an async call before starting a `setInterval`/`setTimeout`, attaching manual subscriptions, or instantiating workers/plugins/blob URLs, check `isDestroyed` (or pipe through `takeUntil(this.destroy$)`, which on `BaseResourceComponent` emits immediately even for post-destroy subscribers) right after the `await` so tabs closed mid-load never leak background work.
- **Session-scoped caches, never arbitrary `MAX_CACHED_*` caps**: Browser engines (`BaseEngine` subclasses) are scoped to the signed-in user session, kept coherent via `BaseEntity` events, and cleared on sign-out/environment switch (`ClearCache()`). Never add arbitrary `MAX_CACHED_* = 50` eviction caps to shared engines to work around server-side callers, and document any genuine UX numeric constant (debounce ms, preview length) with an inline rationale comment (`StaticNumericLiteralCompliance.test.ts`).

## Multi-Pane Splitters, Collapsible Panes & `UserInfoEngine` Persistence

Every multi-pane MJ workspace or app (`L1`/`L2`/`L3`) **MUST** provide draggable resize splitters (double-click to reset default width) and collapsible secondary panes, persisting sizes and collapsed states via **`UserInfoEngine`** (`MJ: User Settings`, debounced) through an `L0`/`L1` `LayoutPrefs` / `OnLayoutChange` callback — **never** `localStorage`. Full spec: [`guides/UI_LAYERING_GUIDE.md#13`](../../guides/UI_LAYERING_GUIDE.md#13-multi-pane-splitters-collapsible-sections--userinfoengine-persistence).

## Design tokens

CSS/SCSS design-token rules (no hardcoded colors, the semantic token catalog, `color-mix()`, the CI gates) live in the path-scoped rule [`.claude/rules/design-tokens.md`](../../.claude/rules/design-tokens.md), which loads automatically when you open any `.scss` or `.css` file.