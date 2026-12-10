# User Views & Data Explorer Screenshots

High-DPI (`deviceScaleFactor: 2`) screenshot targets for [`USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](../../USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md), captured from a live signed-in MJ Explorer instance using [`scripts/capture-user-views-screenshots.mjs`](../../../scripts/capture-user-views-screenshots.mjs).

## Target Files

| Filename | Surface Captured |
|---|---|
| `workspace-grid.png` | Data Explorer `<mj-view-workspace>` with `<mj-split-pane>`, entity navigation rail, and `<mj-entity-data-grid>` |
| `filter-pills-and-ai.png` | `<mj-filter-pill-bar>`, `<mj-ai-filter-bar>` Smart Filter preview, and Alternate Base View selector |
| `record-inspector-drawer.png` | Tabbed `<mj-rich-record-inspector-drawer>` showing Summary, Comments, History, and Tags tabs |
| `pluggable-view-types.png` | Pluggable view-type switcher and Kanban / Chart / Pivot renderers |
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
