# @memberjunction/ng-base-forms

> **Layer `L3A` (Angular Entity Forms, Overlays, Record Inspector Drawer & Grid Master-Detail Form Contribution Driver)** — **Zero Explorer routing dependencies. Powers all 562+ generated Angular forms, 174 custom `*Extended` forms, ~100 compiled `BaseFormPanel` Form Contributions, and live Form Contributions mounted inside Grid Master-Detail rows (for both Views and Queries!).**

![Live BizApps Form Contribution Inside a Grid Row — Franek Abreu expanded to MoreCheese Membership Form Panel via BaseFormDetailContributionDriver](../../../../guides/assets/viewing-and-queries/master-detail-form-contribution.png)

The foundation for rendering and editing MemberJunction entity records in
Angular — and for presenting **any** entity form as a full-page tab, a modal
dialog, a slide-in panel, a floating window, **or an inline Grid Master-Detail tab**, from one set of forms with no
per-surface code and no regeneration.

> **Start with the architecture guide:** [/guides/FORMS_ARCHITECTURE_GUIDE.md](../../../../guides/FORMS_ARCHITECTURE_GUIDE.md)
> — the big picture, how generated/custom/interactive forms coexist, and how to
> use every surface. This README is a quick map of the package.

> **Using these as general-purpose database controls (outside a form)?**
> See **[STANDALONE_USAGE.md](./STANDALONE_USAGE.md)** — `<mj-form-field>`,
> `<mj-entity-form-host>`, the overlay shells, `<mj-explorer-entity-data-grid>`, and
> `<mj-collapsible-panel>` are all data-bindable controls you can drop into any
> Angular component with just a `BaseEntity` and an import of `BaseFormsModule`.

## Record preview styles

Explorer apps get the hover card styles through `@memberjunction/ng-explorer-app/dist/styles.scss`.
If your standalone Angular app uses `@memberjunction/ng-base-forms` without Explorer,
add `@memberjunction/record-preview-core` as a direct dependency at the same MJ version
and include this import once in your global stylesheet.

```scss
@import "@memberjunction/record-preview-core/styles.css";
```

## What's in here

| Area | Key exports | Notes |
|------|-------------|-------|
| **Form base** | `BaseFormComponent`, `BaseFormSectionComponent`, `MjRecordFormContainerComponent`, `MjCollapsiblePanelComponent`, `MjFormFieldComponent` | The form itself + its toolbar/section container. Generated forms extend `BaseFormComponent`. |
| **Form host** | `MjEntityFormHostComponent` (`<mj-entity-form-host>`) | Presentation-agnostic: resolve → load → create → bind → re-emit → teardown. Supports full forms and single sections (`SectionName`). Standard-form switch: `FormMode`, `ShowFormModeSwitch`, `FormModeChange`, `SwitchFormMode()` — see [Standard-form switch](#standard-form-switch). |
| **Overlay shells** | `MjFormDialogComponent`, `MjFormSlideInComponent`, `MjFormWindowComponent` (standalone) | Declarative dialog / slide-in / floating-window around the host. |
| **Imperative API** | `MJFormPresenterService.Open(...)` → `MJFormRef` | One call to open any form on any surface. |
| **Per-instance config** | `EntityFormConfig` + `TAB_/DIALOG_/SLIDEIN_FORM_CONFIG` | Toolbar / related sections / collapsibility / width / record-links. Applied via the form reference — **no regeneration**. |
| **Form resolution** | `FormResolverService` | Picks generated / custom / interactive-override form + variants (cached via `InteractiveFormsEngine`). `FormResolution.standard`, `ResolveStandardForm()` and `HasStandardFormAlternative()` expose the generated form a custom one hides. |
| **Form extension** | `BaseFormPanel` + `<mj-form-panel-slot>` + `<mj-form-contributions>` | Inject custom sections across `header`, `top-area`, `before-fields`, `after-fields`, `after-related`, and `after-everything`; claim a related-entity grid; fill in unbaked `DisplayInForm` relationships. `slot: 'header'` (`SLOT_BANDS` `-3_000_000`) mounts persistently above `.mj-forms-layout-row` across rail switches and is excluded from rail tabs. See [PANELS.md](./PANELS.md) and [`/plans/complete/form-contributions.md`](../../../../plans/complete/form-contributions.md). |
| **Form chrome** | `ResolveFormChrome`, `ResolveInitialChromeActiveGroupKey`, `BaseFormPolicy`, `MJ: Form Chrome Rules` | L0–L4 stack: inclusion, Auto ranker, install overlay, user order. Policy is cosmetics only. Auto layout counts non-More groups against `DEFAULT_AUTO_LEFT_NAV_AT` (`2`), keeping `Details + More` as accordion while `Overview + Details` or `Details + PrimaryRelated` switches to `left-nav`. Saved records open on the Lead group (`IsLead === true`); unsaved records check `UnsavedLeadGroupKey` first and otherwise focus `DETAILS_SECTION_KEY` when Lead is first and Details exists. `DefaultWidthMode` honors `EntityInfo.ConfigurationObject.UI.Form.DefaultWidthMode ?? BaseFormComponent.DefaultWidthMode ?? 'centered'` unless overridden via `UserInfoEngine`. See [Forms Architecture §7d](../../../../guides/FORMS_ARCHITECTURE_GUIDE.md#7d-form-chrome--accordion-left-nav-and-more). |
| **Pluggable toolbar actions** | `BaseFormToolbarAction`, `@RegisterFormToolbarAction`, `RecordLinksToolbarAction`, `ResolveFormToolbarActionsForEntity` | Register toolbar buttons with `EntityScope` (`'*'`, exact entity, glob wildcard, `schema:*`, or array) and lifecycle hooks (`IsApplicable`, `OnInit`, `OnPrewarm`, `OnPinStateChanged`, `OnRecordSaved`, `OnRecordRefreshed`, `OnExecute`, `OnDestroy`). Supports subclassing & prototype-chain metadata inheritance. See [Pluggable toolbar actions](#pluggable-toolbar-actions) and [Forms Architecture §7e](../../../../guides/FORMS_ARCHITECTURE_GUIDE.md#7e-pluggable-form-toolbar-actions-baseformtoolbaraction--registerformtoolbaraction). |
| **Record links & hover cards** | `MjRecordLinksComponent` (`<mj-record-links>`), `MjRecordPreviewPopoverComponent` (`<mj-record-preview-popover>`), `MjRecordPreviewDirective` (`[mjRecordPreview]`) | Bidirectional record links drawer (outbound FKs, inbound related entities, polymorphic links) with pin-aware pre-warming and Sage `LinksSummary` context; hover preview cards on read-mode FK links. See [Forms Architecture §7f](../../../../guides/FORMS_ARCHITECTURE_GUIDE.md#7f-bidirectional-record-links-mj-record-links--hover-preview-cards-mj-record-preview-popover). |
| **Time-travel version preview** | `MjRecordFormContainerComponent` (`ActiveVersionPreview`, `OnPreviewVersionSelected`, `OnStepVersionPreview`, `OnExitVersionPreview`), `FormSlotCoordinator.VersionPreviewChanged$` | Rehydrates historical `FullRecordJSON` + `ChangesJSON` snapshots directly inside the form with a top Time-Travel Scrubber Bar and changed-field jump chips. See [Forms Architecture §7g](../../../../guides/FORMS_ARCHITECTURE_GUIDE.md#7g-in-form-time-travel-version-preview--record-changes-activity-sparkline). |
| **New-record defaults** | `BaseFormComponent.NewRecordValues` / `NewRecordValuesForJoinFields` | Related grids copy every join field onto the child. Explorer persists them as `/record/:entity/new?NewRecordValues=...`. |
| **Duplicate check at entry** | `DuplicateEntryCheckController`, `DuplicateEntryCheckSession`, `BaseFormComponent.CheckDuplicateEntry` | Flags existing records that may duplicate a new record while it is being typed. See [Duplicate check at entry](#duplicate-check-at-entry). |
| **Folded IS-A subtype sections** | `MjFoldedSubtypeSectionComponent` (`<mj-folded-subtype-section>`), `EntitySubtypeUIDriverBase` | When `Entity.SubtypeSelector` sets `FoldIntoForm: true`, renders the resolved IS-A child's own fields (or its `UIDriver` component) inline as soon as a type is picked — including before first save. |
| **Notes & suggestions** | `MjRecordCommentsComponent` (`<mj-record-comments>`), `MjCommentCardDriverHostComponent`, `FieldSuggestionCardComponent`, `FormRecordCommentsCoordinatorService` | Unified **Notes & suggestions** drawer, field popover, and inline tab surface (`Mode="inline"`) with per-type field badges, type filter pills, dynamic `UIDriverClass` cards, and one-click `Field Suggestion` Accept / Reject / Discuss. |
| **Record inspector drawer** | `RichRecordInspectorDrawerComponent` (`<mj-rich-record-inspector-drawer>`), `LoadRichRecordInspectorDrawer()` | Zero-cycle record inspector driver implementing `BaseRecordDrawerDriver` (`RECORD_DRAWER_DRIVER_KEY`) with `BaseEntity` hydration, Prev/`Next` (`j`/`k`) stepping, and four accessible tabs: Summary/Quick Edit (`<mj-form-field>`), inline Comments & Suggestions (`Mode="inline"`), embedded Change History (`[Embedded]="true"`), and embedded Tags (`[Embedded]="true"`). |

## Quick start

```typescript
import { MJFormPresenterService, DIALOG_FORM_CONFIG } from '@memberjunction/ng-base-forms';

const ref = this.forms.Open({
  EntityName: 'MJ: AI Agents',
  RecordId: id,                      // omit → new record
  Presentation: 'slide-in',          // 'dialog' | 'slide-in' | 'window'
  Config: { ShowRelatedEntities: false },
});
const saved = await ref.AfterSaved(); // BaseEntity | null
```

```html
<mj-form-dialog [EntityName]="'Users'" [RecordID]="id"
  [(Visible)]="show" (Saved)="onSaved($event)"></mj-form-dialog>
```

## Standard-form switch

A custom class form registered at a higher priority, or an active interactive
override (`EntityFormOverride`), hides the CodeGen-generated form for its
entity. Before MJ#4755 the generated form was unreachable — even a hand-built
record URL resolved to the custom form — and an entity whose custom form only
handles existing records had no way to create one.

`<mj-entity-form-host>` now shows a slim "Open standard form" / "Back to custom
view" strip whenever a custom form hides the generated one. Entities whose only
registration is the generated form (the common case) get no strip.

| Member | Kind | Purpose |
|---|---|---|
| `FormMode: EntityFormMode` | `@Input` | `'default'` (the resolver's normal pick) or `'standard'` (the generated form). A change after the view initializes reloads the form and does **not** emit `FormModeChange`. If the entity has no standard form, the host falls back to the default and logs. |
| `ShowFormModeSwitch = true` | `@Input` | Set `false` to hide the strip; `FormMode` is still honoured. |
| `FormModeChange: EventEmitter<EntityFormMode>` | `@Output` | Emits when the mode changes from inside the host — the strip, `SwitchFormMode()`, or picking an interactive variant (which returns to `'default'`) — so the surface can persist it. |
| `SwitchFormMode(mode): boolean` | method | Switch programmatically. Returns `false` when refused (see below), `true` otherwise (including when already in `mode`). |

**What "standard" means.** The standard form is the **lowest-priority**
`BaseFormComponent` registration for the entity
(`FormResolverService.ResolveStandardForm`). CodeGen registers its form with no
explicit priority, and a custom form either declares a higher one or extends the
generated class (so it registers later and gets a higher auto priority).
`HasStandardFormAlternative(resolution)` is true only when that form exists and
is not the one already mounted.

**Unsaved work is never discarded.** A switch remounts the form, so the host
refuses it — returning `false` and emitting a `warning` `Notification` — when:

- a **saved** record is dirty (`record.IsSaved && record.Dirty`), or
- the form holds unsaved work outside the record's own fields
  (`BaseFormComponent.HasUnsavedChangesBeyondRecord`: pending related-record
  edits/deletes or `HasAdditionalUnsavedChanges`), for new and saved records alike.

**A new record keeps its values.** An unsaved new record (with no other pending
work) switches freely: the live record instance is carried into the other form,
so fields already typed survive the switch.

**Permissions are unchanged.** The standard form enforces the same entity
permissions as any other form; switching grants nothing.

**In Explorer** the mode lives in the record tab's `form` query param
(`?form=standard`), which is the source of truth. `NavigationOptions.formMode`,
a `?form=standard` deep link, back/forward and tab re-focus all reach the
mounted record through `OnQueryParamsChanged`, which switches via
`SwitchFormMode` (so the unsaved-work guard still applies; a refused switch
writes the on-screen mode back to the URL). A strip switch writes the param
back, so the URL records the requested mode, and a record URL without `form`
means the default form. (When the entity has no standard form, the host falls
back to the default form even if `form=standard` is requested.)

## Pluggable toolbar actions

Toolbar buttons in `<mj-form-toolbar>` are extensible through **`BaseFormToolbarAction`** and **`@RegisterFormToolbarAction(metadata, priority?)`**.

### 1. Registering a new toolbar action

```typescript
import {
  BaseFormToolbarAction,
  RegisterFormToolbarAction,
  type FormToolbarActionLifecycleContext,
} from '@memberjunction/ng-base-forms';

@RegisterFormToolbarAction({
  Key: 'audit-verify',
  MenuLabel: 'Verify Record',
  Tooltip: 'Run verification checks',
  Icon: 'fa-solid fa-circle-check',
  EntityScope: ['MJ_BizApps_Common: People', 'MJ_BizApps_Orders:*'], // '*', exact name, glob, 'schema:x', or string[]
  Order: 50,
  Pinnable: true,
  Mode: 'action', // 'action' | 'toggle-drawer'
})
export class VerifyRecordToolbarAction extends BaseFormToolbarAction {
  public override async OnPrewarm(ctx: FormToolbarActionLifecycleContext): Promise<void> {
    if (!ctx.IsPinned) return; // Avoid background queries unless pinned to the toolbar
    ctx.SetBadge('✓');
    ctx.RequestChangeDetection();
  }

  public override async OnExecute(ctx: FormToolbarActionLifecycleContext): Promise<void> {
    // Handle button click
  }
}
```

### 2. Subclassing & overriding an existing toolbar button

You can subclass an existing toolbar action plugin (such as `RecordLinksToolbarAction`) to override it either globally (`EntityScope: '*'`) or for specific entities.

- **Prototype metadata inheritance**: `ResolveFormToolbarActionsForEntity` walks the prototype chain and merges ancestor registration metadata (`{ ...ancestorMetadata, ...childMetadata }`). You only need to declare the properties you are overriding (`Key`, `Icon`, `Order`, `Pinnable`, and `Mode` are inherited automatically).
- **3-tier winner resolution per `Key`**:
  1. A subclass (`Sub.prototype instanceof Super`) always overrides its superclass.
  2. An entity-specific `EntityScope` overrides a global (`'*'`) scope of equal priority.
  3. Higher ClassFactory `Priority` wins.

```typescript
import {
  RecordLinksToolbarAction,
  RegisterFormToolbarAction,
} from '@memberjunction/ng-base-forms';

@RegisterFormToolbarAction({
  EntityScope: 'MJ_BizApps_Common: People',
  MenuLabel: 'Person Graph',
})
export class PersonLinksToolbarAction extends RecordLinksToolbarAction {
  // Inherits Key: 'links', Icon, Order, Pinnable, and Mode from RecordLinksToolbarAction
}
```

## Declarative Record Links (`[mjRecordLink]` & `<mj-record-link>`)

Any custom form header, `BaseFormPanel`, or dashboard widget can attach MemberJunction's full record-linking UX (hover-intent `<mj-record-preview-popover>`, inline Quick Edit with live propagation back to virtual display fields on `Record`, standard + polymorphic FK resolution, and click/Ctrl+Click `FormNavigationEvent` navigation) using `[mjRecordLink]` or `<mj-record-link>`:

### 1. Field-Driven Mode (`[mjRecordLink]="Record" FieldName="..."`)

Resolves the target entity, primary key, and companion virtual display column (e.g., `CurrentOrganizationName`) directly from `Record.EntityInfo.Fields` metadata (supporting both standard `RelatedEntity` FKs and polymorphic `EntityIDFieldName` pairs):

```html
<button
  type="button"
  class="biz-hero__stat-val"
  [mjRecordLink]="Record"
  FieldName="CurrentOrganizationID"
  (Navigate)="Navigate.emit($event)">
  {{ Record.CurrentOrganizationName }}
</button>
```

### 2. Direct Mode (`mjRecordLink [EntityName]="..." [RecordID]="..."`)

Use when linking from a custom projection, DTO, or list row where no `BaseEntity` field metadata is involved:

```html
<button
  type="button"
  mjRecordLink
  [EntityName]="'MJ_BizApps_Common: People'"
  [RecordID]="row.PersonID"
  [DisplayName]="row.PersonName"
  (Navigate)="Navigate.emit($event)">
  {{ row.PersonName }}
</button>
```

### 3. Ready-Made `<mj-record-link>` Component

Renders an inline hyperlink, pill chip (`Variant="chip"`), or link box (`Variant="box"`) and automatically resolves the target record's display name via `GetEntityRecordName` when `DisplayName` is omitted:

```html
<mj-record-link
  [Record]="Record"
  FieldName="CurrentOrganizationID"
  Variant="chip"
  (Navigate)="Navigate.emit($event)">
</mj-record-link>
```

### 4. Pluggable Hover Preview Card (`MjRecordPreviewPopoverComponent` & `@RegisterClass`)

The singleton `MjRecordPreviewPopoverService` mounts a single `<mj-record-preview-popover>` at `document.body` featuring the **Option A** UX:
- **Header action micro-cluster**: Copyable compact Record ID (`9FAF60…C577`), Quick Edit (`[✎]`), and Open in New Tab (`[↗]`) sit in the top-right header.
- **Clickable record title**: Clicking the record title (`Mathieu Grantham →`) navigates directly to the record (`Ctrl`/`Cmd`-click or middle-click opens in a new tab), eliminating redundant bottom buttons in Read mode.
- **Auto-spanning wide fields**: Wide values (`Email`, `URL`, `Title`, or values `> 22` characters) automatically span both columns (`grid-column: 1 / -1`) so they never truncate prematurely.
- **Contextual Quick Edit footer & cancellable save event**: Entering Quick Edit reveals a slim `Cancel` / `Save` footer bar and emits `BeforeQuickEditSave` (cancellable via `args.Cancel = true`) and `AfterQuickEditSaved` / `RecordUpdated`.

You can subclass `MjRecordPreviewPopoverComponent` and register your custom preview card with `@RegisterClass` so `MjRecordPreviewPopoverService` instantiates your subclass dynamically via `MJGlobal.Instance.ClassFactory`:

- **Global override (all entities)**: `@RegisterClass(MjRecordPreviewPopoverComponent)`
- **Schema or wildcard override**: `@RegisterClass(MjRecordPreviewPopoverComponent, 'MJ_BizApps_Common:*')` or `@RegisterClass(MjRecordPreviewPopoverComponent, 'schema:mj_bizapps_common')`
- **Entity-specific override**: `@RegisterClass(MjRecordPreviewPopoverComponent, 'MJ_BizApps_Common: People')`

```typescript
import { RegisterClass } from '@memberjunction/global';
import { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import { MjRecordPreviewPopoverComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(MjRecordPreviewPopoverComponent, 'MJ_BizApps_Common: People')
export class CustomPersonPreviewPopoverComponent extends MjRecordPreviewPopoverComponent {
  protected override selectPreviewFields(entityInfo: EntityInfo): EntityFieldInfo[] {
    // Customize which summary fields appear on the People hover card
    return super.selectPreviewFields(entityInfo);
  }
}
```

## Record-Name Display in Forms

Forms need no special code for a record name built from a declared column:

- The declared column is an ordinary view column that the entity marks as its name field, so `EntityInfo.NameField` points to it.
- `BaseEntity.GetRecordName()`, `MjFormToolbarComponent.RecordDisplayName`, `MjRecordFormContainerComponent` and `<mj-record-preview-popover>` read `EntityInfo.NameField` (guarded by `EntityInfo.IsFieldReadableByUser` / `BaseEntity.IsFieldReadableByActiveUser`) and fall back to the primary key when the name field is unreadable or empty.
- Foreign-key controls (`<mj-form-field>`, `<mj-record-link>`) read the host record's `RelatedEntityNameFieldMap` column when present, and otherwise ask `Metadata.GetEntityRecordName()`. A record the user may not read has no name and offers no retry; a lookup that failed offers Retry.

## Duplicate check at entry

While a user fills in a **new, unsaved** record, every form built on `BaseFormComponent` asks the server
whether existing records look like the same thing, and shows a dismissible notice above the form:
**"This may duplicate:"** followed by the matches' names, each opening the existing record in a new
tab. It only flags — it never blocks a save, and saving clears the notice.

- **Turning it on** is server-side configuration, not a form setting: the entity needs an Active
  entity document with `EnableLLMReasoning` on and `ReasoningMode` = `Decision` or
  `DecisionThenPrompt`. Otherwise the server answers `NotConfigured` and the form stops asking about
  that entity for the rest of the session (`DuplicateEntryCheckSession`); `NotAuthorized` does the same.
- **When it runs**: `DUPLICATE_ENTRY_CHECK_DEBOUNCE_MS` (600 ms) after the last field edit, only for a
  user who can read the entity, one check at a time. Edits made meanwhile are checked once, on the
  latest values, after the answer or after `DUPLICATE_ENTRY_CHECK_IN_FLIGHT_LIMIT_MS` (3 s).
- **Budget**: an answer later than `DUPLICATE_ENTRY_CHECK_BUDGET_MS` (1.5 s), or one that newer edits
  have overtaken, is dropped.
- **What is sent**: every field except primary keys and `__mj_*` columns, non-empty scalar values only,
  text cut to `DUPLICATE_ENTRY_CHECK_MAX_FIELD_TEXT_LENGTH` (500) characters
  (`DuplicateEntryCheckValues`).
- **The call**: `BaseFormComponent.CheckDuplicateEntry` sends `GraphQLAIClient.CheckDuplicateEntry`
  (the `CheckDuplicateEntry` mutation). Override it in a form subclass to change how the check is made;
  a provider that is not a GraphQL provider answers `NotConfigured`.

How the server finds and judges the candidates is in the
[Duplicate Management Guide](../../../../guides/DUPLICATE_MANAGEMENT_GUIDE.md#7-the-entry-time-duplicate-check).

## Notes & Suggestions (`<mj-record-comments>` & `FieldSuggestionCardComponent`)

Every saved record form automatically provides threaded conversations and structured comment subtypes (`MJ: Conversations`, `MJ: Comments`, `MJ: Comment Types`, and `MJ: Field Suggestions`) anchored at the **Record**, **Field**, **Section**, **Group (Left-Nav Tab)**, or **Contribution** level:

- **Form Toolbar Action (`RecordCommentsToolbarAction`, key `'comments'`, label `'Notes & suggestions'`)**: Displays the total open note + pending field-suggestion count across the record and toggles the slide-over **Notes & suggestions** drawer.
- **Per-Type Field Triggers & Badges (`<mj-form-field>`)**: Shows separate inline badges for open plain notes and pending `MJ: Field Suggestions` (or a hover trigger to start a thread), opening the anchored popover pre-filtered to that comment type. Fields with open notes or suggestions are never collapsed away as empty in read mode.
- **Dynamic `UIDriverClass` Cards (`<mj-comment-card-driver-host>` & `FieldSuggestionCardComponent`)**: Plain comments render with the standard threaded card, whereas comment types declaring a `UIDriverClass` (such as `FieldSuggestionCardComponent`, registered via `@RegisterClass(EntitySubtypeUIDriverBase, 'FieldSuggestionCardComponent')`) render specialized cards with ghost value diffs, **Accept** (reloading the clean record into the form), **Reject**, and on-demand **Discuss**.
- **Section & Left-Nav Rail Rollup (`<mj-collapsible-panel>`, `<mj-record-form-container>`, `FormSectionIndicators`)**: Open counts roll up into section header chips and left-nav group badges. Clicking any anchor chip in the drawer or popover expands the target group/section, scrolls the field into view, and pulses it.
- **RLS & FLS Security + `Comment Mention` Notifications**: Enforces Row-Level Security and Field-Level Security across all IS-A views (`MJ: Conversations`, `MJ: Comments`, `MJ: Field Suggestions`, `MJ: Conversation Details`) and dispatches `Comment Mention` notifications via `MJ: User Notifications` on `@mention` only to users permitted to read both the record and the anchored/referenced fields, complete with deep-link anchor payloads (`conversationId`, `conversationDetailId`, `anchorType`, `anchorKey`, `suggestionId`).
- **Unified `@User` / `@Agent` Comment Composer (`unified-comment-composer/`)**: Exports `comment-composer.component.ts`, `comment-mention-text.component.ts`, and `comment-mention-tokens.ts` for shared `@User` and `@Agent` mention authoring and rendering across record forms, MJ Docs, MJ Sheets, and MJ Slides.

## Cross-Framework `L0 → L5` Forms Stack & Grid Master-Detail Form Contributions

`@memberjunction/ng-base-forms` (`L3A`) is part of MemberJunction's unified `L0 → L5` Forms architecture:

- **Shared Headless Kernel:** Pure schema, placement, cancelable events, and Declarative Form Contributions live in [`@memberjunction/forms-core`](../../../UI/forms-core/README.md) (`L0`) and [`@memberjunction/entity-forms-core`](../../../UI/entity-forms-core/README.md) (`L2`), powering Angular (`ng-base-forms`), React ([`@memberjunction/forms-react`](../../../UI/forms-react/README.md)), and Svelte ([`@memberjunction/forms-svelte`](../../../UI/forms-svelte/README.md)) without breaking any of the 562+ generated Angular forms.
- **Zero-Cycle Grid Master-Detail Form Contributions (`AngularFormDetailContributionDriver`):** Mirrors the proven `BaseRecordDrawerDriver` pattern — registers `BaseFormDetailContributionDriver` (`FORM_DETAIL_CONTRIBUTION_DRIVER_KEY` from `@memberjunction/viewing-core`) so `@memberjunction/ng-data-viewer` can mount any eligible compiled `BaseFormPanel` or metadata Form Contribution inside expanded Grid rows on both **User Views** and **`entityAnchor`-keyed Queries**, automatically forwarding `OnFormNavigate` and `SetSectionRowCount` tab badges while setting `FormContext.EmbeddedInDetailRow = true`.

## Related Guides

- **Architecture (read first):** [/guides/FORMS_ARCHITECTURE_GUIDE.md](../../../../guides/FORMS_ARCHITECTURE_GUIDE.md)
- **Viewing System & Grid Master-Detail Form Contributions:** [/guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md](../../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)
- **Queries & Query-Row Form Contributions (`entityAnchor`):** [/guides/QUERIES_AND_DISPLAY_GUIDE.md](../../../../guides/QUERIES_AND_DISPLAY_GUIDE.md)
- **Sibling Cross-Framework Forms Packages:** [`@memberjunction/forms-core`](../../../UI/forms-core/README.md) (`L0`) · [`@memberjunction/entity-forms-core`](../../../UI/entity-forms-core/README.md) (`L2`) · [`@memberjunction/forms-react`](../../../UI/forms-react/README.md) (`L2R`) · [`@memberjunction/forms-svelte`](../../../UI/forms-svelte/README.md) (`L2S`)
- **Duplicate detection, the entry-time check and merging:** [/guides/DUPLICATE_MANAGEMENT_GUIDE.md](../../../../guides/DUPLICATE_MANAGEMENT_GUIDE.md)
- **Anchored Conversations & Record Commenting:** [/guides/ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md](../../../../guides/ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md)
- **MJ Docs, Comments & Notes Guide:** [/guides/MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md](../../../../guides/MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md)
- **Docs, Slides & Sheets Architecture:** [/guides/DOCS_SLIDES_SHEETS_ARCHITECTURE.md](../../../../guides/DOCS_SLIDES_SHEETS_ARCHITECTURE.md)
- **Inject custom sections into a form:** [PANELS.md](./PANELS.md)
- **Form chrome (rail / More / inclusion):** [Forms Architecture §7d](../../../../guides/FORMS_ARCHITECTURE_GUIDE.md#7d-form-chrome--accordion-left-nav-and-more)
- **Pluggable toolbar actions & Record Links:** [Forms Architecture §7e–§7g](../../../../guides/FORMS_ARCHITECTURE_GUIDE.md#7e-pluggable-form-toolbar-actions-baseformtoolbaraction--registerformtoolbaraction)
- **Custom-form override + toolbar pattern:** [packages/Angular/CLAUDE.md](../../CLAUDE.md)
