# @memberjunction/ng-ui-components

Reusable, **standalone** Angular UI components for MemberJunction applications — the house UI kit. Every component is token-driven (`--mj-*` design tokens from `_tokens.scss`), dark-mode safe by construction, and keyboard/ARIA accessible.

**The rule for consuming apps: check here before building.** If a control, layout region, overlay, or pattern exists in this package, use it. Hand-rolling an app-prefixed equivalent (a bespoke button, chip, empty state, dialog…) creates divergence this package exists to eliminate. If what you need doesn't exist, propose it — generic components belong here; app-domain components belong in the app's shared package.

## Installation & usage

The package ships standalone components — no NgModule required (the one exception is `MJAccordionModule`, a convenience bundle). Import the symbols you use directly:

```typescript
import { MJButtonDirective, MJEmptyStateComponent, MJDialogComponent } from '@memberjunction/ng-ui-components';

@Component({
  standalone: true,
  imports: [MJButtonDirective, MJEmptyStateComponent, MJDialogComponent],
  ...
})
```

Dependencies: `@angular/cdk` (overlays) and `angular-split` (splitter) come along as package dependencies; `@angular/common`, `@angular/core`, and `rxjs` are peers.

## Styling model — read this once

Components attach styles one of three ways, and one of them needs host cooperation:

1. **Inline `styles` in the component** (most components) — nothing to do.
2. **`styleUrls` compiled into the component** (`page-header`, `slide-panel`) — nothing to do.
3. **Global stylesheets shipped as assets** — the form controls, card-grid, and overlay chrome (`button`, `dialog`, `dropdown`, `combobox`, `input`, `datepicker`, `splitter`, `accordion`, `window`, `chip`, `switch`/`progress`, `tabs`, `card-grid`) ship their `.scss` to `dist` and expect the **host application** to import them globally.

**If your app runs inside MJ Explorer (`explorer-app`), category 3 is already handled** — the shell imports all of them. A standalone host must add these to its global stylesheet:

```scss
@import '@memberjunction/ng-ui-components/dist/lib/button/button';
@import '@memberjunction/ng-ui-components/dist/lib/dialog/dialog';
@import '@memberjunction/ng-ui-components/dist/lib/dropdown/dropdown';
@import '@memberjunction/ng-ui-components/dist/lib/combobox/combobox';
@import '@memberjunction/ng-ui-components/dist/lib/input/input';
@import '@memberjunction/ng-ui-components/dist/lib/input/input-switch-progress';
@import '@memberjunction/ng-ui-components/dist/lib/input/chip';
@import '@memberjunction/ng-ui-components/dist/lib/datepicker/datepicker';
@import '@memberjunction/ng-ui-components/dist/lib/splitter/splitter';
@import '@memberjunction/ng-ui-components/dist/lib/accordion/accordion';
@import '@memberjunction/ng-ui-components/dist/lib/window/window';
@import '@memberjunction/ng-ui-components/dist/lib/tabs/tabs';
@import '@memberjunction/ng-ui-components/dist/lib/card-grid/card-grid';
```

`tabs` is the shared `.mj-tabs*` chrome consumed by BOTH `mj-workspace-tab-strip` (this package) and `mj-tabstrip` (`@memberjunction/ng-tabstrip`) — without it either strip renders as unstyled divs, so a standalone host using tab strips must include it.

All colors resolve through `--mj-*` semantic tokens, so light/dark theming requires zero component-level work.

## Forms integration

`mj-combobox`, `mj-dropdown`, `mj-datepicker`, `mj-numeric-input`, and `mj-switch` all implement `ControlValueAccessor` — they work with `[(ngModel)]` and reactive forms, including `setDisabledState`.

## Accessible names — one contract across every control

`mj-combobox`, `mj-dropdown`, `mj-datepicker`, `mj-numeric-input`, `mj-page-search` and `mj-switch` share four optional inputs, from `MJNamedControlBase`. **Name every one of them**: without a name a control announces as its role and state alone — "combobox, collapsed", "switch, on" — which fails WCAG 2.1 4.1.2 (Name, Role, Value).

| input | for |
|---|---|
| **`AriaLabelledBy`** | the id of a **visible** label — the preferred wiring when one exists |
| `AriaLabel` | when no visible label exists |
| `AriaDescribedBy` | hint and error text |
| `InputId` | an id on the focusable element, so other markup can reference it |

Three things hold across all six:

- **Absent beats empty** — an unset input renders no attribute at all. `aria-label=""` is worse than nothing, because an explicitly empty name overrides every other naming source.
- **The name reaches the whole control** — the popup listbox, the calendar grid, the filter box, the toggle and clear buttons all take their name from the same source, so a form with six filterable dropdowns does not present six identical "Filter options" boxes. Under `AriaLabelledBy` this works through an `aria-labelledby` id list, the only mechanism that can compose a fixed word with a visible label's own text.
- **`InputId` is a `<label for>` target wherever the focusable element is labelable** — the four input-backed controls (`mj-combobox`, `mj-datepicker`, `mj-numeric-input`, `mj-page-search`) and `mj-switch`, whose `<button>` is labelable too and gains click-to-focus from it. The exception is **`mj-dropdown`**, whose trigger is a `div[role=combobox]`: `label[for]` does not associate with it, so the visible-label path there is `AriaLabelledBy`.

**A control that renders with no accessible name warns in dev mode** (`WarnIfUnnamed`, alongside the existing `mjButton` and `mjClickable` guards) and is silent in production. It fires when the name would be genuinely empty — including an `aria-labelledby` whose ids resolve to nothing, which names the control no better than no attribute at all. A `placeholder` does **not** count as a name for a form control, since it disappears the moment the user types; `mj-page-search` is the one control that opts into counting it, because its placeholder is the caller's statement of what the box searches.

## Screen reader announcements (`MJAnnouncerService`)

`MJAnnouncerService` is one shared live region for the whole app, built on `@angular/cdk/a11y`'s `LiveAnnouncer`, so a component does not need its own live-region markup:

```typescript
private announcer = inject(MJAnnouncerService);
void this.announcer.Announce('Moved card to position 2 of 4');
```

Announcements are `polite` unless you pass `'assertive'`. Messages sent close together are queued and each is announced in turn; an assertive one goes ahead of the polite ones waiting.

For a value that changes quickly, such as a position while reordering or a result count while typing, use `AnnounceLatest(key, message)`. A newer message with the same key replaces one still waiting, so the user hears where things ended up and not every step on the way:

```typescript
void this.announcer.AnnounceLatest('card-grid-reorder', 'Moved card to position 4 of 4');
```

Two limits. Code that calls CDK's `LiveAnnouncer` directly shares the same region and can cut a message short, so send announcements through this service. And a message announced while an `mj-dialog` is open may not be read: the live region sits outside the dialog, and screen readers can ignore content outside an open modal. `mj-layer` does not have this limit.

---

# Component catalog

## Controls

### `button[mjButton]` / `a[mjButton]` — MJButtonDirective
Attribute directive that styles a **native** button or anchor. Variants: `primary | secondary (default) | outline | flat | danger | icon | success | warning`. Sizes: `sm | md (default) | lg`. Shapes: `default | circle`. Layout & state: `[FullWidth]` (`width: 100%`), `[Disabled]` (sets `aria-disabled="true"`, `tabindex="-1"`, and blocks pointer/keyboard activation on `a[mjButton]`; forwards to `disabled` on `<button>` without clobbering native `[disabled]`), `[Toggleable]` + `[(Selected)]` (sets `aria-pressed`). Dev-mode warns when an `icon` or `circle` button lacks an accessible name; pass `AriaLabel`. Themeable via Tier 3 `--mj-button-*` CSS custom properties (`button.scss`, unset on `:root` per `plans/ui-foundation/NAMING.md`).

```html
<button mjButton Variant="primary" (click)="save()">Save</button>
<button mjButton Variant="icon" AriaLabel="Remove" (click)="remove()"><i class="fa-solid fa-xmark"></i></button>
<button mjButton Variant="flat" [Toggleable]="true" [(Selected)]="isActive">Toggle</button>
<a mjButton Variant="outline" [href]="reportUrl" [Disabled]="!canExport" FullWidth>Export report</a>
```

### `mj-combobox` — MJComboboxComponent
Editable text-input combobox (CDK overlay): type-to-filter, keyboard nav, optional custom values (`[AllowCustom]`). Inputs: `Data`, `TextField`, `ValueField`, `ValuePrimitive`, `Filterable` (default true), `Placeholder`, `Disabled`, plus the four naming inputs above. Outputs: `ValueChange`, `FilterChange`. Custom item template via `<ng-template #mjComboboxItem>`.

`role="combobox"` and its state attributes (`aria-expanded`, `aria-controls`, `aria-activedescendant`) sit on the **input** — the element that takes focus — not on the wrapper. The toggle and clear buttons take their names from the combobox's own name.

```html
<mj-combobox AriaLabel="Category" [Data]="categories" TextField="text" ValueField="value"
             [(ngModel)]="selected" [ValuePrimitive]="true" [AllowCustom]="true" />
```

### `mj-dropdown` — MJDropdownComponent
Non-editable select (CDK overlay) with optional in-panel filter (`[Filterable]`, default false) and `DefaultItem` clear option. Same `Data`/`TextField`/`ValueField`/`ValuePrimitive` contract as combobox. Custom item template via `<ng-template #mjDropdownItem>`. Tab in an open panel closes it, puts focus back on the field, and leaves the key to the browser, so Tab moves on from the field.

**Give every dropdown an accessible name** — see [Accessible names](#accessible-names--one-contract-across-every-control). The trigger is a `div[role=combobox]`, so `<label for>` neither names nor focuses it: the visible-label path here is `AriaLabelledBy`, not `InputId`. The name is applied to the popup listbox as well as the trigger, and a filterable panel's filter box takes its name from the same source.

```html
<!-- A visible label already on screen (preferred) -->
<span id="persona-label">Interview persona</span>
<mj-dropdown AriaLabelledBy="persona-label" [Data]="items" TextField="name" ValueField="id"
             [(ngModel)]="selectedId" [ValuePrimitive]="true" />

<!-- No visible label -->
<mj-dropdown AriaLabel="Interview persona" [Data]="items" TextField="name" ValueField="id"
             [(ngModel)]="selectedId" [ValuePrimitive]="true" />
```

### `mj-datepicker` — MJDatepickerComponent
Text input + calendar popup with `Min`/`Max` range disabling and typed-input parsing. Accepts `Date | string | null` through forms; emits `ValueChange: Date | null`. (Display format is currently fixed at `MM/dd/yyyy`.) The toggle button and the calendar grid take their names from the field's own name, so two pickers on one form do not present two grids both called "Calendar". Tab in an open calendar closes it, puts focus back on the field, and leaves the key to the browser, so Tab moves on from the field.

```html
<mj-datepicker AriaLabel="Due date" [(ngModel)]="dueDate" [Min]="minDate" [Max]="maxDate" Placeholder="Select a date" />
```

### `mj-numeric-input` — MJNumericInputComponent
Native number input that clamps to `Min`/`Max`, rounds to `Decimals`, and formats on blur. Value flows through forms only (no separate output).

```html
<mj-numeric-input AriaLabel="Quantity" [(ngModel)]="quantity" [Min]="0" [Max]="100" [Decimals]="2" />
```

### `mj-switch` — MJSwitchComponent
Boolean toggle with `role="switch"`, optional `OnLabel`/`OffLabel`. Name it: `OnLabel`/`OffLabel` render inside the button, so an unnamed switch is named after its own **state** — "Off, switch, off" — and `AriaLabel`/`AriaLabelledBy` is what replaces that with its purpose.

```html
<mj-switch AriaLabel="Email notifications" [(ngModel)]="isEnabled" OnLabel="On" OffLabel="Off" />
```

### `[mjClickable]` — MJClickableDirective
Retrofits a non-semantic element (card, tile, row) into an accessible control: sets `role`, `tabindex`, `aria-label`, and makes Enter/Space fire `(click)`. Pass the accessible name as the attribute value; `role` may be `button` (default) or `link`; `testId` emits `data-testid`.

```html
<div class="app-card" [mjClickable]="app.Name" (click)="open(app)">…</div>
```

### Calendar utilities
`calendar/calendar-utils` exports pure helpers shared with the datepicker: `BuildCalendarWeeks`, `FormatDate`, `FormatDateTime`, `GetMonthYearLabel`, `WEEK_DAYS`, `MONTH_NAMES`.

## Layout & page chrome

The `page-*` family composes into the standard page skeleton:

```html
<mj-page-layout>
  <mj-page-header Title="Agents" Icon="fa-solid fa-robot" Subtitle="Manage your agents">
    <span meta><mj-stat-badge [Count]="filtered" [Total]="total" Label="agents" /></span>
    <div actions><button mjButton variant="primary">New</button></div>
    <div toolbar><mj-page-search [Value]="q" (ValueChange)="q = $event" /></div>
  </mj-page-header>
  <mj-page-body>
    <!-- content; scrolling and the 24px gutter are handled for you -->
  </mj-page-body>
</mj-page-layout>
```

And the left-nav shell variant for multi-section pages:

```html
<mj-page-layout>
  <mj-page-header Title="Admin" Icon="fa-solid fa-gear" />
  <mj-page-body [Flex]="true" [Padding]="false" Direction="row">
    <mj-left-nav [Sections]="sections" [ActiveId]="activeId" (ItemClicked)="go($event)" />
    <mj-left-nav-content [Loading]="loading" [Error]="err">
      <mj-page-header-interior Subtitle="Runtime state">
        <div actions><button mjButton size="sm">+ Add</button></div>
      </mj-page-header-interior>
      <mj-page-body-interior><!-- sub-page content --></mj-page-body-interior>
    </mj-left-nav-content>
  </mj-page-body>
</mj-page-layout>
```

### `mj-page-layout` — outer shell
Flex-column, full-height, `overflow:hidden`, page background. No inputs.

### `mj-page-header` — page chrome band
Inputs: `Title`, `Icon`, `Subtitle`. Slots: `[meta]` (badges under the title), `[actions]` (right-aligned), `[toolbar]` (secondary row).

### `mj-page-body` — scrolling body region
Inputs: `Padding` (default true; false removes the gutter), `Flex` (default false), `Direction: 'row' | 'column'` (row stacks to column at ≤700px).

### `mj-page-header-interior` / `mj-page-body-interior`
The same pair for **sub-pages inside a left-nav shell** — card-like chrome, responsive padding. Header-interior adds `Role`/`AriaLabel` inputs and the same three slots.

### `mj-left-nav` / `mj-left-nav-content` — MJLeftNavComponent
Canonical left rail: sections, flat + tree items (badges, descriptions, disabled), off-canvas drawer at ≤700px. Inputs: `Sections: MJLeftNavSection[]`, `ActiveId`, `ExpandedIds`, `Width` (240), `MobileTitle`, `IconOnly` (per-item tooltips + accessible names for an externally-narrowed rail). Outputs: `ItemClicked`, `ItemToggled`. Slots: `[header]`, `[footer]`. Pair with `mj-left-nav-content`, which provides `Loading`/`Error` states and hides (not destroys) content while busy.

**Desktop collapse (opt-in):** set `[Collapsible]="true"` and bind `[(Collapsed)]` — the rail renders a locked-position double-angle toggle chip and, when collapsed, becomes a `CollapsedWidth` (60px) icons-only strip: labels visually hidden but kept in the a11y tree, section labels folded to divider lines, badges docked on the icon corner, item tooltips auto-enabled. The component owns presentation only — the consumer owns + persists the state (same split as `ExpandedIds`). Desktop-only; the ≤700px drawer is unaffected. There is deliberately no hover-to-peek.

```html
<mj-left-nav [Sections]="sections" [ActiveId]="activeId" [Collapsible]="true"
             [(Collapsed)]="railCollapsed" (CollapsedChange)="persist($event)" />
```

Collapsing a rail whose content is richer than a flat icon list:

| Content | Collapsed behavior |
|---|---|
| **Tree sections** (`item.children`) | Fold to top-level items only — no chevrons, no indentation, children hidden. A top-level item paints active (`aria-current="true"`) when the active item is one of its descendants, so the rail still shows where you are. `ExpandedIds` is untouched, so the tree returns exactly as the user left it on expand. |
| **Items with no `icon`** | Render an uppercase monogram from the label, so an item never collapses to a blank-but-clickable button. |
| **`[header]` / `[footer]` slots** | **Yours to handle.** The rail can't restyle projected content, so a wide header overflows a 60px strip — bind the same collapsed flag in your consumer and project a compact variant. |

### `mj-tab-nav` — MJTabNavComponent
Data-driven tab strip. `Tabs: TabConfig[]` (`key`, `label`, `icon?`, `badge?`, `badgeVariant?: 'default'|'error'|'warning'|'success'`), `ActiveKey`, `(TabChange)` emits the key.

### `mjTabList` — MJTabListDirective
The ARIA tabs keyboard contract, shared by every MJ tab strip. Apply to the element holding the tabs; mark each tab `role="tab"` and keep `aria-selected` truthful. Owns `role="tablist"`, the roving `tabindex` (one stop per strip), Arrow/Home/End navigation with focus-follows-selection, Enter/Space activation, and Delete/Backspace close. Emits `(TabActivateRequested)` / `(TabCloseRequested)` with the tab's index in the full list plus the element, so index-addressed and id-addressed hosts both map it onto their own model. Skips `display:none` tabs; leaves keys alone inside editable content.

### `mj-workspace-card` / `mj-workspace-tab-strip` — MJWorkspaceCardComponent, MJWorkspaceTabStripComponent
The **workspace** pattern: a screen where the user builds several drafts in parallel, each in a browser-style tab (open, switch, drag-reorder via CDK, close, dirty-dot, rejected/complete states). `MJWorkspaceTabStore<TState>` is the pure state machine (open-activates-existing, neighbour activation on close, reorder, lifecycle + dirty tracking — exhaustively unit-tested); `mj-workspace-tab-strip` is dumb presentation over it (renders tabs, emits intent); `mj-workspace-card` is the slotted frame — card surface, tab-strip row, `[workspaceHeader]` identity band, a single scrolling body (default slot), and an opt-in standardized footer (`ShowFooter`: primary confirm + save-as-draft + discard, only the labels vary; `[workspaceFooterNote]` caption slot). Tabs carry an opaque `State` the host owns — no app types in the framework. v1 is session-scoped (no DB persistence).

The card is a **query container** (`container-type: size`): size content inside it with `cqh`/`cqw`, never `vh`/`vw` (viewport units break the moment the card sits in a split or a smaller pane).

```html
<mj-workspace-card [Tabs]="store.Tabs" [ActiveId]="store.ActiveId" NewTabLabel="New entry"
    [ShowFooter]="true" ConfirmLabel="Create entry"
    (TabSelected)="store.Activate($event)" (TabClosed)="onClose($event)"
    (NewTabRequested)="openBlank()" (TabReordered)="store.Reorder($event.previousIndex, $event.currentIndex)"
    (Confirm)="create()" (SaveDraft)="keep()" (Discard)="discard()">
  <div workspaceHeader><!-- per-workshop identity badges --></div>
  <!-- the workshop's form/body -->
</mj-workspace-card>
```

### `mjTip` — MJWorkspaceTipDirective
Delayed (~450ms still-pointer), non-interactive, token-themed hover tooltip that by default shows only when the host is truncated (`scrollWidth > clientWidth`); `mjTipAlways` forces it for hosts whose truncation can't be measured (a native `<select>`). Used by the workspace tab strip for full labels on capped tabs.

### `mj-page-search` — MJPageSearchComponent
Compact toolbar search input. `Placeholder`, `Value`, `Icon`, plus the four naming inputs above; `(ValueChange)` on input. The placeholder is the name of last resort — it is what the name computation falls back to, and it disappears the moment the user types — so pass `AriaLabel` for a name that survives having text in the box.

```html
<mj-page-search AriaLabel="Search templates" Placeholder="Search templates..."
                [Value]="q" (ValueChange)="q = $event" />
```

### `mj-slide-panel` — MjSlidePanelComponent
Chrome-only slide-in panel from the right (resizable) or centered dialog (`Mode: 'slide' | 'dialog'`). Inputs include `Title`, `Visible`, `Resizable`, `MinWidthPx`, `MaxWidthRatio`, `WidthPx`, and a `CanClose` guard callback. Outputs: `Closed`, `WidthChanged`. Dialog-mode body projects into `[dialog-content]`.

### `mj-split-pane` — MJSplitPaneComponent
Accessible two-pane resizable split container wrapping `angular-split`. Enforces WAI-ARIA `role="separator"` attributes (`aria-orientation`, `aria-valuenow`, `aria-valuemin`, `aria-valuemax`, `aria-label`), keyboard resizing (`Arrow` ±16, `Shift+Arrow` ±48, `Home`/`End`, `Enter`/`Space` collapse toggle), double-click reset to `DefaultSize`, and semantic `--mj-*` styling.

```html
<mj-split-pane
  Direction="horizontal"
  PrimaryPane="first"
  [PrimarySize]="navWidth"
  [DefaultSize]="280"
  [MinSize]="180"
  [MaxSize]="480"
  [Collapsed]="navCollapsed"
  AriaLabel="Resize navigation panel"
  (ResizeEnd)="onNavWidthSaved($event)"
  (CollapsedChange)="onNavCollapsedChange($event)">
  <div paneFirst>Navigation</div>
  <div paneSecond>Main Content</div>
</mj-split-pane>
```

### Splitter
Legacy wrapper around `angular-split` (`<as-split>` / `<as-split-area>`):

```html
<as-split direction="horizontal">
  <as-split-area [size]="30">Left</as-split-area>
  <as-split-area [size]="70">Right</as-split-area>
</as-split>
```

### `mj-accordion-panel` — MJAccordionPanelComponent (+ directives)
Collapsible panel for grouped content. Inputs: `Title`, `Expanded` (+`ExpandedChange`), `Disabled`, `Variant: 'default'|'primary'|'secondary'`, `Size: 'sm'|'md'`, `Bare` (no border, header background, body fill or row hover fill, for a panel inside a card or a section directly on a page; on a device that can hover, pointing at the title or chevron gives both the brand color), `HeadingLevel: 1–6 | null` (wraps the toggle in a `role="heading"` element with that `aria-level`; null, the default, adds no wrapper), `FlushBody`, `Fill` (consume leftover height). Rich content via structural directives — `*mjAccordionTitle`, `*mjAccordionActions` (rendered outside the toggle button), and `*mjAccordionBody` (**lazy — instantiated on first expand, then kept alive**). Import `MJAccordionModule` to get the panel plus all three directives in one symbol.

```html
<mj-accordion-panel [Expanded]="open" (ExpandedChange)="open = $event">
  <ng-template mjAccordionTitle><i class="fa-solid fa-code"></i> Template Editor</ng-template>
  <ng-template mjAccordionBody><mj-code-editor /></ng-template>
</mj-accordion-panel>
```

Flat mode: `Flat` renders the panel as a plain headed block, the title as a heading over a body that is always open, with no toggle, border or body padding. A panel nested inside a flat panel, or inside the active section of an `mj-accordion-sections`, renders flat automatically, so accordions within accordions become headed blocks. A flat body is instantiated (lazy `mjAccordionBody` included) and, the first time a panel opens this way, it emits `ExpandedChange(true)` the way a click would, so a body that loads its data on first expand still loads. `SectionKey`, `SectionTitle`, `SectionIcon` and `SectionCount` describe the panel to an `mj-accordion-sections` picker; set `SectionTitle` whenever the title template carries badges or extra text, because the fallback is `Title`, then the rendered title text.

### `mj-accordion-sections` — MJAccordionSectionsComponent
The phone presentation of a stack of `mj-accordion-panel`s. Disabled, it renders nothing of its own and the panels behave as accordions. Enabled, it puts an `mj-section-picker` above them (sticky), shows one top-level panel at a time with its accordion chrome gone, and renders panels nested inside that section as flat headed blocks. Top-level means a direct child; a panel inside an `@if` counts and joins or leaves the picker as the condition changes. No breakpoint logic, the caller decides. Inputs: `Enabled`, `ActiveKey` (falls back to the first panel). Output: `ActiveKeyChange`. Give every panel a `SectionKey` so the active section survives panels appearing or disappearing (an unkeyed panel is keyed by position). Not exported from `MJAccordionModule` (it depends on the section picker); import `MJAccordionSectionsComponent` alongside it.

```html
<mj-accordion-sections [Enabled]="IsPhone" [ActiveKey]="phoneSection" (ActiveKeyChange)="phoneSection = $event">
  <mj-accordion-panel SectionKey="input" SectionTitle="Input" SectionIcon="fa-solid fa-comment-dots" [Expanded]="true">…</mj-accordion-panel>
  <mj-accordion-panel SectionKey="history" SectionTitle="Execution History" [SectionCount]="runs.length">…</mj-accordion-panel>
</mj-accordion-sections>
```

## Overlays

### `mj-dialog` — MJDialogComponent
Modal with backdrop, Esc/backdrop close (`Closeable`), body scroll lock. Inputs: `Visible`, `Title`, `Size: 'sm'|'md'|'lg'|'xl'|'auto'` (400/600/800/1000px), `Width`/`Height`/`MinWidth`, `Role: 'dialog'|'alertdialog'`. Output: `Close`. **`Visible` is not two-way** — set it false in your `(Close)` handler. Slots: default body, `mj-dialog-titlebar`, `mj-dialog-actions`. On phones (768px and below) the dialog picks its own presentation from `Size` and `Role` (`PhoneMode`): every `alertdialog`, and `sm` / `auto` dialogs without a `Width`, open as a bottom sheet sized to their content with full-width 44px actions; `md` / `lg` / `xl` and `Width`-set dialogs go full-screen on `100dvh` with the title and actions pinned and safe-area padding. No input changes are needed.

Focus inputs, each on by default:

- `AutoFocus` (default `true`) moves focus into the dialog on open: `[data-autofocus]`, else the first field, else the first body or actions button (never the close button), else the container.
- `TrapFocus` (default `true`) wraps only. The browser moves Tab between stops. Tab on the last stop wraps to the first, and Shift+Tab on the first stop or the container wraps to the last. Only the topmost visible dialog brings a Tab in, and only when it traps focus. Focus in another modal, or in an overlay panel, keeps its Tab. When a dropdown or calendar on the first or last stop hands focus back to its field, the dialog wraps. Stops skip `display: none`, `[hidden]`, `visibility: hidden`, disabled controls, hidden inputs, and `tabindex="-1"`. A `contenteditable` region is a stop unless `contenteditable="false"`. A nested dialog handles its own Tab first.
- `RestoreFocus` (default `true`) returns focus to the element that opened the dialog.
- `AriaLabel` names the dialog when `Title` is empty. A title uses `aria-labelledby` and does not also set `aria-label`.

```html
<mj-dialog [Visible]="show" Title="Confirm" Size="md" (Close)="show = false">
  <p>Are you sure?</p>
  <mj-dialog-actions>
    <button mjButton variant="primary" (click)="confirm()">Yes</button>
    <button mjButton (click)="show = false">No</button>
  </mj-dialog-actions>
</mj-dialog>
```

### `mj-layer` — MJLayerComponent
Overlay primitive for sheets, popovers and menus, and for overlays that open over one another. **`mj-dialog` stays the standard modal dialog**; existing dialogs do not move to `mj-layer`. Inputs: `Open`, `Kind: 'dialog'|'sheet'|'popover'|'menu'`, `Placement` (sheets: `start`, `end`, `bottom`), `Anchor` (element or selector), `Label`, `Modal` (defaults by `Kind`), `Closeable` (can change while open, so `[Closeable]="!saving"` works), `Size: 'sm'|'md'|'lg'|'full'`, `PhonePresentation: 'sheet'|'full-screen'|'anchored'`, `CloseLabel`. Outputs: `BeforeOpen` / `BeforeClose` (set `Cancel = true` to veto), `AfterOpen`, `AfterClose`. **`Open` is not two-way**: set it false in your `(AfterClose)` handler. Slots: `mjLayerHeader`, `mjLayerTitle` (names the layer), `mjLayerBody`, `mjLayerFooter`, `mjLayerClose` (your own close control).

```html
<button mjButton id="filters-btn" (click)="open = true">Filters</button>
<mj-layer [Open]="open" Kind="sheet" Placement="end" Anchor="#filters-btn" (AfterClose)="open = false">
  <div mjLayerHeader><h2 mjLayerTitle>Filters</h2></div>
  <div mjLayerBody>…</div>
</mj-layer>
```

Focus: a layer takes focus when it opens (`data-autofocus` picks the target, and focus you set in `(AfterOpen)` is kept). Tab out of an anchored popover or menu closes it and carries on from its anchor; in a menu, Tab leaves from any item, since arrow keys move between items. Tab stays inside a modal layer, and a popover or menu opened from inside an `mj-dialog` hands Tab back to that dialog. On close, focus returns to whatever had it at open, or to `Anchor` when nothing did or when that element has since been removed, disabled or hidden, unless the user has already moved it elsewhere.

While a modal layer, popover or menu is open, its `Anchor` gets `aria-expanded="true"` and `aria-controls`; both are put back as they were on close. A menu's trigger still needs `aria-haspopup="menu"` from you. A popover or menu anchored to a control inside another layer closes when that layer does.

Content inside `mj-layer` is created with the host and stays mounted while the layer is closed (unlike `mj-dialog`). Wrap anything heavy in `@if (open)`. A layer closes itself on browser back and forward, and emits `AfterClose`. It does not see a router link or a tab switch: set `Open` to false yourself when your view changes.

If you cancel `(BeforeOpen)`, set your own `Open` back to false in that handler. The layer stays closed but your binding still says true, so setting it to true again changes nothing and the layer will not open on the next click.

**Menus.** For an action menu, use [`mj-menu`](#mj-menu): it has `mj-menu-item`, submenus and the `--mj-menu-*` tokens. `Kind="menu"` gives you a `role="menu"` panel that you fill with your own `role="menuitem"` elements; it joins the layer stack and opens as a bottom sheet on a phone. The two do not share tokens or a phone presentation yet.

**Component tokens** ([naming guide](../../../../plans/ui-foundation/NAMING.md)). All are unset by default and fall back to the overlay surface tier:
- **Panel (`layer`)**: `--mj-layer-bg`, `--mj-layer-border` (color only), `--mj-layer-radius`, `--mj-layer-shadow`, `--mj-layer-padding`, `--mj-layer-max-width`
- **Backdrop**: `--mj-layer-backdrop-bg`
- **Phone bottom sheet**: `--mj-layer-sheet-max-width` (the width cap when a layer opens as a bottom sheet on a phone; a desktop `Kind="sheet"` reads `--mj-layer-max-width`)

> A layer renders in an overlay outside your component's DOM, so a token set on an ancestor of `<mj-layer>` (below `body`) does not reach it. Set layer tokens on `:root` or `body`. `--mj-layer-padding` and `--mj-layer-max-width` are not sized yet: a value you set applies to every `Kind` and `Size`.

### `MJLayerService` — the shared overlay stack
Orders open layers, sends Escape to the top one only, and holds the page scroll lock until the last modal closes. `mj-layer` uses it for you. An overlay that renders itself can join with `Register()` / `Unregister()` and keeps managing its own focus. `mj-dialog`, `mj-slide-panel` and `mj-bottom-sheet` do not join yet, so **do not open an `mj-dialog` (or `MJConfirmService`) over an `mj-layer`**: layers render in the browser's top layer, so the dialog draws underneath and Escape closes the layer first. The reverse, an `mj-layer` popover or menu inside an `mj-dialog`, works.

### `MJDialogService` — programmatic dialogs
`Open(settings): MJDialogRef` with `{ title, content: string | Type, actions: [{ text, primary?, themeColor? }], width, … }`. `ref.Result` (Observable) emits the clicked action or `undefined` on dismiss; `ref.Content.instance` exposes a mounted content component; `ref.Close(result?)`.

### `mj-confirm-dialog` — MJConfirmDialogComponent
Purpose-built confirmation on top of `mj-dialog`. Inputs: `[(Visible)]` (two-way), `Type: 'default'|'danger'|'warning'|'info'`, `Title`, `Message`, `DetailMessage`, `ConfirmText`, `CancelText`, `Icon`, `Processing` (spinner + blocks dismissal for async work). Outputs: `Confirmed` (**stays open — you close it when the work finishes**), `Cancelled` (auto-closes). Confirm button is leftmost, per MJ dialog convention. Initial focus goes to the confirm button, except for `Type="danger"`, which opens on Cancel (the least destructive action, per the WAI-ARIA alert dialog pattern), so an Enter pressed as it opens does not delete or discard. `MJConfirmService.ConfirmDelete` gets this too.

### `MJConfirmService` — promise-based confirms
`await Confirm({ message, title?, detail?, type?, … })` → `boolean`, and `ConfirmDelete(...)` which forces danger styling and "Delete". Mounts above `mj-window` (z-index 20000).

```typescript
private confirm = inject(MJConfirmService);
if (await this.confirm.ConfirmDelete({ message: 'Delete this view?', detail: 'Cannot be undone.' })) { … }
```

### `mj-window` — MJWindowComponent
Floating, **non-modal** panel (no backdrop): `Draggable`, `Resizable` (8 handles), `State: 'default' | 'maximized'` with geometry save/restore, `Top`/`Left`/`Width`/`Height`/`MinWidth`/`MinHeight`. Outputs: `Close`, `StateChange`, `Resize`. Methods: `SetPosition`, `SetSize`, `GetWindowElement`. Slots: default body, `mj-window-titlebar`, `mj-window-actions`. `Visible` is not two-way.

### `mj-filter-popover` — MJFilterPopoverComponent
Filter trigger button + CDK popover on desktop, docked bottom-sheet on mobile. Inputs: `Label`, `Icon`, `ActiveCount` (badge), `ShowClearAll`. Output: `ClearAllRequested`. Project your filter UI (dropdowns, chips) as content.

### `mj-menu`
Accessible popup menu built on `@angular/cdk/menu`: `[mjMenuTriggerFor]` (outputs `MenuOpened`, `MenuClosed`), `mj-menu` (inputs `AriaLabel`, `AriaLabelledBy`; warns in dev mode if unnamed), `mj-menu-item` (inputs `Icon`, `Disabled`; output `Triggered`; supports nested submenus via `[mjMenuTriggerFor]`), and `mj-menu-divider` (`role="separator"`). Menu items enforce a 44px minimum height under `@media (pointer: coarse)`.

```html
<button mjButton Variant="icon" AriaLabel="Actions" [mjMenuTriggerFor]="actionsMenu">
  <i class="fa-solid fa-ellipsis-vertical"></i>
</button>
<ng-template #actionsMenu>
  <mj-menu AriaLabel="Actions">
    <mj-menu-item Icon="fa-solid fa-pen" (Triggered)="edit()">Edit</mj-menu-item>
    <mj-menu-divider></mj-menu-divider>
    <mj-menu-item Icon="fa-solid fa-trash" (Triggered)="remove()">Delete</mj-menu-item>
  </mj-menu>
</ng-template>
```

Themeable via unset Tier 3 CSS custom properties:

- **Panel (`menu`)**: `--mj-menu-bg`, `--mj-menu-border`, `--mj-menu-border-width`, `--mj-menu-radius`, `--mj-menu-shadow`, `--mj-menu-padding`, `--mj-menu-min-width`, `--mj-menu-max-width`, `--mj-menu-font-family`
- **Item (`menu-item`)**: `--mj-menu-item-min-height`, `--mj-menu-item-padding`, `--mj-menu-item-radius`, `--mj-menu-item-gap`, `--mj-menu-item-font-size`, `--mj-menu-item-line-height`, `--mj-menu-item-text`, `--mj-menu-item-text-disabled`, `--mj-menu-item-bg-hover`, `--mj-menu-item-bg-focus`, `--mj-menu-item-shadow-focus`, `--mj-menu-item-icon-text`, `--mj-menu-item-icon-size`
- **Divider (`menu-divider`)**: `--mj-menu-divider-border`

> The menu renders in an overlay outside your component's DOM, so tokens set on an ancestor of the trigger (below `body`) do not reach it yet; tokens set on `:root` or `body` still do. Set them on the menu itself: `<mj-menu class="my-menu">` with `.my-menu { --mj-menu-radius: 12px; }` in your component's stylesheet. Tokens on `mj-menu` inherit into its items and divider.
>
> A submenu is its own `mj-menu` in its own overlay, so it does not inherit tokens from the menu that opened it. Put the same class on each submenu's `mj-menu`.
>
> Give `--mj-menu-item-min-height` a length with a unit (`36px`, `2.5rem`). On touch devices it goes into `max(44px, …)`, and `0`, `auto` or `fit-content` make that whole declaration invalid, which drops the 44px floor.

### `mj-bottom-sheet` — MJBottomSheetComponent
Generic mobile bottom sheet: scrim + panel sliding up from the bottom edge with a grab handle. Pure chrome, no breakpoint logic — the caller decides when a sheet is the right presentation. Fully modal: `role="dialog"` + `aria-modal`, focus moves in on open and is **trapped** (Tab/Shift+Tab cycle within), body scroll locks while open, focus returns to the opener on close. Owns enter/exit transitions (class-driven, dismissal animates), Escape, scrim-click close, `prefers-reduced-motion`. Inputs: `[(Visible)]` (two-way), `Title` (optional header), `AriaLabel`. Output: `Closed` (after the exit transition). Sits in the mobile-chrome z band (9998/9999, below `mj-window`); settled open state is `transform: none` so `position: fixed` descendants (dropdowns) aren't displaced.

```html
<mj-bottom-sheet [(Visible)]="sheetOpen" Title="Open Records">
  <div class="rows">…</div>
</mj-bottom-sheet>
```

### `mj-section-picker` — MJSectionPickerComponent
The phone replacement for a section rail, tab strip or icon rail: one full-width 44px button naming the current section (icon, title, error/warning/dirty indicators, row count, chevron) that opens a searchable "Sections" `mj-bottom-sheet` listing every section, first-class `Items` first and then each `Groups` entry under its heading (a form's More folder, say). Pure chrome, no breakpoint logic: the caller decides when a picker is the right presentation and applies the selection itself. Inputs: `Items: SectionPickerItem[]` (`Key`, `Title`, `Icon?`, `Count?`, `ErrorCount?`, `WarningCount?`, `DirtyCount?`), `Groups: SectionPickerGroup[]` (`Title`, `Items`), `ActiveKey` (falls back to the first item), `SheetTitle`, `Searchable`, `SearchPlaceholder`. Output: `ActiveKeyChange` (the sheet closes and the search clears on every pick). Every tap target is 44px. Enter in the search box opens the first match, which is outlined while a search is typed; with no search or no match it does nothing. Enter never reaches a surrounding `<form>`, so a picker inside a form cannot click the form's first button.

```html
@if (IsPhone) {
  <mj-section-picker [Items]="sections" [Groups]="[{ Title: 'More', Items: moreSections }]"
                     [ActiveKey]="activeKey" (ActiveKeyChange)="Activate($event)"></mj-section-picker>
} @else {
  <mj-left-nav …></mj-left-nav>
}
```

## Patterns

### `mj-empty-state` — MJEmptyStateComponent
Placeholder for empty, error, and no-results states. Inputs: `Variant: 'empty'|'no-results'|'success'|'warning'|'error'` (drives default icon and live-region role), `Size: 'inline'|'compact'|'default'|'large'`, `Align: 'center'|'start'` (default `'center'`), `Icon` (pass `Icon=""` to render no icon), `Title`, `Message`, `Role`, and built-in CTA via `ActionText`/`ActionIcon`/`ActionVariant` with `(Action)`. Extra CTAs project into `[actions]`; richer body projects as default content.

```html
<mj-empty-state Variant="error" Title="Couldn't load permissions" [Message]="error"
                ActionText="Try Again" ActionIcon="fa-solid fa-rotate-right" (Action)="loadData()" />
```

Themeable via unset Tier 3 CSS custom properties (for now a set token applies at every `Size`, so set padding, icon size and title size on the instance, not on a page or `:root`; per-size tokens are a follow-up):

- **Host**: `--mj-empty-state-padding`, `--mj-empty-state-bg`, `--mj-empty-state-border`, `--mj-empty-state-border-width`, `--mj-empty-state-radius`, `--mj-empty-state-shadow`, `--mj-empty-state-text`. `-border-width` defaults to `0`, so set both `-border-width` and `-border` to draw a frame.
- **Icon**: `--mj-empty-state-icon-size`, `--mj-empty-state-icon-text` (ignored on `success`, `warning`, and `error` variants so status color stays intact)
- **Title**: `--mj-empty-state-title-font-family`, `--mj-empty-state-title-font-size`, `--mj-empty-state-title-font-weight`, `--mj-empty-state-title-text`
- **Message**: `--mj-empty-state-message-font-size`, `--mj-empty-state-message-text`, `--mj-empty-state-message-max-width`
- **Actions**: `--mj-empty-state-actions-gap`

### `mj-stat-badge` — MJStatBadgeComponent
Read-only stat pill, designed for the page-header `[meta]` slot. `Count`, `Total` (renders "X of Y label"), `Label`, `Icon`, `Variant: 'default'|'success'|'error'|'warning'|'running'|'info'`.

```html
<mj-stat-badge [Count]="filteredCount" [Total]="totalCount" Label="agents" />
```

### `mj-alert` — MJAlertComponent
Persistent in-flow banner (not a toast). `Variant: 'info'|'success'|'warning'|'error'`, `Size: 'sm'|'md'`, `Title`, `Message`, `Dismissible` + `(Dismissed)`, action buttons via `[actions]` slot. Correct ARIA live role per variant automatically.

### `mj-progress-bar` — MJProgressBarComponent
`Value` (0–100, clamped) or `Type="infinite"` for indeterminate. Styles ship in the global `input-switch-progress` sheet (see Styling model).

### `mj-view-toggle` — MJViewToggleComponent
Segmented control for view modes. `Options: { key, icon?, label?, title? }[]`, `ActiveKey`, `(KeyChange)`. Provide `title` for icon-only options.

### `mj-refresh-button` — MJRefreshButtonComponent
Canonical refresh: `Loading` spins + disables, label auto-hides on mobile. `(Clicked)` suppressed while loading/disabled.

### `mj-filter-chip` — MJFilterChipComponent
Clickable filter pill: `Label`, `Icon`, `Count`, `Active` (+`aria-pressed`), `(Clicked)`.

### `mj-filter-field` — MJFilterFieldComponent
Labeled row (icon + uppercase label) wrapping any projected widget — the escape hatch inside filter UIs.

### `mj-filter-panel` — MJFilterPanelComponent
Config-driven filter stack: `Fields: FilterFieldConfig[]` with `type: 'text' | 'dropdown' | 'chips'` (chips support `multi`), `[(Values)]` as a plain record, `Reset` handling, plus projected custom `mj-filter-field`s.

### `mj-applied-filters` — MJAppliedFiltersComponent
"Filtered by …" removable chip row. Renders nothing when `Filters` is empty, so it's safe to place unconditionally. `(Remove)`, `(ClearAll)`.

### `mj-ai-confidence-badge` / `mj-ai-explanation-panel` — MJAIConfidenceBadgeComponent, MJAIExplanationPanelComponent
Disclosure primitives for AI confidence and rationale. Both take a `Signal: MJAIConfidenceSignalData | null`, which matches `AIConfidenceSignal` from `@memberjunction/ai-core-plus` structurally, so this package takes no dependency on the AI packages. Build one with that package's adapters (`FromDuplicateVerdict`, `FromContentItemTag`, `FromTrustVerdict`).

- **`mj-ai-confidence-badge`**: pill showing the signal's plain-language `bandLabel` (`High confidence`, `Moderate confidence — review recommended`, `Low confidence — manual check required`, `Confidence unavailable — review recommended`), coloured by `band`. A `scale: 'probability'` signal also shows its percentage; a `scale: 'grade'` signal shows its `gradeDots` instead and never a percentage. Inputs: `Signal`, `ShowNumeric` (default `true`), `Compact` (default `false`).
- **`mj-ai-explanation-panel`**: collapsible card with the badge in its header, the `recommendation` as a chip, and, when expanded, the `headline`, the `reasoning`, a lock banner when `canAct` is `false`, and Agent Run / Prompt Run buttons for the source run IDs. Inputs: `Signal`, `Title` (default `'Why this AI recommendation?'`), `Expanded` + `(ExpandedChange)`. Output: `(OpenSourceRun)` emitting `{ runType: 'agentRun' | 'promptRun', runID }`; the host does the navigation.
- Import the standalone components directly or via `MJAIConfidenceModule`.

```html
<mj-ai-explanation-panel
  [Signal]="confidenceSignal"
  [(Expanded)]="showExplanation"
  (OpenSourceRun)="openRun($event)" />
```

### `mj-burst-cluster-strip` — MJBurstClusterStripComponent
General-purpose, domain-agnostic **Burst-Aware Cluster Strip** for irregular and multi-year time-series data. Groups chronologically adjacent events into active session bursts separated by non-linear quiet-time gap connectors (`⋯ 11 mos quiet ⋯`), and automatically scales to multi-year histories via adaptive era coalescing (`Year` → `Quarter/Month` → `Session Burst`) with semantic **Click-to-Zoom** drill-down and a breadcrumb back pill.

- **Two generic data-binding modes** (zero domain coupling):
  1. Pre-normalized `[Items]="items"` (`MJBurstClusterItem<T>[]` with `{ ID, Timestamp, Category?, Tooltip?, Weight?, Data? }`).
  2. Arbitrary raw objects via `[Data]="rows"` + `[FieldMap]="{ ID: '...', Timestamp: '...', Category: r => r.Type, Tooltip: r => r.Summary }"` (or individual `[IdField]`, `[TimestampField]`, `[CategoryField]`, `[TooltipField]`, `[WeightField]` inputs).
- **Grouping & resolution inputs**: `Resolution` (`'auto' | 'session' | 'day' | 'week' | 'month' | 'quarter' | 'year'`), `CoalesceStrategy` (`'adaptive-era' | 'merge-closest'`), `SessionGapHours` (default `6`), `GroupSameCalendarDay` (default `true`), `MaxClusters` (default `5`), `EraZoomThreshold` (default `10`), `AllowZoom` (default `true`), `MaxPipsPerCluster` (default `12`), `MinGapQuietHours` (default `48`).
- **Display inputs**: `Categories` (`MJBurstClusterCategory[]`), `Title`, `TitleIcon`, `ItemSingularNoun`, `ItemPluralNoun`, `ShowHeader`, `ShowLegend`, `ShowGapConnectors`, `ShowPips`, `ShowProportionalBar`, `SubtitleFormatter`, `[(SelectedClusterKey)]`.
- **Imperative methods**: `SelectCluster(key)`, `ToggleCluster(key)`, `ClearSelection()`, `ZoomIntoCluster(key)`, `ZoomOut(depth?)`, `ResetZoom()`, `Rebuild()`, `GetSelectedItems()`, `GetSelectedData()`, `GetSelectedIDs()`, `GetClusterByKey(key)`.
- **Cancellable `Before*` / `After*` lifecycle events**: `BeforeClusterSelect` / `AfterClusterSelect`, `BeforeSelectionClear` / `AfterSelectionClear`, `BeforeZoomChange` / `AfterZoomChange`, `BeforeClustersRebuild` / `AfterClustersRebuild`, `PipClicked`, and `FilterChanged`.

```html
<mj-burst-cluster-strip
  Title="Person Activity"
  ItemSingularNoun="activity"
  ItemPluralNoun="activities"
  [Data]="activities"
  [FieldMap]="{ ID: 'ID', Timestamp: 'OccurredAt', Category: 'ActivityType' }"
  [Categories]="activityCategories"
  Resolution="auto"
  CoalesceStrategy="adaptive-era"
  (BeforeClusterSelect)="onBeforeSelect($event)"
  (FilterChanged)="onTimelineFilterChanged($event)" />
```

---

## Contributing

- **Generic components belong here; app-domain components don't.** If a component would make sense in any MJ app, add it to this package. If it encodes one app's domain (e.g. scoring bands), keep it in that app's shared package.
- Components must be `standalone: true`, use `--mj-*` tokens for every color (no hardcoded hexes), support both themes, and be keyboard/ARIA accessible.
- If a component ships a global `.scss`, register it in the `copy-assets` script in `package.json` **and** add it to the import list in this README and in `explorer-app`'s global styles.
- Update the catalog above when adding or changing a component's public API.
