# Record Digests & Generic Record Processes Guide

**Record Digests** are MemberJunction's generic, cited, pinned-MJ-Doc narrative dossiers for any entity record. Instead of every OpenApp building bespoke, single-purpose summary tables or ad-hoc prompt pipelines (such as a marketing-only prospect dossier), apps declare reusable **Digest Types** and contribute modular **Multi-App Sources** into one governed platform substrate.

Every digest is persisted as an immutable, versioned MJ Doc (`MJ: Artifacts` + `MJ: Artifact Versions`), backed by verbatim claim-to-citation evidence (`MJ: Record Digest Citations`), fail-closed **FLS / RLS / Epoch** authorization checks, deterministic `SourceHash` unchanged-skip caching, and durable Queue-mode **`MJ: Record Processes`** scheduling.

---

## 1. Architecture & Native MJExplorer Placement

Record Digests and Record Processes live directly in the three native MJExplorer surfaces where users, domain architects, and platform operators already work (there is no separate standalone `Record Digests` application):

| Surface | MJExplorer Home | Driver / Component | Primary Audience |
|---|---|---|---|
| **1. Record Dossier Viewer & On-Demand Generate** | **Any Entity Record Form** (`More (⋯)` toolbar action → right-side slide-in drawer + self-hiding inline form panel when active `Ready` digests exist) | `RecordDigestsToolbarAction`, `RecordDigestDrawerService`, `RecordDigestFormPanel` (`@memberjunction/ng-core-entity-forms`) | Business users reviewing or refreshing a specific person, organization, account, or case |
| **2. Digest Types & Multi-App Sources Studio** | **Knowledge Hub → `Digests` tab** (immediately after `Feature Pipelines`) | `RecordDigestStudioResource` (`@memberjunction/ng-dashboards`) | Knowledge / Domain / Data Architects authoring digest types, budgets, and source allowlists |
| **3. Generic Record Processes Work Queue** | **Admin → `System & Dev` → `Record Processes`** (under `Governance & Schema`, next to `Execution Limits`) | `RecordProcessesQueueResource` (`@memberjunction/ng-dashboards`) | Platform / Operations Admins monitoring batch runs across all 8 `RecordProcess.WorkType` workloads |

---

## 2. Using Record Digests on Any Entity Record Form

Every saved entity record form in MJExplorer participates automatically via MJ's modern forms architecture (`@memberjunction/ng-base-forms` + `@memberjunction/ng-core-entity-forms`) with **zero per-form code generation** and **zero coupling** from `@memberjunction/ng-base-forms` to `@memberjunction/ng-record-digests`.

### Unpinned-by-Default Toolbar Action (`Digests`)

- **Key:** `'digests'` · **Scope:** `'*'` · **Order:** `68` (alongside `comments` [62], `links` [65], `attachments` [70]) · **Pinnable:** `true`.
- **Clean Toolbar Default:** `'digests'` is intentionally excluded from `DEFAULT_PINNED_TOOLBAR_ACTIONS` (`['favorite', 'history']`), so it lives quietly inside the toolbar's **More (`⋯`)** menu until a user pins it (persisted per-user via `UserInfoEngine`).
- **Zero-Cost Applicability & Prewarm Discipline:**
  - `IsApplicable()` checks a lightweight, provider-scoped `WeakMap` cache of active `MJ: Record Digest Types`. Entities with `0` configured digest types never display the button and issue **zero per-record queries**.
  - `OnPrewarm()` and `OnPinStateChanged()` issue the active-digest badge count query **only** when the user has pinned the button (`ctx.IsPinned || ctx.IsVisibleOnBar`).

### Right-Side Slide-In Drawer (`RecordDigestDrawerService`)

Clicking **Digests** mounts a right-side slide-in overlay (`RecordDigestDrawerComponent`) onto `document.body` via `createComponent` (identical to `MJFormPresenterService`):

1. **Active Digest Mode:** Displays the Digest Type switcher, full Dossier Viewer (`<mj-record-digest-workspace ActiveTab="dossier" [HideSubnav]="true">`), version selector, inline `v1 ↔ v2` diff (`RecordDigest.Compare`), verbatim citations with click-through to source records, pending identity-disambiguation controls (`RecordDigest.ResolveDisambiguation`), and **Refresh Digest** (`RecordDigest.Refresh`).
2. **Empty-State On-Demand Generation Mode:** When no digest exists yet for the record, lists eligible active `MJ: Record Digest Types` with enabled source count, target word count, and hard cost-cap preview (`MaxCostUSD`), plus a primary **"Generate Digest"** CTA. Clicking it invokes `RecordDigest.GetOrBuild`, polls `RecordDigest.GetStatus` with live progress and a **Cancel Build** control (`RecordDigest.Cancel`), and transitions straight into the live dossier upon completion.

### Auto-Surfacing Wildcard Form Panel (`RecordDigestFormPanel`)

Registered via `@RegisterClassEx(BaseFormPanel, { metadata: { entity: '*', slot: 'after-fields', sortKey: 20, contributionKey: 'mj-record-digests-summary' } })`:

- **Strict Self-Hiding (`0 DOM`):** Renders **nothing** unless (a) the entity has at least one active `MJ: Record Digest Types` row AND (b) the specific `(EntityID, RecordID)` has at least one active `Ready` digest row.
- **Compact Card:** Displays the digest type badge, version (`vN`), citation/source count, As-Of date, a 2–3 line executive snippet, and **"Open Full Dossier"** / **"Refresh"** buttons that open the slide-in drawer.
- **User Control:** Automatically participates in MJ's built-in **"Manage this form"** drawer so any user can hide the inline card per entity while keeping toolbar access.

---

## 3. Configuring Digest Types & Multi-App Sources (`Knowledge Hub → Digests`)

Navigate to **Knowledge Hub → `Digests`** (right next to `Feature Pipelines`) to author and govern `MJ: Record Digest Types` and their modular `MJ: Record Digest Type Sources`.

### Hard Budgets & Safety Ceilings

Every `MJ: Record Digest Types` record enforces deterministic stopping rules — collection stops at the **first** limit reached:

- **`MaxCostUSD`** — hard per-digest LLM + tool spend cap (e.g., `$0.35`).
- **`MaxDurationSeconds`** — wall-clock deadline for source collection and synthesis.
- **`MaxDepth` & `MaxRecords`** — strict traversal bounds; the engine **never** crawls unlisted foreign keys.
- **`TargetWords` & `Purpose` / `Instructions`** — target narrative length and writer guidance (backing writer and persona prompts live in `AI → Prompts`).
- **`IdentityMatchThreshold`** — confidence cutoff below which ambiguous namesake candidates are held in `Identity Review` rather than silently merged.

### Modular Multi-App Source Allowlists

Rather than hardcoding cross-app joins in core, each OpenApp contributes explicit `MJ: Record Digest Type Sources` rows scoped by `OwnerApp`, `SourceKey`, `Kind` (`ForeignKey`, `Semantic`, `Graph`, `Web`, `Plugin`), `Sequence`, `TrustTier`, and `MaxRecords`:

- **Explicit Allowlist Only:** Only enabled rows in `MJ: Record Digest Type Sources` are queried for a digest type.
- **Optimistic Revision CAS:** Saving source toggles in the Studio verifies `MJ: Record Digest Types.Revision` inside a serialized transactional commit (`TransactionGroup`), rejecting stale concurrent edits rather than silently overwriting another architect's changes.
- **Clean App Uninstall:** Uninstalling an OpenApp (for example, removing `bizapps-sales` from an ICF workspace) removes only its contributed source rows and advances `Epoch(App, bizapps-sales)`. The digest type remains `Active` with zero broken references.
- **Batch Run Cross-Link:** Clicking **View Batch Runs** jumps directly to `Admin → System & Dev → Record Processes` pre-filtered to `?workType=Record+Digest`.

---

## 4. Durable Queue-Mode `Record Processes` (`Admin → System & Dev → Record Processes`)

The **Record Processes** dashboard lives in **Admin → `System & Dev` → `Record Processes`** (under `Governance & Schema`, immediately below `Execution Limits`) and operates across **all 8 `MJ: Record Processes.WorkType` workloads**:

`Action` · `Agent` · `Clone` · `FieldRules` · `Infer` · `ML Model` · `Pipeline Stage` · `Record Digest`

### Why It Is Generic Across All Workloads

Every operational capability is owned by `@memberjunction/record-set-processor` and core metadata tables:

- **`ExecutionMode = 'Queue'`** — fans out per-record leases (`MJ: Process Run Items`) over MJ Work Queue topics/subscriptions with idempotent retries and zero duplicate LLM bills.
- **Evenly-Spread Schedules (`MJ: Process Schedule States`)** — supports `Cron`, `LastDay`, `Evenly Spread Weekly`, `Evenly Spread Monthly`, and `Evenly Spread Quarterly`. Each record is mapped to a deterministic calendar slot via a stable hash of `(SpreadSlotSeed, RecordID)`, so adding or removing members from a 5,000-record ICF target list never shifts existing records' scheduled days.
- **`SourceHash` Unchanged Skips** — when a record's collected evidence fingerprint matches the prior published version, synthesis is skipped cleanly (`$0.00` LLM spend) and counted in `UnchangedSkippedCount`.
- **Run Cost Caps & Live Controls** — tracks `ReservedCostUSD` + `SettledCostUSD` against `CostCapUSD` with hard admission stops, plus atomic **`ControlGeneration`**-guarded **Pause** (`RecordProcess.PauseRun`), **Resume** (`RecordProcess.ResumeRun`), and terminal **Cancel** (`RecordProcess.CancelRun`) controls.
- **Deep Linking:** Supports `?workType=<WorkType>&processId=<ID>` query-param round-trips from `Knowledge Hub → Digests` (`workType=Record Digest`) and `Knowledge Hub → Feature Pipelines` (`workType=Pipeline Stage`).

---

## 5. Security, Governance & Fail-Closed Protection

Record Digests enforce defense-in-depth at both **build time** and **read time**:

1. **Audience Intersection (`Builder ∩ ReaderRole` & `RunAsUserID`):** Evidence is collected strictly under the effective RLS/FLS intersection permitted for the digest type's `RunAsUserID` and `ReaderRoleID`. Restricted fields (such as direct email or compensation) are never leaked into a digest generated for a broader audience.
2. **Revocation Epochs (`MJ: Record Digest Epochs` & `RecordDigest.AdvanceEpoch`):** Every published digest binds its `EpochVectorJSON` (subject consent, app uninstall, role policy, or tenant epoch generations). Advancing any bound epoch causes **immediate fail-closed denial** on `RecordDigest.Get`, `RecordDigest.Compare`, and `RecordDigest.GetCitation` — clearing both narrative body and citations until a new permitted version is synthesized.
3. **Identity Disambiguation Holds (`PendingDisambiguationsJSON`):** Ambiguous namesake candidates scoring below `IdentityMatchThreshold` are quarantined for explicit human review (`ConfirmSame` / `ConfirmDifferent` via `RecordDigest.ResolveDisambiguation`) and excluded from claims until confirmed.
4. **No-Index Protection:** Synthesized narrative dossiers are marked **No-Index Protected** so secondary AI summaries are never recursively re-indexed as primary ground-truth vectors in Knowledge Hub semantic search.

---

## 6. Developer Quickstart

### A. Contributing a Source from an OpenApp

OpenApps contribute sources to an existing Digest Type declaratively via `metadata/` JSON (no edits to MJ Core required) and optionally register a custom `IRecordDigestSourceProvider` subclass with `@RegisterClass`:

```json
{
  "fields": {
    "RecordDigestTypeID": "@lookup:MJ: Record Digest Types.TypeKey=common.person.professional",
    "SourceKey": "forms.direct-answers",
    "Kind": "ForeignKey",
    "OwnerApp": "bizapps-forms",
    "Sequence": 10,
    "TrustTier": "First Person",
    "MaxRecords": 25,
    "Enabled": true,
    "ConfigurationJSON": {
      "entityName": "MJ_BizApps_Forms: Form Submissions",
      "joinField": "PersonID"
    }
  },
  "primaryKey": {
    "ID": "00000000-0000-0000-0000-000000000000"
  }
}
```

For custom computed or external providers, implement `IRecordDigestSourceProvider` from `@memberjunction/record-digests-engine` and register it with `@RegisterClass(BaseRecordDigestSourceProvider, 'your-provider-key')`.

### B. Reading or Building a Pinned Digest Programmatically

Always call the typed Remote Operations from `@memberjunction/core-entities` — never read `MJ: Record Digests` raw Markdown directly when serving users, so epoch and FLS/RLS checks always execute server-side:

```typescript
import {
    RecordDigestGetOperation,
    RecordDigestGetOrBuildOperation,
} from '@memberjunction/core-entities';

// 1. Read the latest authorized pinned digest (fail-closed on epoch revocation or access denial)
const readOp = new RecordDigestGetOperation();
const readResult = await readOp.Execute(
    {
        EntityName: 'MJ_BizApps_Common: People',
        RecordID: person.PrimaryKey.ToCompactURLSegment(),
        DigestTypeKey: 'common.person.professional',
    },
    { provider: this.ProviderToUse },
);

if (readResult.Success && readResult.Output?.Authorized) {
    console.log(readResult.Output.ArtifactVersionID, readResult.Output.MarkdownContent);
}

// 2. Get a fresh digest or trigger on-demand synthesis with coalescing and SourceHash skipping
const buildOp = new RecordDigestGetOrBuildOperation();
const buildResult = await buildOp.Execute(
    {
        EntityName: 'MJ_BizApps_Common: People',
        RecordID: person.PrimaryKey.ToCompactURLSegment(),
        DigestTypeKey: 'common.person.professional',
        MaxAgeSeconds: 86_400, // Reuse Ready version built within the last 24 hours
    },
    { provider: this.ProviderToUse },
);
```

### Related Guides

- [Record Set Processing & Record Processes Guide](RECORD_SET_PROCESSING_GUIDE.md)
- [Forms Architecture Guide](FORMS_ARCHITECTURE_GUIDE.md)
- [Search Overview](ENTITY_SEARCH_GUIDE.md)
- [Unified Permissions Guide](UNIFIED_PERMISSIONS_GUIDE.md)
