# Marketing Core Primitives, MJ Pages (in Core), Generic Consent Bridge & Downstream Public-Edge Cleanup — Wave 1 Architecture & Execution Plan

**Branch:** `feat/marketing-core-primitives-wave-1`  
**Status:** Wave 1 Schema DDL + CodeGen + PostgreSQL Parity + Declarative Metadata Committed (Commit #1); Implementation Slices Following on This PR  
**Parallel Consumer Handoff:** `mj-maintainer` (`bizapps-marketing`)

---

## 1. Executive Scope & Locked Architectural Boundaries

This Wave 1 program establishes the **generic MJ Core primitives** that power `bizapps-marketing`, `bizapps-forms`, `bizapps-orders`, `bizapps-caliber`, `Video Studio`, `Theme Studio`, `Predictive Studio`, `Guided Tours`, and `MJ Pages`, while keeping **zero marketing-app-specific or `bizapps-common`-specific coupling inside MJ Core**:

1. **Pillar A — Brand Core (`MJ: Brands`, `MJ: Brand Kit Versions`, additive extensions to `BrandKit`, `BrandKitAsset`, `CommunicationSender`, `Theme`, `Graph`):**
   - `Brand` hierarchy (`ParentBrandID`) with polymorphic backing record (`EntityID`/`RecordID`) and typed `IBrandConfiguration`.
   - `BrandKitVersion` immutable published snapshots (`Configuration: IBrandKitConfiguration`, `AssetSnapshot: IBrandKitAssetSnapshotItem[]`), distinguishing copywriting `EditorialVoice` from Video Studio's TTS `Voice` (back-compat preserved on `BrandKit.Voice` and `BrandKit.CompanyID`).
   - `BrandKitEngine` (`@memberjunction/core-entities`): pin-vs-follow-latest resolver (`ResolveBrandKit`), Theme Studio sync, `CommunicationSender` `BrandKitID` template-context inheritance, and Canon `Graph` polymorphic scoping (`ScopeEntityID`/`ScopeRecordID`).
2. **Pillar B — Shared Public Layer & MagicLink Embeds (`MJ: Public Endpoints`, `MagicLinkInvite.RedirectPathTemplate`, Core `PublicEdgeGuard`):**
   - Unified `PublicEndpoint` registry (`pk_live_*` publishable keys, fail-closed `AllowAnyOrigin DEFAULT 0`, `AllowedOrigins`, `AllowedFrameDomains`, `RequireTurnstile`, typed `IPublicEndpointConfiguration`).
   - Core `@memberjunction/server` `PublicEdgeGuard`: Redis-backed atomic Lua ZSET sliding-window rate limiter (with automatic in-memory fallback), trusted proxy IP/country resolver, strict fail-closed CORS/Origin gate, automatic `Content-Security-Policy: frame-ancestors`, hardened Turnstile (`remoteIp` + `expectedHostnames`), signed-timestamp honeypot, and scope-confined public session tokens (eliminating `SystemUser` fallbacks on public writes).
   - MagicLink Phase 6 completion: enable `Kind = 'anonymous-embed'`, enforce `MagicLinkInviteAllowedDomain` + `frame-ancestors` CSP, `RedirectPathTemplate`, and expose `MintAnonymousResourceInvite` / `RevokeInvite` / `SetInviteExpiry` on `IServerExtensionMagicLinkService`.
   - Shared `PublicTrackingContext` + `PublicSubmissionEnvelope` DTOs in `@memberjunction/global`.
3. **Pillar C — Anonymous Visitors & High-Throughput Engagement Events (`MJ: Visitors`, `MJ: Engagement Events`):**
   - `CoreVisitorService` unifying Realtime Widget (`visitorIdentity.ts`), MJ Pages, Forms, and Orders: hashed `mj_vid` first-party cookie (`VisitorKeyHash`), conservative identity resolution (`Anonymous | Enrichment Inferred | Self Asserted | Verified` — 3P enrichment stays isolated in `Visitor.EnrichmentProfile` until verified), jurisdiction-aware consent mode, `MergeVisitorIdentity`, and GDPR `ForgetVisitor`.
   - `EngagementEvent` with `PRIMARY KEY NONCLUSTERED (ID)` + `CLUSTERED INDEX IX_EngagementEvent_OccurredAt_ID (OccurredAt, ID)`, entity auditing disabled (`TrackRecordChanges=0`, `AuditRecordAccess=0`, `AuditViewRuns=0`, `AllowCreateAPI=0`), bot/scanner flagging (`IsMachineEvent`), and buffered `WorkQueue` (`engagement.ingest`) batch ingestion.
4. **Pillar D — Core Split Tests (`MJ: Split Test Groups`, `MJ: Split Tests`, `MJ: Split Test Variants`, `MJ: Split Test Assignments`, `MJ: Split Test Goals`, `MJ: Split Test Snapshots`, `vwSplitTestExposures`):**
   - Audience partitioning (`AudienceResolver` + stratification + Holdout write-back `MJ: Lists`), sticky visitor/principal assignment with anonymous-to-principal carryover, HMAC-signed cross-channel carryover (`?mj_stg=<groupId>:<variantKey>:<sig>`), periodic `SplitTestSnapshot` stats (Bayesian + frequentist, excluding `IsMachineEvent=1`), Thompson Sampling / UCB weight updates with burn-in floors, guardrail kill-switches, Predictive Studio pre-score/export hooks, and `@memberjunction/split-tests-client` (`ISplitTestSurfaceAdapter`) for Pages, Comms, Prompts, Agents, Checkout, and Guided Tours.
5. **Pillar E — Communications V2 Additions & 100% Generic Core Consent-Bridge Seam:**
   - Core V2 fixes: per-recipient `CorrelationData` merge/persistence onto `CommunicationLog`, PostgreSQL-safe scheduled deferral sweep (removing `GETUTCDATE()`), `InitiateDoubleOptIn` issuer API, and pluggable `/comms/webhooks/:provider` router.
   - Compliance-gated `CommunicationEngine.SendToAudience` (with `ExcludeSources` for Split Test holdouts), `CommunicationSuppressionList` (`SyncSuppressionList` revoking only list-owned rows without touching manual `Admin Block`, `User Unsubscribe`, or `Hard Bounce`), `BulkImportConsent` (timestamp-ordered, historical audit preservation), and `CommunicationEndpoint` AI Agent Endpoints (`EndpointKind = 'Agent'`, `AgentProtocol`, `OwnerPrincipalEntityID/RecordID`, dual-format dispatch, inherited owner opt-outs).
   - **Generic `BaseCommunicationConsentBridge` (`@memberjunction/communication-types`):** Dynamic `ClassFactory` plugin seam with **zero knowledge of `bizapps-common` in MJ Core**.
6. **Pillar F — Workflows Enrollment (`MJ: Workflow Enrollments`):**
   - One-run-per-contact journey enrollment tracking `AgentID`, `RootTaskID`, `CurrentTaskID`, `CurrentStepID`, `CurrentStepName`, polymorphic `SubjectEntityID/SubjectRecordID`, and `(AgentID, SubjectEntityID, SubjectRecordID, ReenrollmentKey)` deduplication.
   - Chunked `workflow.enroll` WorkQueue dispatcher, List-delta auto-enrollment watcher, EngagementEvent goal-exit hook, O(1) step funnel counts, and `FlowStepDomainPreset` extension seam in `@memberjunction/ng-flow-editor`.
7. **Pillar G — `MJ Pages` in MJ Core (`MJ: Page Domains`, `MJ: Pages`, `MJ: Page Versions`, L0 `@memberjunction/public-pages-core`):**
   - Framework-agnostic L0 runtime (`@memberjunction/public-pages-core`) unified with `@memberjunction/ng-public-host`.
   - Hierarchical `Page` (`ParentPageID`, `PageKind`), immutable `PageVersion` (`PinnedBrandKitVersionID`, `SpecJSON: IPageSpec`), and custom `PageDomain`.
   - **Extensible Block Registry** (typed schemas for XSS safety, SSR speed, WCAG contrast, and BrandKit CSS variable compilation, without rigid lockouts blocking multi-page microsites, shared navigation, or richer layouts).
   - `PagesEdgeRouter` (server-side Split Test variant resolution before emitting HTML, strict nonce CSP, lazy web-component islands `<mjf-form-embed>`, `<mj-orders-checkout>`, `<mj-realtime-widget>`, `<mj-pages-beacon>`), Prompt-to-Page Action, and Explorer composer UI.

---

## 2. Six Locked Core ↔ `bizapps-marketing` Interface Contracts (Handoff for `mj-maintainer`)

Ian's team can build directly against these 6 contracts in parallel while implementation slices land on this branch:

1. **Brand Contract (`@memberjunction/core-entities`):**
   - `BrandKitEngine.Instance.ResolveBrandKit({ brandId?, brandKitId?, brandKitVersionId? }): Promise<ResolvedBrandKit>` returning pinned or latest `IBrandKitConfiguration`, resolved asset URLs (`AssetSnapshot`), `EditorialVoice`, `NeverInvent`, and `WebTokens`.
2. **Public Pages Contract (`@memberjunction/public-pages-core` / Core Actions):**
   - Actions: `Pages: Create Page From Brief`, `Pages: Clone Page As Split Variant`, `Pages: Publish Page`, `Pages: Get Page Metrics`.
   - Typed `PageVersion.SpecJSONObject` (`IPageSpec`) with extensible `BlockRegistry.Register(...)` and `VariantOverrides` keyed by `SplitTestVariant.VariantKey`.
3. **Split Test Contract (`@memberjunction/split-tests` / Actions):**
   - `SplitTestEngine.CreateAndPartition({ Name, SplitTestGroupID?, TargetKind, AudienceSource?, Variants[], HoldoutPct?, StratifyByFields?, PrimaryGoal, GuardrailGoals? }) → { SplitTestID, VariantListIDs, HoldoutListID }`.
   - `SplitTestEngine.GetResults(splitTestId) → VariantStats[]` (reads `SplitTestSnapshot`, excludes `IsMachineEvent = 1`).
4. **Comms Audience, Suppression & Consent Contract (`@memberjunction/communication-engine`):**
   - `CommunicationEngine.Instance.SendToAudience(SendAudienceParams, contextUser)` (supports `ExcludeSources` for holdouts, `PerRecipientCorrelation`, and `PreviewOnly: true`).
   - `SuppressionListService.SyncList(suppressionListId, contextUser)`, `CommunicationEngine.Instance.BulkImportConsent(rows[], contextUser)`, `CommunicationEngine.Instance.RecordPublicConsent(...)`, `CommunicationEngine.Instance.InitiateDoubleOptIn(...)`, and `CommunicationEngine.Instance.SyncExternalConsent(...)`.
5. **Engagement & Attribution Read Contract (`MJ: Engagement Events` & `MJ: Visitors`):**
   - Clustered `(OccurredAt, ID)` + indexed `PrincipalEntityID/RecordID`, `SourceEntityID/RecordID`, `SplitTestID/VariantID`, `CampaignCode`, `UTMSource/Medium/Campaign`, `IsMachineEvent`.
   - Retroactive attribution joins `EngagementEvent e LEFT JOIN Visitor v ON v.ID = e.VisitorID` using `COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)`.
6. **Workflow Enrollment Contract (`@memberjunction/task-graph`):**
   - `WorkflowEnrollmentService.EnrollAudience({ AgentID, AudienceSource, ReenrollmentPolicy, ContextInputs }) → { BatchID, QueuedCount }` and `GetStepFunnelCounts(agentId) → Array<{ StepID, StepName, ActiveCount, WaitingCount, CompletedCount, ExitedGoalCount }>`.

---

## 3. Generic Core Consent-Bridge Contract (`@memberjunction/communication-types`)

```ts
export abstract class BaseCommunicationConsentBridge {
  public abstract readonly BridgeKey: string;
  public abstract AppliesToEntity(entityName: string): boolean;
  public abstract EvaluateExternalConsent(
    queries: ReadonlyArray<ExternalConsentQuery>,
    contextUser: UserInfo,
  ): Promise<Map<string, ExternalConsentDecision>>;
  public abstract OnConsentChanged(
    events: ReadonlyArray<ConsentChangeNotification>,
    contextUser: UserInfo,
  ): Promise<void>;
}
```

- **MJ Core** discovers registered bridges dynamically via `ClassFactory` and has **zero imports or references** to `bizapps-common` or any other Open App.
- **`bizapps-common` Companion PR** registers `BizAppsCommonConsentBridge` (`@RegisterClass(BaseCommunicationConsentBridge, 'BizAppsCommonConsentBridge')`) delegating bidirectionally to `ContactPreferenceEngine` with loop-prevention via `OriginBridgeKey` and timestamp recency enforcement.

---

## 4. World-Class Guides Plan (Explicit Blocking Gate)

- Flagship: `guides/PUBLIC_FACING_ARCHITECTURE_GUIDE.md` (complete L0→L3 architecture for public-facing capabilities across self-hosted and cloud deployments: `PublicEdgeGuard`, Redis rate limiting, CORS/CSP `frame-ancestors`, Turnstile/honeypot, scoped public sessions, `PublicTrackingContext`, `Visitors` & consent, `EngagementEvents`, web-component islands, `MJ Pages`, and `ng-public-host`).
- Dedicated Guides:
  - `guides/MJ_PAGES_GUIDE.md`
  - `guides/BRAND_KITS_AND_BRANDS_GUIDE.md`
  - `guides/SPLIT_TESTS_GUIDE.md`
  - `guides/VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md`
- Cross-links & Updates: `guides/COMMUNICATIONS_GUIDE.md`, Workflows documentation, and `guides/README.md`.

---

## 5. Downstream Companion PRs (Included in Program)

1. **`bizapps-common`:** `BizAppsCommonConsentBridge` wiring `ContactPreferenceEngine` ↔ Core `BaseCommunicationConsentBridge` + `SyncExternalConsent` with full unit & integration tests.
2. **`bizapps-forms`:** Delete copied `MagicLinkInviteMinter.ts` / `token.ts`; consume Core `IServerExtensionMagicLinkService` + `PublicEdgeGuard` + `PublicTrackingContext`.
3. **`bizapps-orders`:** Replace in-memory rate limits, open-when-empty `originAllowed`, and `GetSystemUser()` checkout writes with Core `PublicEdgeGuard` + scope-confined public sessions.
4. **`bizapps-caliber`:** Migrate `InterviewHostMiddleware.ts` custom limiters onto Core `PublicEdgeGuard` Redis-backed limiters.
