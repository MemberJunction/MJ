# IS-A Type Relationships in MemberJunction

> **Not what you want?** IS-A is *vertical* — one logical record spread across parent and child
> tables sharing a primary key. For a header plus N rows that carry a foreign key back to it (order
> lines, an action's parameters), see [Related-Record Collections](./related-record-collections.md).
> For an owner-held 1:1 such as `Deal.OrderID`, see [Embedded Records](./embedded-records.md).
> MJCore reserves the word **child** for IS-A subtypes; FK dependents that point at you are
> **related records**; a peer you point at is an **embedded record**.

> **Package**: [@memberjunction/core](../readme.md)
> **Related Guides**: [Virtual Entities](./virtual-entities.md) | [RunQuery Pagination](./runquery-pagination.md)
> **Related Packages**: [@memberjunction/codegen-lib](../../CodeGenLib/README.md) | [@memberjunction/sqlserver-dataprovider](../../SQLServerDataProvider/README.md) | [@memberjunction/graphql-dataprovider](../../GraphQLDataProvider/README.md) | [@memberjunction/ng-core-entity-forms](../../Angular/Explorer/core-entity-forms/README.md)

## Overview

IS-A (Table-Per-Type) relationships enable **entity type inheritance** in MemberJunction. A child entity "IS-A" parent entity — it shares the parent's primary key and inherits all parent fields. This models real-world hierarchies like "a Meeting IS-A Product" or "a Webinar IS-A Meeting IS-A Product".

```mermaid
erDiagram
    Product {
        uuid ID PK
        string Name
        decimal Price
        string SKU
    }
    Meeting {
        uuid ID PK,FK
        datetime StartTime
        int MaxAttendees
        string Location
    }
    Webinar {
        uuid ID PK,FK
        string StreamURL
        string Platform
    }

    Product ||--o| Meeting : "IS-A"
    Meeting ||--o| Webinar : "IS-A"
```

**Key principles:**
- Child entity shares parent's **primary key** (same UUID)
- Child entity's view includes **all** parent fields via JOINs
- Child entity's table contains **only** its own unique fields
- All IS-A orchestration is handled in `BaseEntity` — no generated subclass code needed

## Architecture

### Data Model

```mermaid
flowchart TD
    subgraph Database["SQL Server"]
        PT[Product Table<br/>ID, Name, Price, SKU]
        MT[Meeting Table<br/>ID, StartTime, MaxAttendees, Location]
        WT[Webinar Table<br/>ID, StreamURL, Platform]

        PT --- MT
        MT --- WT
    end

    subgraph Views["Generated Views"]
        PV[vwProducts<br/>All Product fields]
        MV[vwMeetings<br/>All Product + Meeting fields]
        WV[vwWebinars<br/>All Product + Meeting + Webinar fields]
    end

    PT --> PV
    PT --> MV
    MT --> MV
    PT --> WV
    MT --> WV
    WT --> WV

    style Database fill:#f0f4ff
    style Views fill:#f0fff4
```

### Entity Metadata

IS-A relationships are stored using the `Entity.ParentID` column:

```
Entity: Product    → ParentID: null     (root)
Entity: Meeting    → ParentID: Product  (child of Product)
Entity: Webinar    → ParentID: Meeting  (child of Meeting, grandchild of Product)
```

### Runtime Object Model (Bidirectional)

```mermaid
flowchart LR
    subgraph ProductEntity["ProductEntity Instance"]
        PF[Own Fields:<br/>Name, Price, SKU]
        PP[_parentEntity = null]
        PC[_childEntity →]
    end

    subgraph MeetingEntity["MeetingEntity Instance"]
        MF[Own Fields:<br/>StartTime, MaxAttendees, Location]
        MP[_parentEntity →]
        MC[_childEntity →]
    end

    subgraph WebinarEntity["WebinarEntity Instance"]
        WF[Own Fields:<br/>StreamURL, Platform]
        WP[_parentEntity →]
        WC[_childEntity = null]
    end

    PC --> MeetingEntity
    MC --> WebinarEntity
    WP --> MeetingEntity
    MP --> ProductEntity

    style WebinarEntity fill:#e3f2fd,stroke:#1565c0
    style MeetingEntity fill:#fff3e0,stroke:#e65100
    style ProductEntity fill:#e8f5e9,stroke:#2e7d32
```

The chain is **bidirectional** — `_parentEntity` links upward and `_childEntity` links downward. Both directions share the **same object instances**, so dirty state, PK values, and field values are always in sync.

A chain built from the child is linked both ways. `GetEntityObject('Webinars')` then `NewRecord()` points each parent that does not allow multiple subtypes back at that webinar, so `meeting.LeafEntity` and `product.LeafEntity` are the webinar. A parent save hook therefore sees the child's dirty fields, their old values, and their new values. `AttachToParent()` keeps that link when the parent row loads and when it is missing.

When you work with a `WebinarEntity`:
- `webinar.Set('StreamURL', '...')` → sets on Webinar's own fields
- `webinar.Set('Name', '...')` → routes to `_parentEntity._parentEntity.Set('Name', ...)`
- `webinar.Get('Price')` → returns from ProductEntity (authoritative source)
- `webinar.Save()` → saves Product first, then Meeting, then Webinar (in a transaction)

When you load a `MeetingEntity` that has a Webinar child:
- `meeting.ISAParent` → ProductEntity instance
- `meeting.ISAChild` → WebinarEntity instance (discovered automatically after Load)
- `meeting.LeafEntity` → WebinarEntity (walks the full chain down)
- `meeting.RootEntity` → ProductEntity (walks the full chain up)
- `meeting.Save()` → **delegates to leaf** (Webinar), which saves the full chain
- `meeting.Delete()` → **delegates to leaf** (Webinar), which deletes in correct order

## EntityInfo Computed Properties

`EntityInfo` (in `entityInfo.ts`) provides these computed properties for IS-A:

```typescript
import { Metadata } from '@memberjunction/core';

const md = new Metadata();
const meeting = md.EntityByName('Meetings');

// IS-A hierarchy detection
meeting.IsChildType;    // true — has ParentID
meeting.IsParentType;   // true — has child entities (Webinars)

// Navigation
meeting.ParentEntity;   // EntityInfo for 'Products'
meeting.ChildEntities;  // [EntityInfo for 'Webinars']
meeting.ParentChain;    // [EntityInfo for 'Products'] (ordered: immediate parent first)

// Field access
meeting.AllParentFields;       // EntityFieldInfo[] — all inherited fields (Name, Price, SKU)
meeting.ParentEntityFieldNames; // Set<string> — cached set of parent field names for routing
```

### Property Reference

| Property | Type | Description |
|----------|------|-------------|
| `ParentEntity` | `EntityInfo \| null` | Immediate parent entity (null for root entities) |
| `ChildEntities` | `EntityInfo[]` | Direct child entities |
| `ParentChain` | `EntityInfo[]` | All ancestors, immediate parent first |
| `IsChildType` | `boolean` | `true` if `ParentID` is set |
| `IsParentType` | `boolean` | `true` if any child entities exist |
| `AllowMultipleSubtypes` | `boolean` | `true` if overlapping child types allowed (default: `false`) |
| `HasOverlappingSubtypes` | `boolean` | `true` if `IsParentType && AllowMultipleSubtypes` |
| `AllParentFields` | `EntityFieldInfo[]` | All non-PK, non-timestamp fields from parent chain |
| `ParentEntityFieldNames` | `Set<string>` | Cached set of parent field names (for fast lookup) |

## IS-A Child Entity Discovery

When a record is loaded at any level of the IS-A hierarchy, `BaseEntity.InitializeChildEntity()` automatically discovers whether a more-derived child record exists and links it into the chain.

### How It Works

1. After `Load()` or `LoadFromData()` completes, `InitializeChildEntity()` runs
2. It calls `provider.FindISAChildEntity()` — a single parameterized UNION ALL query across all child entity base views
3. If a child is found, creates the child entity and wires the bidirectional chain
4. Recursively discovers grandchildren (the child may also be a parent type)

When the entity opts in to asking its subtype rule on load, step 2 is usually skipped; see [Knowing the Subtype on Load](#knowing-the-subtype-on-load).

```mermaid
sequenceDiagram
    participant App as Application
    participant M as MeetingEntity
    participant Prov as Provider
    participant DB as Database

    App->>M: Load(meetingId)
    M->>Prov: Load(meetingId)
    Prov->>DB: SELECT * FROM vwMeetings WHERE ID = @id
    DB-->>Prov: Meeting + Product fields
    Prov-->>M: Record data

    M->>Prov: FindISAChildEntity(Meetings, meetingId)
    Prov->>DB: SELECT 'Webinars' AS EntityName FROM vwWebinars WHERE ID = @id
    DB-->>Prov: {ChildEntityName: 'Webinars'}
    Prov-->>M: Child found: Webinars

    M->>M: Create WebinarEntity, wire chain
    M->>Prov: Load WebinarEntity(meetingId)
    Prov-->>M: Webinar fields loaded
    M-->>App: Meeting loaded (with child chain)
```

### The UNION ALL Query

`FindISAChildEntity` builds a single parameterized query checking all possible child entity base views (never raw base tables, so view-only database logins work and soft-deleted rows remain hidden):

```sql
SELECT 'Webinars' AS [EntityName] FROM [dbo].[vwWebinars] WHERE [ID] = @p0
UNION ALL
SELECT 'Conferences' AS [EntityName] FROM [dbo].[vwConferences] WHERE [ID] = @p0
```

This executes as PK lookups on clustered indexes — effectively instant, even with many child types.

### Provider Implementations

- **SQLServerDataProvider / PostgreSQLDataProvider**: Builds and executes the parameterized UNION ALL query against child `BaseView`s directly
- **GraphQLDataProvider**: Calls the `FindISAChildEntity` / `FindISAChildEntities` GraphQL queries on `ISAEntityResolver`, which enforces caller authentication, parent and child `CanRead` permissions, and row-level visibility
- **Server (MJServer)**: `ISAEntityResolver` exposes the `FindISAChildEntity` query, delegates to the provider

### Knowing the Subtype on Load

Without help, a loaded record with IS-A children costs the discovery query plus the child's load. In the browser each is a round trip, so opening one record takes three, and a `RunView` with `ResultType: 'entity_object'` pays two more for every row: 201 round trips for 100 records.

A disjoint parent (`AllowMultipleSubtypes = false`) can opt in to asking its **subtype rule** first. When the rule names a child, that child's load — which happens anyway — checks the answer, and the discovery query runs only on a miss. One record then takes two round trips, and 100 records take 101.

It is opt-in because the rule is written for creating records, and a load has to get its answer without a query:

| Rule | Asked on load when |
|---|---|
| A registered `EntitySubtypeResolver` | Its class overrides `ResolveLoadHint`. `Resolve` answers the create-time question and may query; `ResolveLoadHint` answers from memory only, and returns `null` ("no hint") when it can't. A resolver that doesn't override it gives no hint, and the entity's `SubtypeSelector` isn't consulted in its place, because the resolver owns the rule: an app with a resolver and a selector gets load hints by overriding `ResolveLoadHint`. |
| `Entity.SubtypeSelector` | It sets `"UseForLoadedRecords": true`, and every hop of its path is found among the entity objects that loaded `BaseEngine` caches hold. A hop that isn't cached gives no hint, never a query. |
| The single-child default | Never. It decides what a new record becomes, not what an existing one is. |

```json
{ "Path": "ProductTypeID.ProductExtensionEntity", "UseForLoadedRecords": true }
```

A selector's cached hops are found through an index over each engine's array, rebuilt when the array gains or loses a row. Reading the keys never builds fields on the rows an engine holds in raw mode.

A resolver answers the two questions separately. Creating a record can wait for an engine; loading one can't, so it reads the cache and gives no hint while the cache is cold:

```typescript
@RegisterClass(EntitySubtypeResolver, 'Products')
export class ProductSubtypeResolver extends EntitySubtypeResolver {
    // Creating a record: the answer must be right, so wait for the engine.
    public async Resolve(record: BaseEntity): Promise<string | null> {
        await ProductTypeEngine.Instance.Config(false, record.ContextCurrentUser);
        return this.extensionFor(record);
    }

    // Loading a record: answer from memory, or not at all.
    public override ResolveLoadHint(record: BaseEntity): string | null {
        return ProductTypeEngine.Instance.Loaded ? this.extensionFor(record) : null;
    }

    private extensionFor(record: BaseEntity): string | null {
        const product = record as ProductEntity;
        return ProductTypeEngine.Instance.GetProductType(product.ProductTypeID)?.ProductExtensionEntity ?? null;
    }
}
```

`BaseEntity` checks the registered class for a `ResolveLoadHint` override once, without constructing it, so a resolver that doesn't give load hints is never constructed when records load. One that does is constructed once per entity and shared by every record it loads, so keep it stateless. Override it as a method: an arrow-function property isn't seen.

For well-formed data, a hint changes the number of round trips, not which child is linked or whether the load succeeds:

- **A hinted child with no row, where the record has no subtype row at all**, is a normal state: core never creates a subtype row on save, so a typed record saved through a generic form or an import, or older than its type's subtype, has none. The discovery query finds nothing, and the record loads with no child. That costs one extra round trip per load, so opt in when records of subtyped types have their subtype rows. Nothing is logged as an error; with verbose logging on (`MJ_VERBOSE`) there is one line per entity and hinted child.
- **A hinted child with no row, where the record's subtype row is in another child**: the discovery query links the real one, and `LogError` reports that the rule and the data disagree, once per entity and pair of subtypes.
- **"No subtype"** from the rule still runs the discovery query: only the query can tell whether an older record kept a child row.
- **A child the user can't read** isn't loaded from the hint; the discovery path decides, as it would without a hint.
- **A resolver that throws or rejects** is logged once per entity, **a rule that names an entity which isn't a declared IS-A child** once per name, and the record loads as it would without a hint.
- **A promotion** (`AttachToParent`) loads the parent without asking its rule: the child row it adds doesn't exist yet.
- **Overlapping parents** (`AllowMultipleSubtypes = true`) never ask the rule: they list every child with `FindISAChildEntities`.

Three benign exceptions:

- **Reading the hinted child's row fails**: the load falls back to the discovery query, so a transient failure now recovers where it used to fail the load. A lasting one reads the row twice, then fails as before. A failure after the row was read, such as in the child's own child discovery or its eager companions, fails the load at once, as it does without a hint.
- **Two child rows**, which break the disjoint rule: the discovery query's `UNION ALL` has no order, so it links either one; a hint links the one the rule names.
- **A provider without `FindISAChildEntity`** links no child without a hint, and the hinted child with one.

### Generic Type Extensions (`Entity.SubtypeSelector`)

Every "type table plus extension entity" pattern in MemberJunction and Open Apps can be expressed declaratively on the parent entity via `MJ: Entities.SubtypeSelector` (`IEntitySubtypeSelectorConfig` on `EntityInfo.SubtypeSelectorObject`), eliminating hand-written child-row creation, subtype-change guards, behavior dispatch, and form-folding glue.

```json
{
  "Path": "CommentTypeID.ExtensionEntity",
  "UseForLoadedRecords": true,
  "AutoEnsureOnSave": true,
  "OnSubtypeChange": "Refuse",
  "Driver": {
    "Path": "CommentTypeID.DriverClass",
    "BaseClass": "CommentTypeDriver"
  },
  "FoldIntoForm": false,
  "UIDriver": {
    "Path": "CommentTypeID.UIDriverClass"
  }
}
```

#### `IEntitySubtypeSelectorConfig` Settings Reference

All fields beyond `Path` are optional, so existing selector declarations preserve their exact prior behavior:

| Setting | Type & Default | Behavior |
|---|---|---|
| `Path` | `string` (required) | Dotted foreign-key path from the parent entity to the string column naming the IS-A child entity (e.g., `TypeID.ExtensionEntity` or `ProductID.ProductTypeID.OrderLineExtensionEntity`). |
| `UseForLoadedRecords` | `boolean`, `false` | Uses in-memory `BaseEngine` caches to resolve load hints without running the `UNION ALL` discovery query (see [Knowing the Subtype on Load](#knowing-the-subtype-on-load)). |
| `AutoEnsureOnSave` | `boolean`, `false` | During `BaseEntity.Save()`, automatically attaches and persists the declared IS-A child inside the same entity transaction whenever it is missing — callers never need to call `EnsureISAChild()` manually. Supports multi-level selector chains (e.g., `MJ: Conversations` → `MJ: Comments` → `MJ: Field Suggestions`) in one transaction. |
| `OnSubtypeChange` | `'Refuse' \| 'Replace'`, `'Refuse'` | Governs what happens when a saved record's type changes to one naming a different IS-A child. Moving from a type with **no** extension (`null`) to one **with** an extension is always allowed. Moving between two non-null subtypes (or from an extension subtype to `null`) fails validation under `'Refuse'`, whereas `'Replace'` deletes the old child row and creates the new child row inside the same entity transaction (recording `MJ: Record Changes` entries when `TrackRecordChanges` is enabled). |
| `Driver` | `{ Path: string; BaseClass: string }`, omitted | Resolves a behavior class named on the type row (e.g., `TypeID.DriverClass`) via `MJGlobal.Instance.ClassFactory`, cached per `(BaseClass, DriverClass)`. When present on the resolved driver (`EntitySubtypeDriverBase`), `BaseEntity` automatically invokes `Validate()`, `BeforeSave()`, `AfterSave()`, and `OnFieldChanged()`. Domain-specific hooks (such as `CommentTypeDriver.OnAccept` and `OnRecordChanged`) live on the family's base class. |
| `FoldIntoForm` | `boolean`, `false` | Opt-in Angular form folding (`@memberjunction/ng-base-forms`): `<mj-record-form-container>` mounts `<mj-folded-subtype-section>` immediately when a user selects a type — **including on an unsaved new record before its first save** — participating in `BaseFormComponent` dirty tracking, validation, and `CancelEdit()` revert while `<mj-isa-related-panel>` suppresses duplicate subtype cards. |
| `RequireResolvedSubtype` | `boolean`, `false` | Disjoint-parent-only (`AllowMultipleSubtypes = false`). When `true`, parent and resolved child behave as one logical record: whenever the selector resolves to a subtype entity, that subtype must be attached on save (records whose selector resolves to `null`, such as plain Chat conversations, remain allowed unless a subclass overrides `ValidateRequiredSubtype`), deleting a child directly cascades upward to its parent, deleting the parent cascades downward to its child regardless of `CascadeDeletes`, and `<mj-folded-subtype-section>` displays a required indicator when a resolved subtype is missing and `BaseEntity` will not resolve it automatically (`AutoEnsureOnSave` / `OnSubtypeChange: 'Replace'`). |
| `UIDriver` | `{ Path: string }`, omitted | Resolves an `EntitySubtypeUIDriverBase` Angular component class named on the type row (e.g., `CommentTypeID.UIDriverClass`) via `ClassFactory`. Used in place of generated child fields when `FoldIntoForm: true`, and reusable by specialized surfaces such as `<mj-record-comments>` (`FieldSuggestionCardComponent`). |

#### Type-Row `ExtensionEntity` Save Validation

Whenever a record in a type table is saved (for example `MJ: Conversation Types`, `MJ: Comment Types`, `MJ_BizApps_Tasks: Task Types`, or `MJ_BizApps_Orders: Product Types`), `BaseEntity` inspects any parent entity whose `SubtypeSelector.Path` terminates on that type entity's extension column and validates that:
1. Any non-empty `ExtensionEntity` value resolves to a real `EntityInfo` in `Metadata.Entities`, and
2. That target entity declares `ParentID === parentEntity.ID` (a direct IS-A child of the selector's parent entity).

Invalid or misspelled entity names fail `Validate()` immediately before hitting the database, preventing metadata drift.

#### Canonical Declarations Across MJ Core & BizApps

| Parent Entity | `Path` | Configured Options |
|---|---|---|
| `MJ: Conversations` | `TypeID.ExtensionEntity` | `UseForLoadedRecords: true`, `AutoEnsureOnSave: true`, `Driver: { Path: "TypeID.DriverClass", BaseClass: "ConversationTypeDriver" }` |
| `MJ: Comments` | `CommentTypeID.ExtensionEntity` | `UseForLoadedRecords: true`, `AutoEnsureOnSave: true`, `Driver: { Path: "CommentTypeID.DriverClass", BaseClass: "CommentTypeDriver" }`, `UIDriver: { Path: "CommentTypeID.UIDriverClass" }` |
| `MJ_BizApps_Tasks: Tasks` | `TypeID.ExtensionEntity` | `AutoEnsureOnSave: true`, `OnSubtypeChange: "Refuse"`, `FoldIntoForm: true` |
| `MJ_BizApps_Orders: Products` & `Order Lines` | `ProductTypeID.ProductExtensionEntity` / `ProductID.ProductTypeID.OrderLineExtensionEntity` | `UseForLoadedRecords: true`, `AutoEnsureOnSave: true` |

### ISAParent / ISAChild Accessors

```typescript
// Navigate the bidirectional chain
const meeting = await md.GetEntityObject<MeetingEntity>('Meetings');
await meeting.Load(someId);

meeting.ISAParent;    // ProductEntity instance (or null if root)
meeting.ISAChild;     // WebinarEntity instance (or null if leaf/no child)
meeting.LeafEntity;   // Walks to the deepest child (Webinar)
meeting.RootEntity;   // Walks to the topmost parent (Product)

// Walk the full chain manually
let entity: BaseEntity | null = meeting.RootEntity;
while (entity) {
    console.log(entity.EntityInfo.Name);
    entity = entity.ISAChild;
}
// Output: Products → Meetings → Webinars
```

### Save Delegation & Role-Model Delete

When you call `Save()` on a **non-leaf** entity that has a child, it delegates to the leaf so the full chain saves top-down in one transaction.

`Delete()` follows **role-model semantics**:
- **Deleting a parent** cascades downward through all live IS-A descendants bottom-up inside one transaction (each child runs its own permissions, RLS, validation, and actions) before deleting the parent itself.
- **Deleting a child** deletes only that child (and any descendants of that child) by default, leaving the parent intact — unless the disjoint parent declares `SubtypeSelector.RequireResolvedSubtype: true`, in which case deleting the child also deletes the parent so no bare parent row remains.

```typescript
// Loading a Meeting that has a Webinar child record
const meeting = await md.GetEntityObject<MeetingEntity>('Meetings');
await meeting.Load(someId);

// Modify a Meeting-specific field
meeting.MaxAttendees = 500;

// Save delegates to leaf (Webinar) which saves the FULL chain
await meeting.Save();
// Internally: meeting.LeafEntity.Save() → saves Product → Meeting → Webinar

// Deleting Meeting cascades downward to Webinar first, then deletes Meeting
// (leaving Product intact unless Product sets RequireResolvedSubtype: true)
await meeting.Delete();
```

`IsParentEntitySave` / `IsParentEntityDelete` / `IsChildCascadeDelete` coordinate chain direction without infinite re-delegation.

## BaseEntity IS-A Orchestration

### Set/Get Routing

When a child entity has `_parentEntity`, field access is automatically routed:

```typescript
// These methods in BaseEntity handle routing transparently:

// Set() — routes parent fields to _parentEntity, mirrors locally for UI
webinar.Set('Name', 'Tech Conference');
// → Sets on _parentEntity._parentEntity (ProductEntity)
// → Also mirrors value on Webinar's local field (for UI binding)

// Get() — returns from authoritative source
webinar.Get('Name');
// → Returns from ProductEntity (authoritative, not the local mirror)

// SetMany() — splits fields between own and parent
webinar.SetMany({ Name: 'Conf', StreamURL: 'https://...' });
// → 'Name' routes to parent chain
// → 'StreamURL' stays on Webinar

// GetAll() — merges all levels
webinar.GetAll();
// → Returns { ID, Name, Price, SKU, StartTime, MaxAttendees, Location, StreamURL, Platform }
```

### Dirty Tracking

```typescript
// Dirty includes parent chain
webinar.Set('Name', 'New Name');  // Modifies Product field
webinar.Dirty;  // true — because _parentEntity._parentEntity is dirty

// Revert cascades through chain
webinar.Revert();  // Reverts Webinar + Meeting + Product
```

### Validation

```typescript
const result = webinar.Validate();
// Runs validation on:
// 1. Product fields (via _parentEntity._parentEntity.Validate())
// 2. Meeting fields (via _parentEntity.Validate())
// 3. Webinar's own fields
// All errors merged into single ValidationResult
```

### Save Orchestration

```mermaid
sequenceDiagram
    participant App as Application
    participant W as WebinarEntity
    participant M as MeetingEntity (hidden)
    participant P as ProductEntity (hidden)
    participant Prov as SQLServerDataProvider
    participant DB as SQL Server

    App->>W: Save()
    W->>Prov: BeginEntityTransaction()
    Prov-->>W: Scope (new transaction, or joins one already in flight)

    W->>P: Save({ IsParentEntitySave: true })
    P->>Prov: Save(ProductEntity) [uses ambient transaction]
    Prov->>DB: EXEC spCreateProduct / spUpdateProduct
    DB-->>Prov: Result
    Prov-->>P: Success

    W->>M: Save({ IsParentEntitySave: true })
    M->>Prov: Save(MeetingEntity) [uses ambient transaction]
    Prov->>DB: EXEC spCreateMeeting / spUpdateMeeting
    DB-->>Prov: Result
    Prov-->>M: Success

    W->>Prov: Save(WebinarEntity) [own save]
    Prov->>DB: EXEC spCreateWebinar / spUpdateWebinar
    DB-->>Prov: Result

    W->>Prov: scope.Commit()
    Prov->>DB: COMMIT TRANSACTION (only if outermost)
    W-->>App: true (success)
```

**Save order:** Parent → ... → Child (Product first, then Meeting, then Webinar)

**On failure:** The entire transaction is rolled back — no partial saves. Every level of the chain
also goes back, in memory, to how it was before `Save()`. Each parent was finalized as saved and
clean when its own write returned, so it gets back its saved flag, its values and its pending edits:
a new chain reads as unsaved again, and a retry writes every level. An edit made while the save was
in flight is kept, and still counts as an edit. The same holds on the client, where each parent's
save is recorded in memory and the leaf's one mutation carries the whole chain.

> ### ⚠️ Transaction handling changed in 6.2
>
> IS-A chains previously called a dedicated provider trio — `BeginISATransaction()` /
> `CommitISATransaction()` / `RollbackISATransaction()` — and propagated the resulting handle down
> the parent chain via `PropagateTransactionToParents()`.
>
> **The problem:** `BeginISATransaction()` opened a *brand-new physical transaction on the pool* with
> no depth awareness, while `DatabaseProviderBase.BeginTransaction()` — used by every hand-written
> application cascade — is depth-counted and savepoint-aware. The two were blind to each other. An
> IS-A entity saved inside an application transaction therefore wrote into **two independent
> transactions**; rolling one back left the other committed, and nothing raised an error.
>
> **The fix:** IS-A now calls the same `BeginEntityTransaction()` everything else does. The provider
> arbitrates — starting a physical transaction or joining one already in flight as a savepoint — so
> participants stay ignorant of each other *and* end up in one transaction. Because the ambient
> transaction is picked up automatically by any `ExecuteSQL` call with no explicit
> `connectionSource`, there is nothing left to propagate.
>
> **🚨 Removed, not deprecated.** 6.x LTS had not shipped, so the old surface was deleted outright
> rather than carried as debt: the three `*ISATransaction` provider methods,
> `BaseEntity.ProviderTransaction`, and `BaseEntity.PropagateTransactionToParents()` are all gone.
> Nothing set the handle after the unification, and the provider reads that consumed it were already
> dead — an `ExecuteSQL` call with no explicit `connectionSource` picks up the ambient transaction,
> which is exactly what the scope opens. Callers that hand-managed a handle should open a scope
> instead: `BeginEntityTransaction()`, or `RunInEntityTransaction(provider, work)`.
>
> See [Transactions, Batching & Entity Graphs](../../../guides/TRANSACTIONS_AND_BATCHING_GUIDE.md).

### Delete Orchestration

```mermaid
sequenceDiagram
    participant App as Application
    participant W as WebinarEntity
    participant M as MeetingEntity (hidden)
    participant P as ProductEntity (hidden)
    participant DB as SQL Server

    App->>W: Delete()
    W->>W: BeginEntityTransaction()

    W->>DB: DELETE from Webinar (own row first)
    DB-->>W: Success

    W->>M: Delete({ IsParentEntityDelete: true })
    M->>DB: DELETE from Meeting
    DB-->>M: Success

    M->>P: Delete({ IsParentEntityDelete: true })
    P->>DB: DELETE from Product
    DB-->>P: Success

    W->>W: scope.Commit()
    W->>W: NewRecord() on every level, still linked
    W-->>App: true (success)
```

**Delete order:** Child → ... → Parent (Webinar first, then Meeting, then Product)

This order is required because of foreign key constraints — the child row references the parent row.

A parent `Delete()` that the leaf calls with `IsParentEntityDelete` returns after that row is deleted. The call the application awaits is the leaf's.

The GraphQL client sends one delete for the chain. `Delete()` with `IsParentEntityDelete` records success and does not send a second mutation for a row the leaf's mutation already removed.

**On failure:** The entire transaction is rolled back, so no row is deleted, and every level of the
chain stays in memory as it was before `Delete()`: saved, under the same key, and still linked, so the
same call can be retried. That holds because nothing is reset until the chain commits: each level is
reset with `NewRecord()` once the commit succeeds, and so is each record that a parent's related-record
collections deleted along the way. The failure is recorded on the leaf, the record the application
called, whichever level failed. A parent's failure reads
`Failed to delete parent entity '<name>': <its reason>`, and a failed commit is recorded with the
commit's own error.

On the client there is nothing to roll back: each parent's delete is answered in memory, and the
leaf's one mutation deletes the whole chain in a single server transaction. Each level resets as its
delete returns, as before.

### Parent Delete Protection

Deleting an IS-A parent honors `Entity.CascadeDeletes`:

- **`CascadeDeletes = false` (default):** Deleting a parent that has any live IS-A child record is refused before opening a transaction:

```typescript
const product = await md.GetEntityObject<ProductEntity>('Products');
await product.InnerLoad(someId);
await product.Delete();
// Error: "Cannot delete Products record '<id>': it is referenced as a Meetings record.
//         Delete the Meetings record first, or enable CascadeDeletes on the Products entity."
```

- **`CascadeDeletes = true`:** Deleting the parent automatically cascades downward to all live IS-A descendants bottom-up inside a single transaction, running each child's own `Delete()` (permissions, RLS, subclass overrides, hooks, and Record Changes). In a legacy mixed `Hard` parent → `Soft` child family, the Hard parent's cascade hard-purges Soft descendants only when `CascadeDeletes = true`.
- **Upward delete (independent of `CascadeDeletes`):** Deleting a child directly leaves its parent intact by default (role model). When a disjoint parent sets `SubtypeSelector.RequireResolvedSubtype: true`, deleting a child directly always cascades upward to delete its parent in the same transaction regardless of `CascadeDeletes`. Subclasses can still override either direction.

### Disjoint Subtype Enforcement

MemberJunction enforces **disjoint subtypes** by default — a parent record can only be ONE child type at a time. If a Product ID already exists as a Meeting, attempting to create a Publication with the same ID will fail:

```typescript
// Product #123 already exists as a Meeting
const pub = await md.GetEntityObject('Publications');
pub.NewRecord();
pub.Set('ID', '123');  // Same ID as existing Meeting
await pub.Save();
// Error: "Disjoint subtype violation: ID '123' already exists in sibling
//         entity 'Meetings'. An entity can only be one child type."
```

### Overlapping Subtypes

When `Entity.AllowMultipleSubtypes = true` on a parent entity, the disjoint enforcement is bypassed and **multiple child types can coexist** for the same parent record. This models real-world identity hierarchies:

```
Person (AllowMultipleSubtypes = true)
  ├── Member      (John can be a Member AND a Volunteer)
  ├── Volunteer
  └── Speaker
```

#### How It Differs from Disjoint

| Behavior | Disjoint (default) | Overlapping |
|----------|-------------------|-------------|
| Child types per PK | Exactly one | Multiple |
| `ISAChild` on parent | Returns the one child | Returns `null` |
| `ISAChildren` on parent | `null` | `[{entityName: 'Members'}, ...]` |
| `LeafEntity` on parent | Walks to deepest child | Returns `this` (stops here) |
| Save delegation | Delegates to leaf | No delegation (save just this entity) |
| Delete cascade | Downward on parent delete when `CascadeDeletes = true` (refused when `false`); upward on direct child delete only when `SubtypeSelector.RequireResolvedSubtype = true` | Downward on parent delete when `CascadeDeletes = true` (refused when `false`); upward delete never removes parent |
| `EnforceDisjointSubtype` | Called on CREATE | Skipped |

#### Discovering Overlapping Children

After a record is loaded for an overlapping parent, `InitializeChildEntity()` calls `FindISAChildEntities` (plural) to discover ALL child types:

```typescript
const person = await md.GetEntityObject<PersonEntity>('Persons');
await person.Load(someId);

person.ISAChild;      // null — no single child to chain to
person.ISAChildren;   // [{entityName: 'Members'}, {entityName: 'Volunteers'}]
person.LeafEntity;    // person itself (stops at overlapping parent)
```

To work with a specific child type, load it directly:

```typescript
const member = await md.GetEntityObject<MemberEntity>('Members');
await member.Load(someId);  // Loads with same PK
member.ISAParent;  // PersonEntity instance (normal parent chain)
```

#### Delete Safety for Overlapping Subtypes

When deleting a child of an overlapping parent, the framework checks for remaining siblings before cascading:

```typescript
// Person has both a Member and a Volunteer record
const member = await md.GetEntityObject<MemberEntity>('Members');
await member.Load(personId);
await member.Delete();
// → Deletes Member row
// → Checks: does Person still have other children? YES (Volunteer exists)
// → Person is PRESERVED

const volunteer = await md.GetEntityObject<VolunteerEntity>('Volunteers');
await volunteer.Load(personId);
await volunteer.Delete();
// → Deletes Volunteer row
// → Checks: does Person still have other children? NO
// → Person is also DELETED (cascade)
```

#### Record Change Propagation

When `TrackRecordChanges = true` on entities in an overlapping hierarchy, saving through one branch automatically propagates Record Change entries to sibling branches. This ensures all branches stay aware of ancestor-level changes.

For example, saving a Member record that modifies Person.Name:
1. The save chain writes `Person → Member` as normal
2. After all chain saves complete (but before transaction commit), the framework walks up looking for overlapping branch points with tracked changes
3. For each overlapping parent that changed, it generates Record Change entries for all sibling branches (e.g., Volunteers, Speakers)
4. The SQL batch executes within the same transaction for atomicity

#### Setting Up Overlapping Subtypes

```sql
-- Enable overlapping subtypes on the parent entity
UPDATE [__mj].[Entity]
SET AllowMultipleSubtypes = 1
WHERE Name = 'Persons';
```

No other changes are needed — the existing IS-A infrastructure handles everything else automatically.

## Creating a Child Record

**Create the CHILD and set fields from anywhere in the chain. One save writes every table.**

You do not create the parent and then attach a child to it. You create the child, set both its own
fields and its ancestors', and save once — `BaseEntity` routes each field to the entity that owns it
via `EntityInfo.ParentEntityFieldNames`, saves the chain root-first, and shares one primary key
across every level.

```typescript
// Webinar IS-A Meeting IS-A Product
const webinar = await md.GetEntityObject<WebinarEntity>('Webinars', contextUser);
webinar.NewRecord();

// Webinar's own fields
webinar.RecordingURL = 'https://example.com/rec/123';
webinar.MaxViewers   = 500;

// Meeting's fields — one level up
webinar.StartTime    = new Date('2026-03-01T15:00:00Z');
webinar.Location     = 'Online';

// Product's fields — two levels up. Set on the SAME object.
webinar.Name         = 'Q1 Product Webinar';
webinar.Status       = 'Active';
webinar.CompanyID    = companyId;

await webinar.Save();   // writes Product, then Meeting, then Webinar — one call
```

There is no depth limit: a field belonging to any ancestor is set on the child object and routed
upward. `Get` reads back the same way, so `webinar.Name` returns the Product's `Name`.

### Set the parent's required fields, or the save fails

The most common IS-A mistake is forgetting a NOT NULL column that lives on an ANCESTOR table. The
child's own fields are all present, the child looks complete, and the save still fails — because the
parent insert is rejected first.

```typescript
const webinar = await md.GetEntityObject<WebinarEntity>('Webinars', contextUser);
webinar.NewRecord();
webinar.RecordingURL = 'https://example.com/rec/123';   // child fields only
await webinar.Save();   // → false. Product.Name is NOT NULL and was never set.
```

From v5.50.0 the failure explains itself:

```
Failed to save parent entity 'Products': Name cannot be null; Status cannot be null
```

**Before v5.50.0 this returned `false` with `LatestResult === null` and an empty `ResultHistory`** —
every result had been written to the parent object, which callers hold no reference to. If you are on
an older version and a child save returns `false` with no message anywhere, this is almost certainly
why; read `entity.ISAParent?.LatestResult` to see it.

### Anti-pattern: creating the parent, then "attaching" a child

```typescript
// ❌ WRONG — this is not how IS-A works
const product = await md.GetEntityObject<ProductEntity>('Products', contextUser);
product.NewRecord();
product.Name = 'Q1 Product Webinar';
await product.Save();                       // parent row exists

const webinar = await md.GetEntityObject<WebinarEntity>('Webinars', contextUser);
webinar.NewRecord();
webinar.Set('ID', product.ID);              // trying to adopt the parent's key
webinar.RecordingURL = '...';
await webinar.Save();                       // → false
```

`NewRecord()` starts a NEW chain, so this creates a second parent and then fights the first over the
primary key. Use the correct form above instead: one `GetEntityObject` on the child, one `Save`.

If you genuinely need to add a child to a parent row that ALREADY exists — a subtype decided after
the fact — that is a different operation from creation, and IS-A's save path does not model it: it
always saves the parent too, which fails if the parent is immutable or frozen by a trigger. Handle
that case explicitly rather than expecting `Save()` to attach.

## NewRecord & ID Propagation

`NewRecord()` walks the chain and shares one UUID across every level:

```typescript
const webinar = await md.GetEntityObject<WebinarEntity>('Webinars');
webinar.NewRecord();
// Internally:
// 1. Webinar generates UUID (e.g., 'abc-123')
// 2. Calls _parentEntity.NewRecord() → Meeting generates its own UUID
// 3. Propagates Webinar's ID to Meeting: meeting.Set('ID', 'abc-123')
// 4. Meeting calls _parentEntity.NewRecord() → Product generates UUID
// 5. Propagates Meeting's ID to Product: product.Set('ID', 'abc-123')
// Result: All three entities share 'abc-123' as their primary key
```

You never set the ID yourself — that shared key IS the relationship.

### EnsureISAChild on a new record

`EnsureISAChild()` attaches the declared child and copies the shared key onto it. A record that is not saved yet has no child row to read, so this does not load one. A saved parent still reads, and an empty result is an answer rather than a logged error.

## Provider Implementation

### SQLServerDataProvider

IS-A uses the **shared** entity transaction primitive, not an IS-A-specific one:

```typescript
// Inherited from DatabaseProviderBase; delegates to the provider's depth-counted
// BeginTransaction / CommitTransaction / RollbackTransaction.
async BeginEntityTransaction(): Promise<EntityTransactionScope>
```

The scope either starts a physical transaction or joins one already in flight (as a `SAVE
TRANSACTION` savepoint). Every stored-procedure call in the chain then runs inside it automatically,
because `ExecuteSQL` picks up the provider's ambient transaction whenever no explicit
`connectionSource` is supplied — so no handle has to be propagated along the chain.

The deprecated `BeginISATransaction` / `CommitISATransaction` / `RollbackISATransaction` trio still
exists on the provider for external callers, but MJ core no longer calls it. See the 6.2 note under
[Save Orchestration](#save-orchestration) for why it was retired.

### GraphQLDataProvider (Client-Side)

On the client, only the **leaf entity** sends a network request. Parent entity saves are handled by `BaseEntity._InnerSave()` which runs the full ORM pipeline (validation, events) but skips the actual network call when `options.IsParentEntitySave === true`:

```mermaid
flowchart TD
    A[Client: webinar.Save] --> B{IsParentEntitySave?}
    B -->|No - Leaf entity| C[Send GraphQL Mutation<br/>includes ALL fields from chain]
    B -->|Yes - Parent entity| D[Skip network call<br/>Return entity.GetAll as result]

    C --> E[Server receives full field set]
    E --> F[Server-side BaseEntity handles<br/>IS-A save orchestration with transactions]
```

## CodeGen Integration

### View Generation

For IS-A child entities, CodeGen generates views with parent JOINs:

```sql
-- Generated view for Meetings (child of Products)
CREATE VIEW [dbo].[vwMeetings] AS
SELECT
    m.*,                          -- Meeting's own columns
    p.[Name], p.[Price], p.[SKU]  -- Product's columns via JOIN
FROM
    [dbo].[Meeting] m
INNER JOIN
    [dbo].[Product] p ON m.[ID] = p.[ID]  -- PK-to-PK join
```

### SP Generation

Stored procedures only include the child entity's own table columns:

```sql
-- spCreateMeeting only has Meeting-specific parameters
CREATE PROCEDURE [dbo].[spCreateMeeting]
    @ID uniqueidentifier,
    @StartTime datetime,
    @MaxAttendees int,
    @Location nvarchar(255)
AS
    INSERT INTO [dbo].[Meeting] (ID, StartTime, MaxAttendees, Location)
    VALUES (@ID, @StartTime, @MaxAttendees, @Location);

    SELECT * FROM [dbo].[vwMeetings] WHERE ID = @ID  -- Returns ALL fields including parent
```

### GraphQL Input Types

Input types include parent chain fields so the client can send everything in one mutation:

```graphql
input CreateMeetingInput {
  # Meeting's own fields
  StartTime: DateTime!
  MaxAttendees: Int
  Location: String

  # Inherited from Product (IS-A parent)
  Name: String!
  Price: Float
  SKU: String
}
```

### Entity Class Generation

Generated TypeScript classes include typed accessors for parent fields with JSDoc annotations:

```typescript
export class MeetingEntity extends BaseEntity<MeetingEntity> {
    // Own fields
    get StartTime(): Date { return this.Get('StartTime'); }
    set StartTime(value: Date) { this.Set('StartTime', value); }

    /**
     * IS-A Source: Inherited from Products
     */
    get Name(): string { return this.Get('Name'); }
    set Name(value: string) { this.Set('Name', value); }

    /**
     * IS-A Source: Inherited from Products
     */
    get Price(): number | null { return this.Get('Price'); }
    set Price(value: number | null) { this.Set('Price', value); }
}
```

### Metadata Sync

`manageParentEntityFields()` in CodeGen creates virtual `EntityField` records for inherited fields:

- `IsVirtual = true` — field doesn't exist in child's own table
- `AllowUpdateAPI = true` — distinguishes IS-A parent fields from computed view fields
- Type, Length, Precision, Scale, AllowsNull — copied from parent field

**Collision detection:** If a child table has a column with the same name as a parent field, CodeGen logs a HARD ERROR and skips that entity.

## UI Integration

The enhanced Entity form in `core-entity-forms` displays IS-A information:

### Badges
- **IS-A Child** badge (blue): "IS-A Products" with link to parent
- **Parent Type** badge (green): "2 child types" for entities with children
- **Virtual Entity** badge (purple): For virtual entities (unrelated but co-displayed)

### IS-A Breadcrumb
Shows the full inheritance chain: `[Webinar] IS-A [Meeting] IS-A [Product]`

### Field Source Inspector
Expandable panel showing which fields come from which level:
- **Own fields** (blue tint): Fields defined on this entity's table
- **Inherited fields** (indigo tint): Fields from each parent, grouped by source

### Child Types Panel
Lists all child entities with live record counts (loaded asynchronously).

## Setting Up IS-A Relationships

### Step 1: Create Tables

```sql
-- Parent table
CREATE TABLE [dbo].[Product] (
    ID UNIQUEIDENTIFIER NOT NULL DEFAULT NEWSEQUENTIALID(),
    Name NVARCHAR(255) NOT NULL,
    Price DECIMAL(18,2),
    SKU NVARCHAR(50),
    CONSTRAINT PK_Product PRIMARY KEY (ID)
);

-- Child table — same PK type, FK to parent
CREATE TABLE [dbo].[Meeting] (
    ID UNIQUEIDENTIFIER NOT NULL,
    StartTime DATETIME NOT NULL,
    MaxAttendees INT,
    Location NVARCHAR(255),
    CONSTRAINT PK_Meeting PRIMARY KEY (ID),
    CONSTRAINT FK_Meeting_Product FOREIGN KEY (ID) REFERENCES [dbo].[Product](ID)
);
```

### Step 2: Set ParentID

After running CodeGen to create the entity metadata, set the `ParentID`:

```sql
UPDATE [__mj].[Entity]
SET ParentID = (SELECT ID FROM [__mj].[Entity] WHERE Name = 'Products')
WHERE Name = 'Meetings';
```

### Step 3: Run CodeGen Again

CodeGen will now:
1. Create virtual EntityField records for inherited fields
2. Generate the view with parent JOINs
3. Generate SPs with only the child's own columns
4. Generate GraphQL input types with parent fields
5. Generate TypeScript class with parent field accessors

## API Reference

### EntitySaveOptions (Extended)

```typescript
class EntitySaveOptions {
    IsParentEntitySave?: boolean;  // NEW: Signals this is an IS-A parent save
    IgnoreDirtyState: boolean;
    SkipEntityAIActions?: boolean;
    SkipEntityActions?: boolean;
    ReplayOnly?: boolean;
}
```

### EntityDeleteOptions (Extended)

```typescript
class EntityDeleteOptions {
    IsParentEntityDelete?: boolean;  // Signals an upward IS-A parent delete (RequireResolvedSubtype)
    IsChildCascadeDelete?: boolean;  // Internal: signals a downward IS-A cascade delete from parent
    SkipEntityAIActions?: boolean;
    SkipEntityActions?: boolean;
    ReplayOnly?: boolean;
}
```

### IEntityDataProvider (Extended)

```typescript
interface IEntityDataProvider {
    // Existing methods...
    Load(entity, key, relations, user): Promise<{}>
    Save(entity, user, options): Promise<{}>
    Delete(entity, options, user): Promise<boolean>

    // IS-A transaction methods (optional)
    BeginISATransaction?(): Promise<unknown>
    CommitISATransaction?(txn: unknown): Promise<void>
    RollbackISATransaction?(txn: unknown): Promise<void>

    // IS-A child discovery (optional)
    FindISAChildEntity?(
        entityInfo: EntityInfo,
        recordPKValue: string,
        contextUser?: UserInfo
    ): Promise<{ ChildEntityName: string } | null>

    // IS-A overlapping child discovery (optional)
    FindISAChildEntities?(
        entityInfo: EntityInfo,
        recordPKValue: string,
        contextUser?: UserInfo
    ): Promise<{ ChildEntityName: string }[]>

    // IS-A record change propagation for overlapping subtypes is handled
    // internally by the server-side provider (e.g., SQLServerDataProvider)
    // during CommitISATransaction(). BaseEntity has no awareness of this.
}
```

### BaseEntity Properties

```typescript
class BaseEntity {
    // IS-A parent entity reference (upward link)
    get ISAParent(): BaseEntity | null;

    // IS-A child entity reference (downward link)
    // Returns null for overlapping parents — use ISAChildren instead
    get ISAChild(): BaseEntity | null;

    // Overlapping children (AllowMultipleSubtypes = true parents only)
    // Returns list of child entity names with records for this PK, or null
    get ISAChildren(): { entityName: string }[] | null;

    // Walk to deepest child (returns this if no children or overlapping parent)
    get LeafEntity(): BaseEntity;

    // Walk to topmost parent (returns this if no parents)
    get RootEntity(): BaseEntity;

    // @deprecated — use ISAParent instead
    get ISAParentEntity(): BaseEntity | null;

    // Resolve the declared IS-A child entity name for the current record values
    async ResolveSubtypeEntityName(): Promise<string | null>;

    // Ensure the declared IS-A child instance is created and linked in memory
    async EnsureISAChild(): Promise<BaseEntity | null>;

    // Reconcile the in-memory IS-A child when a type FK changes (used by folded forms & Save())
    async ReconcileISAChild(): Promise<BaseEntity | null>;

    // Resolve the EntitySubtypeDriverBase subclass named by SubtypeSelector.Driver
    async ResolveSubtypeDriver<T extends EntitySubtypeDriverBase = EntitySubtypeDriverBase>(): Promise<T | null>;

    // Resolve the UI driver class name from SubtypeSelector.UIDriver
    async ResolveSubtypeUIDriverName(): Promise<string | null>;

    // Static helper: resolve the leaf entity name for a given entity/PK
    static async ResolveLeafEntity(
        entityName: string,
        primaryKey: CompositeKey,
        contextUser?: UserInfo
    ): Promise<{ LeafEntityName: string; IsLeaf: boolean }>
}
```

## Soft Deletes Across an IS-A Chain

- **Base-table joins with ancestor soft-delete predicates in child views**: CodeGen joins every IS-A child base view directly to each ancestor's `BaseTable` (`__mj_isa_p1` = direct parent, `__mj_isa_p2` = grandparent, ...) and emits an explicit `<alias>.__mj_DeletedAt IS NULL` predicate for every ancestor with `DeleteType = 'Soft'`. Soft-deleting any ancestor therefore hides all of its descendants from their generated base views while keeping child view queries fast on both SQL Server and PostgreSQL.
- **View-only child discovery**: `FindISAChildEntity` and `FindISAChildEntities` always probe child `BaseView`s (never `BaseTable` and no `_IncludeDeleted` companion views), so view-only database logins work out of the box and soft-deleted subtype rows are excluded automatically.
- **Downward `CascadeDeletes` & bidirectional `RequireResolvedSubtype`**: Deleting a role-model parent cascades downward to live IS-A descendants only when `CascadeDeletes = true` (when `false`, the delete is refused with the standard child-exists error). Cascade discovery queries child views without caller RLS hiding live children, then loads and deletes each child as the deleting user so unreadable or undeletable children fail and roll back cleanly. Deleting a child directly leaves its parent intact by default, unless the disjoint parent sets `SubtypeSelector.RequireResolvedSubtype: true` — in which case parent and resolved child delete together in both directions (child delete cascades upward to parent, and parent delete cascades downward to child) in one transaction regardless of `CascadeDeletes`.
- **Mixed Hard/Soft families & CodeGen validation**: All entities in an IS-A family should share the same `DeleteType` (`Soft` or `Hard`). `ValidateISAHierarchyRules` warns on mixed delete types (`mixed-delete-type`) and parent/child delete-permission mismatches (`delete-permission-superset`), and errors (failing CodeGen) on invalid `RequireResolvedSubtype` declarations. When a legacy hierarchy pairs a `Hard` parent with a `Soft` child, the Hard parent's generated `spDelete` physically purges already soft-deleted Soft descendants bottom-up before deleting the parent row so the FK constraint succeeds (for live Soft children, this happens automatically during parent delete only when `CascadeDeletes = true`).
- **Deletes made outside MJ (raw SQL)**: A delete made via raw SQL (`UPDATE ... SET __mj_DeletedAt = ...` or `DELETE FROM ...`) does **not** cascade and is **not** recorded for restore. A parent soft-deleted by raw SQL still hides its children through their generated base views (because the child views filter on the parent's `__mj_DeletedAt IS NULL`), **but** the child rows themselves are not deleted and remain unstamped in their base tables.

## Troubleshooting

| Issue | Cause | Solution |
|-------|-------|----------|
| Parent fields not appearing in view | `ParentID` not set on entity | Set `Entity.ParentID` to parent entity's ID |
| "Field collision" error in CodeGen | Child table has column with same name as parent field | Rename the child column to avoid conflict |
| Disjoint violation on save | Same ID exists in a sibling child entity | Each record can only be one child type |
| Save fails with rollback | Parent entity validation failed | Check parent entity field requirements — most often a NOT NULL column on an ANCESTOR table that was never set. See [Creating a Child Record](#creating-a-child-record) |
| Save returns `false` with NO message, empty `ResultHistory` | Parent save failed on core **< 5.50.0**, where the result was recorded only on the parent object | Upgrade to 5.50.0+, which reports `Failed to save parent entity '<Name>': <detail>`. On older versions read `entity.ISAParent?.LatestResult` |
| Delete blocked on parent | Live child record(s) exist and `CascadeDeletes = false` | Delete the child record(s) first, or enable `CascadeDeletes` on the parent entity |
| `_parentEntity` is null | Entity not properly initialized | Ensure `GetEntityObject()` is used (not direct constructor) |
| `ISAChild` is null after Load | Provider doesn't implement `FindISAChildEntity` | Update provider or use `ResolveLeafEntity()` static method |
| `ISAChild` is null on overlapping parent | Expected — overlapping parents return null for `ISAChild` | Use `ISAChildren` to get the list of child entity names |
| Save on branch entity not saving all fields | Child entity not discovered | Ensure record was loaded with `Load()` (not just `SetMany()`) |
| Child discovery adds latency | Extra query per Load for parent-type entities, and a round trip per record in the browser | Opt the entity in to load hints (`ResolveLoadHint`, or a selector with `UseForLoadedRecords`) — see [Knowing the Subtype on Load](#knowing-the-subtype-on-load) |
| `IS-A load hint: ... The rule and the data disagree.` in the log | The entity's subtype rule names a child that has no row for this record, and its subtype row is in another child, e.g. its type changed after its subtype row was written | Fix the rule or the data. The record still loads correctly, but each load costs an extra round trip until then |
| Parent not deleted after child delete | Default role model (`RequireResolvedSubtype` is false/unset) or overlapping parent | Expected — set `SubtypeSelector.RequireResolvedSubtype: true` on a disjoint parent if deleting a child should also delete the parent |
