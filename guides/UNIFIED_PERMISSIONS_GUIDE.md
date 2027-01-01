# Unified Permissions Guide

How MemberJunction answers **"can this user do this?"** across every kind of resource — agents, artifacts, dashboards, queries, collections, entity rows, and anything you add — through **one normalized model** instead of a dozen bespoke checks.

**Audience**: anyone gating an action, building a sharing UI, auditing access, or adding permissions to a new resource type.

---

## 1. The mental model: four concerns, one unifier

"Permissions" in MJ is not one thing. It's **four distinct concerns**, and conflating them is the #1 source of confusion:

| Concern | Question it answers | Mechanism | Where it lives |
|---|---|---|---|
| **Capability** | "Is this user *allowed the feature* at all?" | **Authorizations** (named, hierarchical grants) | `MJ: Authorizations` + `AuthorizationEvaluator` |
| **Row visibility (CRUD)** | "Which *rows* of this entity can this user read/create/update/delete?" | **Entity Permissions / RLS** (SQL WHERE injection) | `MJ: Entity Permissions` + `getRowLevelSecurityWhereClause` |
| **Per-resource access / sharing** | "Can this user *use / view / edit / own* this specific record?" | **Permission Providers** → the **PermissionEngine** | `PermissionProviderBase` + `PermissionEngine` |
| **Column visibility** | "Which *fields* of this entity can this user read/update/create?" | **Field-Level Security** (opt-in per entity) | `MJ: Entity Field Permissions` + [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md) |

The **third concern is the one that's "unified"** — and it's the subject of this guide. Every domain that has per-record access (an agent you can run, an artifact shared with you, a dashboard someone gave you Edit on) exposes its answer through **one common interface** so that sharing UIs, audit timelines, and programmatic checks treat them all identically.

```mermaid
flowchart TB
    subgraph Q["A permission question"]
        direction TB
        A["Can user U…"]
    end

    A -->|"…use the Skills FEATURE?"| CAP["Authorizations<br/>AuthorizationEvaluator.UserCanExecuteWithAncestors"]
    A -->|"…SEE these entity rows?"| RLS["Entity RLS<br/>getRowLevelSecurityWhereClause"]
    A -->|"…RUN / VIEW / EDIT this specific record?"| PE["PermissionEngine<br/>(unified across all domains)"]
    A -->|"…read/write this COLUMN?"| FLS["Field-Level Security<br/>EntityInfo.GetDeniedReadFields"]

    style CAP fill:#7c5295,stroke:#563a6b,color:#fff
    style RLS fill:#b8762f,stroke:#8a5722,color:#fff
    style PE fill:#2d8659,stroke:#1a5c3a,color:#fff
    style FLS fill:#a33b3b,stroke:#7a2b2b,color:#fff
```

> **Rule of thumb.** Gate a *button/feature* → **Authorization**. Filter a *list query* → **Entity RLS**. Check access to a *specific record* → **PermissionEngine**. Hide a *column* → **Field-Level Security**. They compose: e.g. the skill Share button is gated by the `Can Share Skills` **Authorization**, while who a skill is shared *with* is a **PermissionEngine** domain.

> **Field-Level Security is off by default and opt-in per entity** (`Entity.EnableFieldLevelSecurity`), so it costs one boolean test on entities that have not enabled it. **IS-A children inherit it:** `EntityInfo.FieldLevelSecurityApplies` is true when the entity's own flag *or any ancestor's* is on, and every runtime gate tests that rather than the entity's own flag. A child's mirror of a parent field is denied wherever the parent denies that field, whether or not the child has the flag on itself; the child's own rules can add denials but never re-open one the parent made. Fields the child defines itself follow only the child's rules. It is the **column** axis to Entity RLS's **row** axis, and unlike the other three it has **no exempt user** — not even the MJ system user. If you are building on an entity that has it enabled, read [its guide](FIELD_LEVEL_SECURITY_GUIDE.md) first: `BaseEntity.Get()` throws for a denied field, so display code must ask before it reads.

> **Who may change the people and roles these concerns are keyed on** is a separate set of server-enforced rules, and entity permissions alone do not tell you the answer. Holding `CanUpdate` on `MJ: Users`, `MJ: User Roles` or `MJ: Roles` is necessary but not sufficient: only an Owner (`User.Type = 'Owner'`) may create, delete or edit another user, change `Type`, or create, edit or delete a role, and a non-Owner may only grant, move or revoke a role they hold themselves. The MJ system user's role set is protected further, for every caller. The rules, the reason for each, the exact refusal messages and how to build admin UI around them are in the [User and Role Administration Guide](USER_AND_ROLE_ADMINISTRATION_GUIDE.md).

---

## 2. The unified core: `PermissionProviderBase` + `PermissionEngine`

### 2.1 The normalized vocabulary

Every domain maps its native storage (CRUD booleans, View/Edit/Owner levels, custom flags) onto **one shared vocabulary** (`packages/MJCore/src/generic/permissionInterfaces.ts`):

- **`PermissionAction`** = `'Read' | 'Create' | 'Update' | 'Delete' | 'Share' | 'Execute' | 'Admin'`
- **`GranteeType`** = `'User' | 'Role' | 'Everyone' | 'Public'`
- **`NormalizedPermission`** — the uniform record every provider emits: `{ DomainName, ResourceType, ResourceID, ResourceName?, GranteeType, GranteeID, GranteeName?, Actions[], Effect: 'Allow'|'Deny', SourceRecordID?, ExpiresAt? }`
- **`PermissionCheckResult`** = `{ Allowed, DomainName, Reason, MatchedPermission? }` — note the **`Reason`** string; every decision is self-explaining, which is what makes the audit UI and debug logs readable.

Because a `CanRun` bit and an `AccessLevel='Edit'` enum and an Access-Control-Rule all collapse to `Actions: PermissionAction[]`, a sharing UI can render **any** domain without knowing its storage.

### 2.2 The provider contract

A domain implements **`PermissionProviderBase`** (`@memberjunction/core`) — an abstract class registered with the ClassFactory:

```typescript
@RegisterClass(PermissionProviderBase, 'MJAIAgentPermissionProvider')
export class AIAgentPermissionProvider extends PermissionProviderBase {
    readonly DomainName = 'AI Agent Permissions';
    readonly Description = 'User- or role-level permissions on AI agents. Actions: View (Read), Run (Execute), Edit (Update), Delete.';
    readonly SupportedGranteeTypes: GranteeType[] = ['User', 'Role'];
    readonly SupportedActions: PermissionAction[] = ['Read', 'Execute', 'Update', 'Delete'];
    readonly SupportsDeny = false;

    GetResourceTypes(): string[] { return ['AI Agents']; }

    // The four data methods every provider implements:
    CheckPermission(user, resourceType, resourceId, action): Promise<PermissionCheckResult>;
    GetEffectivePermissions(user, resourceType, resourceId): Promise<NormalizedPermission[]>;
    GetUserResources(user, resourceType?): Promise<NormalizedPermission[]>;   // "everything this user can touch"
    GetResourcePermissions(resourceType, resourceId): Promise<NormalizedPermission[]>; // "who can touch this record"
}
```

The base class hands you the tedious parts so a provider stays ~150 lines:

- **`boolsToActions({ Read: row.CanView, Execute: row.CanRun, … })`** — collapse native flags to the normalized action list.
- **`fetchRows<T>(entityName, filter, fields, label)`** — provider-scoped `RunView` with logging.
- **`bulkLookupNames(entityName, ids[])`** — resolve resource IDs → display names in one query.
- **`buildNormalizedPermission({ … })`** — assemble a `NormalizedPermission` with `Effect: 'Allow'` defaulted.

### 2.3 The aggregator: `PermissionEngine`

`PermissionEngine` (`packages/MJCoreEntities/src/engines/PermissionEngine.ts`) is a `@RegisterForStartup` `BaseEngine` singleton that **discovers and fans out across every registered provider**:

1. On `Config()`, it loads the **`MJ: Permission Domains`** catalog (each row: `Name`, `ProviderClassName`, `IsActive`).
2. For each active domain, it `ClassFactory.CreateInstance(PermissionProviderBase, domain.ProviderClassName)` and stores it in a `domainName → provider` map. (So adding a domain is **data + a class**, never an edit to the engine.)
3. It exposes the unified API:

| Method | Answers | Powers |
|---|---|---|
| `CheckPermission(user, domain, resourceType, resourceId, action)` | "Is this one action allowed?" | Programmatic gates |
| `AuthorizeOrThrow(user, domain, resourceType, resourceId, action)` | same, but throws `PermissionDeniedError` | Server-side enforcement |
| `GetAllUserPermissions(user)` | "Everything, everywhere, this user can access" (parallel across all providers) | Sharing Center → *User Access Report* |
| `GetPermissionsSharedWithUser(grantee)` | "What was shared *with* me" | Sharing Center inbox |
| `GetPermissionsGrantedByUser(grantor)` | "What I've shared with others" | Sharing Center outbox |
| `GetResourcePermissions(domain, resourceType, resourceId)` | "Everyone who can touch this record" | Per-record share dialog |
| `GetAuditTimeline(filter)` | "Change history across permission tables" (via `RecordChange`) | Audit UI |

```mermaid
sequenceDiagram
    participant UI as Sharing Center / caller
    participant PE as PermissionEngine
    participant CAT as MJ: Permission Domains
    participant CF as ClassFactory
    participant P1 as AIAgentPermissionProvider
    participant P2 as ArtifactPermissionProvider
    participant Pn as …7 more providers

    Note over PE,CF: Config() — once at startup
    PE->>CAT: load active domains
    CAT-->>PE: [{AI Agent Permissions → MJAIAgentPermissionProvider}, …]
    PE->>CF: CreateInstance(PermissionProviderBase, ProviderClassName) ×N
    CF-->>PE: provider map (domainName → instance)

    Note over UI,Pn: GetAllUserPermissions(user)
    UI->>PE: GetAllUserPermissions(user)
    par fan-out (Promise.allSettled)
        PE->>P1: GetUserResources(user)
        PE->>P2: GetUserResources(user)
        PE->>Pn: GetUserResources(user)
    end
    P1-->>PE: NormalizedPermission[]
    P2-->>PE: NormalizedPermission[]
    Pn-->>PE: NormalizedPermission[]
    PE-->>UI: merged NormalizedPermission[] (one shape, all domains)
```

### 2.4 The domains that exist today

Ten providers ship in the catalog (`metadata/permission-domains/.permission-domains.json`):

| Domain (`Name`) | `ProviderClassName` | Resource type(s) | Backing storage |
|---|---|---|---|
| Entity Permissions | `MJEntityPermissionProvider` | (entities) | `MJ: Entity Permissions` (RLS, brought into the unified model) |
| Application Roles | `MJApplicationRolePermissionProvider` | (applications) | `MJ: Application Roles` |
| Dashboard Permissions | `MJDashboardPermissionProvider` | Dashboards | `MJ: Dashboard Permissions` |
| Resource Permissions | `MJResourcePermissionProvider` | Conversations, Reports, Queries, … | `MJ: Resource Permissions` (polymorphic) |
| Artifact Permissions | `MJArtifactPermissionProvider` | Artifacts | `MJ: Conversation Artifact Permissions` |
| Collection Permissions | `MJCollectionPermissionProvider` | Collections | `MJ: Collection Permissions` |
| AI Agent Permissions | `MJAIAgentPermissionProvider` | AI Agents | `MJ: AI Agent Permissions` |
| AI Skill Permissions | `MJAISkillPermissionProvider` | AI Skills | `MJ: AI Skill Permissions` |
| Query Permissions | `MJQueryPermissionProvider` | Queries | (query permission storage) |
| Access Control Rules | `MJAccessControlRuleProvider` | (entity records) | `MJ: Access Control Rules` |

Note the two storage *styles* that both flow into the same unified model: **dedicated per-entity tables** (`AIAgentPermission`, `ConversationArtifactPermission` — one table per domain, richer per-domain columns) and the **polymorphic `Resource Permissions`** table (one table, keyed by ResourceType, for the long tail: Conversations/Reports/Queries). The provider abstraction is exactly what lets them coexist.

---

## 3. The two access paths (don't confuse them)

Some domains — notably **AI Agents** and **AI Skills** — have **two** ways to ask about access, with **the same rule but different purposes**. This trips people up, so it's called out explicitly (AI Skills mirror Agents exactly: `AISkillPermissionHelper` + `AISkillPermissionProvider` over `MJ: AI Skill Permissions`):

| Path | Class | When no grant rows exist | Cached? | Use it for |
|---|---|---|---|---|
| **Runtime helper** | `AIAgentPermissionHelper` (`@memberjunction/ai-engine-base`) | **Closed** — only the owner (plus Owners and the system user) | Yes (in `AIEngineBase`) | The hot path: gating `BaseAgent` execution, filtering the `@`-mention picker |
| **Unified provider** | `AIAgentPermissionProvider` (`@memberjunction/core-entities`) | **Closed** — reports only the grants that exist | No (per-query) | The Sharing Center, audit, cross-domain "what has been shared" |

Both read the **same `MJ: AI Agent Permissions` table** and must agree. Each row has a `Type`:

- **`Everyone`** — every signed-in user; `UserID` and `RoleID` are both null. Anonymous and guest sessions (the anonymous user, anonymous magic-link sessions, widget guests) never match it. An agent or skill has at most one `Everyone` row.
- **`Role`** — members of `RoleID`.
- **`User`** — the single user `UserID`.

To make a catalog agent or skill available to everyone, give it an `Everyone` row — never rely on it having no rows. Set `Type` explicitly when you create a row; it defaults to `Role`, so a row that sets only `UserID` is a mismatch. The same `Type` column and rule apply to `MJ: MCP Server Connection Permissions` and `MJ: File Storage Account Permissions` (`StorageAccessEvaluator`): no rows means only Owners and the system user.

The helper answers *"can this user actually use it right now"* (adding the ancestor Run check for derived agents); the provider answers *"what has been granted"* (for display/audit). When you add a new permissioned resource that needs a runtime gate, you'll typically build **both**: a cached helper for the hot path, and a provider so it shows up in the unified surfaces.

---

## 4. Recipe: add permissions to a new resource type

This is the exact path a new domain follows (the [Agent Skills work](AGENT_SKILLS_AND_PLAN_MODE_GUIDE.md) uses it verbatim):

```mermaid
flowchart LR
    T["1 · Backing table<br/>MJ: &lt;Thing&gt; Permissions<br/>(ThingID, Type, UserID?|RoleID?, Can* flags)"]
    --> P["2 · Provider class<br/>extends PermissionProviderBase<br/>@RegisterClass(PermissionProviderBase, 'MJ&lt;Thing&gt;PermissionProvider')"]
    --> L["3 · LoadPermissionProviders()<br/>(tree-shaking guard)"]
    --> D["4 · Seed MJ: Permission Domains row<br/>(Name, ProviderClassName, IsActive=1)"]
    --> H["5 · (optional) Runtime helper<br/>cached, own default policy"]
    style T fill:#b8762f,stroke:#8a5722,color:#fff
    style P fill:#2d8659,stroke:#1a5c3a,color:#fff
    style D fill:#7c5295,stroke:#563a6b,color:#fff
```

1. **Backing table** — migration for `MJ: <Thing> Permissions`, mirroring `AIAgentPermission`: `<Thing>ID`, a `Type` of `Everyone` / `Role` / `User`, nullable `UserID` and `RoleID` that must match `Type` (a check constraint enforces it), `CanView`/`CanRun`/`CanEdit`/`CanDelete` bits (or a level enum), `Comments`. Run CodeGen.
2. **Provider** — subclass `PermissionProviderBase`, `@RegisterClass(PermissionProviderBase, 'MJ<Thing>PermissionProvider')`, set the readonly metadata, and implement the four methods using `fetchRows` / `boolsToActions` / `buildNormalizedPermission`. Copy `AIAgentPermissionProvider.ts` — it's the canonical template.
3. **Register for load** — add it to `LoadPermissionProviders()` (`packages/MJCoreEntities/src/custom/PermissionProviders/index.ts`) so the decorator runs under bundler tree-shaking.
4. **Seed the domain** — add a `MJ: Permission Domains` metadata row (`Name`, `ProviderClassName`, `IsActive: 1`) in `metadata/permission-domains/.permission-domains.json` and `mj sync push`. `PermissionEngine.Config()` now discovers it automatically — **no engine code changes**.
5. **(Optional) runtime helper** — if the resource is checked on a hot path (every run, every keystroke of an autocomplete), add a cached helper in the relevant engine (mirror `AIAgentPermissionHelper`) so you're not doing a `RunView` per check. Keep its rule identical to the provider's: no rows means owner-only, and broad access comes from an explicit `Everyone` row.

That's the whole contract. The Sharing Center, `GetAllUserPermissions`, and the audit timeline pick up the new domain for free the moment the `Permission Domains` row is active.

---

## 5. The other two concerns (so you gate at the right layer)

### 5.1 Authorizations — capability/feature gates

`MJ: Authorizations` is a **hierarchical tree of named capability grants** (e.g. `Can Share Skills`, `Schema Management` → `Create Entities` → `Create in UDT Schema`). Checked with `AuthorizationEvaluator`:

```typescript
const auth = md.Authorizations.find(a => a.Name === 'Can Share Skills');
const allowed = new AuthorizationEvaluator().CurrentUserCanExecuteWithAncestors(auth, md);
```

Granting a parent implicitly grants descendants. Use this to gate **whether a user gets a feature at all** — the Share button, a dashboard, a designer — *not* per-record access. (See `packages/MJCore/src/generic/authEvaluator.ts`.)

### 5.2 Entity Permissions / Row-Level Security — CRUD row filtering

`MJ: Entity Permissions` drives **`getRowLevelSecurityWhereClause(provider, entityName, userPayload, EntityPermissionType.Read|Create|Update|Delete, prefix)`** (`packages/MJServer/src/generic/ResolverBase.ts`), which injects a SQL `WHERE` clause into generated entity queries so users only see rows they're allowed to. This is **query-time, set-level** gating — orthogonal to "can I use this one record." (It's *also* surfaced through the unified model via `MJEntityPermissionProvider`, so entity-level grants show up in the Sharing Center too.)

Each verb's filter belongs to its `Can<Op>` flag: saving a row with a flag cleared also clears that verb's filter (`ReadRLSFilterID` with `CanRead`, and so on). Ticking the flag again later grants that verb **unfiltered** until a filter is set again, so re-add the filter in the same save if the role should stay limited.

### 5.3 Who may change access records — Owners only

The records that define access are written only by an **Owner** (a user whose `MJ: Users.Type` is `'Owner'`; the system user is one):

| Entity | What it decides |
|---|---|
| `MJ: Entity Permissions` | Which records each role can read, create, update or delete |
| `MJ: Entity Field Permissions` | Which columns each role can read, update or create |
| `MJ: Row Level Security Filters` | Which rows a filtered permission lets a role see or change |
| `MJ: Authorizations` | What each feature capability is, and which authorizations sit under it |
| `MJ: Authorization Roles` | Which features a role gets, including every child authorization |
| `MJ: Action Authorizations` | Which authorization lets a caller run each action |
| `MJ: Application Roles` | Who may open or administer each application |

Turning `EnableFieldLevelSecurity` on or off for an entity is Owner-only too: switching it on writes per-field rules, and switching it off stops every rule applying.

A field's encryption settings on `MJ: Entity Fields` (`Encrypt`, `EncryptionKeyID`, `AllowDecryptInAPI`, `SendEncryptedValue`) are Owner-only as well, because they decide whether API callers can read its plaintext. For the secrets listed in `packages/MJCore/src/generic/protectedEncryptedFields.ts` nobody can open them up, Owners included: the save is refused, and the server ignores such a row if one is written directly in SQL.

**Why.** Entity permissions alone cannot express this. On a stock install the Developer role (and for most of these, Integration) holds unfiltered create, update and delete on these entities, so a non-Owner holding Developer could grant a role they hold access they were never given — full rights on any entity, a `1=1` row filter, any authorization or action, any app. It is the same rule as `MJ: Roles`: roles are the containers authority is expressed in, and these records are what fills them. The Owner rule narrows the entity permissions; an Owner still needs `CanCreate`/`CanUpdate`/`CanDelete` through one of their roles.

**Where it is enforced.** In the server entity classes, so it holds on every write path that goes through entity objects — GraphQL, REST, actions, remote operations, metadata sync, server code — and a `ReplayOnly` save cannot skip it. Raw SQL (migrations, CodeGen) is unaffected. Metadata sync, CodeGen reconciliation, runtime schema updates, Open App installs and magic-link provisioning all run as the system user, which is an Owner. Cloning an Application copies its Application Roles, and cloning an Action copies its Action Authorizations, so both clone configurations require an Owner, as the Roles one already does.

**Two related rules on `MJ: Users`.** No save or delete may leave the platform without an active Owner other than the system user (it applies to Owners as well — the usual way there is an Owner demoting or deactivating themselves). And a non-Owner may not change the columns linking their account to a business record (`EmployeeID`, `LinkedRecordType`, `LinkedEntityID`, `LinkedEntityRecordID`), because row-level security filters can scope rows through `{{UserEmployeeID}}` and `{{UserLinkedEntityRecordID}}`.

Admin UI that writes these records should offer the edit only to Owners and show the server's refusal message when it comes back.

---

## 6. Where to look

| Concern | File |
|---|---|
| Normalized vocabulary + provider contract + base helpers | `packages/MJCore/src/generic/permissionInterfaces.ts` |
| The aggregator | `packages/MJCoreEntities/src/engines/PermissionEngine.ts` |
| Concrete providers (copy these) | `packages/MJCoreEntities/src/custom/PermissionProviders/*.ts` (`AIAgentPermissionProvider.ts` is the canonical template) |
| Provider load guard | `packages/MJCoreEntities/src/custom/PermissionProviders/index.ts` (`LoadPermissionProviders`) |
| Domain catalog (metadata) | `metadata/permission-domains/.permission-domains.json` |
| Share-entity extensions + share-notification hook | `packages/MJCoreEntities/src/custom/Permissions/*.ts` |
| Authorizations | `packages/MJCore/src/generic/authEvaluator.ts`, `securityInfo.ts` |
| Entity RLS | `packages/MJServer/src/generic/ResolverBase.ts` (`getRowLevelSecurityWhereClause`) |
| Angular share UI (generic dialog + adapters) | `packages/Angular/Generic/resource-permissions/` |
| Runtime helper example | `packages/AI/BaseAIEngine/src/AIAgentPermissionHelper.ts` |

## 7. Related guides

- **[Agent Skills & Plan Mode Guide](AGENT_SKILLS_AND_PLAN_MODE_GUIDE.md)** — a live worked example of adding a new permission domain (`AI Skill Permissions`) end-to-end, including the runtime helper + `/skill` picker filtering.
- **[Magic Link Guide](MAGIC_LINK_GUIDE.md)** — passwordless external-user access; how a restricted role + entity permissions scope what a magic-link guest can reach.
- **[Cross-App Projects Guide](PROJECTS_GUIDE.md)** — how Cross-App Projects (`MJ: Resource Types` ID `88D0DF27-AF8F-43AC-9EC4-2AC314F49355`, renamed from `"Conversation Folders"` to `"Projects"`) combine `MJ: Resource Permissions` (`View`/`Edit`/`Owner`), native RLS filters on `MJ: Project Record Links`, and per-agent `AIAgentUserPolicy.ProjectScopeMode` ceilings.
- **[Search Scopes & RAG Guide](SEARCH_SCOPES_AND_RAG_GUIDE.md)** — how search results are scoped per user (permissions applied to retrieval).
- **`@memberjunction/ng-resource-permissions`** ([README](../packages/Angular/Generic/resource-permissions/README.md)) — the reusable share dialog + adapter pattern over the polymorphic `Resource Permissions` domain.

---

## Related Guides & Package References

- [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md) — Column-level masking and update/create restrictions
- [User and Role Administration Guide](USER_AND_ROLE_ADMINISTRATION_GUIDE.md) — Managing users, roles, and assignments
- [Native Database Row-Level Security (RLS) Guide](NATIVE_RLS_GUIDE.md) — Pushing row-level policies into the database engine
- [Agent Permissions and Inheritance Guide](AGENT_PERMISSIONS_AND_INHERITANCE_GUIDE.md) — Permission propagation for AI agents
- [User Impersonation Guide](USER_IMPERSONATION_GUIDE.md) — Testing and auditing permissions via impersonation
- [`packages/MJCore/readme.md`](../packages/MJCore/readme.md) — `PermissionEngine` and `UserInfo` APIs
