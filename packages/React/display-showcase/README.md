# `@memberjunction/react-display-showcase` (`L5R`)

Lightweight Vite + React showcase host app for MemberJunction's 13 pure `L1R` display modalities in `@memberjunction/display-react`, powered directly by live `MJAPI` (`http://localhost:4085` by default) via `@memberjunction/graphql-dataprovider` and `@memberjunction/viewing-core` (`EntitySchemaAdapter` / `QuerySchemaAdapter`).

## Features

- **Zero hardcoded mock fallbacks** — connects directly to live `MJAPI` with clear empty, auth, loading, and error states.
- **Live MJ Entities & Queries** — browse `provider.Entities` and `provider.Queries`, search/filter by category, pass live Query Parameters, adjust row limits, and refresh on demand.
- **All 13 `@memberjunction/display-react` modalities (+ `TreeView`)**:
  `DataGrid` (with master-detail row-expansion slot), `CardGallery`, `KanbanBoard`, `ChartDisplay`, `PivotTable`, `TimelineFeed`, `GanttChart` (100% pure MJ `L0`/`L1`, zero `dhtmlx-gantt`), `CalendarDisplay`, `MapDisplay`, `ClusterScatter`, `WordCloud`, `GraphDisplay`, and `HierarchyTree` / `TreeView`.
- **Live Display Property Sheet** — edits canonical camelCase `IDisplayConfiguration` (`universalSettings`, `viewTypeConfigs[]`, `enabledViewTypeIds`), offers **Apply Smart Defaults** via `ResolveSmartDisplayDefaults`, exposes raw JSON export/import, and includes a live synchronous `MJCancellableEventArgs` event log with interactive cancel toggles.
- **Light / Dark `--mj-*` Token Theming** — toggles `[data-theme="light" | "dark"]` using `@memberjunction/ui-primitives-core/styles/tokens.css`, `@memberjunction/display-core/display-tokens.css`, and `@memberjunction/display-react/display-react.css`.
- **WCAG 2.1 AA** — skip link, semantic landmarks, roving-tabindex keyboard tab switching, ARIA roles, `prefers-reduced-motion`, and automated `axe-core` checks.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_MJAPI_URL` | `http://localhost:4085` | Base MJAPI URL (GraphQL endpoint derived at `/graphql` if not already specified). |
| `VITE_MJAPI_TOKEN` | _(unset)_ | Optional Bearer JWT sent via `GraphQLProviderConfigData.Token`. |
| `VITE_MJAPI_API_KEY` | _(unset)_ | Optional user API key (`mj_sk_*`) sent via `GraphQLProviderConfigData.UserAPIKey`. |

You can also override connection details directly in the **Connection** bar in the UI or via `?mjapi=...` in the URL.

## Commands

```bash
pnpm run dev         # Start Vite dev server on http://localhost:4385
pnpm run build       # Strict TypeScript check + production Vite build
pnpm run test        # Vitest unit & component tests
pnpm run test:types  # TypeScript check (noEmit)
pnpm run test:e2e    # Playwright + axe-core E2E (saves light/dark screenshots to logs/proof-s11b/)
```

When `MJAPI` is running on `http://localhost:4085`, `pnpm run test:e2e` connects to live `MJAPI`, loads live Entity and Query datasets, switches through all 13 React modalities (+ `TreeView`), asserts zero console/HTTP errors and zero critical/serious `axe-core` violations, and writes light/dark screenshots to `logs/proof-s11b/`.
