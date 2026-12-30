# UI Layering Guide

How to build MemberJunction UI so that the same component works in MJ Explorer, in
a standalone Angular app, in someone else's product, and in a test — without a
fork, without a routing dependency, and without copy-and-paste.

> **TL;DR** — Six layers (**L0–L5**) with framework suffixes (**`A`** Angular, **`R`** React / Next.js / Skip, **`RN`** React Native; bare = framework-free TS / Vanilla DOM), and two hard boundaries.
> **L0** pure headless core (zero framework, zero MJ). **L1** standalone widgets (zero MJ; `L1`, `L1A`, `L1R`, `L1RN`). **L2** MJ-aware generic display layer (source-agnostic; `L2`, `L2A`, `L2R`, `L2RN`). **L3** source-bound & domain composites (Router-free; `L3`, `L3A`, `L3R`, `L3RN`). **L4** thin Explorer / app surfaces (`NavigationService` only; `L4A`, `L4R`). **L5** host apps / shells (owns Router, auth, bootstrap; `L5A`, `L5R`, `L5RN`).
>
> **Mandatory `L0 → L1 → L5` Push-Down Rule (MJ & All BizApps / OpenApps):** Every new UI capability — and every existing screen refactored going forward — **MUST** be built from the bottom up: pure headless logic at **`L0`**, framework-agnostic DOM widgets/controllers at **`L1`**, and thin wrappers upward through **`L2 → L3 → L4 → L5`** (`A`/`R`/`RN`). Never build Angular-only or Explorer-only monoliths when logic or rendering belongs at `L0`/`L1`.
>
> **True Lift-and-Shift Only (Zero Parallel Clones):** Never ship a simplified second implementation in `packages/UI/*` alongside an existing Angular or `MJCoreEntities` engine. No new `L0`/`L1` engine or DOM controller may merge unless every existing Angular/host consumer mounts or delegates to it and **deletes its old duplicated code in the same PR**. See [§8a Consumer Adoption & True Lift-and-Shift Verification](#8a-consumer-adoption--true-lift-and-shift-verification).
>
> **Boundary 1:** nothing at L0–L1 may depend on `@memberjunction/core*` or `core-entities`; nothing below L4 may import `@angular/router` or any Explorer package. **Boundary 2:** nothing at L4 may contain domain logic or presentation a widget should own.
>
> Layers talk **downward with props / `@Input()`** and **upward with events / `@Output()`**, using the canonical `L0` `MJCancellableEventArgs` (`Before*` / `After*`) cancelable event contract. Enforce it with `mj standards check` ([`@memberjunction/standards`](../packages/Standards/README.md)) via `"mjUILayer"` and optional per-subpath `"mjUILayerExports"`. See the [UI Layer Migration Table](../plans/archive/UI_LAYER_MIGRATION_TABLE.md) for the audited mapping of all 128 MJ packages.

> **New to MJ UI, or deciding how to build something?** Start with
> [Building UI on MemberJunction](BUILDING_UI_ON_MJ.md) ([illustrated edition](https://docs.memberjunction.org/v6/building-ui/)).
> It explains *why* these layers exist, adds the two foundation floors beneath L0, and walks
> through choosing between Explorer, your own Angular app, and an Angular Element. This guide
> remains the source of truth for the layer rules themselves.

---

## 1. Why this exists

Every UI in this ecosystem eventually gets asked to appear somewhere it wasn't
built for. An order editor built inside an Explorer tab gets asked for on the
Order record's form. A journal-entry line grid built inside a workspace gets asked
for read-only on the JE detail page. A chat pane built for Explorer gets asked for
in a React host.

There are exactly two ways that request can be answered:

| | What happens |
|---|---|
| **Component knows about its host** (imports `Router`, injects `NavigationService`, calls `SharedService`) | It cannot be moved. The second surface gets a **copy** — and from that moment the two copies drift. Bugs get fixed in one. Validation rules diverge. |
| **Component knows only its props and its events** | It gets **embedded**. One implementation, two surfaces, one place to fix a bug. |

This is not a style preference. It is the difference between a component library
and a pile of screens. MJ has already made this choice three times — in
`packages/Angular/Generic/**`, in the [Forms Architecture](FORMS_ARCHITECTURE_GUIDE.md)
stack, and in the [Conversations UX](CONVERSATIONS_UX_STACK_GUIDE.md) stack. This
guide is the general rule those three are instances of, written down once so every
MJ app and every app built **on** MJ can follow it.

---

## 2. The six layers (`L0`–`L5` framework-suffix taxonomy)

Bare numbers are **framework-free TypeScript / Vanilla DOM** (`L0`, `L1`, `L2`, `L3`). Suffixes denote the framework target: **`A`** (Angular), **`R`** (React / Skip / Next.js), **`RN`** (React Native) — extensible to future targets.

```
┌─ L5  Host app / shell                       ← owns Router, auth, bootstrap
│      L5A (Angular): ng-explorer-app, ng-explorer-core, ng-shared, ng-bootstrap, ng-public-host
│      L5R (React/Vite): react-display-showcase, Skip / Next.js host apps · L5RN: MobileApp
│
├─ L4  Explorer / app surface                 ← the ONLY reusable surface layer that may navigate
│      L4A (Angular): BaseFormComponent + BaseResourceComponent / BaseDashboard
│      L4R (React):   Thin React / Next.js surface pages
│      Owns: NavigationService, NotifyLoadComplete(), query-param round-trip, toasts, deep links.
│      Contains: NO domain logic, NO markup a widget should own. Thin by rule.
│      Packages: packages/Angular/Explorer/** (non-shell), <app>-ng
│
├─ L3  Source-bound & domain composites       ← Router-free; binds User Views, Queries, Forms, domains
│      L3  (Pure TS): dashboards-core, mj-livekit-core, tours-runtime, viewing-core/datasources
│      L3A (Angular): ng-entity-viewer, ng-query-viewer, ng-dashboard-viewer, ng-base-forms,
│                     ng-conversations, ng-react, ng-trees, <app>-ng-widgets (domain composites)
│      L3R (React):   <UserViewViewer>, <QueryViewer>, ComponentSpec bridge
│      May read/write through ProviderToUse. Emits intent (*Requested), never navigates.
│
├─ L2  MJ-aware generic display layer         ← FIRST MJ layer; source-agnostic (entities/FKs/FLS)
│      L2  (Pure TS): @memberjunction/viewing-core (schema adapters, ViewTypeRegistryCore)
│      L2A (Angular): ng-data-viewer, ng-entity-card, ng-hierarchy-tree, ng-map-view, ng-clustering,
│                     ng-base-types, generic MJ display/infra widgets (no direct persistence)
│      L2R (React):   <DataViewer> + MJ-aware props.displays
│      Knows MJ metadata/FLS/FKs — NOT locked to User View or Query persistence.
│
├─ L1  Standalone widgets                     ← 100% MJ-FREE (zero core*, core-entities, ng-base-*)
│      L1  (Vanilla DOM): display-core/dom, livekit-room-core
│      L1A (Angular):     ng-data-grid, ng-card-gallery, ng-kanban, ng-gantt, ng-charts, ng-pivot,
│                         ng-calendar, ng-timeline, ng-map, ng-cluster-scatter, ng-word-cloud,
│                         ng-graph-view, ng-tree-view, ng-hierarchy-canvas, ng-pagination,
│                         ng-filter-builder, ng-ui-components, ng-markdown, ng-html-editor, etc.
│      L1R / L1RN:        @memberjunction/display-react, ui-primitives-core/{react,react-native,component-spec}
│      Zero MJ data access. Props in, events out. Usable in any app without MemberJunction.
│
└─ L0  Pure headless core                     ← zero framework, zero DOM, zero MJ runtime or global
       @memberjunction/ui-primitives-core (., ./core, ./catalog),
       @memberjunction/display-core (., ./events, ./catalog),
       @memberjunction/graph, @memberjunction/ai-control-security-core
```

**The test for which layer a thing belongs in:**

| Ask | If yes |
|---|---|
| Pure math/layout/tokens/events with zero framework, DOM, or MJ deps? | **L0** |
| Standalone widget renderable from plain objects with zero MemberJunction runtime? | **L1** / **L1A** / **L1R** / **L1RN** |
| Needs MJ metadata/types/FLS/FKs but stays source-agnostic? | **L2** / **L2A** / **L2R** / **L2RN** |
| Binds a concrete source (User View, Query, Form) or orchestrates a domain workflow without routing? | **L3** / **L3A** / **L3R** / **L3RN** |
| Thin Explorer / app page that decides **where the user goes next** via `NavigationService`? | **L4A** / **L4R** |
| Owns `Router`, authentication, class-registration manifest, or app bootstrap? | **L5A** / **L5R** / **L5RN** |

If a component answers yes to both "renders a lot of markup" and "decides where the user goes next", it is two components that haven't been separated yet.

*(In the historical 4-layer aliases kept for downstream OpenApps: `runtime` ≈ L0/L2/L3 pure TS, `widgets` ≈ L1A/L2A/L3A, `surface` ≈ L4A, `shell` ≈ L5A.)*

---

## 3. Boundary 1 — zero MJ below L2, no navigation below L4

### The rule

Nothing in an **L0/L1** package may depend on `@memberjunction/core*` or `core-entities` (and L0 also forbids `@memberjunction/global`, `@angular/*`, and `react*`). Nothing below **L4** (`L0`–`L3`, across all framework suffixes) may import, inject, or reference:

```typescript
// ❌ BANNED below L4
import { Router, ActivatedRoute, NavigationEnd, RouterModule } from '@angular/router';
import { Location } from '@angular/common';                 // when used to navigate
import { NavigationService, SharedService, BaseResourceComponent } from '@memberjunction/ng-shared';
import { ... } from '@memberjunction/ng-explorer-...';
```

The ban covers `package.json` too: a widgets package that *declares*
`@angular/router` or `@memberjunction/ng-shared` as a dependency has already lost the
property, because nothing stops the next commit from using it.

### Why `NavigationService` and not just `Router`

Explorer is a **tabbed SPA, not a set of URLs**. A `/app/<App>/<NavItem>` URL only
works on a cold load, because the shell bootstraps its tab from the address bar.
Once the shell is running, changing the URL does not navigate — navigation means
asking `NavigationService` to open or switch a **tab**. Calling `Router.navigate()`
inside Explorer desynchronizes the shell's tab state from the URL and produces a
tab that shows one thing while the address bar claims another.

So the rule has two halves, and both matter:

- **Below L4:** no routing of any kind. Emit an event.
- **At L4:** routing only through `NavigationService`. Never `Router`.

Full detail: [Navigation & Routing Guide](NAVIGATION_AND_ROUTING_GUIDE.md).

### What a widget does instead

It says *what the user asked for* and lets the host decide what that means:

```typescript
// L3A composite — declares the intent
/** The user asked to open a related record. The host decides how. */
@Output() RecordOpenRequested = new EventEmitter<AfterRecordOpenRequestedEventArgs>();

protected onLineAccountClick(line: JELineModel): void {
    this.RecordOpenRequested.emit(
        new AfterRecordOpenRequestedEventArgs('MJ_BizApps_Accounting: GL Accounts', line.GLAccountID)
    );
}
```

```typescript
// L4A Explorer surface — supplies the meaning
protected async OnRecordOpenRequested(e: AfterRecordOpenRequestedEventArgs): Promise<void> {
    await this.navigationService.OpenEntityRecord(e.EntityName, e.PrimaryKey);
}
```

The same widget in a standalone app opens a dialog instead. In a test, the handler
pushes to an array and asserts. Nothing about the widget changes.

---

## 4. Boundary 2 — no domain logic at L4

An L4 surface is allowed to be boring. Its whole job:

1. Resolve the record or the data scope it was mounted for.
2. Hand it to an L2/L3 composite.
3. Translate the composite's events into `NavigationService` calls, notifications,
   and saves.
4. Call `NotifyLoadComplete()` (required for every `BaseResourceComponent` — see
   [packages/Angular/Explorer/CLAUDE.md](../packages/Angular/Explorer/CLAUDE.md)).

If an entity form's `.html` is 200 lines of table markup, that markup belongs to a
widget. If the form class computes a running balance, that math belongs at L0. The
smell to watch for: **an L4 class that would need editing to change how something
looks.**

A healthy L4A entity form:

```typescript
@RegisterClass(BaseFormComponent, 'MJ_BizApps_Accounting: Journal Entries')
@Component({
    standalone: false,
    selector: 'mj-journal-entry-form',
    template: `
      <mj-record-form-container [Record]="record" [FormComponent]="this">
        <mjacc-journal-entry-detail
          [Entry]="record"
          [Provider]="ProviderToUse"
          (BeforeReversalRequested)="OnBeforeReversal($event)"
          (AfterReversalRequested)="OnAfterReversal($event)"
          (RecordOpenRequested)="OnOpenRecord($event)" />
      </mj-record-form-container>`,
})
export class JournalEntryFormComponentExtended extends mjBizAppsAccountingJournalEntryFormComponent {
    private readonly nav = inject(NavigationService);
    // ... three short handlers, nothing else
}
```

---

## 5. Data access per layer

The rule that actually protects you is **not** "widgets may not touch data." MJ's own
Generic components read data — `entity-data-grid`, `find-record`, `record-selector`
all run views. The rule is **which provider they read through**.

The browser is not inherently single-provider: one Angular app may talk to several
MJ servers, and a component tree can be mounted under a non-default provider. A
component that calls `new RunView()` silently binds itself to the global default and
breaks the moment it is embedded somewhere else.

| Layer | Data access |
|---|---|
| **L0** | Pure functions only — zero MJ runtime, zero DOM, zero network. |
| **L1 / L1A / L1R / L1RN** | **None.** Zero MJ runtime; if a standalone widget needs data, it arrives via props / `@Input()`. |
| **L2 / L2A / L2R** | MJ metadata/FLS/FK intelligence — source-agnostic. Angular reads only via `this.ProviderToUse` (`BaseAngularComponent`). |
| **L3 / L3A / L3R** | Source-bound & domain composites — allowed via `this.ProviderToUse`, `RunView.FromMetadataProvider(this.ProviderToUse)`, `this.ProviderToUse.GetEntityObject(...)`. |
| **L4A / L4R** | Same provider discipline; additionally owns record loading and `NavigationService` for the surface. |
| **L5A / L5R / L5RN** | Shell / host app — owns provider bootstrap, auth, and `Router`. |

**On composite inputs.** Prefer a model or an already-loaded entity — a composite whose input is a
plain object is testable with an object literal. But a composite whose *job* is "show everything
about record X" may legitimately take a key and own the load; that is a design choice, not a
violation. The useful pattern is to accept **both**: a key for hosts that only have one, and a
pre-loaded record for hosts (like an entity form) that already have it, so those skip a round trip.
What a composite may never do is *navigate* — that is the boundary, not data acquisition.

**Session-owning composites may also write.** A composite whose *job* is "drive this session" —
not "render this model" — may call `this.ProviderToUse.RouteOperation(...)` (or `Save`) so every
host does not re-implement the same verbs. The L1/L1A pieces it composes stay paint-only. The worked
example is `<mj-task-graph-debugger>` (in `ng-task-graph-editor`, `L3A`): the run view stays
paint-only; the wrap reads the parent `MJ: Tasks` row and owns every `TaskGraph.*` Remote
Operation. Hosts pass a parent task id and listen to events. That is still L3A — it never decides
where the user goes next.

```typescript
// ✅ L3A composite
export class JournalEntryDetailComponent extends BaseAngularComponent {
    // inherits @Input() Provider and ProviderToUse

    private async loadLines(): Promise<void> {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const result = await rv.RunView<mjBizAppsAccountingJournalEntryLineEntity>(
            { EntityName: JE_LINES, ExtraFilter: `JournalEntryID='${this.Entry.ID}'`, ResultType: 'simple' },
            this.ProviderToUse.CurrentUser,
        );
        if (!result.Success) { this.LoadError = result.ErrorMessage ?? 'Failed to load lines.'; return; }
        // ...
    }
}
```

`RunView` does not throw — always check `.Success`. Full rules:
[`.claude/rules/data-access.md`](../.claude/rules/data-access.md) and the
multi-provider section of [packages/Angular/CLAUDE.md](../packages/Angular/CLAUDE.md).

---

## 6. The event contract

Layers communicate **downward with `@Input()`** and **upward with `@Output()`**. The
upward half follows MJ's `Before*` / `After*` cancelable pattern, already used by
`ng-base-forms`, `ng-trees`, `ng-entity-viewer`, `ng-conversations`, and
`ng-record-changes`.

### The rules

1. An **action** that a host might want to veto ships as a **pair**:
   `Before<Verb>` and `After<Verb>`.
2. `Before*` args extend a cancelable base carrying `Cancel: boolean` and an optional
   `CancelReason?: string`.
3. The component checks `if (args.Cancel) return;` and **does not emit `After*`** on the
   canceled path. This is a contract, not a suggestion — hosts rely on it.
4. **Informational** events (progress, a selection changed, a load finished) are a
   single emitter with no `Before` pair. Don't invent a veto for something that
   cannot be vetoed.
5. Event args are **classes**, not interfaces — the component has to `new` them, and a
   class gives one place for defaults and future fields.
6. Everything public is **PascalCase**: inputs, outputs, event-arg properties,
   public methods. Private/protected members are camelCase. (Repo-wide convention —
   see [`.claude/rules/typescript-style.md`](../.claude/rules/typescript-style.md).)

### The shape

```typescript
/**
 * Base for cancelable journal-entry events. A listener flips `Cancel = true` to
 * halt the default behavior; the matching `After*` event will NOT fire.
 */
export class CancellableJournalEntryEventArgs {
    public Cancel: boolean = false;
    public CancelReason?: string;
}

/** Fired BEFORE a reversal is requested. Cancel to block it (e.g. period is closed). */
export class BeforeReversalRequestedEventArgs extends CancellableJournalEntryEventArgs {
    constructor(
        public readonly JournalEntryID: string,
        public readonly Reason: string,
    ) { super(); }
}

/** Fired AFTER the reversal request completed. NOT fired when the Before was canceled. */
export class AfterReversalRequestedEventArgs {
    constructor(
        public readonly JournalEntryID: string,
        public readonly ReversalEntryNumber: string | null,
        public readonly Success: boolean,
        public readonly ErrorMessage: string | null = null,
    ) {}
}
```

```typescript
// In the component — the canonical emit sequence
public async RequestReversal(): Promise<void> {
    const before = new BeforeReversalRequestedEventArgs(this.Entry.ID, this.ReversalReason);
    this.BeforeReversalRequested.emit(before);
    if (before.Cancel) {
        this.StatusMessage = before.CancelReason ?? 'Reversal canceled.';
        return;                                   // ← After* deliberately NOT emitted
    }

    const result = await this.performReversal();
    this.AfterReversalRequested.emit(
        new AfterReversalRequestedEventArgs(this.Entry.ID, result.ReversalEntryNumber, result.Success, result.ErrorMessage),
    );
}
```

### Naming

| Thing | Convention | Example |
|---|---|---|
| Cancelable base | `Cancellable<Domain>EventArgs` | `CancellableJournalEntryEventArgs` |
| Before event | `Before<Verb><Noun>` | `BeforeLineRemoved` |
| After event | `After<Verb><Noun>` | `AfterLineRemoved` |
| Args class | `<EventName>EventArgs` | `BeforeLineRemovedEventArgs` |
| Intent-only event | `<Noun><Verb>Requested` | `RecordOpenRequested` |
| Selector prefix | app-scoped, 3–4 chars | `mjacc-`, `mjo-`, `mj-` |

### Why a class and not just a payload

Because `Cancel` has to travel **back**. Angular `EventEmitter` is synchronous for
synchronous listeners, so the emitting component can read the mutated object after
`.emit()` returns. That is the whole mechanism, and it is why `Before*` args must be
a mutable object and why `Before*` handlers must not be `async` — an `await` inside
the handler returns control before it sets `Cancel`. If a host genuinely needs to
`await` (a confirm dialog), the widget should expose the action as an imperative
method the host calls after its own await, rather than pretending the veto is
asynchronous.

---

## 7. Packaging

Layers you can't enforce are layers you don't have. The enforcement mechanism is the
**package boundary**, because npm dependencies are checkable and import discipline is not.

```
@mj-biz-apps/<app>-entities        L2/L3  pure TS · CodeGen entities · draft models
@mj-biz-apps/<app>-engine-base     L2/L3  pure TS · caches, validation, remote-op clients
@mj-biz-apps/<app>-ng-widgets      L1A/L2A/L3A  Angular · NO @angular/router · NO ng-shared
@mj-biz-apps/<app>-ng              L4A    Angular · forms + resource components · ng-shared OK
```

**Allowed dependencies, by package:**

| Package | May depend on |
|---|---|
| `*-entities`, `*-engine-base` | `@memberjunction/core`, `core-entities`, `global`, `graphql-dataprovider` |
| `*-ng-widgets` | the L0 packages · `@angular/{core,common,forms,animations}` · `@memberjunction/ng-base-types`, `ng-ui-components`, `ng-shared-generic`, `ng-base-forms`, `ng-entity-viewer`, any `Generic/**` package |
| `*-ng` | everything above **plus** `@memberjunction/ng-shared` (`NavigationService`, `BaseResourceComponent`) |

**No cross-package re-exports.** `*-ng` must not re-export the widgets package's
symbols for convenience; consumers import from the package that defines them. (See
critical rule 5 in the app CLAUDE.md files and
[`.claude/rules/typescript-style.md`](../.claude/rules/typescript-style.md).) Splitting a
published package therefore *is* a breaking change — take the version bump rather
than papering over it with re-exports.

### Reuse & Lift Existing Primitives First (Never Reinvent the Wheel)

> **Standing Engineering Rule:** Whenever an app or feature needs a UI primitive that already exists anywhere in MemberJunction (for example: Calendar, Data Grid, Timeline, Tree, Diagram, Kanban, Rich Editor, Record Preview, or Scheduling), **NEVER build a second app-local implementation**.

Instead, follow the **Lift-and-Gate** pattern:

1. **Search first** across `packages/UI/*-core`, `packages/Angular/Generic/**`, and `packages/UI/*-react`.
2. **Lift to canonical L0/L1** if the existing primitive lives only at L2/Angular — move pure engines and framework-free DOM rendering into `packages/UI/<primitive>-core` (`L0` / `L1`), then wrap it in thin **Angular (`L1A` in `packages/Angular/Generic/<primitive>`)** and **React (`L1R` in `packages/UI/<primitive>-react`)** adapters.
3. **Gate specialized capabilities cleanly via props, methods, and events (all OFF by default)** so simple surfaces (such as Data Viewing) stay clean and uncluttered while rich app surfaces (such as Unified Inbox multi-account calendars with source sidebars, conflict indicators, RSVP actions, and detail drawers) opt in cleanly through the exact same single component.
4. **Consume one canonical source across Web and Native Mobile** — pure L0 engines in `packages/UI/<primitive>-core` must stay zero-DOM and zero-framework so React Native / Hermes consumes the identical math and state rules with zero duplication.

**Canonical worked example:** `@memberjunction/calendar-core` (L0 engines + L1 `MJUnifiedCalendarController`) → `@memberjunction/ng-calendar` (L1A) & `@memberjunction/calendar-react` (L1R), powering Data Viewing, Unified Inbox, and Mobile App from one unified implementation with zero duplicated calendar code.

### Check MJ first

The cheapest widget is the one you don't write. Before adding anything to a widgets
package, search `packages/Angular/Generic/**` and `@memberjunction/ng-ui-components`
for the idiom. MJ already ships left nav, page chrome, stat badges, loading states,
dialogs, data grids, trees, timelines, kanban, tab strips and record selectors. A
locally-built duplicate is a maintenance debt with no upside.

---

## 8. Enforcement

Prose rules drift. `packages/Angular/Generic/CLAUDE.md` has banned Router imports for
a long time, and at the time this guide was written six source files and roughly a
dozen `package.json` files in that tree had drifted anyway. So the rule ships with a
gate.

```bash
mj standards check             # every standard this repo has adopted
```

A package opts in by declaring its canonical layer (and optional `"mjUILayerExports"` for multi-entrypoint packages) in its own `package.json`:

```jsonc
// Single-layer package
{
  "name": "@mj-biz-apps/accounting-ng-widgets",
  "mjUILayer": "L3A"            // canonical L0–L5 with optional A/R/RN suffix
}

// Multi-entrypoint package (e.g. @memberjunction/ui-primitives-core)
{
  "name": "@memberjunction/ui-primitives-core",
  "mjUILayer": "L0",
  "mjUILayerExports": {
    ".": "L0",
    "./core": "L0",
    "./catalog": "L0",
    "./angular": "L1A",
    "./react": "L1R",
    "./react-native": "L1RN",
    "./component-spec": "L1R"
  }
}
```

Canonical values are validated against `/^L([0-5])([A-Z]{0,2})$/`. Legacy four-layer aliases (`runtime`, `widgets`, `surface`, `shell`) remain accepted solely for backward compatibility with downstream OpenApps — all 128 declared MJ packages have been migrated to canonical `L0`–`L5` values (see [UI Layer Migration Table](../plans/archive/UI_LAYER_MIGRATION_TABLE.md)).

| Layer value | Level & Target | What the gate checks |
|---|---|---|
| `L0` | 0 — Pure TS + CSS | No `@angular/*`, `react`, `react-dom`, `react-native`, `@memberjunction/core*`, `@memberjunction/core-entities`, or `@memberjunction/global`. |
| `L1` | 1 — Vanilla DOM / TS | No `@angular/*`, `react`, `react-dom`, `react-native`, `@memberjunction/core*`, or `@memberjunction/core-entities`. |
| `L1A` | 1 — Standalone Angular | No `react*`, `@memberjunction/core*`, `core-entities`, `@memberjunction/ng-base-*`, `@angular/router`, `ng-shared`, `ng-explorer*`, or shell symbols / zero-arg globals. |
| `L1R` / `L1RN` | 1 — Standalone React / RN | No `@angular/*`, `@memberjunction/core*`, or `@memberjunction/core-entities`. |
| `L2` | 2 — MJ Generic TS | No `@angular/*`, `react`, `react-dom`, or `react-native`. |
| `L2A` | 2 — MJ Generic Angular | No `react*`, `@angular/router`, `ng-shared`, `ng-explorer*`, shell symbols, or zero-arg `new RunView()` / `new Metadata()` / `new RunQuery()`. |
| `L2R` / `L2RN` | 2 — MJ Generic React / RN | No `@angular/*`. |
| `L3` | 3 — MJ Source/Domain TS | No `@angular/*`, `react`, `react-dom`, or `react-native`. |
| `L3A` | 3 — MJ Composite Angular | No `@angular/router`, `ng-shared`, `ng-explorer*`, shell symbols (`BaseResourceComponent`, `BaseDashboard`, etc.), or zero-arg `new RunView()` / `new Metadata()` / `new RunQuery()`. |
| `L3R` / `L3RN` | 3 — MJ Composite React / RN | No `@angular/*`. |
| `L4A` / `L4R` | 4 — Explorer / App Surface | No imperative `Router` / `ActivatedRoute` / `NavigationEnd` symbols (`NavigationService` only; `RouterModule` for declarative `routerLink` allowed). |
| `L5A` / `L5R` / `L5RN` | 5 — Host App / Shell | Nothing — this is the navigation, bootstrap, and host layer itself (`ng-explorer-app`, `ng-explorer-core`, `ng-shared`, `ng-bootstrap`, `ng-public-host`, `react-display-showcase`). |
| `runtime` / `widgets` / `surface` / `shell` | Legacy aliases | Backward-compatible aliases retained for downstream OpenApps (do not use for new MJ packages). |

**Multi-entrypoint `"mjUILayerExports"`**: When present, each key (e.g. `"./angular"`, `"./dom"`, `"./datasources"`) must be `"."` or start with `"./"` (matching `package.json` `"exports"`), and its value must be a valid layer. Source files under a subpath are checked against that subpath's stricter rules, while manifest dependencies are flagged only if forbidden by *all* active layers declared on the package.

Two things keep the gate from crying wolf, because a gate that cries wolf gets switched off:

- **Comments are stripped before matching**, so a JSDoc block that *explains* a banned construct
  is not itself a violation.
- **Only the zero-argument form is banned.** `new RunView(provider)` and
  `new RunQuery(this.RunQueryToUse)` pass a provider explicitly and are correct; only
  `new RunView()` reaches for the global.

**Reviewed exceptions**: put `mj-ui-layers-allow` in a comment on the offending line, or the line
directly above it, with a reason. One line above, not more — a marker that can drift away from the
thing it excuses stops meaning anything.

The check ships in **[`@memberjunction/standards`](../packages/Standards/README.md)**, versioned
with the platform. A repo adopts it once:

```bash
mj standards adopt --ci github --declare-compliant   # config + CI + npm script + declarations
```

Adoption is recorded in `.mj-standards.json` and is **version-pinned**: a check whose `Since`
postdates the repo's `StandardsVersion` is reported as available and does not run. That is what
lets MJ ship new standards continuously without a repo on an older version waking up to a red
build it did not ask for.

**In this repo every `packages/Angular/**` and `packages/UI/**` package is declared and passing** — 128 packages audited and migrated across `packages/` (see [UI Layer Migration Table](../plans/archive/UI_LAYER_MIGRATION_TABLE.md)). Once a tree is clean, **lock it** and enforce consumer adoption:

```jsonc
"ui-layers": {
  "Severity": "error",
  "Roots": ["packages"],
  "Options": {
    "requireDeclaredIn": ["packages/Angular", "packages/UI"],
    "requireConsumerIn": ["packages/UI"],
    "requireControllerConsumerIn": ["packages/Angular"]
  }
}
```

Inside a locked subtree, "no `mjUILayer` field" is a **failure**, not a skip; everywhere else it is
still a skip so the rest of the repo can keep adopting. Without this, the way drift returns is not
an edit to an existing package — it is a **new package that never opts in**, and from the outside
"undeclared" is indistinguishable from "compliant". That is exactly MJ's own configuration.

### 8a. Consumer Adoption & True Lift-and-Shift Verification

Layer-purity checks alone cannot catch **parallel clones** — a second, simplified `L0`/`L1` engine or DOM controller written in `packages/UI/*` while Angular (`packages/Angular/**`) or `@memberjunction/core-entities` continues running the real production implementation untouched. Parallel clones immediately diverge on schema, formulas, permissions, and UX.

Every UI push-down PR **MUST** satisfy all four requirements before merge:

1. **True Lift-and-Shift Only (Zero Parallel Clones):** No new `L0`/`L1` engine, utility, or `*Controller` class in `packages/UI/*` may ship unless every existing Angular/host consumer imports, mounts, or delegates to it and **deletes its old duplicated code in the same PR**.
   - **Automated CI enforcement (`ui-layers`):** When `requireConsumerIn` (e.g. `["packages/UI"]`) is enabled in `.mj-standards.json`, every bare `L0`/`L1` package in that subtree must be depended on by at least one other workspace package. When `requireControllerConsumerIn` (e.g. `["packages/Angular"]`) is also set, every exported `export class <Name>Controller` in an `L1` subpath must be imported by at least one non-test source file in a consuming package under that prefix (unless explicitly justified with `// mj-ui-layers-allow: <reason>`).
   - **Check `MJCoreEntities` first:** Before writing a new `L0` model/engine, verify whether a headless production engine already exists in `packages/MJCoreEntities` (e.g., `SpreadsheetEngine`, `SlideDeckEngine`, `DocumentLiveBlockEngine`, `BrandKitEngine`). Lift the real engine out behind a narrow host interface rather than re-implementing a subset.
2. **Mandatory Production Payload Round-Trip Tests:** Every lifted `L0` parser, serializer, evaluator, or diff engine **MUST** include tests that load and round-trip real serialized payloads emitted by the production `MJCoreEntities` / server engines — never exclusively hand-authored fixture schemas.
3. **Mandatory Cross-Vendor Lift-and-Shift Audit:** Before approving any UI push-down PR, run an independent lift-and-shift audit verifying:
   - `git diff --stat` / `--numstat` deletion parity in the Angular/host consumer(s) — reporting **moved LOC**, **deleted LOC**, and **newly written LOC** separately (and separating production LOC from test LOC).
   - Every lifted engine's existing unit test suite moved with it and continues passing unmodified.
   - Zero unmounted `*Controller` shells or simplified parallel engines remain in the diff.
4. **Incremental Vertical Slices:** If an existing Angular component is too large to replace in one PR, lift pure `L0` engines/utilities first (deleting the old copies in Angular in that PR), and defer the `L1` `*Controller` until a dedicated vertical-slice PR mounts it in Angular and deletes the duplicated Angular view logic in the same PR.

An app repo can also express the boundary as a unit test — see
`bizapps-accounting`'s `transfer-pending-purity.test.ts` for that idiom. Either is
fine; having neither is not.

---

## 9. Worked examples in this repo

| Example | Layers | Read it for |
|---|---|---|
| [Forms Architecture Guide](FORMS_ARCHITECTURE_GUIDE.md) | L1A–L4A | How `MjEntityFormHostComponent` renders any entity on any surface and **emits `Navigate` instead of routing**. The canonical L3A→L4A seam. |
| [Conversations UX Stack Guide](CONVERSATIONS_UX_STACK_GUIDE.md) | L0–L4A | A pure-TS runtime under an `L3A` Angular widget, with **adapter interfaces** for the host concerns (notifications, task tracking) the widget must not own. |
| `packages/Angular/Generic/trees` | L3A | A clean `Before*`/`After*` event module (`events/tree-events.ts`) with tests (`@memberjunction/ng-trees`). |
| `packages/Angular/Generic/entity-viewer` | L3A | Data-reading composite done right — `ProviderToUse` throughout, grid events as cancelable pairs. |
| `packages/Angular/Generic/task-graph-editor` | L3A | Paint-only run view (L1A-style presentation inside the `L3A` package); `<mj-task-graph-debugger>` is the session-owning `L3A` wrap (`RouteOperation` + frames) so Explorer Runs and the test harness stay zero-code. |
| [Diagram Core Guide](DIAGRAM_CORE_GUIDE.md) | L0–L3A | Framework-agnostic `@memberjunction/diagram-core` (`L0` routing/layout/viewport/history/export + `L1` `MJDiagramCanvasController` Vanilla DOM/SVG canvas) wrapped by `<mj-diagram-canvas>` and delegated to by `<mj-flow-editor>` (`@memberjunction/ng-flow-editor`) with zero duplicated routing or layout logic. |
| `packages/Angular/Generic/dashboard-viewer` | L3A | Unified 1-Platform / 2-Canvas dashboard viewer (`Card Grid` + `Golden Layout`), all 5 part runtimes (`View`, `Query`, `Artifact`, `WebURL`, `Component` compiled + runtime via `DriverClass` + `ClassFactory.GetRegistrationAsync`), `<mj-dashboard-part-dialog>` (`PartInputsEditor`), and `<mj-dashboard-properties-dialog>` — zero Router/Explorer coupling. Reusable app dashboard parts (`BaseDashboardPart`) live at L3A, read through `ProviderToUse`, emit `NavigationRequested`/`PartEvent`, and register in `MJ: Components` (`metadata/applications/` `relatedEntities["MJ: Components"]`). |
| `packages/Angular/Explorer/shared` | L5A | `BaseResourceComponent`, `NavigationService`, the query-param round-trip. |
| `packages/React/display-showcase` | L5R | Permanent React + Vite live test harness proving every `L0`/`L1` display controller (`@memberjunction/display-core`), `L1R` React wrapper (`@memberjunction/display-react`), `L2R` zero-CodeGen `<EntityFormDrawer />` (`@memberjunction/forms-react`), `GridRowDetailComposer` (including `kind: 'dashboard'`), and DEV-only `Ctrl+Shift+L` Layer X-Ray run cleanly against live `MJAPI` with **zero Angular**. |

### Proving `L0 → L1 → L5` Live: `@memberjunction/react-display-showcase` & `Ctrl+Shift+L` Layer X-Ray

Because all 14 display widgets and forms cores live at `L0`/`L1`, the permanent **`@memberjunction/react-display-showcase`** (`L5R`) harness renders live `MJAPI` views, queries, Master-Detail rails, and zero-CodeGen Entity Forms with zero Angular dependencies. Press **`Ctrl+Shift+L`** in DEV mode (in either Angular MJExplorer or React Showcase) to inspect live 10px nested layer frames (`L5 → L2R → L1R → L1`):

![React Display Showcase (L5R) — Permanent live MJAPI test harness proving L0/L1 push-down with zero Angular](assets/viewing-and-queries/react-display-showcase-live.png)

![Live Ctrl+Shift+L MJ Layer X-Ray in React Display Showcase — Inspecting L5 to L2R to L1R to L1 boundaries live](assets/viewing-and-queries/react-display-showcase-layer-xray.png)

---

## 10. Migrating an existing screen

You will usually meet this pattern as a 400-line component that does everything. Take
it apart in this order — each step is independently shippable and independently
reviewable.

1. **Find the duplicate first.** The strongest case for layering is two components
   rendering the same concept. Extract *that* first: it pays for itself immediately
   and makes the argument for the rest.
2. **Push math down to L0.** Balance checks, totals, validation, state transitions.
   Pure functions, unit-tested with object literals, no Angular import.
3. **Carve the markup into L1/L1A widgets.** One widget per visual concept. Inputs are
   plain models, not entities, wherever a plain model will do.
4. **Assemble an L2A/L3A composite.** Use `L2A` when it stays source-agnostic; use
   `L3A` when it owns loading (via `ProviderToUse`) and source/domain arrangement.
   It emits `Before*`/`After*` and `*Requested`. It never navigates.
5. **Reduce the original component to L4A.** It should end up as a thin Explorer/app
   surface (such as `BaseResourceComponent` or `BaseDashboard`, both banned below `L4`,
   or an entity form embedding the composite) plus a handful of short event handlers.
   If it doesn't, something in steps 2–4 is unfinished.
6. **Move L1A/L2A/L3A into the widgets package** and turn on the gate. Do this last — the
   gate is what stops the next commit from undoing steps 1–5.

**Do not do this as one big-bang sweep.** One vertical slice, fully migrated with
tests, teaches the pattern and gives the rest a template. A 40-file mechanical sweep
teaches nothing and reviews badly.

---

## 11. Scope: this applies to every MJ repo

This pattern is the standard for **all MemberJunction repositories** — MJ core, every
BizApps Open App (`bizapps-common`, `bizapps-orders`, `bizapps-accounting`,
`bizapps-contracts`, and their siblings), and every other Blue Cypress product built
on MJ, including BCSaaS. It is also the **recommended pattern for external teams**
building on MemberJunction. The guide and the layer table apply as written, and the gate is
**installable rather than copyable**:

```bash
npm i -D @memberjunction/standards
npx mj-standards adopt --ci github --declare-compliant
```

Client and external repos do not need the full MJ CLI — the package ships its own `mj-standards`
binary with the same commands.

Adoption is incremental by design: `--declare-compliant` declares the packages that already
comply, then migrate one vertical slice at a time and lock each tree as it comes clean. A repo does
not have to be clean to start; it has to stop getting dirtier.

---

## 12. Desktop & Electron Unified Shell Compatibility

MemberJunction Desktop runs an **Option C Hybrid Dual-Mode** architecture: the main and
tear-off windows load the deployed MJ Explorer SPA (including every installed OpenApp and
custom entity form) inside a per-workspace isolated Chromium session partition
(`persist:ws-<hash>`), while a lean local `app://mj-shell` bundle owns the pre-auth connect
screen, offline fallback, instant companion overlays (`⌥Space` Quick Summon, Tray Popover,
Floating Mini-Bar, Pinned Widgets), and tamper-proof security dialogs.

Following the L0–L5 rules above gives every core surface and OpenApp **zero-rewrite
compatibility** with MJ Desktop:

| Layer | Desktop responsibility | Required discipline |
|---|---|---|
| **L0** (`packages/DesktopApp/src/**`) | Electron main/preload host, workspace registry, origin trust, native menus, OS notifications, deep links, tear-off windows, companion windows | Pure TypeScript — zero Angular imports |
| **L1A / L2A / L3A** (`*-ng-widgets`, `@memberjunction/ng-auth-services` `L3A`, `@memberjunction/ng-notifications` `L3A`) | Optional desktop capability detection via `DesktopBridgeService` (`IsElectron`) | Feature-detect only (graceful browser no-op); **never** import `electron`, `@angular/router`, or `@memberjunction/ng-shared` |
| **L4A / L5A** (Explorer surfaces & OpenApps at `L4A`; `ng-explorer-core` shell at `L5A`) | `BaseResourceComponent` / `BaseDashboard` / entity forms (`L4A`), plus `DesktopShellIntegrationService` (`IsDesktopHost`, `L5A`) | Navigate exclusively via `NavigationService`, always call `NotifyLoadComplete()`, and round-trip tab state through query params |

### Zero-rewrite checklist for Explorer surfaces and OpenApps

1. **Navigation & state round-trip:** Always route through `NavigationService`, call
   `NotifyLoadComplete()`, and mirror restorable tab state into query parameters. That
   single contract makes `mj://` deep links, OS Back/Forward (`Cmd+[` / `Cmd+]`),
   Universal Tab Tear-Off (`?mjWindowMode=tearoff`), and post-update restart restore work
   automatically for every OpenApp tab.
2. **User preferences:** Store preferences in `UserInfoEngine.Instance` (`MJ: User Settings`) —
   never `localStorage` or `sessionStorage`. Desktop isolates each workspace in its own
   session partition, and `UserInfoEngine` keeps preferences consistent across web, main
   desktop windows, and torn-off windows.
3. **External links & printable output:** Open external URLs with
   `window.open(url, '_blank', 'noopener,noreferrer')`, which Desktop's `setWindowOpenHandler`
   routes safely to the OS default browser. Never open blank popups (`window.open('', '_blank')`)
   to print or inject HTML — blank popups are denied by Electron's navigation lockdown. For
   printable reports, render into an off-screen `0×0`, `visibility: hidden` `<iframe srcdoc>`
   with a `script-src 'none'` CSP and invoke print on that frame.
4. **Custom top-region chrome:** Apps supplying a custom top bar via
   `BaseApplication.GetShellLayout()` (`TopRegionType`) automatically inherit
   `--mj-desktop-titlebar-inset-left` (`84px` on macOS for traffic lights; `0px` elsewhere),
   `--mj-desktop-titlebar-inset-right` (`140px` on Windows/Linux for native `titleBarOverlay`
   controls; `0px` elsewhere), and the `.mj-desktop-drag-region` utility class
   (`-webkit-app-region: drag`, with interactive controls automatically set to `no-drag`).
5. **Progressive desktop enhancement (zero Electron imports):** Never import `electron` or
   access Electron IPC directly from an OpenApp or widget. Inject `DesktopBridgeService`
   (L3A, from `@memberjunction/ng-auth-services`) or `DesktopShellIntegrationService`
   (L5A, from `@memberjunction/ng-explorer-core`, checking `IsDesktopHost`) when adding
   optional desktop-only enhancements. `DesktopKeychainAuthService` is also available in
   `@memberjunction/ng-auth-services` as an opt-in, tested hook ready for incremental
   per-provider OIDC/PKCE adoption (existing Auth0/MSAL/Okta SDK internals remain unchanged
   and continue to operate inside the workspace's isolated session partition).
6. **Non-negotiable security boundaries:** `window.mjDesktopBridge` is injected fail-closed
   into the main frame of `app://mj-shell` and the single verified workspace origin only (no
   wildcards, no subframes). Untrusted embedded iframes (such as ComponentSpec previews) stay
   opaque-origin (`sandbox="allow-scripts"`) with zero bridge access, and tamper-proof
   security dialogs (`screen-picker.html`, `control-consent.html`, control border/HUD) remain
   local on `app://mj-shell` and are never served from remote Explorer DOM.

---

## 13. Multi-Pane Splitters, Collapsible Sections & `UserInfoEngine` Persistence

Every multi-pane MemberJunction application and workspace across `L1`, `L2`, and `L3` (e.g., 2-pane master-detail views, 3-pane navigation + list + reader layouts such as **Inbox**, left-nav shells, and inspector sidebars) **MUST** ship with:

1. **Draggable Resize Splitters (`role="separator"`):**
   - Place a keyboard-accessible vertical/horizontal resize handle between adjacent panes with clamped `min`/`max` bounds.
   - **Double-click resets** the pane width/height to its default value.
   - While actively dragging, disable pointer capture on embedded `<iframe>` elements (e.g. `data-resizing="true"` → `iframe { pointer-events: none; }`) so fast drags never stall over sandboxed content.
2. **Collapsible Panes with Restore Strips:**
   - Every secondary pane (navigation rail, list column, inspector drawer) MUST offer a clear collapse toggle and a compact collapsed restore strip so users can reclaim viewport width on laptops and narrow windows.
3. **`UserInfoEngine` Persistence via L0/L1 Callback Contract (NEVER `localStorage`):**
   - Because `L0`/`L1` packages are strictly MJ-free, the `L1` controller exposes a typed `LayoutPrefs` input and an `OnLayoutChange(prefs)` callback (pure data, zero storage coupling).
   - The `L3`/`L4` MJ-bound wrapper loads the JSON preference on init via `UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine).GetSetting('<App>/LayoutState')` and persists changes via `SetSettingDebounced('<App>/LayoutState', JSON.stringify(prefs), provider.CurrentUser)` (`MJ: User Settings`).
   - **NEVER** persist pane widths or collapsed states in `localStorage` or `sessionStorage` — `UserInfoEngine` keeps layouts consistent across browsers, MJ Desktop partitions, and torn-off windows.
   - Reference implementation: `MJInboxWorkspaceController` (`packages/UI/inbox-core/src/dom/workspace.controller.ts`) + `MJInboxConnectedWorkspaceComponent` (`packages/Angular/Generic/inbox-workspace/src/lib/mj-inbox-connected-workspace.component.ts`, key `Inbox/LayoutState`).

---

## Related

- [UI Layer Migration Table](../plans/archive/UI_LAYER_MIGRATION_TABLE.md) — Dependency-audited mapping of all 128 MJ packages to `L0`–`L5` (`A`/`R`/`RN`) + `mjUILayerExports`
- [Navigation & Routing Guide](NAVIGATION_AND_ROUTING_GUIDE.md) — why `NavigationService`, never `Router`
- [Forms Architecture Guide](FORMS_ARCHITECTURE_GUIDE.md) — the L1A–L4A stack for entity forms
- [Conversations UX Stack Guide](CONVERSATIONS_UX_STACK_GUIDE.md) — the L0–L4A stack with adapters
- [Dashboard Best Practices](DASHBOARD_BEST_PRACTICES.md) — L4A resource components
- [Building Apps on MJ](BUILDING_APPS_ON_MJ.md) — the wider app-authoring picture
- [packages/Angular/CLAUDE.md](../packages/Angular/CLAUDE.md) — multi-provider `@Input() Provider`
- [Workflow Debugger Guide](WORKFLOW_DEBUGGER_GUIDE.md) — session-owning L3A wrap (`mj-task-graph-debugger`)
- [packages/Angular/Generic/CLAUDE.md](../packages/Angular/Generic/CLAUDE.md) — the no-Router rule
- [packages/Angular/Explorer/CLAUDE.md](../packages/Angular/Explorer/CLAUDE.md) — `NotifyLoadComplete`, query params
- [Building UI on MJ](BUILDING_UI_ON_MJ.md) — Decision guide for extending vs creating UI surfaces
- [Agent-Aware UI Guide](AGENT_AWARE_UI_GUIDE.md) — Client tool contracts across L3A/L4A Explorer surfaces
- [MJ Meet Guide](MJ_MEET_GUIDE.md) — Reference L1 → L2A → L3 → L3A conferencing & replay stack
- [Angular Testing Guide](ANGULAR_TESTING_GUIDE.md) — Testing strategy across Generic and Explorer layers
- [App Color Architecture](APP_COLOR_ARCHITECTURE.md) — Semantic design tokens shared across all UI layers
