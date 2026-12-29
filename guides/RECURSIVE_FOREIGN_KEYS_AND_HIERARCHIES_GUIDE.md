# Recursive Foreign Keys & Hierarchy Traversal Architecture

> **Audience**: Backend engineers, full-stack developers, and database architects building tree-structured domains (categories, organizational charts, task trees, folder structures, nested taxonomies) on MemberJunction.
>
> **Related Guides**:
> - [Building Apps on MemberJunction](BUILDING_APPS_ON_MJ.md) — schema conventions and CodeGen workflow
> - [Transactions, Batching & Entity Graphs](TRANSACTIONS_AND_BATCHING_GUIDE.md) — 1:N and 1:1 record cascades
> - [PostgreSQL Schema Casing Guide](POSTGRES_SCHEMA_CASING_GUIDE.md) — cross-engine casing stability

---

## 1. Overview & Architectural Philosophy

Hierarchical and tree-structured data models (e.g. self-referencing entities where a record points to a parent in the same entity) are notoriously difficult to scale and query efficiently in relational databases. Traditional approaches force a painful tradeoff:

1. **Adjacency Lists (`ParentID`)**: Simple to write and mutate, but requires expensive multiple round-trips or recursive CTE queries every time a client needs to display an ancestor trail, find all descendants, or render a tree view.
2. **Materialized Path / Nested Sets**: Fast reads, but slow and complex writes with fragile locking during subtree moves or insertions.

**MemberJunction provides the best of both worlds**:
- Schema authors define a simple, clean self-referencing foreign key (e.g. `ParentID` pointing to the same table).
- MemberJunction's CodeGen automatically creates a high-performance **Table-Valued Function (TVF) hierarchy suite** on the database and enriches the base view with calculated hierarchy metadata.
- **Zero Query Overhead**: Unselected hierarchy columns are pruned by the SQL query optimizer. When queried, inline TVFs / lateral joins compute root identifiers, tree depth, lineage path, leaf status, and child count in a single set-based scan.
- **Strongly typed traversal.** Entity subclasses inherit `GetDescendants()`, `GetAncestors()` and `GetChildren()`. Descendant traversal batches parent keys at each level.
- **Out-of-the-Box Angular Visualization**: The `<mj-hierarchy-tree>` form component renders interactive visual trees with automatic zoom-to-fit, pan, centering, and deep-link node selection.

### 1.1. Single-Column Primary Key & Foreign Key Invariant

> [!IMPORTANT]
> **MemberJunction's automated hierarchy TVFs, base view lateral projections, and `BaseEntity` traversal methods require a single-column primary key and single-column foreign key (typically UUID `uniqueidentifier`).**

While MemberJunction core natively supports composite keys of any degree for general entity CRUD, recursive tree hierarchies and materialized lineage representations rely on single-valued identity keys for the following architectural reasons:

1. **Deterministic Lineage Paths**: The materialized path format (`/UUID1/UUID2/UUID3/`) requires a single scalar string representation per node level. Composite keys would produce ambiguous path delimiters and require complex multipart tokenization.
2. **Set-Based CTE Traversal & Index Alignment**: Inline table-valued functions (ITVFs) and recursive common table expressions take scalar `@RecordID` and `@ParentID` arguments that map 1:1 to indexed B-trees.
3. **Lateral Base View Joins**: Base view column projection joins (`OUTER APPLY [fn..._GetHierarchyMeta](b.[PK], b.[ParentID])`) bind directly to the single primary key column.

**Validation & Safety Guarantees**:
- **CodeGen Detection**: If CodeGen encounters an entity with a recursive foreign key on a table with composite primary keys (`entity.PrimaryKeys.length !== 1`), it emits a descriptive warning and gracefully skips generating hierarchy TVFs and base view lateral joins.
- **Subclass Emission**: `EntitySubClassGeneratorBase` skips emitting `GetDescendants()`, `GetAncestors()`, and `GetChildren()` on generated classes for composite-PK entities.
- **Runtime Guard**: `BaseEntity.GetDescendants()`, `GetAncestors()`, and `GetChildren()` inspect `this.PrimaryKeys.length` and log an error if invoked on a composite-PK entity, returning `[]` safely rather than issuing an invalid query.

### 1.2. Explicit Hierarchy Opt-In via `EntityField.Configuration`

Not all self-referencing foreign keys represent tree hierarchies. Columns such as `LastRunID`, `ConsolidatedIntoNoteID`, `MergedIntoID`, `ReplacedByID`, or `PreviousVersionID` point to the same entity table, but they are linear pointers, historical links, or DAG references — not tree structures.

To prevent unwanted SQL generation, MemberJunction uses explicit field-level metadata configuration on `EntityField.Configuration`:

```json
{
  "Hierarchy": {
    "IsHierarchy": true,
    "MaxDepth": 100
  }
}
```

- **Opt-In Requirement**: CodeGen only generates the TVF suite and base view lateral joins for self-referencing foreign keys where `field.IsHierarchy === true` (i.e. `Configuration.Hierarchy.IsHierarchy === true`).
- **Core Seeding**: In the core MemberJunction schema, `ParentID` fields on categories, entities, resource types, roles, and tags are pre-seeded with `{ "Hierarchy": { "IsHierarchy": true } }`.
- **Application Schemas**: When building new applications or adding recursive tree structures to OpenApps, author a metadata JSON seed file setting `"Configuration": { "Hierarchy": { "IsHierarchy": true } }` on the intended parent field.

---

## 2. End-to-End Hierarchy Flow

```mermaid
flowchart TD
    subgraph DatabaseLayer["1. Database Engine (SQL Server & PostgreSQL)"]
        Table[Base Table: e.g. Product.Category]
        TVF1["fnCategoryParentID_GetHierarchyMeta\n(RootID, Depth, Path, IsLeaf, ChildCount)"]
        TVF2["fnCategoryParentID_GetDescendants\n(ID, Depth, Path, IsLeaf, ChildCount)"]
        TVF3["fnCategoryParentID_GetAncestors\n(ID, LevelUp, Path)"]
        TVF4["fnCategoryParentID_GetRootID\n(RootID)"]
        View["Generated Base View: vwCategories\nOUTER APPLY / LEFT JOIN LATERAL"]
        
        Table --> TVF1
        Table --> TVF2
        Table --> TVF3
        Table --> TVF4
        TVF1 --> View
    end

    subgraph CodeGenLayer["2. CodeGen Engine (@memberjunction/codegen-lib)"]
        Scanner[Recursive FK Detector]
        SQLGen[SQL CodeGen Provider: T-SQL & PL/pgSQL]
        TSGen[Entity Subclasses CodeGen]
        
        Scanner --> SQLGen
        Scanner --> TSGen
        SQLGen --> DatabaseLayer
    end

    subgraph CoreEntities["3. Generated Entity Subclasses (@memberjunction/core-entities)"]
        EntityClass["CategoryEntity Subclass"]
        M1["CategoryEntity.GetDescendants(maxDepth?)"]
        M2["CategoryEntity.GetAncestors()"]
        M3["CategoryEntity.GetChildren()"]
        
        TSGen --> EntityClass
        EntityClass --> M1
        EntityClass --> M2
        EntityClass --> M3
    end

    subgraph UIForms["4. UI Layer (@memberjunction/ng-explorer-core)"]
        TreeComp["<mj-hierarchy-tree> Component"]
        ZoomToolbar["Toolbar: Auto-Fit, Center, Zoom, Fullscreen"]
        Breadcrumbs["Ancestor Trail & Breadcrumbs"]
        
        M1 --> TreeComp
        M2 --> Breadcrumbs
        TreeComp --> ZoomToolbar
    end
```

---

## 3. Database Layer: Generated Hierarchy TVF Suite

For every self-referencing foreign key configured as a hierarchy on an entity (where `RelatedEntityID === Entity.ID`, `field.IsHierarchy === true`, and the entity has a single-column primary key), CodeGen emits four specialized routines ahead of the base view:

| Routine Suffix | SQL Server Name Pattern | PostgreSQL Name Pattern | Returns | Primary Use Case |
|---|---|---|---|---|
| **Hierarchy Meta** | `fn<Table><Field>_GetHierarchyMeta` | `fn_<table_snake>_<field_snake>_get_hierarchy_meta` | `RootID, Depth, Path, IsLeaf, ChildCount` | Projected into the base view via `OUTER APPLY` / `LEFT JOIN LATERAL` |
| **Descendants** | `fn<Table><Field>_GetDescendants` | `fn_<table_snake>_<field_snake>_get_descendants` | `ID, Depth, Path, IsLeaf, ChildCount` | Subtree retrieval and filtering below any arbitrary node |
| **Ancestors** | `fn<Table><Field>_GetAncestors` | `fn_<table_snake>_<field_snake>_get_ancestors` | `ID, LevelUp, Path` | Upward lineage traversal from leaf to root |
| **Root ID** | `fn<Table><Field>_GetRootID` | `fn_<table_snake>_<field_snake>_get_root_id` | `RootID` | Fast root resolution (legacy compatibility) |

### 3.1. Hierarchy Metadata Columns in Generated Base Views

Every entity with a configured hierarchy foreign key automatically projects five computed columns into its `vw<Entities>` view:

```sql
-- SQL Server View Projection Example
SELECT
    c.*,
    hier_ParentID.RootID AS [RootParentID],
    hier_ParentID.Depth AS [ParentIDDepth],
    hier_ParentID.Path AS [ParentIDPath],
    hier_ParentID.IsLeaf AS [ParentIDIsLeaf],
    hier_ParentID.ChildCount AS [ParentIDChildCount]
FROM
    [sales].[Category] AS c
OUTER APPLY
    [sales].[fnCategoryParentID_GetHierarchyMeta]([c].[ID], [c].[ParentID]) AS hier_ParentID
```

```sql
-- PostgreSQL View Projection Example
SELECT
    c.*,
    hier_ParentID."RootID" AS "RootParentID",
    hier_ParentID."Depth" AS "ParentIDDepth",
    hier_ParentID."Path" AS "ParentIDPath",
    hier_ParentID."IsLeaf" AS "ParentIDIsLeaf",
    hier_ParentID."ChildCount" AS "ParentIDChildCount"
FROM
    "sales"."Category" AS c
LEFT JOIN LATERAL
    "sales"."fn_category_parent_id_get_hierarchy_meta"(c."ID", c."ParentID") AS hier_ParentID ON true
```

### 3.2. Column Semantics & Materialized Lineage Format

- **`Root<FieldName>`** (`UUID` / `uniqueidentifier`): The top-level ancestor ID of the hierarchy tree. If a record has no parent (`ParentID IS NULL`), `Root<FieldName>` equals its own `ID`.
- **`<FieldName>Depth`** (`int`): Zero-based distance from the root. Root nodes have `Depth = 0`, direct children have `Depth = 1`, grandchildren have `Depth = 2`.
- **`<FieldName>Path`** (`string` / `varchar`): Materialized lineage breadcrumb formatted with forward slashes:
  ```
  /<RootID>/<ChildID>/<GrandchildID>/
  ```
  *Example*: `/E2B45F20-1111-4A1B-8234-A0B1C2D3E4F5/A7C89D01-2222-4B2C-9345-B1C2D3E4F5A6/`
- **`<FieldName>IsLeaf`** (`boolean` / `bit`): `1` (`true`) if no child records point to this record, `0` (`false`) if it has one or more children.
- **`<FieldName>ChildCount`** (`int`): Count of direct child records pointing to this record as their parent.

### 3.3. Performance & Optimization Architecture

1. **Inline TVFs & Lateral Optimization**:
   Because SQL Server ITVFs and PostgreSQL `LEFT JOIN LATERAL` functions return inline query definitions (not multi-statement execution blocks), the relational engine's query optimizer can inline the function directly into the outer query plan. If an application queries `SELECT ID, Name FROM vwCategories`, the query optimizer **completely prunes the hierarchy join from physical execution plan**, resulting in **zero I/O overhead**.
2. **Short-Circuit on Root Records**:
   When `ParentID IS NULL`, the TVF bypasses recursive CTE execution entirely and returns immediate constant expressions (`RootID = RecordID`, `Depth = 0`, `Path = '/' + RecordID + '/'`).
3. **Cycle Guard**:
   All recursive CTE queries enforce `Depth < 100` (or `LevelUp < 100`) termination limits to prevent runaway loops in the event of corrupt or cyclical data.

---

## 4. TypeScript & BaseEntity API

The primary hierarchy methods come from `BaseEntity`. CodeGen adds typed helpers for additional recursive relationships.

### 4.1. Method Signatures

```typescript
import type { MJAIAgentCategoryEntity as CategoryEntity } from '@memberjunction/core-entities';

interface CategoryHierarchy {
    /**
     * Retrieves visible descendants, children first. Depth is relative to this record.
     * A failed or incomplete lookup rejects the call.
     */
    GetDescendants(options?: number | { parentFieldName?: string; maxDepth?: number }): Promise<CategoryEntity[]>;

    /**
     * Retrieves all ancestor records in the hierarchy from the top-level root down to this record using a single RunView query.
     * @returns Array of ancestor entity instances ordered from root down to parent.
     */
    GetAncestors(parentFieldName?: string): Promise<CategoryEntity[]>;

    /**
     * Retrieves all direct child records of this record using a single RunView query.
     * @returns Array of direct child entity instances.
     */
    GetChildren(parentFieldName?: string): Promise<CategoryEntity[]>;
}
```

> **Naming Rule**: If an entity has multiple recursive foreign keys (e.g. `ParentID` and `ManagerID`), the primary `ParentID` relationship receives the clean `GetDescendants()` / `GetAncestors()` / `GetChildren()` names, while additional relationships receive field-prefixed names such as `GetManagerIDDescendants()`.

### 4.2. TypeScript Usage Examples

#### Example 1: Loading Subtree Descendants

For a chain `A → B → C → D`, calling `B.GetDescendants()` returns `[C, D]`. Calling `B.GetDescendants(1)` returns `[C]`. The starting record is always excluded. Traversal stops at a record the caller cannot read, and a cycle cannot return the same key twice.

This example uses the request's metadata provider, user and category ID.

```typescript
import type { MJAIAgentCategoryEntity } from '@memberjunction/core-entities';

const category = await provider.GetEntityObject<MJAIAgentCategoryEntity>('MJ: AI Agent Categories', contextUser);
if (!await category.Load(categoryId)) throw new Error('Could not load the starting category.');

// Retrieve all descendants at any depth
const allDescendants = await category.GetDescendants();
console.log(`Found ${allDescendants.length} descendant categories under ${category.Name}`);

// Retrieve immediate children and grandchildren only (maxDepth = 2)
const shallowDescendants = await category.GetDescendants(2);
```

#### Example 2: Building Breadcrumbs from Ancestors
```typescript
// Fetch the complete lineage chain from top-level root down to the parent
const ancestors = await category.GetAncestors();

const breadcrumbTrail = [...ancestors, category]
    .map(c => c.Name)
    .join(' > ');

console.log(breadcrumbTrail);
// Output: "Electronics > Audio > Headphones > Noise-Cancelling"
```

#### Example 3: Zero-Query Client-Side Ancestor ID Extraction
Because the `<Field>Path` column is already loaded on the entity instance, client-side code can extract all ancestor IDs **instantaneously without issuing any database queries**:

```typescript
const path = category.ParentIDPath; // e.g. "/root-uuid/parent-uuid/current-uuid/"
if (path) {
    const ancestorIds = path
        .split('/')
        .filter(id => id.length > 0 && id !== category.ID);
    
    console.log('Ancestor IDs:', ancestorIds);
}
```

### 4.3. Querying Hierarchies Directly via `RunView` (Outside `BaseEntity`)

Use the parent foreign key for direct children. To walk a subtree, `GetDescendants()` uses that same field with batches of visible parent keys. An index on the parent column helps those lookups. A deep tree requires more round trips than a shallow one.

`RootParentID` identifies the topmost record. In the example above, filtering on `RootParentID = B` misses both C and D because their root is A. Similarly, `ParentIDDepth` counts from A. Filtering on these computed columns can also require scanning the view.

```typescript
import { AssertRunViewNotTruncated, RunView } from '@memberjunction/core';
import type { MJAIAgentCategoryEntity } from '@memberjunction/core-entities';

const rv = RunView.FromMetadataProvider(provider);
const result = await rv.RunView<MJAIAgentCategoryEntity>({
    EntityName: 'MJ: AI Agent Categories',
    ExtraFilter: `ParentID = '${category.ID}'`,
    ResultType: 'entity_object',
}, contextUser);
const children = AssertRunViewNotTruncated(result, { EntityName: 'MJ: AI Agent Categories' });
```

---

## 5. UI Layer: Angular `<mj-hierarchy-tree>` Component

MemberJunction includes a specialized standalone Angular component, `HierarchyTreeComponent` in [`@memberjunction/ng-hierarchy-tree`](../packages/Angular/Generic/hierarchy-tree/README.md) (`packages/Angular/Generic/hierarchy-tree/`, also exported through `HierarchyTreeModule`), designed for embedding into entity record forms, dashboards, and custom viewers.

```mermaid
graph TD
    A[Form Record: Category] --> B["<mj-hierarchy-tree>"]
    B --> C["Load Rows via Single RunView<br/>(Config.ExtraFilter) or use [Data]"]
    C --> D[Link Rows by ParentField]
    D --> E["Construct Client Tree Graph<br/>(optional FocusRecordID subtree)"]
    E --> F[Render Interactive SVG/Canvas Tree]
    F --> G[Highlight Current Node & Ancestor Path]
    F --> H[Toolbar: Zoom to Fit, Center, Navigation]
```

### 5.1. Embedding in Custom Entity Forms

```html
<!-- Custom Form HTML: e.g. category.form.component.html -->
<div class="category-hierarchy-container">
    <mj-hierarchy-tree
        [Config]="{ EntityName: 'Categories', ParentField: 'ParentID', NameField: 'Name' }"
        [ActiveRecordID]="record.ID"
        (NodeSelect)="onCategoryNodeSelected($event)"
        (Navigate)="onNavigate($event)"
    ></mj-hierarchy-tree>
</div>
```

- `[Config]` (`HierarchyTreeConfig`) names the entity (`EntityName`) and, optionally, the self-referencing `ParentField` and label `NameField` (both resolved from entity metadata when omitted), plus display options such as `SubtitleField`, `IconField`, `ExtraFilter`, `OrderBy` and `MaxRows`.
- `[Data]` supplies pre-loaded rows and skips the `RunView` query.
- `[ActiveRecordID]` highlights a record and expands its ancestors; `[FocusRecordID]` renders only that record and its descendants.
- Outputs include `NodeClick`, `NodeSelect` and `NodeDoubleClick` (`HierarchyNodeEvent`), expand/collapse and reparent events, `NodeAction`, and `Navigate` (`FormNavigationEvent`) when the user opens a record.

### 5.2. Component Features

- **Full-Height Container Fill**: The tree fluidly stretches to utilize 100% of available height within form sections and card panels.
- **Smart Zoom-to-Fit & Center**: The dedicated toolbar button recalculates bounding boxes and scales the visual graph to fit the visible viewport cleanly.
- **Active Node Highlighting**: The currently loaded record is visually accented with an active ring and glowing connector line trace back to root.
- **Instant Node Navigation**: Clicking a node emits `NodeClick` / `NodeSelect`; opening a record from a node emits `Navigate` for the host to handle.

---

## 6. SQL Query Recipes & Direct TVF Invocations

### Recipe 1: Query All Records Belonging to a Specific Tree via Base View
```sql
-- Find all categories under the 'Electronics' root category
SELECT
    ID,
    Name,
    ParentIDDepth,
    ParentIDPath
FROM
    vwCategories
WHERE
    RootParentID = 'E2B45F20-1111-4A1B-8234-A0B1C2D3E4F5'
ORDER BY
    ParentIDDepth ASC,
    Name ASC;
```

### Recipe 2: Subtree Matching via Path Pattern
```sql
-- Find all descendants under an intermediate branch (node X)
SELECT
    ID,
    Name,
    ParentIDDepth
FROM
    vwCategories
WHERE
    ParentIDPath LIKE '%/A7C89D01-2222-4B2C-9345-B1C2D3E4F5A6/%'
ORDER BY
    ParentIDDepth ASC;
```

### Recipe 3: Invoking Generated TVF Routines Directly in Backend SQL & Stored Procedures

For server-side ETL, reporting queries, or custom stored procedures, you can query the generated table-valued functions directly:

#### A. Full Subtree Descendants
```sql
-- SQL Server (T-SQL)
SELECT d.ID, d.Depth, d.Path, c.Name
FROM [__mj].[fnCategoryParentID_GetDescendants]('E2B45F20-1111-4A1B-8234-A0B1C2D3E4F5', NULL) d
JOIN [__mj].[vwCategories] c ON c.ID = d.ID
ORDER BY d.Depth ASC;

-- PostgreSQL (PL/pgSQL)
SELECT d."ID", d."Depth", d."Path", c."Name"
FROM "__mj"."fn_category_parent_id_get_descendants"('e2b45f20-1111-4a1b-8234-a0b1c2d3e4f5', NULL) d
JOIN "__mj"."vwCategories" c ON c."ID" = d."ID"
ORDER BY d."Depth" ASC;
```

#### B. Ancestor Lineage (Root Down to Parent)
```sql
-- SQL Server (T-SQL)
SELECT * FROM [__mj].[fnCategoryParentID_GetAncestors]('A7C89D01-2222-4B2C-9345-B1C2D3E4F5A6');

-- PostgreSQL (PL/pgSQL)
SELECT * FROM "__mj"."fn_category_parent_id_get_ancestors"('a7c89d01-2222-4b2c-9345-b1c2d3e4f5a6');
```

#### C. Fast Top-Level Root ID Resolution
```sql
-- SQL Server (T-SQL)
SELECT [__mj].[fnCategoryParentID_GetRootID]('A7C89D01-2222-4B2C-9345-B1C2D3E4F5A6') AS RootID;

-- PostgreSQL (PL/pgSQL)
SELECT "__mj"."fn_category_parent_id_get_root_id"('a7c89d01-2222-4b2c-9345-b1c2d3e4f5a6') AS "RootID";
```

### Recipe 4: Leaf-Only Aggregations
```sql
-- Calculate sum of product inventory across leaf categories only
SELECT
    c.Name,
    COUNT(p.ID) AS TotalProducts
FROM
    vwCategories c
LEFT JOIN
    vwProducts p ON p.CategoryID = c.ID
WHERE
    c.ParentIDIsLeaf = 1
GROUP BY
    c.ID,
    c.Name;
```

---

## 7. Migration & Upgrade Notes

1. **Automatic View Regeneration**: When CodeGen detects a recursive foreign key in metadata, it generates the TVF suite and drops/recreates the base view with hierarchy columns.
2. **Metadata Synchronization**: When upgrading an existing database, run `mj codegen` so that `spUpdateExistingEntityFieldsFromSchema` registers the new `Root*`, `*Depth`, `*Path`, `*IsLeaf`, and `*ChildCount` columns in the `EntityField` catalog.
3. **Cross-Engine Support**: The hierarchy traversal engine is fully tested and supported on both **Microsoft SQL Server (2019+)** and **PostgreSQL (16+)**.


---

## Related Guides & Package References

- [Transactions, Batching & Entity Graphs](TRANSACTIONS_AND_BATCHING_GUIDE.md) — Saving parent/child entity graphs atomically
- [Alternate Base Views Guide](ALTERNATE_BASE_VIEWS_GUIDE.md) — Projecting recursive hierarchies through custom views
- [Schema and Code Authoring Guide](SCHEMA_AND_CODE_AUTHORING_GUIDE.md) — Schema conventions for foreign keys and CodeGen
- [`packages/CodeGenLib/README.md`](../packages/CodeGenLib/README.md) — How CodeGen emits metadata and views for self-referencing tables
- [`packages/MJCore/readme.md`](../packages/MJCore/readme.md) — `RunView` and entity relationship metadata
