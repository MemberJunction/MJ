# @memberjunction/ng-pagination

Pure `L1A` reusable pagination component for server-side paged data in Angular applications. Zero `@memberjunction/core`, zero `@memberjunction/global`, and zero `@angular/router` dependencies — aligned to `@memberjunction/display-core`'s canonical `MJCancellableEventArgs` / `MJEventArgs` hierarchy.

## Usage

```html
<mj-pagination
  [TotalRowCount]="result.TotalRowCount"
  [PageNumber]="currentPage"
  [PageSize]="pageSize"
  [IsLoading]="isLoading"
  AriaLabel="Query results pagination"
  (BeforePageChange)="onBeforePageChange($event)"
  (PageChange)="onPageChange($event)">
</mj-pagination>
```

## Cancelable Events (`MJCancellableEventArgs`)

| Event | Type | Cancelable |
| --- | --- | --- |
| `BeforePageChange` | `BeforePageChangeEventArgs` | Yes (`Cancel = true` vetoes navigation) |
| `AfterPageChange` | `AfterPageChangeEventArgs` | No |
| `PageChange` | `PageChangeEvent` | No (backward compatible) |

## Imperative API

- `GoToFirst()`, `GoToPrevious()`, `GoToNext()`, `GoToLast()`
- `GoToPage(page)` — clamped to `[1, TotalPages]`
- `Refresh()`
- `GetState()` / `ApplyState(state)`

## Accessibility (WCAG 2.1 AA)

- Semantic `<nav role="navigation">` landmark with customizable `AriaLabel`.
- Explicit `aria-label` on all navigation buttons, `aria-current="page"` indicator, and `aria-live="polite"` summary and status announcements.
- Keyboard shortcuts when focused: `ArrowLeft` (previous), `ArrowRight` (next), `Home` (first), `End` (last).
- `@media (prefers-reduced-motion: reduce)` support.
