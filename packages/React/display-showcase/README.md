# @memberjunction/react-display-showcase

> **Layer `L5R` (Live React Reference Host Application)** — **Connects live to any `MJAPI` server (GraphQL) and proves all 13+ display modalities, Master-Detail expansion, Zero-CodeGen React `<EntityFormDrawer />`, and 10px Nested Layer X-Ray (`Ctrl+Shift+L`) in a pure React + Vite app with zero Angular.**

![Zero-CodeGen Live React EntityFormDrawer on More Cheese Order Headers](../../../guides/assets/viewing-and-queries/react-entity-form-morecheese-orders.png)

---

## What It Demonstrates Live

1. **All 13+ `@memberjunction/display-react` (`L1R`) Modalities on Live MJAPI Data:** Browse any Entity (`RunView`) or Saved Query (`RunQuery`) in Grid, Cards, Kanban, Chart, Pivot (with conditional formatting!), Timeline, Gantt (Pure MJ CPM), Calendar, Map, Cluster, Tag Cloud, Graph, and Hierarchy.
2. **Exact `0px`-Aligned Tree-Branch Master-Detail Rail:** Automatically inherits the L1 `@memberjunction/display-core/dom` collapsible tree-branch rail and mounts nested detail rows via `GridRowDetailComposer`:
   ![React Display Showcase — Live MJAPI DataGrid inheriting exact L1 0px-aligned Master-Detail rail](../../../guides/assets/viewing-and-queries/react-showcase-master-detail-gutter.png)
3. **Zero-CodeGen Live React `<EntityFormDrawer />` (`@memberjunction/forms-react`):** Click any record in any entity (e.g., More Cheese `Order Headers`, `People`, `MJ: Entities`) to open a full metadata-driven form with Left-Nav rail, clickable FK pills, live related-entity counts, validation, and Edit/Save/Delete!
4. **DEV-Only 10px Nested `L0 → L5` Layer X-Ray (`Ctrl+Shift+L`):** Inspect live `L5 → L2R → L1R → L1` architectural boundaries across both the DataGrid and the EntityFormDrawer simultaneously:
   ![10px Nested Layer X-Ray over React EntityFormDrawer and DataGrid](../../../guides/assets/viewing-and-queries/react-entity-form-layer-xray.png)

---

## Architecture

```mermaid
flowchart LR
    API["MJAPI Server (:4000 / :4085)\nGraphQL RunView · RunQuery · Metadata · Save"]
    L5["@memberjunction/react-display-showcase (L5R)\nConnectionBar · DataSourceSidebar · DisplayStage\nGridRowDetailComposer · PropertySheet · EntityFormDrawer"]
    DR["@memberjunction/display-react (L1R)\nAll 13+ Display Modalities"]
    FR["@memberjunction/forms-react (L2R)\nZero-CodeGen <EntityForm/>"]

    API --> L5
    L5 --> DR
    L5 --> FR
```

---

## Running Locally

```bash
# From repo root, ensure MJAPI is running (default http://localhost:4000), then:
cd packages/React/display-showcase
pnpm dev
# Opens Vite dev server (configure MJAPI URL + optional API Key in ConnectionBar)
```

---

## Related Guides & Packages

- **[User Views & Data Explorer Architecture Guide](../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** — Full `L0 → L5` Viewing System showcase
- **[Forms Architecture Guide](../../../guides/FORMS_ARCHITECTURE_GUIDE.md)** — Cross-framework `L0 → L5` Forms architecture
- [`@memberjunction/display-react`](../../UI/display-react/README.md) — L1R React display widgets
- [`@memberjunction/forms-react`](../../UI/forms-react/README.md) — L2R React entity forms
- [`@memberjunction/display-core`](../../UI/display-core/README.md) — L0/L1 underlying display core & Layer X-Ray
