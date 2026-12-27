# @memberjunction/ng-pages

Angular widgets (UI layer **L1 + L2**, `mjUILayer: "widgets"`) for **MJ Pages**: the page composer
workspace, a registry-driven block editor with live validation and a WCAG BrandKit audit, a
sanitized SSR preview with split-test variant switching, version history with a publish drawer, and
custom-domain management.

All page logic — the spec AST, validation, sanitization, variant merging, SSR rendering and BrandKit
CSS compilation — lives in the zero-dependency L0 package
[`@memberjunction/public-pages-core`](../../../PublicPagesCore). Import its types (`IPageSpec`,
`BlockRegistry`, `PageSpecDiagnostic`, …) from there; this package does not re-export them.

These widgets never navigate and never import `@angular/router` or Explorer packages. They read and
write only through the `Provider` input (`ProviderToUse`), and announce intent through outputs.

## Components

All components are standalone; `PagesModule` imports and exports them for NgModule hosts.

### `<mj-pages-workspace>` — `PagesWorkspaceComponent` (L2)

| Input | Type | Notes |
|---|---|---|
| `Provider` | `IMetadataProvider \| null` | Inherited from `BaseAngularComponent`; defaults to the global provider |
| `SelectedPageID` | `string \| null` | Page to open; changing it reloads |
| `ActivePanel` | `'compose' \| 'versions' \| 'domains'` | When bound, wins over the saved preference |
| `PreviewVariantKey` | `string \| null` | Split-test variant rendered in the preview (`null` = control) |
| `Registry` | `BlockRegistry \| null` | Defaults to `BlockRegistry.Default` |

| Output | Payload | Notes |
|---|---|---|
| `SelectionChanged` | `string \| null` | User picked a page |
| `ActivePanelChanged` | `PagesWorkspacePanel` | |
| `PreviewVariantChanged` | `string \| null` | |
| `BeforePagePublish` | `BeforePagePublishEventArgs` | Cancelable (`Cancel`, `CancelReason`) |
| `PagePublished` | `PagePublishedEventArgs` (`PageID`, `PageVersionID`, `VersionNumber`) | Not fired when canceled. **The host performs the publish** (in Explorer: the `Pages: Publish Page` action) and then calls `Refresh()` |
| `BeforeDraftSave` / `AfterDraftSave` | cancelable / result | Draft saves write `MJ: Page Versions` through the provider |
| `PageCreated` | `PageCreatedEventArgs` | From the inline "New page" form |
| `BeforeDomainSave` / `DomainSaved` | forwarded from the domains panel | Same args instance, so a veto flows back |
| `RecordOpenRequested` | `RecordOpenRequestedEventArgs` (`EntityName`, `RecordID`) | The host decides how to open it |

Public methods: `Refresh()`, `StartNewPage()`, `SaveDraft()`, `OpenPublishDrawer(version?)`,
`ConfirmPublish()`, `SelectPage(id)`, `SetActivePanel(panel)`, `SetPreviewVariant(key)`,
`SetPreviewMode('desktop' | 'mobile')`.

**Preview safety.** The preview is `RenderPageDocument(...)` output — the same sanitizing pipeline the
public SSR edge uses — rendered into `<iframe sandbox="" [srcdoc]>`: no scripts, opaque origin. Only
that already-sanitized output is passed to `DomSanitizer.bypassSecurityTrustHtml`.

**Preferences** (active panel, preview width) persist only through `UserInfoEngine` under the
`mj.pages.workspace.` key prefix — never `localStorage` / `sessionStorage`.

### `<mj-page-block-editor>` — `PageBlockEditorComponent` (L1)

Inputs: `Spec: IPageSpec`, `Registry?: BlockRegistry`, `BrandStyle`, `BrandWebTokens`, `Readonly`.
Outputs: `SpecChange: IPageSpec` (a fresh copy after every edit), `DiagnosticsChange: PageSpecDiagnostic[]`.

- Palette grouped by `BlockCategory`; add, move up/down, remove.
- Prop inputs generated from each prop's `Kind`: text / textarea / number / checkbox / enum select,
  add-remove rows for `string-list` and `object-list`, JSON textarea for `json`.
- Split-test variant overrides: add/remove keys, Title / MetaDescription, hide the selected block,
  per-block prop overrides (JSON).
- Live `ValidatePageSpec` diagnostics and a `CompileBrandKitCssVariables` WCAG contrast table.

### `<mj-page-domains-panel>` — `PageDomainsPanelComponent` (L2)

CRUD over `MJ: Page Domains`: hostname (normalized and validated), DNS TXT verification record
(token generated with `crypto.getRandomValues` when missing), SSL mode, status transitions,
default page, and redirect / response-header editors for `Configuration`. Checks `Save()`'s boolean
result and surfaces `LatestResult.CompleteMessage`. Outputs: `BeforeDomainSave` (cancelable),
`DomainSaved`, `RecordOpenRequested`.

### `<mj-brand-kit-overview>` — `BrandKitOverviewWidgetComponent` (L2)

The visual preview + governance grid for one `MJ: Brand Kits` record: live WCAG 2.1 AA palette
audit, typography scale, logo assets (signed preview URLs minted through `ProviderToUse` when no
safe public URL exists), NeverInvent rules and the effective GenerationPolicy 2×2 grid. Inputs:
`BrandKit`, `Assets`, `Brand`, `Versions`, `PinCounts`, `ShowOpenKitButton`, `ShowUsageSummary`
(version / brand / pins / WCAG strip) and `RefreshToken` — bump it after mutating the kit to
recompute (used for live editing on entity forms; malformed JSON degrades instead of throwing).
Outputs: `OpenKitRequested`, `AuditComputed`. Used by Web Studio → Brand Kits and the
`MJ: Brand Kits` entity form.

### `<mj-split-test-analytics>` — `SplitTestAnalyticsWidgetComponent` (L2)

Bayesian A/B/n results for one `MJ: Split Tests` record: KPIs, variants table, cumulative
conversion-rate line chart, 95% credible-interval chart and guardrail goals. Pass host-computed
`Analytics`, or set `AutoLoad` and it loads through `ProviderToUse` via `LoadSplitTestAnalyticsData`.
Eight design-token series colors (wrapping beyond 8 arms), de-collided end labels with leader lines
and a taller chart for 6+ arms. Inputs: `Test`, `Analytics`, `AutoLoad`, `Loading`,
`ErrorMessage`, `ShowOpenTestButton`. Outputs: `OpenTestRequested`, `RetryRequested`,
`AnalyticsLoaded`; method `Reload()`. Used by Web Studio → Split Tests and the `MJ: Split Tests`
entity form.

## Usage

```html
<mj-pages-workspace
  [Provider]="ProviderToUse"
  [SelectedPageID]="pageId"
  [ActivePanel]="panel"
  [PreviewVariantKey]="variant"
  (SelectionChanged)="onSelect($event)"
  (BeforePagePublish)="onBeforePublish($event)"
  (PagePublished)="publish($event)"
  (RecordOpenRequested)="open($event)">
</mj-pages-workspace>
```

```typescript
onBeforePublish(e: BeforePagePublishEventArgs): void {
  if (!this.userCanPublish) { e.Cancel = true; e.CancelReason = 'You cannot publish pages.'; }
}
```

## Pure helpers

`page-spec-editing.ts` (immutable spec edits, palette, prop-field descriptors, variant overrides) and
`page-domain-config.ts` (configuration round trip, verification tokens, entity-derived SSL-mode and
status vocabularies), `brand-kit-view-model.ts` (WCAG audit, typography, asset safety, version
badges, pin counts, policy cells, never-throwing JSON readers), `split-test-analytics.ts`
(Beta-Binomial statistics mirroring the server `SplitTestEngine`), `split-test-charts.ts` (SVG
geometry) and `split-test-data.ts` (provider-scoped, keyset-paginated `LoadSplitTestAnalyticsData`)
are Angular-free and exported for reuse.

## Testing

```bash
pnpm run build && pnpm test && pnpm run test:types
```

DOM tests run under jsdom via the shared `vitest.dom.shared` preset with fake providers from
`@memberjunction/ng-test-utils`.

## Related Guides

- [MJ Pages Guide](../../../../guides/MJ_PAGES_GUIDE.md)
- [UI Layering Guide](../../../../guides/UI_LAYERING_GUIDE.md)
- [Theming Guide](../../../../guides/THEMING.md)
