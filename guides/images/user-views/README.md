# User Views & Data Explorer Screenshots

High-DPI (`deviceScaleFactor: 2`) screenshot targets for [`USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](../../USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md), captured from a live signed-in MJ Explorer instance using [`scripts/capture-user-views-screenshots.mjs`](../../../scripts/capture-user-views-screenshots.mjs).

## Target Files

| Filename | Surface Captured |
|---|---|
| `workspace-grid.png` | Data Explorer `<mj-view-workspace>` with decluttered toolbar (no `+ Filter Rules` / `Pin to Home` / `Add to Dashboard`), Just Ask AI bar, Personal Auto-Save toggle (on saved personal views), `<mj-split-pane>`, and `<mj-entity-data-grid>` |
| `filter-pills-and-ai.png` | `<mj-ai-filter-bar>` Just Ask bar with per-entity Prompt History popover, applied AI filter pills underneath (`<mj-filter-pill-bar>`), and searchable Alternate Base View selector |
| `filter-builder-dialog.png` | `<mj-filter-builder-dialog>` structured `AND`/`OR` filter editor |
| `record-inspector-drawer.png` | Form-section `<mj-rich-record-inspector-drawer>` showing Quick Preview / Quick Edit sections, inline field comments support, and Comments, History, and Tags tabs |
| `pluggable-view-types.png` | Clean `<mj-view-type-switcher>` overlay dropdown and live Kanban board renderer |
| `chart-view-type.png` | Pluggable Chart renderer showcasing Pie Chart with Top-N + `"Other"` rollup, tight right-side legend, and color-matched multi-tab `<mj-entity-data-grid>` drill-down beneath a draggable vertical `<mj-split-pane>` |
| `pivot-view-type.png` | Pluggable Pivot two-dimensional cross-tabulation renderer with searchable `<mj-dropdown [Filterable]="true">` pickers and multi-tab drill-down grid |
| `sharing-and-categories.png` | Unified View Studio (`<mj-view-config-panel>`) Sharing tab with `<mj-view-sharing-panel>`, granular `MJ: Resource Permissions`, Share with UI Role, and User View Categories |
| `user-view-resource.png` | Direct `/resource/view/:viewId` (`UserViewResource`) tab hosting `<mj-view-workspace>` with decluttered toolbar |
| `query-builder-view-artifact.png` | Live Query Builder Chat run creating a saved `MJ: User Views` record (`Active LLM Models by Vendor`) and rendering the live view inline inside `DataArtifactViewerComponent` (`source: "view"`) |

## Capturing Locally

1. Start MJAPI and MJ Explorer (`pnpm run start:api` and `pnpm run start:explorer`), and sign in once to persist an authenticated Playwright storage state or persistent profile.
2. Run the capture script from the repository root:

```bash
node scripts/capture-user-views-screenshots.mjs \
  --url http://localhost:4201 \
  --storage-state /tmp/mj-storage-state.json \
  --out guides/images/user-views
```

Or reuse a signed-in persistent Playwright profile:

```bash
node scripts/capture-user-views-screenshots.mjs \
  --url http://localhost:4201 \
  --profile .playwright-cli/profile \
  --out guides/images/user-views
```

To inspect the ordered capture manifest without launching a browser:

```bash
node scripts/capture-user-views-screenshots.mjs --dry-run
```
