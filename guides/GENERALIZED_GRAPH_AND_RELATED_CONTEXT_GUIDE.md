# Generalized Graph Engine, Zero-Bypass Inbox RLS, and Decision-Model Related Context Guide

MemberJunction provides **one generalized Semantic Graph Engine** (`@memberjunction/core-entities` + `@memberjunction/core-entities-server` + `@memberjunction/server`) for organization-wide Governed Canon, shared team graphs, and strictly private user-scoped graphs — paired with a two-stage **Universal Search + Fast Decision Model (`Gemini Decision 2`) Related Context** pipeline and a reusable L1 `MJRelatedContextPanelController` widget.

There is **no separate personal-graph package** and **no extra database table**: user-scoped graphs are standard `MJ: Graphs` rows (`ScopeEntity = 'MJ: Users'`, `ScopeRecordID = user.ID`, `LoadMode = 'OnDemand'`) obeying the same graph substrate, RLS/FLS engine, and `StorageAccessEvaluator` rules as the rest of MemberJunction.

---

## Architecture Overview

```mermaid
flowchart LR
    Src["Any Source Record<br/>(Inbox Thread · Notetaker Session · Artifact · Case)"] --> S1

    subgraph S1["Stage 1 — Broad RLS-Scoped Recall (GraphRelatedContextService)"]
        SE["SearchEngine.Instance.Search<br/>(Vector + Full-Text + Entity + Storage + Graph)"]
        UG["User-Scoped GraphEngine.Subgraph<br/>(Approved + Rejected dismissal filter)"]
        CP["BaseGraphContributor.SearchOwnPrivateItems<br/>(Inbox · Notetaker · Custom Plugins)"]
    end

    S1 --> PII["Full-Text PII Scrubbing<br/>(PIIProtectionEngine, redact before truncate)"]
    PII --> S2["Stage 2 — Fast Decision Model<br/>(AIDecisionRunner · Default Decision -> Gemini Decision 2)"]
    S2 -->|Drop Noise| UI["Reusable L1 MJRelatedContextPanelController<br/>(@memberjunction/record-preview-core/dom)"]
    UI -->|Confirm / Dismiss| Fed

    subgraph Fed["3-Target Directed Outbound Federation (IsDirected = true)"]
        TA["Target A: Shared Graphs & Governed Canon<br/>(MJ: Graph Concepts)"]
        TB["Target B: On-Demand Entity Rows<br/>(TargetEntityID + TargetRecordID)"]
        TC["Target C: Artifacts · Tracked MJ: Files ·<br/>ExternalDocument Pointer -> SourcedFrom -> Storage Account"]
    end
```

---

## 1. Zero-Bypass Inbox RLS (Inbox Inside `⌘K` Universal Search)

Unified Inbox remains searchable inside `⌘K` Universal Search (`AllowUserSearchAPI = 1` on `MJ: Inbox Threads` and `MJ: Inbox Messages`) with **zero cross-user leakage — even for `Owner`, `Developer`, and `Integration` roles**:

- **Metadata permissions (`metadata/entity-permissions/.inbox-entity-permissions.json`):** Every non-System role (`UI`, `Developer`, `Integration`) on `MJ: Inbox Accounts`, `MJ: Inbox Threads`, `MJ: Inbox Messages`, and `MJ: Inbox Entity Links` carries a non-null `ReadRLSFilterID`. Because `User.Type === 'Owner'` does **not** bypass RLS in `RunView` (only `CanRead = 1, ReadRLSFilterID = NULL` bypasses), no human or integration role can ever scan another user's private Inbox rows.
- **Defense-in-depth runtime hook (`InboxZeroBypassReadSecurityHook` in `@memberjunction/core-entities-server`):** Auto-registered on every MJAPI server runtime (`RegisterInboxZeroBypassRlsGuard()`), injecting owner/Org-Shared-membership predicates before `RunView`, `RunViews`, `SearchEngine`, and single-record entity loads, failing closed whenever `contextUser` or ownership proof is unavailable.

---

## 2. Generalized Graph Primitives & `BaseGraphContributor` Plugins

All graph primitives live in `@memberjunction/core-entities` (browser/server isomorphic) and `@memberjunction/core-entities-server` (server-side provisioning):

| Primitive | Package | Purpose |
|---|---|---|
| `RegisterPersonalPrivateEntity` / `IsPrivatePersonalEntityName` | `@memberjunction/core-entities` | Extensible registry marking private user entities (Inbox, Notetaker, future apps) so shared/org graphs never ingest private content. |
| `BaseGraphContributor` / `GraphContributorRegistry` | `@memberjunction/core-entities` | Pluggable `@RequiresSubclass()` plugin contract for apps to contribute PII-scrubbed source context, private recall, and derived edge provider specs. |
| `GRAPH_FEDERATION_EDGE_TYPES` / `EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME` | `@memberjunction/core-entities` | Canonical directed federation edge types (`SimilarIssue`, `ReferencedDocument`, `GoverningPolicy`, `PriorCommitment`, `ExternalDocument`, `SameCustomer`, `CandidateRelated`, `ConfirmedRelated`, all `IsDirected = true, AllowStored = true`). |
| `UserScopedGraphService` (`EnsureUserGraphForUser`, `ResolveUserGraphForUser`, `UpsertUserGraphConcept`, `UpsertUserGraphOutboundEdge`, `RetractUserGraphProvenance`) | `@memberjunction/core-entities-server` | Idempotent per-user graph provisioning, concept/edge upsert, derived edge provider attachment, and provenance retraction. Thin `CoreActions` wrappers delegate here. |

### Built-In Contributors

1. **Contributor #1 — `InboxGraphContributor` (`@memberjunction/inbox-server`):** Extracts PII-scrubbed context from `MJ: Inbox Threads` / `MJ: Inbox Messages` strictly under caller RLS, emits linked-record seeds and `AlreadyLinkedKeys`, and searches only the caller's own prior Inbox threads.
2. **Contributor #2 — `NotetakerGraphContributor` + `NotetakerEdgeProvider` (`@memberjunction/meeting-providers`):** Registers `MJ: Notetaker Sessions`, `MJ: Notetaker Recording Shards`, and `MJ: Notetaker Session Participants` as private personal entities, projects user-owned session links (`HostEntity + HostRecordID`, `TranscriptID`, `AudioFileID`) as derived outbound personal edges, enforces `OwnerUserID = contextUser.ID` and `EvaluatePersonalGraphAgentBinding`, and scrubs scratchpads and transcript segments before truncation.

### Adding a New App Contributor

```typescript
import { BaseGraphContributor, GraphContributorRegistry, type GraphContributorQueryContext, type GraphContributorSourceRef } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

@RegisterClass(BaseGraphContributor, 'MyApp')
export class MyAppGraphContributor extends BaseGraphContributor {
    public readonly ContributorKey = 'MyApp';
    public readonly SourceEntityNames = ['MyApp: Notes'] as const;
    public override readonly PrivateEntityNames = ['MyApp: Notes'] as const;

    public async ExtractQueryContext(
        source: GraphContributorSourceRef,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphContributorQueryContext | null> {
        // 1. Load source row via RunView.FromMetadataProvider(provider) as contextUser
        // 2. Redact FULL text with PIIProtectionEngine BEFORE truncating
        // 3. Return SemanticQuery, LexicalQuery, Excerpt, SeedNodes, AlreadyLinkedKeys
        return null;
    }
}
```

Register an instance on module load via `GraphContributorRegistry.Instance.RegisterContributor(new MyAppGraphContributor())`.

---

## 3. Remote Operations: Stage 1 Recall + Stage 2 Decision Model + 3-Target Federation

Four browser-safe `BaseRemotableOperation` shells in `@memberjunction/core-entities` (backed by `GraphRelatedContextService` in `@memberjunction/server`) power Related Context across every MJ app (`DisallowMagicLinkScope = true`):

| Remote Operation Key | Purpose |
|---|---|
| `Graph.GetRelatedContext` | Runs Stage 1 broad RLS-scoped recall (`SearchEngine.Instance.Search` + user `GraphEngine.Subgraph` + contributor `SearchOwnPrivateItems`) followed by Stage 2 fast Decision Model classification (`AIDecisionRunner` -> `Default Decision` -> `Gemini Decision 2`) returning ranked sections with 1-line rationales and `FilteredNoiseCount`. |
| `Graph.ConfirmRelatedContext` | Live-verifies source and target readability (including `StorageAccessEvaluator` for external files), upserts a locked directed edge (`Status = 'Approved'`, `Weight = 1.0`, `approvalMode = 'Person'`, user-selected `EdgeTypeName`) before deleting competing edges, and creates deterministic `ExternalDocument` pointer concepts (`SourcedFrom` -> `MJ: File Storage Accounts`) for untracked cloud files. |
| `Graph.DismissRelatedContext` | Persists a `Status = 'Rejected'`, `Weight = 0.0` suppression edge (without creating an `Approved` pointer concept if none exists), applies rejected-wins precedence, and removes competing `Approved` edges so the item never resurfaces. |
| `Graph.RecordContext` | Provision-on-demand user-graph recorder for user concepts and directed outbound links with strict source/target live readability checks (`Origin = 'Declared'`, `Status ∈ {'Approved', 'Proposed'}`). |

### Security & Live Revocation Guarantees

- **Zero cross-user or cross-provider leakage:** Per-user caches are keyed by `(providerInstance, userId, source, options)` with monotonic per-user generation counters (preventing in-flight stale writes after Confirm/Dismiss).
- **Immediate live revocation:** Every `ExternalStorageFile` item — including cache hits — is re-verified against `StorageAccessEvaluator.Instance.AccessibleAccountIDs` and `UnreadableTrackedObjectKeys` using server-only unredacted storage auth keys, while outbound `StoragePath` and `GraphName` values are PII-redacted prior to Stage 2 prompts.
- **Unbound AI agent protection:** Read and write operations fail closed inside `AgentExecutionContext` unless `EvaluatePersonalGraphAgentBinding` authorizes access.
- **No silent noise misreporting:** Stage 2 Decision Model failures return `Success: false` with `FilteredNoiseCount: 0` and are never cached.

---

## 4. Reusable L1 `MJRelatedContextPanelController` Widget

The framework-agnostic L0/L1 widget lives in `@memberjunction/record-preview-core` (zero MJ Core, Angular, or React dependencies; 100% semantic `--mj-*` design tokens in `@memberjunction/record-preview-core/styles.css`):

- **L0 Headless (`@memberjunction/record-preview-core`):** `GroupRelatedContextItems`, `ApplyRelatedContextConfirm`, `ApplyRelatedContextDismiss`, `GetRelatedContextEpistemicBadge`, `GetRelatedContextRelationMeta`, `RELATED_CONTEXT_SECTION_META`, `RELATED_CONTEXT_RELATION_OPTIONS`.
- **L1 Vanilla DOM (`@memberjunction/record-preview-core/dom`):** `MJRelatedContextPanelController` rendering collapsible `<details>`/`<summary>` sections (**Similar Issues**, **Related Docs & Storage**, **Policies & Canon**, **Personal Memory**), epistemic badges (`Governed Canon`, `Shared`, `Own`, `Memory`), Decision Model confidence / confirmed chips (`Confirmed · Similar Issue · w=1.0`), 1-click relation-type Confirm & Dismiss with optimistic updates and failure rollback, and Preview / Open hooks.

### Embedding in Any Surface (Inbox, Notetaker, Docs, Record Forms)

```typescript
import { MJRelatedContextPanelController } from '@memberjunction/record-preview-core/dom';
import {
    GraphConfirmRelatedContextOperation,
    GraphDismissRelatedContextOperation,
    GraphGetRelatedContextOperation,
} from '@memberjunction/core-entities';

const panel = new MJRelatedContextPanelController(hostElement, {
    Heading: 'Related Context',
    OnConfirm: async ({ Item, EdgeTypeName }) => {
        const res = await new GraphConfirmRelatedContextOperation().Execute(
            {
                SourceEntityName: currentEntityName,
                SourceRecordID: currentRecordId,
                TargetEntityName: Item.EntityName,
                TargetRecordID: Item.RecordID,
                TargetKind: Item.TargetKind,
                EdgeTypeName,
                Title: Item.Title,
                Rationale: Item.Rationale,
                Confidence: Item.Confidence,
                StorageAccountID: Item.StorageAccountID ?? undefined,
                StorageObjectID: Item.StorageObjectID ?? undefined,
                StoragePath: Item.StoragePath ?? undefined,
                StorageContentType: Item.StorageContentType ?? undefined,
                ContributorKey: Item.ContributorKey ?? currentContributorKey,
                SourceLanes: [...Item.SourceLanes],
            },
            { provider },
        );
        return {
            Success: Boolean(res.Success && res.Output?.Success),
            EdgeID: res.Output?.EdgeID ?? null,
            EdgeTypeName: res.Output?.EdgeTypeName ?? EdgeTypeName,
            Weight: res.Output?.Weight ?? 1.0,
            ErrorMessage: res.Output?.ErrorMessage ?? res.ErrorMessage,
        };
    },
    OnDismiss: async ({ Item, Reason }) => {
        const res = await new GraphDismissRelatedContextOperation().Execute(
            {
                SourceEntityName: currentEntityName,
                SourceRecordID: currentRecordId,
                TargetEntityName: Item.EntityName,
                TargetRecordID: Item.RecordID,
                TargetKind: Item.TargetKind,
                Title: Item.Title,
                Reason,
                StorageAccountID: Item.StorageAccountID ?? undefined,
                StorageObjectID: Item.StorageObjectID ?? undefined,
                StoragePath: Item.StoragePath ?? undefined,
                ContributorKey: Item.ContributorKey ?? currentContributorKey,
            },
            { provider },
        );
        return {
            Success: Boolean(res.Success && res.Output?.Success),
            ErrorMessage: res.Output?.ErrorMessage ?? res.ErrorMessage,
        };
    },
    // For entity-backed records, resolve preview live via RLS before displaying fields (see InboxRelatedContextBridge.openPreview).
    OnPreviewItem: (item, anchorRect) => resolveLiveRecordPreviewPopover(item, anchorRect),
    OnOpenItem: (item) => navigateToRecord(item.EntityName, item.RecordID),
});

const loaded = await new GraphGetRelatedContextOperation().Execute(
    {
        SourceEntityName: currentEntityName,
        SourceRecordID: currentRecordId,
        ContributorKey: currentContributorKey,
    },
    { provider },
);
if (loaded.Success && loaded.Output?.Success) {
    // Map server DTO items explicitly to RelatedContextPanelItem (see InboxRemoteDataAdapter.GetRelatedContextForThread).
    panel.Update({
        Items: mapRelatedContextItems(loaded.Output.Items ?? []),
        ErrorMessage: null,
        ClassifierModelUsed: loaded.Output.ClassifierModelUsed,
        FilteredNoiseCount: loaded.Output.FilteredNoiseCount,
    });
} else {
    panel.Update({
        Items: [],
        ErrorMessage: loaded.Output?.ErrorMessage ?? loaded.ErrorMessage ?? 'Could not load related context.',
    });
}
```

### Unified Inbox Reference Integration

The rail ranks context for a whole thread. [Semantic mentions](INBOX_SEMANTIC_MENTIONS_GUIDE.md) additionally require an authorized, exact anchor in a specific message. Inline feedback uses the link ID so the server can verify the occurrence and update its personal graph edge atomically. The Inbox bridge invalidates the rail after success, including when a previous load is still in flight.

Unified Inbox mounts `MJRelatedContextPanelController` automatically in its right-rail inspector via `InboxRelatedContextBridge` (`packages/UI/inbox-core/src/dom/inbox-related-context.bridge.ts`) and wires `Graph.GetRelatedContext`, `Graph.ConfirmRelatedContext`, and `Graph.DismissRelatedContext` through `InboxRemoteDataAdapter` (`packages/Angular/Generic/inbox-workspace/src/lib/inbox-remote-adapter.ts`).
