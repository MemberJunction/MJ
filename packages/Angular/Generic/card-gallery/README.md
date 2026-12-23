# @memberjunction/ng-card-gallery

Pure `L1A` standalone Angular card gallery wrapping `@memberjunction/display-core`'s `CardTemplateEngine`. Zero `@memberjunction/core` and zero `@angular/router` dependencies.

## Features

- Magazine, grid, and compact card layouts with optional grouping (`GroupByField`) and search filtering (`SearchText`).
- Single and multi-selection modes (`SelectionMode`, `SelectedKeys`) with keyboard navigation (`GetTabIndex`, `OnCardKeyDown`).
- Customizable `ng-template` slots: `CardHeaderTemplate`, `CardBodyTemplate`, `CardBadgeTemplate`, `CardFooterTemplate`, `ToolbarTemplate`, `EmptyStateTemplate`.
- Semantic `--mj-display-*` design tokens and WCAG 2.1 AA focus and announcement semantics.

## Usage

```html
<mj-card-gallery
  [Records]="records"
  [Schema]="schema"
  [Layout]="'magazine'"
  [SelectionMode]="'multiple'"
  (BeforeCardSelect)="onBeforeSelect($event)"
  (BeforeCardOpen)="onBeforeOpen($event)"
  (AfterCardAction)="onAfterAction($event)">
</mj-card-gallery>
```

## Cancelable Events (`MJCancellableEventArgs`)

`BeforeCardSelect` / `AfterCardSelect`, `BeforeCardOpen` / `AfterCardOpen`, `BeforeCardAction` / `AfterCardAction`.

## Imperative API (`@ViewChild(MJCardGalleryComponent)`)

`Refresh()`, `SelectCard()`, `SelectCards()`, `ClearSelection()`, `OpenCard()`, `TriggerCardAction()`, `FocusCard()`, `ScrollToCard()`, `GetState()`, `ApplyState()`.
