# User Views & Data Explorer Screenshots

High-DPI (`deviceScaleFactor: 2`) screenshot targets for [`USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](../../USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md), captured from a live signed-in MJ Explorer instance using [`scripts/capture-user-views-screenshots.mjs`](../../../scripts/capture-user-views-screenshots.mjs).

## Target Files

| Filename | Surface Captured |
|---|---|
| `workspace-grid.png` | Data Explorer `<mj-view-workspace>` with `<mj-split-pane>`, entity navigation rail, and `<mj-entity-data-grid>` |
| `filter-pills-and-ai.png` | `<mj-filter-pill-bar>`, `<mj-ai-filter-bar>` Smart Filter preview, and Alternate Base View selector |
| `filter-builder-dialog.png` | `<mj-filter-builder-dialog>` structured `AND`/`OR` filter editor |
| `record-inspector-drawer.png` | Tabbed `<mj-rich-record-inspector-drawer>` showing Summary, Comments, History, and Tags tabs |
| `pluggable-view-types.png` | Pluggable view-type switcher and live Kanban board renderer |
| `chart-view-type.png` | Pluggable Chart renderer using semantic `--mj-viz-*` palette tokens |
| `pivot-view-type.png` | Pluggable Pivot two-dimensional cross-tabulation renderer |
| `sharing-and-categories.png` | Unified View Studio (`<mj-view-config-panel>`) with `<mj-view-sharing-panel>` and User View Categories |
| `user-view-resource.png` | Direct `/resource/view/:viewId` (`UserViewResource`) tab with Pin to Home and Add to Dashboard actions |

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
