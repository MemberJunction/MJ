# MemberJunction Forms Architecture Guide

> **Part of the UI guide set.** This guide is the reference for the forms stack, which lives in `packages/Angular/Generic` and works in any Angular app, not only Explorer. For the big picture (the layers, choosing where UI lives, and why), start with [Building UI on MemberJunction](BUILDING_UI_ON_MJ.md) ([illustrated edition](https://docs.memberjunction.org/v6/building-ui/)).

How MJ renders and edits entity records — as full-page tabs, modal dialogs, or
slide-in panels — from **one** set of forms, with **no per-surface code** and
**no regeneration**.

> **TL;DR** — Every entity has a form (generated, custom, or interactive). The
> Generic **`MjEntityFormHostComponent`** turns "an entity + a record" into a
> live, bound form on any surface. Wrap it in `<mj-form-dialog>` /
> `<mj-form-slide-in>`, or open it imperatively with `MJFormPresenterService`.
> Control toolbar / sections / width / navigation per-instance via
> **`EntityFormConfig`** — which the form container reads through the form
> reference, so generated templates never change.

> **Just want the controls, not the form?** `<mj-form-field>`,
> `<mj-entity-form-host>`, `<mj-explorer-entity-data-grid>`, `<mj-collapsible-panel>`,
> and the overlay shells are **general-purpose, data-bindable database controls** —
> drop them into any Angular component with a `BaseEntity` and an import of
> `BaseFormsModule`. See
> [packages/Angular/Generic/base-forms/STANDALONE_USAGE.md](../packages/Angular/Generic/base-forms/STANDALONE_USAGE.md).

---

## 1. The big picture

```
┌─ Layer 4  MJFormPresenterService.Open({...}) → MJFormRef      (imperative, 1 call)
│           <mj-form-dialog> / <mj-form-slide-in>               (declarative)
├─ Layer 3  Presentation shells — dialog / slide-in chrome
│           (own the title + Save/Cancel; bubble events; proxy inputs)
├─ Layer 2  MjEntityFormHostComponent  (headless, presentation-agnostic)
│           resolve form → load record → create component →
│           bind record/EditMode/Config/variants → re-emit events → teardown
└─ Layer 1  BaseFormComponent + MjRecordFormContainerComponent  (the form itself)
            + FormResolverService (class / custom / interactive + variants)
```

Every layer lives in **`@memberjunction/ng-base-forms`** (package dir
`packages/Angular/Generic/base-forms`). None of it imports Angular Router or any
`@memberjunction/ng-explorer-*` package — it is reusable in any MJ Angular app.
Routing is never performed inside these components; they **emit events** and the
host application (e.g. MJ Explorer) decides what to do.

---

## 2. The three kinds of forms (and how they coexist)

When you ask to render entity `X`, `FormResolverService.ResolveFormForEntity()`
picks one of three, in priority order:

| Kind | What it is | How it's chosen |
|------|------------|-----------------|
| **interactive** | A runtime `EntityFormOverride` (a Component authored in Form Builder / by an AI agent) | A User/Role/Global-scoped, **Active** override exists for the entity |
| **class** | The CodeGen-generated form, or a custom `*Extended` form, registered via `@RegisterClass(BaseFormComponent, 'X')` | No active override — fall back to the registered class |
| **none** | No form is registered | Neither of the above — the host shows an error |

**Variants.** When multiple overrides apply, the resolver returns the whole list
so the toolbar's variant picker can offer alternates. The user's choice persists
per-entity via `UserInfoEngine` (`mj.formVariant.<entity>`), so it follows them
across browsers and devices. Picking "Default form" stores an explicit sentinel
so the CodeGen form stays reachable. **All of this works identically on tabs,
dialogs, and slide-ins** — the resolver is Generic and the host always uses it.

The overrides are cached in memory by `InteractiveFormsEngine` (in
`@memberjunction/core-entities`) with event-driven invalidation, so resolution is
a sub-millisecond in-memory filter, not a per-open DB round-trip.

---

## 3. Layer 1 — the form and its container

A generated form is a `BaseFormComponent` subclass whose template wraps
everything in **`<mj-record-form-container [Record]="record" [FormComponent]="this">`**.
The container owns the toolbar, the History / Tags / Lists drawers, the variant
picker, section search / expand-all / width-toggle, and the panel slots. Field
sections and related-entity grids are `<mj-collapsible-panel>`s.

You rarely touch Layer 1 directly. Two things you should know:

- **Extending a form without replacing it:** register a `BaseFormPanel` against a
  slot — see [base-forms/PANELS.md](../packages/Angular/Generic/base-forms/PANELS.md)
  and [§7c](#7c-form-contributions--add-replace-or-fill-in-no-regen). Claim
  `relatedEntity` to replace a baked related grid, or `replacesSectionKey` to
  replace a field panel (including a hero that is not a collapsible panel).
  `<mj-form-contributions>` fills in `DisplayInForm` relationships the template
  did not bake. CodeGen keeps emitting those sections; override is runtime.
- **Replacing a form entirely:** a custom `*Extended` class — see the "Extending
  Entity Forms" section of [packages/Angular/CLAUDE.md](../packages/Angular/CLAUDE.md).

---

## 4. Layer 2 — `MjEntityFormHostComponent`

The keystone. Give it an entity + a record (or a key to load), and it does the
whole dance: resolve → load → dynamically create the form → bind it → wire its
outputs → tear down on destroy. It renders the form into an internal anchor and
shows a loading state until the record is ready (and an error state on failure).

```html
<mj-entity-form-host
  [EntityName]="'Users'"
  [PrimaryKey]="pk"          <!-- omit/empty → new record -->
  [Record]="preloaded"        <!-- OR bind an already-loaded BaseEntity -->
  [NewRecordValues]="defaults"   <!-- object or Field|value||Field2|value2 URL segment -->
  [EditMode]="null"           <!-- null = new→edit, existing→read -->
  [Config]="myConfig"
  [Provider]="Provider"
  (Saved)="onSaved($event)"
  (Navigate)="onNavigate($event)"
  (Notification)="onNotify($event)"
  (RecordReady)="onReady($event)"
  (Dismissed)="close()"
  (LoadComplete)="unblock()"
  (LoadError)="showError($event)"
  (FormCreated)="grabInstance($event)">
</mj-entity-form-host>
```

It exposes `Save()`, `Cancel()`, `Dirty`, and `form` (the live instance) so chrome
can drive it. **It never routes** — `Navigate` is emitted for the consumer to
handle.

**MJ Explorer's `SingleRecordComponent` is now just a thin wrapper** around this
host: it maps `Navigate` → `NavigationService`, `Notification` → `SharedService`,
and record loads → `RecentAccessService`. That's the only Explorer-specific glue;
all mechanics are Generic.

Related-entity grids pass `NewRecordValues` from the join fields that filter the
grid so **New** opens a child already linked to the parent.

- `BaseFormComponent.NewRecordValues(relatedEntity, joinField?)` — one
  relationship, or every join field when several `EntityRelationship` rows
  share the related entity (Bill-To + Ship-To on the same Orders grid).
- `NewRecordValuesForJoinFields(relatedEntity, fields)` — explicit list when
  the grid already knows the FKs (Person Orders, Organization Orders).
- `EntityInfo.BuildRelationshipNewRecordValues` / `…ForJoinFields` — typed
  core helpers. When `EntityRelationship.Configuration.UI.join.fields` is set,
  every named FK is copied, not only `RelatedEntityJoinField`.

Explorer persists those defaults on the new-record URL
(`/record/:entity/new?NewRecordValues=Field|value||Field2|value2`, using
`NEW_ENTITY_RECORD_URL_ID` and `NEW_RECORD_VALUES_QUERY_PARAM` from
`@memberjunction/core`). Refresh and share keep the child linked. Overlay
hosts accept the same object or URL-segment string on `[NewRecordValues]`.

---

## 5. Layers 3 + 4 — dialogs, slide-ins, and the presenter

### Declarative

```html
<!-- Modal dialog -->
<mj-form-dialog [EntityName]="'MJ: Query Categories'"
  [(Visible)]="show" Title="New Category" (Saved)="onCreated($event)"></mj-form-dialog>

<!-- Right-edge slide-in (resizable) -->
<mj-form-slide-in [EntityName]="'MJ: Credentials'" [RecordID]="id"
  [(Visible)]="open" (Saved)="refresh()"></mj-form-slide-in>

<!-- Bind a record you already have -->
<mj-form-dialog [Record]="myEntity" [(Visible)]="show"></mj-form-dialog>

<!-- Floating, non-modal, draggable window (compare/reference while editing) -->
<mj-form-window [EntityName]="'Accounts'" [RecordID]="id" [(Visible)]="show"></mj-form-window>
```

Three shells ship: **`<mj-form-dialog>`** (modal), **`<mj-form-slide-in>`**
(right-edge, resizable, width persisted per-entity), and **`<mj-form-window>`**
(floating, non-modal, draggable + resizable — good for keeping a record open
while you work elsewhere). All three share the same inputs/outputs (they extend
`BaseFormOverlay`) and the same `MJFormPresenterService` imperative path.

Both shells are **standalone** components — import them directly:
`import { MjFormDialogComponent, MjFormSlideInComponent } from '@memberjunction/ng-base-forms';`
and add to your component/module `imports`.

### Imperative — one call from anywhere

```typescript
import { MJFormPresenterService } from '@memberjunction/ng-base-forms';

constructor(private forms: MJFormPresenterService) {}

async edit(id: string) {
  const ref = this.forms.Open({
    EntityName: 'MJ: AI Agents',
    RecordId: id,                     // omit for a new record
    Presentation: 'slide-in',         // 'dialog' | 'slide-in' | 'window'
    Config: { ShowRelatedEntities: false },
    Provider: this.ProviderToUse,     // multi-provider apps
  });
  const saved = await ref.AfterSaved();   // BaseEntity | null
  if (saved) { /* refresh */ }
}
```

`MJFormRef` gives you `AfterSaved()`, `AfterClosed()`, `Close()`, and `Form`. The
presenter mounts the shell on `document.body` and tears it down after close — no
template wiring, no module registration.

---

## 6. `EntityFormConfig` — per-instance control (no regeneration)

The single knob object. Set it on the host / shell / presenter; the
`MjRecordFormContainerComponent` reads it back **through the form reference**, so
it takes effect on every existing generated form **without re-running CodeGen**.

```typescript
export interface EntityFormConfig {
  Toolbar?: Partial<FormToolbarConfig> | null; // null = no toolbar (dialog/slide-in default)
  ShowRelatedEntities?: boolean;               // hide related-entity grids
  CollapsibleSections?: boolean;               // false = sections locked open, no chevron
  HiddenSectionKeys?: string[];                // hide specific sections
  VisibleSectionKeys?: string[];               // allow-list (wins over hidden)
  WidthMode?: 'centered' | 'full-width';
  EnableRecordLinks?: boolean;                 // false = in-form links inert (modal default)
  StartInEditMode?: boolean;
}
```

Presets: **`TAB_FORM_CONFIG`** (full toolbar, everything on), **`DIALOG_FORM_CONFIG`**
(no toolbar, related hidden, links inert), **`SLIDEIN_FORM_CONFIG`** (dialog + full-width).
The dialog/slide-in shells default to their presets; spread and override:

```typescript
Config: { ...DIALOG_FORM_CONFIG, CollapsibleSections: false, Toolbar: { ShowDeleteButton: false } }
```

### Why no regeneration?

Generated templates hardcode `<mj-record-form-container [FormComponent]="this">`.
The container already derives state from that `this` reference (width mode,
variants, dirty state…). Config rides the same channel: the host sets
`form.Config`; the container reads toolbar config from it
(`EffectiveToolbarConfig` / `EffectiveShowToolbar`), and section-visibility +
collapsibility + link rules flow onto `form.formContext`, which **every** panel
receives — including slot-injected `BaseFormPanel`s — so they apply uniformly.
The pure resolution helpers (`resolveFormShowToolbar`, `resolveFormToolbarConfig`,
`isFormSectionHidden` in `entity-form-config.ts`) are unit-tested.

---

## 7. Custom sections — injected into a form, or rendered standalone

There are two complementary ways to work with **sections** (units smaller than a
whole form):

### 7a. Inject a custom section into a generated form (`BaseFormPanel` slot)

Add a panel to an existing generated form **without replacing it** — register a
`BaseFormPanel` against a slot and it mounts at runtime. The canonical real
example is **`MJ: Content Sources`**, which has two injected sections in
`packages/Angular/Explorer/core-entity-forms/src/lib/panels/content-sources/`:

```typescript
// website-crawler-settings.panel.ts — a typed-config section injected into the
// generated MJ: Content Sources form, self-gating on ContentSourceType.
@RegisterClassEx(BaseFormPanel, {
  key: 'content-sources:website-crawler-settings',
  skipNullKeyWarning: true,
  metadata: { entity: 'MJ: Content Sources', slot: 'after-fields', sortKey: 80 },
})
@Component({ standalone: false, selector: 'mj-website-crawler-settings-panel', templateUrl: './website-crawler-settings.panel.html' })
export class WebsiteCrawlerSettingsPanel extends BaseFormPanel<MJContentSourceEntity> {
  public get IsWebsiteSourceType(): boolean { /* gate in template */ }
}
```

It renders alongside the broadly-applicable `TagPipelineConfigurationPanel`
(`sortKey: 100`) in the same `after-fields` slot — higher sortKey first. Neither
required touching the generated form. Full authoring contract:
[base-forms/PANELS.md](../packages/Angular/Generic/base-forms/PANELS.md).

> **These injected sections are controllable from the stack.** Because every
> panel — generated, custom, OR slot-injected — receives `FormContext`, the
> `EntityFormConfig` visibility rules (`HiddenSectionKeys` / `VisibleSectionKeys`
> / `ShowRelatedEntities`) apply uniformly. So a dialog can open the Content
> Sources form and hide the crawler section with
> `Config: { HiddenSectionKeys: ['websiteCrawlerSettings'] }` — no per-panel code.

### 7c. Form contributions — add, replace, or fill in (no regen)

A form is a list of **contributions**. CodeGen still bakes field panels and
related-entity grids. At runtime, registered `BaseFormPanel`s can:

- **add** a section (existing slot behavior)
- **claim a related-entity grid** (`relatedEntity`) so the baked grid hides and yours mounts
- **fill in** a `DisplayInForm` relationship the template never baked (other OpenApp installed)
- **replace a named field panel** (`replacesSectionKey`) — hide `details` / `personalIdentity` and mount a hero that is **not** a collapsible panel
- **replace several field panels of one tab** (`replacesSectionKeys`) — the panel takes the place of the first
- **replace some fields of one section** (`replacesFieldNames`) — at the top or bottom of that section (`sectionPosition`)
- **sit inside a section** (`inSectionKey` + `sectionPosition`) — at its top or bottom, replacing nothing

Discovery is `GetAllRegistrationsByMetadata`. Last-wins is ClassFactory `Priority` per `contributionKey`. Plan: [`/plans/complete/form-contributions.md`](../plans/complete/form-contributions.md). Authoring: [PANELS.md](../packages/Angular/Generic/base-forms/PANELS.md).

`replacesSectionKey` is the CodeGen `SectionKey` on the baked `<mj-collapsible-panel>` (camelCase of the section name — look at the generated form HTML). Must name a concrete `entity`, not `'*'`.

#### Scenario A — Extra settings on a generated form (Content Sources)

```typescript
@RegisterClassEx(BaseFormPanel, {
  key: 'content-sources:website-crawler-settings',
  metadata: { entity: 'MJ: Content Sources', slot: 'after-fields', sortKey: 80 },
})
export class WebsiteCrawlerSettingsPanel extends BaseFormPanel { /* gate in template */ }
```

Generated form untouched. Panel is a normal collapsible section.

#### Scenario B — Form hero that is not a panel (Orders)

The Order Header money strip + Confirm button is not a collapsible section. Register it at `before-fields` (the top of every generated form) and hide the generic Details panel if the hero owns those fields:

```typescript
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:OrderHeaders:header',
  metadata: {
    entity: 'MJ_BizApps_Orders: Order Headers',
    slot: 'before-fields',
    sortKey: 100,
    contributionKey: 'header',
    replacesSectionKey: 'details',
  },
})
@Component({ standalone: false, selector: 'mjo-order-header-hero', template: `
  <div class="mjo-oh-hero">
    <h1>{{ Record.OrderNumber }}</h1>
    <span>{{ Record.Status }}</span>
    <button type="button" mjButton variant="primary" (click)="confirm()">Confirm order</button>
  </div>
` })
export class OrderHeaderHeroPanel extends BaseFormPanel<OrderHeaderEntity> {
  public async confirm(): Promise<void> { await this.Record.Confirm(); }
}
```

No `<mj-collapsible-panel>`. The generated Details section disappears. The rest of the generated form (lines, payment, related grids) stays. A second app that also ships a header uses the same `contributionKey: 'header'` and a higher `Priority`.

#### Scenario C — Replace Personal Identity on a Person with a richer header (Common)

```typescript
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:People:header',
  metadata: {
    entity: 'MJ_BizApps_Common: People',
    slot: 'before-fields',
    contributionKey: 'header',
    replacesSectionKey: 'personalIdentity',
  },
})
export class PersonHeroPanel extends BaseFormPanel { /* photo, display name, primary org — not a panel */ }
```

Addresses / contacts widgets can stay as later slots or as the custom form's own markup.

#### Scenario D — Orders claims Event tickets on Person (related grid takeover)

```typescript
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:People:related:EventOrderLines',
  metadata: {
    entity: 'MJ_BizApps_Common: People',
    slot: 'after-related',
    sortKey: 80,
    relatedEntity: 'MJ_BizApps_Orders: Event Order Lines',
    relatedJoinField: 'PersonID',
  },
})
export class PersonEventTicketsPanel extends BaseFormPanel { /* ticket cards */ }
```

Common does not import Orders. If CodeGen baked a generic Event Order Lines grid, it hides. If it never baked one (OpenApp install), the composer does not add a stock grid either — your panel is the contribution.

Omit `relatedJoinField` only when there is a single FK to that entity. Bill-to vs ship-to on the same Person must pass `BillToPersonID` / `ShipToPersonID`.

#### Scenario E — Another app installed: stock grid appears with no code

Accounting (or Sales) adds `DisplayInForm` from Deals → Person. Person's generated form was CodeGen'd before Sales existed, so it has no Deals panel. `<mj-form-contributions>` in the container mounts the stock related grid. No Common change, no regen.

#### Scenario F — Two apps ship a Person header; highest Priority wins

```typescript
// Common, Priority default 0
metadata: { entity: PEOPLE, slot: 'before-fields', contributionKey: 'header', replacesSectionKey: 'personalIdentity' }

// A vertical app, @RegisterClassEx(..., { priority: 10, metadata: { ..., contributionKey: 'header' } })
```

One header mounts. The loser is not shown. Same rule as related claims.

#### Scenario G — Subscription term waterfall (not a grid, not a header)

```typescript
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:Subscriptions:waterfall',
  metadata: {
    entity: 'MJ_BizApps_Orders: Subscriptions',
    slot: 'after-fields',
    sortKey: 60,
    contributionKey: 'rev-rec-waterfall',
  },
})
export class SubscriptionWaterfallPanel extends BaseFormPanel { /* deferred-rev chart */ }
```

Extra pane. Does not replace anything. Generated subscription fields stay.

#### Scenario H — Custom form still uses the container

Orders' full custom form already wraps `<mj-record-form-container>` and emits `before-fields`. A contribution registered for Order Headers still mounts there. You do **not** have to replace the whole form to get a hero — start with B, grow to a custom form only when the line editor / tab strip demand it. Similarly, `MJProjectFormComponentExtended` (`MJ: Projects`) wraps `<mj-record-form-container>` with full-width left-nav layout and exposes `before-fields`, `after-fields`, and `after-related` slots so Open Apps (`bizapps-tasks`, `bizapps-planning`, etc.) can register first-class tabs onto Projects directly — see [Cross-App Projects Guide](PROJECTS_GUIDE.md).

#### Scenario I — A contribution that is a database row (no Angular, no build)

A contribution does not have to be compiled. A `MJ: Entity Form Contributions` row points a
parent entity at a `MJ: Components` row (`Type='Widget'`, spec `componentRole: 'form-panel'`) and
carries the same registration bag as `@RegisterClassEx` — `Slot`, `SortKey`, `ContributionKey`,
`RelatedEntityID` + `RelatedJoinField`, `ReplacesSectionKey`, `ReplacesSectionKeys`,
`ReplacesFieldNames`, `InSectionKey` + `SectionPosition`, `Inclusion`, `ChromeGroup` — plus
`Presentation` (`panel` | `bare`), `Title`, `Icon`, `Configuration`, `Precedence`, and User / Role /
Global scope with `Active` / `Pending` / `Inactive` status. A row makes at most one claim (a grid,
one or several sections, fields in one section, or a place in a section); a CHECK constraint
enforces it.

`CollectFormContributionRegistrations(entity, provider)` merges these rows (from
`InteractiveFormsEngine`) with the ClassFactory registrations. The composer, the slot hosts and the
chrome layers see **one** list and cannot tell the two sources apart. `<mj-form-panel-slot>` mounts
a row through `InteractiveFormPanelComponent`, which renders the React component with
`FormPanelHostProps` inside a collapsible panel — or bare, for a hero. In the browser the engine
loads the shared rows and the signed-in user's own personal rows only, for contributions and full
custom forms alike.

**Precedence.** The form collapses the list once per resolve (`ResolveFormContributionWinners`):
one winner per `contributionKey`. The higher rank wins — a row's `Precedence`, a compiled panel's
ClassFactory `Priority`. **On a tie the compiled registration wins**, so an installed app's panel is
not displaced by accident, and between two rows the narrower audience wins: `User`, then `Role`,
then `Global` (`FormContributionOutranks` in `@memberjunction/core-entities`, which the server's
`Get Form Composition For Entity` uses too). A row that deliberately replaces a compiled panel
carries `Precedence = incumbent + 1`, which the apply flow sets only after the user confirms. A
user's own row written at the same precedence as a shared row wins by the audience rule. Wildcard
(`'*'`) registrations take part on every form, but their place claims are ignored: one that claims
a grid, a section or a tab replaces nothing, and one that names a section to draw in draws at its
slot. A wildcard field claim still acts on every form that draws the field.

**Where rows come from.** An OpenApp without Angular ships them under
`metadata/entity-form-contributions/` (its pull filter is `Scope <> 'User'`, so personal rows are
never pulled into files). An agent writes them through `Create Form Contribution` /
`Modify Form Contribution` / `Activate Form Contribution Version`, and
`Get Form Contributions For Entity` reads back what a user already has. The actions change only the
caller's own personal (`Scope='User'`) rows — of contributions and of full custom forms alike — and
return `FORBIDDEN` for a `Role` or `Global` row, whoever the caller is. A spec that makes more than
one claim returns `INVALID_CLAIM` before anything is written. The three contribution actions write
the Component and the row in one transaction, and so do `Modify Interactive Form` and
`Activate Interactive Form Version` for a full form's Component and override; `Create Interactive
Form` and `Revert Interactive Form` do not. Both `Modify Interactive Form` and `Activate Interactive
Form Version` set the prior version aside after that transaction; if Activate cannot, it returns
`PERSIST_FAILED` with the new form already Active. `Modify Form Contribution` takes an optional
`Precedence`. Sharing with a role or everyone is a human act in the form's Manage drawer or in Form
Builder, and needs the `Manage Form Defaults` authorization.

A panel's component is an `MJ: Components` row. The stock `UI` role can create and update that
entity (not delete), and a form can also load a component by name, so the server checks component
writes. Without `Manage Form Defaults`, the component must be the caller's own
(`IsCallersOwnComponent`): used by at least one row and only by the caller's own personal rows, or
used by no row and created by the caller, as its Internal `Create` record in `MJ: Record Changes`
shows (a caller cannot create an Internal `Create` record change through the API). That applies to
any update or delete of the component, whatever columns it changes (`ComponentWriteRefusal`), to a
row created or re-pointed at it (`FormRowComponentRefusal`), and to giving another component its
name (`ComponentNameCollisionRefusal`). With the grant, only a delete or a change to a component's
specification, status, name, namespace or type is checked, and it is refused only when another
user's personal row uses the component; pointing a row at such a component is refused for
everyone, and the name is not restricted. The reads run as the caller in one batch, the changed
columns come from the stored row, and a failed read refuses the write. Any user can therefore
author their own panel through the actions and turn it on, off or to a draft in the drawer.

**Form context for agents.** Each record form publishes its composition snapshot (sections, related
grids, contributions, rail, slots) to `FormCompositionRegistry` in `@memberjunction/ng-base-forms`;
the apply path reads it there to check what a panel replaces. The record tab, while it is the tab on
screen, publishes a compact `FormAgentContext` as `AppContext.AdditionalContext.Form`: the entity,
`RecordPrimaryKey` (a `CompositeKey.ToURLSegment()` string, or null for an unsaved record), the form
choice, and each section's key, title, variant, hidden flag and the contribution that holds it. It
publishes again when its tab is reattached and never while it is detached. On the server,
`Get Form Composition For Entity` answers for the form the user sees as far as metadata can tell —
hidden panels, the identity rule below and the same collapse — and returns `QUERY_FAILED` when a
query fails. Compiled panels exist only in the browser, so it does not list them, and it lists no
row while the kill switch below is off. A generated panel may propose its placement in
`formContribution` (slot, a section key, field names, a related entity, or a section to sit
inside). The apply dialog starts from every claim the open form can honour and from its default for
the rest; the user confirms placement. The dialog never reads a proposed `contributionKey` or
`sortKey`: a key that matches an installed panel would read as replacing that panel, and the order
among the panels in one position is the host's.

**Two safety properties worth knowing.** Shared forms and panels do not render on identity,
permission and form-metadata entities: on the 11 entities in `RESTRICTED_FORM_ENTITIES`
(`MJ: Users`, `Roles`, `User Roles`, `Authorizations`, `Authorization Roles`, `Entity Permissions`,
`Row Level Security Filters`, `API Keys`, `Entity Field Permissions`, `Entity Form Overrides`,
`Entity Form Contributions`) only `User` rows and forms are used. The rule
(`FormScopeAllowedOnEntity`) is applied where rows are read, whatever wrote the row, including
`mj sync` and direct SQL. And a kill switch turns the whole source off: the engine loads nothing,
the collector returns compiled registrations only, and forms render exactly as they did before the
feature existed. The switch has two settings, because the browser has no process environment:

- **Node hosts** (MJAPI, actions, the CLI): set `MJ_FORMS_METADATA_CONTRIBUTIONS=false`. The engine
  on that process loads no row.
- **Explorer**: set the `MJ: Instance Configurations` key `Forms.MetadataContributions.Enabled` to
  `false`. The shell applies it after `InstanceConfigEngine.Config()` has finished and before any
  form opens. Another browser host calls
  `InteractiveFormsEngine.ApplyInstanceConfiguration(InstanceConfigEngine.Instance)`, or sets
  `InteractiveFormsEngine.MetadataContributionsEnabled`, at the same point.

In the browser the instance configuration can only turn the source off, never back on, and when
Instance Config fails to load the source stays on. The seed row reaches a database through
`mj sync push`. `Get Form Contributions For Entity` and `Get Form Composition For Entity` list no
row when either setting is off (`MetadataContributionsEnabled: false` in their result). They read
the instance configuration from the cached `InstanceConfigEngine`, which is refreshed after a save
in the same process or by cross-server cache invalidation, so a change saved elsewhere counts once
the cache has it. The write actions still write rows while the switch is off. The server variable
does not reach the browser, so with only the Node setting off, Explorer still draws rows those two
actions leave out.

L3 `MJ: Form Chrome Rules` still suppresses any of them by `ContributionKey`.

### 7d. Form chrome — accordion, left-nav, and More

Contributions decide *what* is on the form. Chrome decides *which of those
items appear* and *how the container arranges them*. Membership is data.
`BaseFormPolicy.DecorateChrome` may rename groups, swap icons, or wrap
labels. It cannot add, remove, or re-bucket sections.

Five layers, later wins on the same target:

| Layer | What it is | Who writes it |
|---|---|---|
| **L0** | CodeGen: field panels, `DisplayInForm`, `Sequence` | Schema / CodeGen |
| **L1** | Inclusions: `Primary` \| `More` \| `None` | The OpenApp that owns the related entity or contribution |
| **L2** | Ranker over remaining **Auto** leftovers | `Entity.Configuration.UI.Form` |
| **L3** | Install overlay: `MJ: Form Chrome Rules` | Site admin (never app-synced) |
| **L4** | User rail order and More membership | `UserInfoEngine` |

#### L1 — inclusion, keyed by (parent, related entity)

An **inclusion** is one parent-form section, not one FK. Bill-To and Ship-To
are two `EntityRelationship` rows and **one** Orders section.

`EntityRelationship.Configuration.UI`:

- `inclusion`: `'Primary'` — first-class rail
- `inclusion`: `'More'` — candidate, parked in More
- `inclusion`: `'None'` — not a candidate. Not in More. Ranker never sees it
- omit — **Auto** (L2 ranker)
- `join`: `{ mode: 'any', fields: string[] }` — same-table OR of FKs (Bill-To OR Ship-To)
- `FormRole`: `'Primary'` \| `'Detail'` — accepted alias (`Detail` = More)

`None` is how an app keeps satellite records off a hub form (Task Comments
on Person, Sold-To when Orders is already joined on Bill-To/Ship-To).

When one relationship to a related entity carries `join.fields`, sibling
FKs to that same entity with no explicit inclusion are `None`. Through-filters
(junction tables) are not same-table OR — use a contribution widget for those.

The app that **owns the related entity** (or the contribution) ships the L1
row. Downstream may override upstream; the admin pathway shows that.

#### L2 — ranker

`Entity.Configuration.UI.Form`:

- `Layout`: `'accordion'` \| `'left-nav'` \| `'auto'` (omit = auto)
- `AutoLeftNavAt`: first-class section count that flips auto to left-nav (omit = 8)
- `RelatedRolePolicy`: `'smart'` (default) or `'keep-all-primary'`
- `PrimaryRelatedBudget`: max **Auto** related grids that stay first-class under smart (omit = 6). Does not cap explicit `inclusion: 'Primary'`

The ranker only sees Auto leftovers. Same-schema 1:N children, declared
collections, and custom display components score above cross-schema hang-ons
and `__mj` plumbing. If the Auto pool is at or under the budget, every Auto
related stays Primary.

#### L3 — install overlay

`MJ: Form Chrome Rules` is the admin's global default. It is **not** in
OpenApp `metadata/` push filters. A row pins a (parent entity, related entity)
or (parent entity, contribution key) to Primary, More, or None, and may set
`JoinFields` and an optional `Title`. `Title` is the site-specific rail /
accordion label — keyed by RelatedEntityID or contribution key, so an
OpenApp upgrade that renames "Payments" does not overwrite a local "Pmts".
Blank / omitted `Title` keeps the L1 DisplayName. L3 can suppress a
contribution for the site. L4 cannot.

#### L4 — user overlay

Users reorder first-class rail items and move visible items in or out of
More (`UserInfoEngine`). They cannot suppress a contribution.

#### Contributions

No L0 (CodeGen did not emit them). No L2 (they are not the related-grid
pool). Installed package → the contribution exists by `contributionKey`.
L3 can turn it off. L4 rearranges what remains.

#### Policy

Register with `@RegisterClassEx(BaseFormPolicy, { metadata: { entity } })`.
Downstream subclasses upstream (`OrdersPersonFormPolicy extends
CommonPersonFormPolicy`). `DecorateChrome(spec, ctx)` returns cosmetics.
A decorate that changes section membership is ignored.

Cancelable `BeforeLayoutResolve` / `BeforeSectionActivate` live on the
container.

#### Left-nav

The rail picks one group; the body shows only that group. Selected content
has **no accordion chrome** (the rail is the header). **Details** shows every
field panel under one rail item, so the container renders those panels as
**one card** (`.mj-chrome-details`, with `-first` / `-last` on the visual
edges — CSS order, not DOM order): no per-section headers, one surface. The
field rows would otherwise float on the page background. A related grid pinned
into Details with `ChromeGroup: 'details'` is not part of that card: it keeps
the chrome-less grid treatment and sits as its own block. Related grids fill the
**leftover column height** — the selected panel is `flex: 1 1 auto` in the
column, not a pinned pixel height. Accordion-persisted heights are not
applied while the rail is showing the panel.

Slot-mounted contributions (`<mj-form-panel-slot>` / `BaseFormPanel` hosts)
use `display: contents` so they do not sit as an extra wrapper in that flex
column. `SetSectionRowCount` **upserts** the key: contribution sections are
not seeded by generated `initSections()`, so the rail badge still appears
(Orders on Person, Payments, etc.).

**More** is a folder on the rail — click to expand sub-nodes, then pick one
item like any other rail entry. Field panels collapse into one **Details**
item. Related Primary grids stay first-class (same related entity and
same-title grids merge). `System Metadata` and More related always sit in
More. Rail items use the same icon as the accordion header (entity `Icon`
when present). Users reorder first-class items by dragging the rail grip
(or Manage Sections / reset in the toolbar). The centered / full-width
toolbar toggle still applies.

#### Section counts and empty sections

When a saved record opens, the container prefetches **every** related section's row count plus the
tag / attachment / version toolbar badges in **one** `RunViews` call of `count_only` views. The
database provider runs an all-`count_only` batch as a single `UNION ALL` statement, with each view
still passing through the normal RunView security path (CanRead, RLS, saved-view filters). The call
is fire-and-forget, so it lands alongside form render; unsaved records skip it. Grid loads — including
a manual grid refresh — keep counts current afterwards.

Two metadata keys drive it, resolved **relationship / contribution (L1) → entity default (L2) →
built-in default**:

| Key | Where | Default | Effect |
|---|---|---|---|
| `showCount` | `EntityRelationship.Configuration.UI`, contribution metadata; entity default `UI.Form.ShowRelatedCounts` | `true` | Prefetch + badge the count. `false` for known-expensive related entities |
| `whenEmpty` | same; entity default `UI.Form.RelatedWhenEmpty` | `'show'` | `'hide'` — hidden at 0 rows. `'more'` — moved into More at 0 rows, back when it has rows |

Rules: layout (accordion vs left-nav) is decided **before** empty sections are removed, so counts
arriving never flip it. A `'hide'` section is held off the rail until counts arrive (no show-then-yank);
a section that had rows this session, or the open rail item, is never hidden; a failed count fails
open. The "show empty fields" toolbar toggle reveals everything. The collapsed More folder shows the
sum of its children's counts.

#### Section indicators — unsaved edits and invalid fields, per section

A multi-section form says **which** section holds an edit or a failure, so a user does
not have to open every rail item to find the red field. Two marks, on the rail item,
the accordion header, the More folder, and the collapsed rail spine:

- an **amber dot** — the section has a field modified since the last save (the same
  6px dot an edited field shows after its label; only on saved records, like the field);
- a **red count pill** with `fa-circle-exclamation` — how many fields in the section
  are invalid: a failing validation rule, or a required field left empty in edit mode
  (the same two conditions that paint a field's underline red). A warning-only section
  gets an amber pill instead.

**Derived, not declared.** Every `<mj-collapsible-panel>` computes its
`SectionIndicators` live from the `mj-form-field`s it projects — the same `IsDirty` /
`ShowErrors` / `IsRequiredEmpty` getters the fields use for their own dot and underline
— so the section can never disagree with its fields, and generated forms, custom
`*Extended` forms, and slot-mounted `BaseFormPanel`s that wrap a collapsible panel all
get the marks with no code. Failed-save errors whose `Source` is a graph path
(`Lines[2].Amount`) route to the panel that owns the collection: a `SectionKey` that
matches the leading segment claims it automatically; declare
`ValidationSources="Modifications"` when the names differ. Graph errors are never
matched on their trailing field name, so a child failure cannot land on the header.

**Custom content.** A section whose content is not `mj-form-field` (an inline grid, a
designer) supplies its own counts through the panel's `[Indicators]` input — they are
added to whatever the panel derives:

```html
<mj-collapsible-panel SectionKey="lines" SectionName="Lines" [Form]="this" [FormContext]="formContext"
    [Indicators]="{ DirtyCount: LineEditor.EditedRows, ErrorCount: LineEditor.InvalidRows }">
```

A custom section that is not a collapsible panel at all can implement
`FormSectionIndicatorSource` and register with the container-provided
`FormSectionIndicatorCoordinator` (`inject(FormSectionIndicatorCoordinator, { optional: true })`);
the rail reads it like any other section. Both are exported from `@memberjunction/ng-base-forms`.

The rail reads the coordinator on every pass (pull, not push), and each panel nudges it
on a field `ValueChange`, so the marks follow the keystroke rather than the container's
dirty poll. Form-level errors no section claims stay in the spine's whole-form total, so
a rejected save never leaves the rail looking clean. Host hooks for CSS / tests:
`data-dirty-count`, `data-error-count`, `.mj-panel-dirty`, `.mj-panel-has-errors`,
`.mj-panel-has-warnings` on the panel; `.is-dirty` / `.has-errors` on a rail item.

#### Section search

Search matches a group's **title** and each panel's `MatchesSearch` (title
plus registered keywords). It does **not** use `IsVisible` — chrome hides
inactive left-nav groups, so visibility would make search miss everything
except the selected item. Contribution titles (Orders, Payments) match in
both accordion and left-nav. The rail stays visible whenever more than one
chrome group exists **or** search is active, even if only one group hits.
The empty state is **SearchHasNoMatches** (live match), not a baked
ContentChildren snapshot that would miss slot-mounted panels.

Authoring: `Entity.Configuration` / `EntityRelationship.Configuration`
JSONType interfaces, [`PANELS.md`](../packages/Angular/Generic/base-forms/PANELS.md).

### 7b. Render a single section standalone (`SectionName`)

To render just **one** registered `BaseFormSectionComponent` (`@RegisterClass(BaseFormSectionComponent, '<Entity>.<Section>')`) — e.g. a compact quick-edit — pass `SectionName`:

```html
<mj-form-dialog [EntityName]="'My Entity'" [RecordID]="id"
  SectionName="QuickEdit" Title="Quick edit" [(Visible)]="show"></mj-form-dialog>
```

```typescript
this.forms.Open({ EntityName: 'My Entity', RecordId: id, SectionName: 'QuickEdit', Presentation: 'slide-in' });
```

Section mode bypasses the full-form resolver/toolbar/container — the section
renders its own fields and the host saves the record directly. (This is the
capability the legacy `EntityFormDialogComponent` exposed; the new host now
supports it on every surface.)

### 7c. Record Attachments & File Storage Linking

MemberJunction provides first-class support for linked file attachments directly on entity records via the `<mj-form-toolbar>` paperclip button and the `<mj-record-attachments>` slide-in drawer.

#### Enabling & Gating Attachments
Attachments are enabled when:
1. **Existing Record**: The record is persisted (`record.IsSaved === true`).
2. **Entity Configuration**: `Entity.Configuration` allows attachments (`Attachments.Enabled !== false`).
3. **Storage Subsystem Active**: At least one storage provider is active in `FileStorageEngineBase.Instance.Providers`.
4. **Permissions**: The user has permissions on `MJ: Files` and `MJ: File Entity Record Links`.

#### Entity-Level Configuration (`IEntityAttachmentsConfiguration`)
Stored in `MJ: Entities.Configuration` (JSONType):

```json
{
  "Attachments": {
    "Enabled": true,
    "MaxFileSizeBytes": 52428800,
    "AllowedContentTypes": ["image/*", "application/pdf", ".docx"],
    "DefaultStorageAccountID": "00000000-0000-0000-0000-000000000001"
  }
}
```

#### Capabilities & Features
- **Paperclip Toolbar Button**: Displays real-time badge count (`5`) of linked files on the toolbar.
- **Slide-in Drawer (`<mj-record-attachments>`)**: Resizable drawer with `UserInfoEngine` width and view mode persistence.
- **Provider Filtering**: Filter attachments across cloud storage accounts (Azure Blob, AWS S3, Box, etc.).
- **Rich Media Preview**: In-app previews for PDFs, Images, Audio, Video, Code/Text, and Office Documents.
- **Drag & Drop Upload**: Direct upload pipeline linked into `MJ: File Entity Record Links`.
- **Cancelable Event Hooks**: Full Before/After lifecycle (`BeforeUpload`, `BeforeDelete`, `BeforeUnlink`, `BeforeDownload`, `BeforePreview`, `BeforeReplace`).

### 7e. Pluggable Form Toolbar Actions (`BaseFormToolbarAction` & `@RegisterFormToolbarAction`)

Toolbar buttons in `<mj-form-toolbar>` can be authored as self-contained, lifecycle-aware TypeScript classes that extend **`BaseFormToolbarAction`** and register via **`@RegisterFormToolbarAction(metadata, priority?)`**. The built-in **Record Links (`RecordLinksToolbarAction`)** button is implemented using this exact plugin architecture.

#### Why Pluggable Toolbar Actions?
Instead of hardcoding entity-specific buttons into `<mj-form-toolbar>` or overriding an entire form just to add a toolbar action, any package or vertical OpenApp can register a `BaseFormToolbarAction` class scoped to:
- **All entities globally**: `EntityScope: '*'` (default)
- **A single entity**: `EntityScope: 'MJ_BizApps_Common: People'`
- **A glob pattern of entities**: `EntityScope: 'MJ_BizApps_Orders:*'` or `'*Invoice*'`
- **A database schema**: `EntityScope: 'schema:common'`
- **An array of patterns**: `EntityScope: ['MJ_BizApps_Common: People', 'MJ_BizApps_Common: Organizations']`

#### Lifecycle Hooks & Pin-Aware Pre-Warming
Every instantiated `BaseFormToolbarAction` receives a strongly-typed **`FormToolbarActionLifecycleContext`** (`Record`, `EntityInfo`, `Provider`, `EditMode`, `IsDirty`, `IsPinned`, `IsVisibleOnBar`, `FormComponent`, plus state mutators `SetBadge`, `SetLoading`, `SetDisabled`, `SetActive`, `RequestChangeDetection`):

| Hook | When It Runs | Typical Use |
|------|--------------|-------------|
| `IsApplicable(ctx)` | Before render & pre-warm | Gate visibility by entity metadata, record state (`ctx.Record.IsSaved`), or user permissions |
| `OnInit(ctx)` | When form mounts or switches record | Reset local state or initialize lightweight subscriptions |
| `OnPrewarm(ctx)` | Fire-and-forget when a saved record opens | Prefetch badge counts or background summaries — **check `if (!ctx.IsPinned) return;` to avoid network queries when unpinned!** |
| `OnPinStateChanged(ctx, isPinned)` | User pins/unpins button in toolbar overflow | Trigger lazy `OnPrewarm(ctx)` the moment the user pins the button to their primary bar |
| `OnRecordSaved(ctx)` | After `Record.Save()` succeeds | Refresh badge counts or invalidate cached state |
| `OnRecordRefreshed(ctx)` | After record reload | Re-run pre-warm or clear stale state |
| `OnExecute(ctx, event)` | User clicks the button or overflow menu item | Open a drawer/modal, invoke an Action/Agent, or toggle state |
| `OnDestroy()` | Form container unmounts | Clean up timers or subscriptions |

#### Authoring a New Scoped Toolbar Action

```typescript
import {
  BaseFormToolbarAction,
  RegisterFormToolbarAction,
  type FormToolbarActionLifecycleContext,
} from '@memberjunction/ng-base-forms';

@RegisterFormToolbarAction({
  Key: 'verify-compliance',
  MenuLabel: 'Verify Compliance',
  Tooltip: 'Run compliance checks for this record',
  Icon: 'fa-solid fa-shield-check',
  EntityScope: ['MJ_BizApps_Common: People', 'MJ_BizApps_Common: Organizations'],
  Order: 45,
  Pinnable: true,
  Mode: 'action',
})
export class VerifyComplianceToolbarAction extends BaseFormToolbarAction {
  public override async OnPrewarm(ctx: FormToolbarActionLifecycleContext): Promise<void> {
    // Only pre-warm over the network if the user has pinned this button onto their toolbar
    if (!ctx.IsPinned) return;
    const issueCount = await this.fetchOpenComplianceIssuesCount(ctx);
    ctx.SetBadge(issueCount > 0 ? issueCount : null);
    ctx.RequestChangeDetection();
  }

  public override async OnExecute(ctx: FormToolbarActionLifecycleContext): Promise<void> {
    ctx.SetLoading(true);
    ctx.RequestChangeDetection();
    try {
      await this.runComplianceCheck(ctx);
    } finally {
      ctx.SetLoading(false);
      ctx.RequestChangeDetection();
    }
  }

  private async fetchOpenComplianceIssuesCount(_ctx: FormToolbarActionLifecycleContext): Promise<number> {
    return 0;
  }

  private async runComplianceCheck(_ctx: FormToolbarActionLifecycleContext): Promise<void> {}
}
```

#### Subclassing & Overriding an Existing Toolbar Button (with Metadata Inheritance)
You can **subclass** any existing toolbar action plugin (such as `RecordLinksToolbarAction`) and decorate your subclass with `@RegisterFormToolbarAction(...)` to customize or replace the superclass behavior—either globally (`EntityScope: '*'`) or for specific entities (`EntityScope: 'MJ_BizApps_Common: People'`).

When you subclass a toolbar action:
1. **Automatic Prototype-Chain Metadata Inheritance**: `ResolveFormToolbarActionsForEntity` walks the prototype chain and merges ancestor `@RegisterFormToolbarAction` metadata (`{ ...ancestorMetadata, ...childMetadata }`). You do **not** need to repeat `Key: 'links'`, `Icon`, `Order`, `Pinnable`, or `Mode`—only specify the properties you want to override (such as `EntityScope`, `MenuLabel`, or `Tooltip`).
2. **3-Tier Winner Resolution per `Key`**:
   - **Tier 1 (Subclass Override)**: A subclass (`Sub.prototype instanceof Super`) **always** wins over its superclass for matching entities, regardless of registration order.
   - **Tier 2 (Entity Specificity)**: An entity-scoped registration (`EntityScope: 'MJ_BizApps_Common: People'`) overrides a global wildcard registration (`EntityScope: '*'`) of equal explicit priority.
   - **Tier 3 (ClassFactory Priority)**: Higher `@RegisterFormToolbarAction(metadata, priority)` wins (auto-incremented in module import order when `priority` is omitted/`0`).

```typescript
import {
  RecordLinksToolbarAction,
  RegisterFormToolbarAction,
  type FormToolbarActionLifecycleContext,
} from '@memberjunction/ng-base-forms';

// Inherits Key: 'links', Icon: 'fa-solid fa-diagram-project', Order: 40, Pinnable: true, Mode: 'toggle-drawer'
// Overrides RecordLinksToolbarAction ONLY on 'MJ_BizApps_Common: People' forms:
@RegisterFormToolbarAction({
  EntityScope: 'MJ_BizApps_Common: People',
  MenuLabel: 'Person Graph',
  Tooltip: 'Explore Person relationships & organizational links',
})
export class PersonLinksToolbarAction extends RecordLinksToolbarAction {
  public override async OnPrewarm(ctx: FormToolbarActionLifecycleContext): Promise<void> {
    // Always pre-warm on People forms even when unpinned:
    await super.OnPrewarm({ ...ctx, IsPinned: true });
  }
}

export function LoadPersonLinksToolbarAction(): void {
  // Tree-shaking prevention loader
}
```

### 7f. Bidirectional Record Links (`<mj-record-links>`) & Hover Preview Cards (`<mj-record-preview-popover>`)

Every entity form includes a **Bidirectional Record Links** drawer (`<mj-record-links>`) driven by `RecordLinksToolbarAction`:
- **Three Discovery Channels in One Batched `RunViews` Call**:
  1. **Outbound References (`↗`)**: Non-null foreign keys on the current record pointing to parent/referenced entities (`Record.EntityInfo.Fields` where `RelatedEntityID` is populated).
  2. **Inbound References (`↙`)**: Child/referencing records across `EntityInfo.RelatedEntities` that point to the current record via standard foreign keys.
  3. **Polymorphic Links (`↗` / `↙`)**: Polymorphic `EntityID` + `RecordID` pairs declared via `EntityField.EntityIDFieldName`.
- **Direction Filter Pills & Badges**: Users can filter the links drawer by `All`, `Outbound ↗`, or `Inbound ↙`, search across linked records, and open any linked record in a tab or floating `<mj-form-window>`.
- **Sage / AI Agent Context Integration**: When links are loaded or pre-warmed, `RecordLinksToolbarAction` publishes a compact `FormAgentLinksSummary` onto the form container's `FormCompositionSnapshot`, which flows automatically into `AppContext.AdditionalContext.Form.LinksSummary` so Sage and form-aware agents know the record's connected neighborhood without extra tool calls.
- **Declarative Record Links (`[mjRecordLink]` & `<mj-record-link>`)**: Any custom form header, `BaseFormPanel`, or dashboard widget can attach MJ's full record-linking UX (hover-intent preview popover, inline Quick Edit with live propagation back to companion display fields on `Record`, standard + polymorphic FK resolution, and click/Ctrl+Click `FormNavigationEvent` navigation) via `[mjRecordLink]="Record" FieldName="..."` (field-driven) or `mjRecordLink [EntityName]="..." [RecordID]="..."` (direct). Note: When `FieldName` is a virtual view column without a physical SQL FK constraint (so `EntityFieldInfo.RelatedEntity` is empty), pass both `[mjRecordLink]="Record" FieldName="CurrentOrganizationID" EntityName="MJ_BizApps_Common: Organizations"`.
- **Hover Preview Cards (`<mj-record-preview-popover>`) & `@RegisterClass` Pluggability**:
  - `MjRecordPreviewPopoverService` mounts a single body-level `<mj-record-preview-popover>` using the **Option A** layout: top-right header micro-cluster (Copy ID pill, `[✎]` Quick Edit, `[↗]` New Tab), clickable record title link (`Mathieu Grantham →`), auto-spanning full-width rows for wide fields (`Email`, `URL`, `Title`), and a contextual `Cancel` / `Save` footer that appears only while editing (with cancellable `BeforeQuickEditSave` and `AfterQuickEditSaved` / `RecordUpdated` events).
  - **Runtime ClassFactory Resolution**: Applications can subclass `MjRecordPreviewPopoverComponent` (overriding `protected` hooks like `selectPreviewFields`, `isFieldWide`, `buildSummaryFromRow`, or supplying a custom template) and register with `@RegisterClass(MjRecordPreviewPopoverComponent, key)` globally (`null` / `'*'`), by wildcard/schema (`'MJ_BizApps_Common:*'` / `'schema:mj_bizapps_common'`), or for a specific entity (`'MJ_BizApps_Common: People'`). `MjRecordPreviewPopoverService` calls `ResolveRecordPreviewPopoverType` via `MJGlobal.Instance.ClassFactory` before mounting the popover.

### 7g. In-Form Time-Travel Version Preview & Record Changes Activity Sparkline

The `<mj-record-changes>` history drawer and `<mj-record-form-container>` work together to let users inspect historical snapshots **directly inside the actual entity form** before deciding whether to restore:
- **Single-Click `"Preview in Form"`**: Clicking `"Preview in Form"` on any version card in `<mj-record-changes>` automatically closes the slide-in drawer so the form is 100% bright and unobstructed, switches the form into read-only preview mode, and mounts a sticky **Time-Travel Scrubber Bar** at the top of the form.
- **Full-Record + Calculated DisplayName Rehydration**: The container stashes the live field values (`liveRecordPreviewStash`) and rehydrates `Record.Fields` from the version's `FullRecordJSON` + `ChangesJSON` overlay without marking the record dirty (`Dirty === false`). If a read-only composite `DisplayName` / `FullName` field in `FullRecordJSON` was stale relative to changed name parts (`FirstName`, `MiddleName`, `LastName`), the container synthesizes the historical display name and broadcasts `FormSlotCoordinator.NotifyVersionPreviewChanged()` so custom `BaseFormPanel` headers and slots re-render immediately.
- **Interactive Scrubber & Changed-Field Jump Chips**: The top scrubber bar provides `◀ Prev` / `Next ▶` version stepping, clickable changed-field diff chips (which scroll to and highlight the modified field in the form), a `"Timeline"` button to pop the `<mj-record-changes>` drawer back open with the active version highlighted, `"Restore This Version"`, and `"Exit Preview"`.
- **Burst-Aware Cluster Strip (`<mj-burst-cluster-strip>`) & Multi-Year Semantic Zoom**: `<mj-record-changes>` embeds `<mj-burst-cluster-strip>` from `@memberjunction/ng-ui-components` to group irregular change histories into active editing sessions separated by non-linear quiet-gap connectors (`⋯ 11 mos quiet ⋯`), automatically coalescing multi-year histories into zoomable calendar eras (`Year` → `Month` → `Session Burst`).

### 7h. Folded IS-A Subtype Sections (`<mj-folded-subtype-section>`) & "Notes & suggestions" UI Drivers (`FieldSuggestionCardComponent`)

Two metadata-driven extension mechanisms in `@memberjunction/ng-base-forms` connect generated forms to `MJ: Entities.SubtypeSelector` and `MJ: Comment Types`:

1. **Opt-In Folded IS-A Subtype Sections (`SubtypeSelector.FoldIntoForm = true`)**:
   - When a parent entity opts into `FoldIntoForm: true` (for example `MJ_BizApps_Tasks: Tasks` with `Path: "TypeID.ExtensionEntity"`), `<mj-record-form-container>` mounts `<mj-folded-subtype-section>` directly inside the form's field area.
   - As soon as a user picks a type — **even on a brand-new record before its first save** — `<mj-folded-subtype-section>` calls `Record.ReconcileISAChild()` and renders the subtype's own fields inside an `<mj-collapsible-panel>` (or dynamically mounts a custom `EntitySubtypeUIDriverBase` component if the type row names a `SubtypeSelector.UIDriver`).
   - `BaseFormComponent` folds the attached IS-A child into dirty tracking (`hasFoldedSubtypeDirtyState()`), `Validate()`, and `CancelEdit()` revert, while `<mj-isa-related-panel>` suppresses duplicate subtype cards so extension fields appear cleanly in one place.
2. **"Notes & suggestions" Drawer, Per-Type Field Badges & `FieldSuggestionCardComponent`**:
   - `<mj-record-comments>` and `RecordCommentsToolbarAction` expose the **Notes & suggestions** drawer and field popover, supporting type filter pills (`All`, `Notes`, `Suggestions`, plus custom `MJ: Comment Types`) when an entity enables multiple `AllowedCommentTypes` in `Configuration.Comments`.
   - `<mj-form-field>` renders separate badges for open plain notes and pending `MJ: Field Suggestions`, opening the popover pre-filtered to that comment type.
   - `<mj-comment-card-driver-host>` resolves `CommentType.UIDriverClass` via `MJGlobal.Instance.ClassFactory` (`EntitySubtypeUIDriverBase`), mounting `FieldSuggestionCardComponent` for `FIELD_SUGGESTION` threads (showing current vs. suggested ghost value, confidence/source badges, **Accept**, **Reject**, and on-demand **Discuss**) while keeping plain comments unchanged. See the [Anchored Conversations, Typed Record Comments & Field Suggestions Guide](ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md).

### 7i. Tabbed Record Inspector Drawer (`RichRecordInspectorDrawerComponent`) & Embedded Panels

To let data grids and entity viewers inspect, quick-edit, discuss, audit, and tag records without creating a circular package dependency between `@memberjunction/ng-entity-viewer` and `@memberjunction/ng-base-forms`, `@memberjunction/ng-base-forms` registers `RichRecordInspectorDrawerComponent` (`<mj-rich-record-inspector-drawer>`) via `@RegisterClass(BaseRecordDrawerDriver, RECORD_DRAWER_DRIVER_KEY)` (retained from tree-shaking by `LoadRichRecordInspectorDrawer()`):

- **Hydration & Keyboard Navigation**: Hydrates records via `BaseEntity.InnerLoad(BuildCompositeKey(...))`, supports Prev/Next and `j`/`k` row stepping across the host grid's row list, and propagates Quick Edit saves and accepted `MJ: Field Suggestions` back via `RecordMutated`.
- **Zero-Nested-Overlay Embedded Tabs**: Renders four `role="tablist"` tabs without nested `<mj-slide-panel>` overlays:
  1. **Summary & Quick Edit**: FLS- and permission-gated `<mj-form-field>` summary fields.
  2. **Comments & Field Suggestions**: `<mj-record-comments Mode="inline">` (`FormRecordCommentsCoordinatorService`).
  3. **History**: `<mj-record-changes [Embedded]="true">` from `@memberjunction/ng-record-changes`.
  4. **Tags**: `<mj-record-tags [Embedded]="true">` from `@memberjunction/ng-record-tags`.

### 7j. Cross-Framework `L0 → L5` Forms Stack (Angular, React & Svelte) & Grid Master-Detail Form Contributions

MemberJunction now shares **one framework-agnostic Forms Kernel** across Angular, React, Svelte, and Grid Master-Detail row expandos — with **zero breaking changes** for all **562+ generated Angular forms**, **174 custom `*Extended` forms**, and **~100 compiled `BaseFormPanel` Form Contributions**:

```mermaid
flowchart TD
    L0["L0: @memberjunction/forms-core (Pure MJ-Free TS)\nIFormLayoutSchema · Form Events · Chrome Placement · Declarative Contributions"]
    L2["L2: @memberjunction/entity-forms-core (MJ-Aware Headless TS)\nMJFormController · MJFieldController · MJFormChromeController\nZero-CodeGen MJFormSchemaAdapter · MJFormContributionEngine"]

    L0 --> L2
    L2 --> L3A["L3A: @memberjunction/ng-base-forms\n(562+ Gen Forms · 174 Custom Forms · ~100 BaseFormPanels · BaseFormDetailContributionDriver)"]
    L2 --> L2R["L2R: @memberjunction/forms-react\n(<EntityForm/> · <FormSection/> · <FormField/> · React Showcase Live Forms)"]
    L2 --> L2S["L2S: @memberjunction/forms-svelte\n(Svelte 5 EntityForm.svelte · CreateMJFormState · CreateMJFieldState)"]
    L2 --> MD["Grid Master-Detail Composer (L2A / L2R)\nLive Form Contributions Inside Expanded Grid Rows (Views & Queries!)"]
```

#### Zero-CodeGen Forms in React & Svelte on Day 1 (`MJFormSchemaAdapter`)

`MJFormSchemaAdapter` (`@memberjunction/entity-forms-core`) synthesizes a full `IFormLayoutSchema` directly from live `EntityInfo` metadata — categorized field sections, foreign-key link pills, value-list selects, read-only system metadata, and related-entity counts — so React (`@memberjunction/forms-react`) and Svelte (`@memberjunction/forms-svelte`) render **every entity in your database immediately with zero generated files**:

![Zero-CodeGen Live React EntityForm on More Cheese Order Headers — Left-Nav rail, clickable FK pill, live related-entity counts, and Edit/Delete toolbar](assets/viewing-and-queries/react-entity-form-morecheese-orders.png)

Toggle **DEV-only 10px Nested Layer X-Ray (`Ctrl+Shift+L`)** to inspect the exact `L5 EntityFormDrawer → L2R EntityForm → L1R FormSection → L1R FormField` boundaries live:

![10px Nested Layer X-Ray over React EntityFormDrawer and DataGrid — L5 to L2R to L1R to L1 with Legend HUD](assets/viewing-and-queries/react-entity-form-layer-xray.png)

#### Hybrid `L1` Strategy & Four Cross-Framework Contribution Runtimes

- **Hybrid `L1` Controls:** Standard inputs (text, number, currency, date, select, checkbox, sections, Left-Nav rail) stay thin native `L1A`/`L1R`/`L1S` components backed 100% by `MJFieldController` and `@memberjunction/ui-primitives-core` CSS (preserving native focus, IME, tab order, and SSR), while heavy specialized editors share vanilla `L1` DOM controllers.
- **Four Contribution Runtimes Under One Registry:**
  1. **`declarative`** (`KpiStripContribution`, `FieldGroupContribution`, `RelatedViewContribution`, `EmbeddedDisplayContribution` in `@memberjunction/forms-core`) — works natively in **Angular, React, Svelte, and Grid Detail**.
  2. **`metadata-react`** (`MJ: Entity Form Contributions` + `FormPanelHostProps`) — renders natively in React and via `<mj-react-component>` in Angular.
  3. **`dom-controller`** (vanilla `L1` `{ mount, update, validate, destroy }`) — works everywhere.
  4. **`framework-native`** (`angular` / `react` / `svelte`) — all ~100 existing Angular `BaseFormPanel`s keep working 100% unchanged in Angular forms and Grid Master-Detail.

#### Mounting Form Contributions Inside Grid Master-Detail Rows (Views & Queries!)

Through the decoupled **`BaseFormDetailContributionDriver`** (`@memberjunction/viewing-core` ← registered by `@memberjunction/ng-base-forms`), **any Form Contribution can mount directly inside an expanded Grid row** on a User View *or* an `entityAnchor`-keyed Query — forwarding `OnFormNavigate` to open full records and `SetSectionRowCount` straight into detail tab badges:

![Live BizApps Form Contribution Inside a Grid Row — Franek Abreu expanded to MoreCheese Membership Form Panel](assets/viewing-and-queries/master-detail-form-contribution.png)

---

## 8. Navigation from inside a dialog / slide-in

In a modal context, in-form record links are **inert by default**
(`EnableRecordLinks: false`) so clicking one doesn't teleport the user out of the
overlay. **Generic code never routes** — only Explorer-layer code touches
`NavigationService`.

To make links live and decide what happens, set `EnableRecordLinks: true` and
handle the bubbled `Navigate` event yourself — e.g. open the target in a **nested
overlay**:

```typescript
const ref = this.forms.Open({ EntityName: 'Accounts', RecordId: id, Presentation: 'dialog' });
// ...but with Config.EnableRecordLinks = true, or via the declarative shell:
```

```html
<mj-form-dialog [EntityName]="'Accounts'" [RecordID]="id" [(Visible)]="show"
  [Config]="{ EnableRecordLinks: true }"
  (Navigate)="onNavigate($event)"></mj-form-dialog>
```

```typescript
onNavigate(e: FormNavigationEvent) {
  if (e.Kind === 'record') {
    // open the related record in a nested dialog (overlay stays open)
    this.forms.Open({ EntityName: e.EntityName, PrimaryKey: e.PrimaryKey, Presentation: 'dialog' });
  }
  // or, in an Explorer-layer component, route via NavigationService instead
}
```

The host never decides — it emits, you choose (nested overlay, route, ignore).
That keeps the Generic stack routing-free and lets each consumer pick the UX.

---

## 9. Decision guide

| You want to… | Use |
|--------------|-----|
| Show/edit a record in the main tab area | `SingleRecordComponent` (Explorer) — already host-backed |
| Quick-create/edit a record in a modal | `<mj-form-dialog>` or `forms.Open({Presentation:'dialog'})` |
| Edit a record in a side panel without leaving the page | `<mj-form-slide-in>` or `forms.Open({Presentation:'slide-in'})` |
| Keep a record open (non-modal) while working elsewhere | `<mj-form-window>` or `forms.Open({Presentation:'window'})` |
| Edit just one section of a record in an overlay | `SectionName` on any shell / `forms.Open({SectionName})` |
| Add a custom section into a generated form | `BaseFormPanel` + slot — [PANELS.md](../packages/Angular/Generic/base-forms/PANELS.md) (Content Sources is the example) |
| Add or override a toolbar button on one, many, or all entity forms | `BaseFormToolbarAction` + `@RegisterFormToolbarAction` — [§7e](#7e-pluggable-form-toolbar-actions-baseformtoolbaraction--registerformtoolbaraction) |
| Subclass & customize an existing toolbar plugin (e.g. Links) | Extend `RecordLinksToolbarAction` + `@RegisterFormToolbarAction` (inherits metadata automatically) — [§7e](#7e-pluggable-form-toolbar-actions-baseformtoolbaraction--registerformtoolbaraction) |
| Replace a form's whole layout | Custom `*Extended` form — [Angular/CLAUDE.md](../packages/Angular/CLAUDE.md) |
| Build a brand-new bespoke editor dialog | **Stop** — first check if a `<mj-form-dialog>` covers it |

---

## 10. Reference

- **Package:** `@memberjunction/ng-base-forms` (`packages/Angular/Generic/base-forms`)
- **Host:** `host/entity-form-host.component.ts`
- **Shells + presenter:** `overlays/*`
- **Config:** `types/entity-form-config.ts`
- **Resolver:** `resolver/form-resolver.service.ts`
- **Container:** `container/record-form-container.component.ts`
- **Toolbar Actions:** `toolbar/base-form-toolbar-action.ts`, `toolbar/actions/record-links-toolbar-action.ts`
- **Record Links & Hover Previews:** `links/record-links.component.ts`, `preview-popover/record-preview-popover.component.ts`
- **Panels:** [PANELS.md](../packages/Angular/Generic/base-forms/PANELS.md)
- **Custom forms + toolbar pattern:** [packages/Angular/CLAUDE.md](../packages/Angular/CLAUDE.md)
- **Slide-in primitive:** `MjSlidePanelComponent` in `@memberjunction/ng-ui-components`

---

## Related Guides & Package References

- [Optimistic UI Save Pattern](OPTIMISTIC_UI_SAVE_PATTERN.md) — Fast form save feedback without waiting for server round-trips
- [MJ Docs, Comments, and Notes Guide](MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md) — Attaching collaborative docs, notes, and comments to record forms
- [Anchored Conversations and Record Comments Guide](ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md) — Record comment sidebars and mention tokens
- [UI Layering Guide](UI_LAYERING_GUIDE.md) — L1–L3 component hierarchy behind entity forms
- [Conversations UX Stack Guide](CONVERSATIONS_UX_STACK_GUIDE.md) — Interactive agent response forms inside chat
- [Navigation and Routing Guide](NAVIGATION_AND_ROUTING_GUIDE.md) — Opening entity records and deep-linking tabs
- **[User Views & Data Explorer Architecture Guide](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** — `L0 → L5` Viewing System, Grid Master-Detail Form Contributions, and Layer X-Ray
- **[Queries, Query Builder & Bidirectional View ↔ Query Display Guide](QUERIES_AND_DISPLAY_GUIDE.md)** — Mounting Form Contributions inside Query rows via `entityAnchor`
- [`packages/UI/forms-core/README.md`](../packages/UI/forms-core/README.md) — L0 Pure MJ-free Forms schema, layout & declarative contributions
- [`packages/UI/entity-forms-core/README.md`](../packages/UI/entity-forms-core/README.md) — L2 Headless `MJFormController`, `MJFieldController` & zero-CodeGen `MJFormSchemaAdapter`
- [`packages/UI/forms-react/README.md`](../packages/UI/forms-react/README.md) — L2R React `<EntityForm />` & hooks
- [`packages/UI/forms-svelte/README.md`](../packages/UI/forms-svelte/README.md) — L2S Svelte 5 `EntityForm.svelte`
- [`packages/Angular/Generic/base-forms/README.md`](../packages/Angular/Generic/base-forms/README.md) — L3A `BaseFormComponent`, `BaseFormDetailContributionDriver`, and panel infrastructure
- [`packages/Angular/Generic/ui-components/README.md`](../packages/Angular/Generic/ui-components/README.md) — `MjSlidePanelComponent` and shared form primitives
- [`packages/Angular/Generic/record-changes/README.md`](../packages/Angular/Generic/record-changes/README.md) — Built-in version history panel for records
