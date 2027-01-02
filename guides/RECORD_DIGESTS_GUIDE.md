# Record Digests & Record Processes Guide

**Record Digests** provide generic, cited, pinned **MJ Doc** narrative dossiers for any entity record in MemberJunction—replacing bespoke per-application dossier systems with a single governed subsystem.

**Record Processes** provide durable, evenly-spread work queues with cost caps, pause/resume/cancel controls, and deterministic slot scheduling across **all 8 `RecordProcess.WorkType` workloads** (`Action`, `Agent`, `Clone`, `FieldRules`, `Infer`, `ML Model`, `Pipeline Stage`, `Record Digest`).

---

## Where Each Surface Lives in MJExplorer

Record Digests and Record Processes are placed directly in the surfaces where users and operators already work—there is no separate top-level `Record Digests` application:

| Surface | Location in MJExplorer | Purpose |
|---|---|---|
| **Record Dossier Viewer & On-Demand Generate** | **Any Entity Record Form** (`More (⋯) → Digests` toolbar action + right-side MJ Doc slide-in drawer + self-hiding summary panel) | View existing cited dossiers inside MJ's real MJ Doc viewer, open in full MJ Doc Studio, diff versions, or generate on demand |
| **Digest Types & Multi-App Sources Studio** | **Knowledge Hub → `Digests`** (next to `Feature Pipelines`) | Author digest types, set hard cost/time/traversal budgets, and toggle modular multi-app source allowlists |
| **Record Processes Work Queue** | **Admin → `System & Dev` → `Record Processes`** (next to `Execution Limits`) | Monitor and control durable batch runs and spread-schedule slot histograms across all 8 `WorkType` workloads |

---

## 1. Using Record Digests on Any Entity Record

Every entity record form integrates with Record Digests automatically through `@memberjunction/ng-core-entity-forms` with zero changes to generated forms:

1. **Forms Toolbar (`Digests` action, `Order: 68`, unpinned by default):**
   - Lives inside the record form's **`More (⋯)`** overflow menu until pinned by the user (pin state persists via `UserInfoEngine`).
   - Issues **zero per-record queries** when unpinned or on entities with zero configured active Digest Types.
   - When pinned on an eligible entity, queries the server-authorized `RecordDigest.GetHistory` operation to display the count of active non-revoked digests.
2. **Right-Side Slide-In MJ Doc Drawer:**
   - Renders the authorized digest body using MJ's real **MJ Doc Viewer** (`<mj-markdown-artifact-viewer>` from `@memberjunction/ng-artifacts`) so headings, lists, tables, callouts, and typography match MJ Docs natively.
   - Includes a crisp **`Open in MJ Docs`** CTA in the drawer header that opens the underlying `ArtifactID` directly in the full MJ Doc Studio viewer (unlocking commenting, version history, and export).
   - Layers the **Citations & Source Provenance** rail alongside the MJ Doc (`[N]` inline citation click cross-highlights and scrolls to the verbatim evidence card with one-click entity record navigation), an immutable **`vN-1 ↔ vN` Diff** toggle, and an **Identity Disambiguation Hold** banner.
   - When no digest exists yet for a record, displays an empty-state **Generate Digest** picker backed by `RecordDigest.GetOrBuild` with live `RecordDigest.Cancel` support via client `IdempotencyKey`.
3. **Self-Hiding Wildcard Form Panel (`mj-record-digests-summary`):**
   - Registered as a wildcard `BaseFormPanel` (`entity: '*'`, `slot: 'after-fields'`).
   - Strictly self-hides (`0 DOM`) unless the entity has an active Digest Type **and** the specific `(EntityID, RecordID)` has at least one authorized non-revoked `Ready` digest.
   - Respects MJ's built-in **Manage this form** hide/show controls (`HiddenPanelKeys`).

### Library Feed Isolation (`Visibility = 'System Only'`)

Every published Record Digest is stored as a real MJ Doc (`MJ: Artifacts` + `MJ: Artifact Versions` + `MJ: Record Artifacts` with `Role = 'Record Digest'`) and created with **`Visibility = 'System Only'`**.

- **Why:** Organizations running scheduled batch refreshes may generate thousands of automated Record Digests. Marking them `System Only` ensures they **never** pollute Library's `All Items`, `Shared`, or default browse/search feeds.
- **Direct access:** Clicking **`Open in MJ Docs`** from the Record Form drawer opens that specific `ArtifactID` directly in MJ Doc Studio, protected by `RecordDigestArtifactPermissionDelegate`.

---

## 2. Configuring Digest Types & Multi-App Sources (`Knowledge Hub → Digests`)

Navigate to **Knowledge Hub → `Digests`** (adjacent to `Feature Pipelines` and `Classify`) to manage `MJ: Record Digest Types` and `MJ: Record Digest Type Sources`:

- **Multi-Type Switcher:** Switch across all configured Digest Types by immutable `RecordDigestType.ID` (`?typeId=` and `?typeKey=` query-param round-trip), distinguishing identical `TypeKey` values across different entities.
- **Authoring New Types:** Click **New Digest Type** to create a Draft type specifying Target Entity, required **Reader Audience Role (`ReaderRoleID`)**, Purpose, hard USD cost cap (`MaxCostUSD`), and target word count. To restrict who may trigger builds, set the optional **Builder Role (`BuilderRoleID`)** on the `MJ: Record Digest Types` entity form. When `BuilderRoleID` is left `NULL`, Layer 1 allows any reader (though a registered Layer 2 `BaseRecordDigestBuildDelegate` can still deny); when set, only members of that role (or Owners) may trigger or refresh interactive builds **and** non-System `RecordProcess` runs (including scheduled jobs running as their owner). Only scheduled/queued `RecordProcess` runs executing as the provider's System user bypass Layer 1 and Layer 2.
- **Hard Guardrails:** Every type enforces hard ceilings on `MaxCostUSD`, `MaxDurationSeconds`, `MaxDepth`, and `MaxRecords`. Collection halts immediately when the first limit is reached.
- **Modular Multi-App Allowlist:** Applications contribute rows to `MJ: Record Digest Type Sources` (`ForeignKey`, `RecordLinks`, `Semantic`, `Web`, `Plugin`). Source allowlist toggles and `Revision` updates persist atomically via `TransactionGroup` with server-side optimistic-concurrency Revision CAS (`MJRecordDigestTypeServerEntity`).
- **Batch Runs Cross-Link:** Click **View Batch Runs** to jump directly to **Admin → `System & Dev` → `Record Processes`** pre-filtered to `?workType=Record Digest`.

---

## 3. Monitoring Durable Batch Queues (`Admin → System & Dev → Record Processes`)

Navigate to **Admin → `System & Dev` → `Record Processes`** (next to `Execution Limits` under `Governance & Schema`) to operate durable work queues across all 8 `WorkType` values:

- **WorkType Filter (`All` + all 8 values):** `Action`, `Agent`, `Clone`, `FieldRules`, `Infer`, `ML Model`, `Pipeline Stage`, and `Record Digest`—derived directly from `MJRecordProcessEntity['WorkType']`.
- **Deep Links:** Supports `?workType=` and `?processId=` query parameters (used by **Knowledge Hub → `Digests`** and **Knowledge Hub → `Feature Pipelines`**).
- **Per-Process Scoped History & Spread-Schedule Histogram:** Queries `MJ: Process Runs` and `MJ: Process Schedule States` scoped specifically to the selected `RecordProcessID`. Evenly-spread schedules (`Evenly Spread Weekly`, `Evenly Spread Monthly`, `Evenly Spread Quarterly`, `LastDay`) display deterministic hash-stable slot distributions (`offset = (u × D) div 2⁶⁴`); non-spread schedules (`Cron`, `Manual`) display a clean empty histogram state rather than fabricated bars.
- **Authoritative Controls:** Displays every real `MJProcessRunEntity['Status']` (`Pending`, `Running`, `Paused`, `Completed`, `Failed`, `Cancelled`, plus `Idle` when no runs exist). **Pause (Resumable)**, **Resume Run**, and **Cancel (Terminal)** invoke `ProcessRun.Pause` / `ProcessRun.Resume` / `ProcessRun.Cancel` and reload authoritative database state after each transition.

---

## 4. Security, FLS/RLS Intersection, Epochs, and No-Index Protection

Record Digests are fail-closed by design:

1. **Builder ∩ Audience Intersection (`BuildUser ∩ ReaderRole`):** Before any root-record or foreign-key evidence enters synthesis or persisted citations, `RecordDigestSecurityService.ProjectRowForBuildAndAudience()` intersects entity read permissions and field-level security (FLS) across **both** the configured `RunAsUserID` (`BuildUser`) and a synthetic single-role principal representing `ReaderRoleID`. If `ReaderRoleID` cannot be resolved or lacks read access to the root entity, generation fails closed.
2. **Read-Time Authorization & Delegated Artifact Security:** Every read through `RecordDigest.Get`, `RecordDigest.GetHistory`, `RecordDigest.Compare`, and `RecordDigestArtifactPermissionDelegate` verifies `DigestType.Status = 'Active'`, reader-role membership (`UserHoldsRole` using `UserInfo.IsOwner`), live root-record read access under RLS (`CanReadRootRecord`), and revocation epochs. Raw `MJ: Record Digests` table reads remain restricted for UI/Developer/Integration roles.
3. **Two-Layer Build Authorization (`BuilderRoleID` + `BaseRecordDigestBuildDelegate`):** Before creating a document row or starting/joining a new build in `RecordDigest.GetOrBuild` or `RecordDigest.Refresh`, `RecordDigestSecurityService.CanBuildRecordDigest()` enforces:
   - **System Exemption (`Process` only):** Scheduled/queued `RecordProcess` runs executing as the provider's well-known System user bypass Layer 1 and Layer 2. Interactive requests never bypass Layer 2.
   - **Layer 1 (`BuilderRoleID`, always first):** When `RecordDigestType.BuilderRoleID` is populated, the caller must hold that role (or `user.IsOwner`). A delegate returning `'Allow'` can never override a missing `BuilderRoleID`. When `BuilderRoleID` is `NULL`, Layer 1 allows any reader.
   - **Layer 2 (`BaseRecordDigestBuildDelegate`, keyed by `TargetEntityName`):** Optional per-record build authorization delegate registered with `@RegisterClass(BaseRecordDigestBuildDelegate, '<TargetEntityName>')`. Returning `'Deny'`, an invalid decision, or throwing (including during instantiation) refuses the build fail-closed. Concrete delegates must be retained in the server class manifest / bootstrap imports because an unloaded delegate resolves to `null` (Layer 2 open).
   - **Stale-Cache Fallback:** When a non-forced `GetOrBuild` caller fails build authorization but an authorized, non-revoked cached digest exists, the engine returns that cached digest at `$0` with `BuildSkippedReason: 'InsufficientBuilderAuthorization'` (leaving `LimitReason` untouched). Forced refreshes, `Refresh`, and records with no cached digest throw `PermissionDeniedError`, and refused callers never join in-flight builds.
4. **Revocation Epochs (`MJ: Record Digest Epoches`):** Every digest pins an `EpochVectorJSON` snapshot across `Entity`, `Role`, `App`, `Subject`, `Consent`, and `Purpose` scopes. Advancing an epoch via `RecordDigest.AdvanceEpoch` immediately revokes reads of all affected historical digests.
5. **Identity Disambiguation Holds:** Ambiguous external/semantic matches below `IdentityMatchThreshold` are held in `PendingDisambiguationsJSON` out of the generated prose until explicitly confirmed or excluded via `RecordDigest.ResolveDisambiguation`.
6. **No-Index Protection:** Managed digest artifacts carry `Visibility = 'System Only'` and are excluded from search/vector indexing and Library browse feeds so derived prose never leaks across permission boundaries or creates recursive synthesis loops.

---

## 5. Developer Quickstart

### Registering a Modular Source Contribution (OpenApp Metadata)

OpenApps contribute evidence sources to an existing Digest Type declaratively via `MJ: Record Digest Type Sources` metadata without modifying core tables:

```json
{
  "fields": {
    "RecordDigestTypeID": "@lookup:MJ: Record Digest Types.TypeKey=common.person.professional",
    "SourceKey": "events.recent-registrations",
    "OwnerApp": "events",
    "SourceKind": "ForeignKey",
    "SourceEntityID": "@lookup:MJ: Entities.Name=Events: Registrations",
    "PathExpression": "MemberID",
    "Priority": 35,
    "TrustTier": "High",
    "MaxRecords": 20,
    "Enabled": true
  }
}
```

### Registering a Custom `Plugin` Source Provider

```ts
import {
  RecordDigestSourceProviderRegistry,
  type IRecordDigestSourceProvider,
  type RecordDigestCollectionContext,
  type RecordDigestCollectionResult,
} from '@memberjunction/record-digests-base';

export class CustomActivityDigestProvider implements IRecordDigestSourceProvider {
  public readonly ProviderKey = 'events.custom-activity';

  public async Collect(ctx: RecordDigestCollectionContext): Promise<RecordDigestCollectionResult> {
    // Enforce ctx.Limits, ctx.DeadlineEpochMs, ctx.RemainingCostUSD, and ctx.BuildUser ∩ ctx.ReaderRoleID
    return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 };
  }
}

RecordDigestSourceProviderRegistry.Instance.Register(new CustomActivityDigestProvider());
```

### Consuming Pinned Digests via Remote Operations

```ts
import {
  RecordDigestGetOperation,
  RecordDigestGetOrBuildOperation,
} from '@memberjunction/core-entities';

const readRes = await new RecordDigestGetOperation().Execute(
  {
    EntityName: 'MJ: Users',
    RecordID: userId,
    DigestTypeKey: 'common.person.professional',
  },
  { provider },
);

if (readRes.Success && readRes.Output?.Authorized) {
  // Pass readRes.Output.ArtifactID / ArtifactVersionID directly to MJ Doc viewers or record references
  const { ArtifactID, ArtifactVersionID, Citations } = readRes.Output;
} else {
  // Generate or join an in-flight build with a cancellable client IdempotencyKey
  const buildRes = await new RecordDigestGetOrBuildOperation().Execute(
    {
      EntityName: 'MJ: Users',
      RecordID: userId,
      DigestTypeKey: 'common.person.professional',
      IdempotencyKey: crypto.randomUUID(),
    },
    { provider },
  );
}
```

---

## Related Guides

- [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md)
- [Forms Architecture](FORMS_ARCHITECTURE_GUIDE.md)
- [Remote Operations](REMOTE_OPERATIONS_GUIDE.md)
- [Search Overview](SEARCH_OVERVIEW_GUIDE.md)
