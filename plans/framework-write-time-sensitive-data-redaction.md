# Framework-Level Write-Time Sensitive & Financial Data Protection and Operational Log Secret Scrubbing

**Status:** Architecture & Implementation Plan (Review Draft)  
**Target Branch:** `next` (with targeted Phase 0 backports to active LTS lines `lts/6.2`, `lts/6.1`, and `lts/5`)  
**Scope:** `@memberjunction/pii-protection`, `@memberjunction/pii-protection-mj`, `@memberjunction/core`, `@memberjunction/generic-database-provider`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/server`, `@memberjunction/actions-base`, `@memberjunction/actions`, `@memberjunction/ai-prompts`, `@memberjunction/ai-agents`, `@memberjunction/ai-vectors-sync`, `@memberjunction/diagnostics-core`, `@memberjunction/communication-engine`, Unified Inbox, Storage / Document Parsing, `bizapps-forms`, and MJ Explorer.

---

## 1. Executive Summary & Architectural Goals

### 1.1 Problem Statement
MemberJunction already provides a zero-dependency, pure-TypeScript PII protection engine (`@memberjunction/pii-protection`, `@memberjunction/pii-protection-mj`, `@memberjunction/pii-local-gliner`, `@memberjunction/pii-presidio`, and `MJ: Redaction Modes`) integrated into AI egress, Core Actions, MCP/A2A boundaries, content/feature pipelines, diagnostics, and Inbox semantic vector indexing.

Three persistence surfaces still require systematic, framework-level coverage:

1. **Generic Entity Persistence (`BaseEntity.Save()` → `DatabaseProviderBase` → `GenericDatabaseProvider`):** Column-level encryption (`EntityField.Encrypt`) protects fields intentionally designed to store secrets. It does not intercept *unsolicited* sensitive financial or personal data—such as ACH routing and account numbers, IBAN/SWIFT wire instructions, credit card PAN/CVV/expiry values, tax identifiers, or API keys—entered by external users or staff into arbitrary narrative text, HTML, or JSON columns (emails, CRM notes, chat turns, support comments, or form responses).
2. **Operational Log Secret Scrubbing Floor:** Across `MJ: AI Prompt Runs`, `MJ: AI Agent Runs`, `MJ: AI Agent Run Steps`, `MJ: Action Execution Logs`, `MJ: Queue Tasks`, `MJ: Audit Logs`, `MJ: Error Logs`, GraphQL variable logging, OpenTelemetry span attributes, and diagnostic bundles, credential masking needs a single, non-overridable framework floor that operates even when no entity-level PII policy is configured and handles nested structures, pre-scrub conversation snapshots, and exception payloads consistently.
3. **High-Risk Ingress Channels, Attachments & Derived Stores:** Inbound email/SMS pipelines (`BaseInboxChannelProvider`, `InboundCommsProcessor`), multi-row form submissions (`bizapps-forms`), file uploads (`MJ: Files`, `MJ: Conversation Detail Attachments`, `FileStorageEngine`), and derived amplification stores (`MJ: Record Changes`, `MJ: Entity Record Documents`, vector databases, full-text indexes, and `MJ: Record Digests` / `MJ: Artifact Versions.Content`) require coordinated write-time protection so sensitive values never leak into secondary copies or bypass scanning via attachments and oversized payloads.

### 1.2 Architectural Strategy
This plan defines a **four-track, independently shippable architecture** with full SQL Server and PostgreSQL parity:

| Track | Scope | DB Impact | Effort Estimate | Sequencing & Ship Gate |
|---|---|---|---:|---|
| **Phase 0: Operational Log Secret Scrubbing Floor** | Universal credential masking across AI prompt/agent runs and run steps, recursive action parameter/exception sanitization, audit/error logs, queue audit projections, GraphQL variable logs, OTel traces, and diagnostics + single-source LTS backports (`6.2`, `6.1`, `5`) | `none` | **22–32 eng-days** | Ship first; zero schema changes, highest immediate risk reduction |
| **Phase 1: Metadata-Driven Write-Time Protection Core** | Additive dual-engine policy tables (`MJ: Sensitive Data Policies`, `MJ: Entity Sensitive Data Policies`), Stage-1 linear-time financial/PCI/banking recognizers (`FinancialAndPCI_Stage1`, `PCIDSS_Stage1`), protected-write contract (`Off`, `AuditOnly`, `RedactHard`, `BlockSave`), continuous SQL Server + PostgreSQL history protection, and safe refusal UX | Additive (`minor`) | **65–95 eng-days** | After Phase 0 |
| **Phase 2: Channels, Sandboxed Attachments, Derived Stores & Remediation** | Unified Inbox pre-`CanonicalDigest` protection + outbound DLP + sender-auth/financial-data quarantine, HTML/rich-text adapters, shared `MJ: Attachment Scans` + `MJ: Sensitive Data Dispositions` + isolated subprocess/container OCR, `bizapps-forms` whole-submission correlation, derived-store scrubbing, and two-phase Discovery & `mj_compliance` Approval-Gated Remediation | Additive (`minor`) | **95–140 eng-days** | After Phase 1; historical audit-log scrubbing gated on dedicated `mj_compliance` DB identity |
| **Track 3: Decoupled Multi-Tenant Reversible Vault (`TokenizeVault`)** | Tenant- and field-bound record token vault (`[[PIIR:<opaque-id>]]`), same-transaction encrypted envelope write procedure, and FLS+RLS+authorization-enforced Reveal API — **permanently forbidding CVV/SAD and defaulting PAN to forbidden** | Additive (`minor`) | **30–50 eng-days** | Decoupled from Phase 1; scheduled after least-privilege DB role & credential-isolation interfaces stabilize |

> **Key Strategic Decision — Decoupling `TokenizeVault` to Track 3:**
> Stopping credentials from entering operational logs, blocking or irreversibly redacting unsolicited PAN/CVV/ACH/wire data across entities and channels, and remediating historical records deliver the vast majority of compliance and security value without reversible token vaulting. Deferring `TokenizeVault` avoids introducing a premature multi-tenant ciphertext honeypot, prevents unintended PCI-DSS Cardholder Data Environment (CDE) scope expansion, and allows Phase 1 to ship immediately without coupling to separate credential-authority infrastructure.

### 1.3 Orthogonal Protection Layers

| Dimension | Column Encryption (`EntityField.Encrypt`) | Operational Secret Floor (Phase 0) | Write-Time Content DLP (Phase 1–2) |
|---|---|---|---|
| **Problem solved** | Protects **intentionally designated** secret columns at rest and in API responses | Strips **accidental credentials** from operational, AI, action, queue, audit, and telemetry sinks | Blocks, redacts, or quarantines **unsolicited** PCI, financial, banking, and PII data inside arbitrary text, HTML, JSON, and attachments |
| **Unit of protection** | Entire column value | Known secret key names and credential token spans | Detected sensitive spans (or explicitly designated whole fields) |
| **Execution layer** | `GenericDatabaseProvider.EncryptFieldValuesForSave` (SQL parameter map) | Source writers + server `PreSave` floor + non-entity sink scrubbers | Protected-write contract spanning ingress preparation, `BaseEntity` / `DatabaseProviderBase` final-image pipeline, record history, and derived stores |
| **Interaction rule** | Protected encrypted fields are **hard-exempt** from content scanning; `Encrypt=1` fields never inherit entity/platform DLP; already-encrypted ciphertexts (`$ENC$...` / `[!ENCRYPTED$]`) are never scanned; when explicitly combined by an Owner, **redact first, then encrypt** | Always-on non-overridable code/config floor | Metadata-driven cascade (`Platform → Entity → Field`) bounded by non-overridable category retention floors |

### 1.4 Twelve Verifiable Architectural Invariants (`W1`–`W12`)
Every implementation PR across Phases 0–2 and Track 3 is validated against twelve testable invariants:

- **`W1` (Complete Inspection):** Every write under an enforcing policy completes bounded inspection within configured resource budgets or stays outside normal publication (refused or held in restricted disposition). Partial head+tail persistence is prohibited.
- **`W2` (Exact Persistence):** The SQL write payload equals the validated, capacity-checked, RLS-authorized protected image (modulo declared database-generated defaults, timestamps, and keys).
- **`W3` (Consumer Projection):** Hooks, actions, logs, telemetry spans, queue projections, and error responses receive only their permitted projection—never raw `OldValue` or raw rejected input values.
- **`W4` (History Integrity):** `MJ: Record Changes` diffs, `ChangesDescription`, `FullRecordJSON`, delete snapshots, and IS-A sibling snapshots never introduce or amplify prohibited content for protected entities.
- **`W5` (Vault Atomicity — Track 3):** Record tokens and encrypted vault bindings commit or roll back atomically (or follow an explicitly tracked pending-state protocol).
- **`W6` (Token Provenance):** Externally supplied strings resembling `[[PII:...]]` or `[[PIIR:...]]` never authorize reveal, rehydration, or clean-scan status.
- **`W7` (Sync Convergence):** Re-syncing an unchanged external message or record under the same `PolicyRevision` causes zero spurious updates, digest mismatches, or duplicate automations.
- **`W8` (Authorization Preservation):** Content protection never weakens RLS/FLS checks and never mutates tenant, RLS discriminator, ownership, or lifecycle columns.
- **`W9` (Policy Freshness):** Every enforcing write stamps and validates a durable monotonic `PolicyRevision` synchronized across replicas via metadata/cache notifications.
- **`W10` (Recovery Fidelity):** Restore, clone, merge, replay, and backup recovery reconcile current protection, revocation, and expiration rules before release.
- **`W11` (Non-Overridable Retention Floor):** Prohibited categories (`CARD_CVV`, magnetic stripe/track data, PIN blocks, and operational-log credentials) cannot be retained via alternate operators, `AuditOnly`, equality hashes, queues, OCR text, or quarantine archives.
- **`W12` (Honest Evidence):** Uninspectable, truncated, excluded, and pending items are explicitly distinguished from `Clean` in both runtime gates and compliance reporting.

---

## 2. Architecture Diagrams

### 2.1 End-to-End Write-Time Protection Pipeline

```mermaid
flowchart TB
    subgraph Ingress["Ingress & Writers"]
        UI["Explorer / Apps (Interactive)"]
        API["GraphQL / REST / MCP / A2A"]
        INB["Unified Inbox (BaseInboxChannelProvider)"]
        ICP["InboundCommsProcessor"]
        FRM["bizapps-forms (Aggregate Pre-Flight)"]
        AI["AIPromptRunner / Agents / Actions"]
    end

    subgraph Prep["Server Ingress Protection & Capability Check"]
        PREP["Typed Content & Aggregate Adapters (PlainText / JSON / HTML / Multi-Row)"]
        DET["Stage-1 Deterministic Detector & Correlator (Bounded O(n + k log k), No LLM)"]
        DEC{"Complete Permitted Decision?"}
        REF["Value-Free Client Refusal (ValidationErrorInfo.Value = null)"]
        HOLD["Restricted Disposition & Isolated Processing (MJ: Attachment Scans / Pending Shell)"]
    end

    subgraph Core["Authoritative Persistence Pipeline (BaseEntity + DatabaseProviderBase)"]
        CAN["Candidate Protected State + PolicyRevision (Separate from Private OldValue)"]
        HOOKS["Validation, Lifecycle, BeforeSave Actions, Auto-Number"]
        FINAL["Final Delta-Rescan -> Schema / Length / Unique Check -> Final RLS"]
        PLAN["ImmutableWritePlan (Options + PolicyRevision + Snapshot Mode)"]
        TX["SQL Server / PostgreSQL Transaction (spCreate* / spUpdate* + Protected RecordChange)"]
    end

    subgraph Stores["Protected Persistence & Secondary Sinks"]
        ROW[("Primary Entity Rows")]
        RC[("MJ: Record Changes (Protected Diff + Snapshot)")]
        AL[("MJ: Audit Logs (Value-Free Telemetry)")]
        LOGS[("Prompt/Agent Runs, Run Steps, Action/Error Logs, Queue Projections")]
        VLT[("Track 3: MJ: Sensitive Data Vault Entries (Tenant+Field Bound, Same-Tx Envelope)")]
    end

    subgraph Derived["Derived Stores & Async Pipelines"]
        ERD[("MJ: Entity Record Documents + Vector DBs (Scrub at Render)")]
        FTS[("DB-Native FTS (Tracks Protected Columns)")]
        DIG[("MJ: Record Digests / Artifact Versions / Citations")]
        T1["Optional Tier-1 Async Deep Scan (LocalGLiNER / Trust-Gated Stage-2, Zero DB Locks)"]
        DISC["Phase A Discovery -> Phase B Approval-Gated Remediation (mj_compliance)"]
    end

    UI --> PREP
    API --> PREP
    FRM --> PREP
    INB -->|"Channel = Ingest"| PREP
    ICP -->|"Channel = Ingest"| PREP
    AI -->|"Phase 0 Operational Secret Floor"| LOGS
    PREP --> DET --> DEC
    DEC -->|"BlockSave / Capacity Overflow"| REF
    DEC -->|"Oversized / Binary / Auth-Fail Financial"| HOLD
    DEC -->|"Accept / RedactHard / AuditOnly"| CAN
    CAN --> HOOKS --> FINAL --> PLAN --> TX
    TX --> ROW
    TX --> RC
    TX -. "Track 3 Only" .-> VLT
    PLAN -. "Post-Commit Value-Free Telemetry" .-> AL
    ROW --> ERD
    ROW --> FTS
    ROW --> DIG
    HOLD -. "Isolated Subprocess / Container OCR" .-> PREP
    ROW -. "IDs Only" .-> T1
    T1 -. "Optimistic Concurrency Re-Save" .-> PREP
    DISC -. "Resumable Keyset Inventory" .-> ROW
    DISC -. "Resumable Keyset Inventory" .-> RC
    DISC -. "Resumable Keyset Inventory" .-> AL
    DISC -. "Resumable Keyset Inventory" .-> LOGS
    DISC -. "Resumable Keyset Inventory" .-> ERD
    DISC -. "Resumable Keyset Inventory" .-> DIG
    DISC -. "Approved Multi-Stage Workflow" .-> FINAL
```

### 2.2 Hardened Save Lifecycle (Pre-SQL, Pre-RLS, Pre-RecordChanges, Pre-AuditLog)

```mermaid
sequenceDiagram
    autonumber
    participant C as Caller / Ingress / GraphQL
    participant PREP as Server Ingress & Aggregate Prep
    participant BE as BaseEntity.Save
    participant DPB as DatabaseProviderBase.saveWithBoundContext
    participant G as ISensitiveDataGuard
    participant GDP as GenericDatabaseProvider
    participant DB as SQL Server / PostgreSQL

    C->>PREP: Inbound Request / Message / Form Submission
    Note over PREP: Aggregate correlation (Forms / Threads), oversized disposition check, Inbox CanonicalDigest from protected body
    PREP->>BE: Save(options + SensitiveDataChannel)
    BE->>BE: Pre-consumer protection projection + Validate / PreSave hooks
    BE->>DPB: ProviderToUse.Save(entity, user, options)
    DPB->>DPB: Authorization & lifecycle gates
    rect rgb(235, 244, 255)
        DPB->>G: Stage 1 PrepareCandidate(entity, ctx)
        Note over G: Deterministic Stage-1 scan + capability & unique-key check; private OldValue isolated from consumer projections
        G-->>DPB: Blocked? -> Value-free refusal + atomic TransactionGroup abort
    end
    DPB->>GDP: OnValidateBeforeSave -> Initial RLS -> BeforeSave Actions -> Auto-Number
    rect rgb(235, 244, 255)
        DPB->>G: Stage 2 FinalizeProtectedImage(entity, ctx) [BEFORE FINAL RLS]
        Note over G: Re-scan hook-mutated fields; re-verify MaxLength/MaxByteLength, JSONType, and unique keys
        DPB->>DPB: Final Create/Update Post-Image RLS on EXACT persisted image
        DPB->>DPB: Freeze ImmutableWritePlan (PolicyRevision + Options + SnapshotMode)
    end
    DPB->>GDP: GenerateSaveSQL(ImmutableWritePlan) -> EncryptFieldValuesForSave -> BuildRecordChangePayload
    GDP->>DB: spCreate* / spUpdate* + Protected RecordChange (SQL Server & PostgreSQL)
    Note over DB: Continuous protected snapshot active for all enforcing entities (primary, delete, and IS-A sibling propagation)
    opt Track 3 Vault Active
        DPB->>DB: Same-tx narrow vault envelope write procedure (zero mj_app SELECT grants)
    end
    DPB->>G: Post-Commit Value-Free Telemetry -> MJ: Audit Logs
    DPB-->>BE: Protected DB row -> finalizeSave -> PostSave hooks
```

### 2.3 Secondary Sink & Shared Attachment / OCR Isolation State Machine

```mermaid
stateDiagram-v2
    [*] --> Pending: Upload / Inbox Sync / Inline data-URI image
    Pending --> Scanning: Isolated Worker Claims Lease (IDs + ObjectVersionHash Only)
    Scanning --> Clean: Full Extraction + Embedded-Image OCR -> Zero Findings
    Scanning --> Restricted: Findings under Redact Policy -> Clean Text Derivative Only (Raw Bytes Gated)
    Scanning --> Quarantined: PCI / Bank Block Policy OR Unverified-Sender Payment Data
    Scanning --> Uninspectable: Password-Protected PDF/ZIP, Unsupported Type, or Archive/Depth Cap Hit
    Scanning --> Failed: Parser / OCR Crash or Timeout (Never Treated as Clean)
    Uninspectable --> Quarantined: Enforcing Policy (Fail-Closed)
    Failed --> Quarantined: Enforcing Policy (Fail-Closed)
    Quarantined --> Released: Authorized Reviewer Release (Audited + Expiring)
    Restricted --> Purged: Retention Expiry / Compliance Purge
    Quarantined --> Purged: Retention Expiry / Compliance Purge
    Clean --> Superseded: New Object Version Uploaded
    Superseded --> Pending: Re-Scan Required
```

### 2.4 Two-Phase Retroactive Discovery & Approval-Gated Remediation Flow

```mermaid
flowchart LR
    subgraph PhaseA["Phase A: Resumable High-Water-Mark Discovery"]
        HWM["Capture Snapshot High-Water Mark & PolicyRevision"]
        KEY["Keyset Pagination Across Entities, Record Changes, Logs & Derived Stores"]
        DRY{"Dry-Run Mode?"}
        RPT["Non-Persisting Compliance Summary Report"]
        FND[("MJ: Sensitive Data Findings (Zero Raw Values, RecordScopeHash, No MaskedHint)")]
    end

    subgraph Gate["Governance & Two-Person Approval Gate"]
        REQ["Compliance Request (Tenant / Run Scope + Expiration)"]
        APP["Two-Person Approval (Approver != Requester + Legal-Hold Check)"]
        WI[("MJ: Sensitive Data Remediation Work Items (Durable State Machine)")]
    end

    subgraph PhaseB["Phase B: Multi-Stage Approval-Gated Remediation"]
        S1["1. Restrict Distribution (Suspend Affected Digests / Views)"]
        S2["2. Primary Row Update (Short Concurrency-Checked Save, Adaptive Throttle)"]
        S3["3. Historical Record Changes (Structural SensitiveDataScrub Mode)"]
        S4["4. Historical Audit Logs (Execute-Only mj_compliance -> spSensitiveDataScrubAuditLog)"]
        S5["5. Derived Cleanup (Delete + Re-Sync Vectors, AdvanceEpoch Digests, Verify FTS)"]
        S6["6. Lifecycle Evidence Report (Live / History / Derived / Backup WAL-PITR / Upstream Mailbox)"]
    end

    HWM --> KEY --> DRY
    DRY -->|"Yes"| RPT
    DRY -->|"No"| FND
    FND --> REQ --> APP --> WI
    WI --> S1 --> S2 --> S3 --> S4 --> S5 --> S6
```

---

## 3. Metadata Policy Schema (SQL Server + PostgreSQL Parity)

### 3.1 Additive Separate-Table Design via `MJ_Metadata`
Policies are stored in dedicated additive tables hydrated into `Metadata` and `EntityInfo` caches via `MJ_Metadata` rather than adding columns to `__mj.Entity` or `__mj.EntityField`:

- **Zero changes to `vwEntities` / `vwEntityFields`:** Avoids hand-rebuilding PostgreSQL explicit-column system views and eliminates view-refresh drift during schema upgrades.
- **Preserves `MJ: Redaction Modes` separation:** `MJ: Redaction Modes` (`Redact`, `Mask`, `Hash`, `Replace`, `Pseudonymize`) remains the reusable span-operator catalog referenced via foreign key.
- **Full OpenApp forward-compatibility:** Strictly additive DDL compliant with `packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md`, converted deterministically to PostgreSQL via `mj migrate convert --split --bake-codegen` to generate standard views and `spCreate*`/`spUpdate*`/`spDelete*` routines on both database engines.
- **Fail-Closed Administration Guards:** All writes to policy, disposition, discovery, remediation, and Track 3 vault metadata enforce Owner-only authorization that **fails closed when no authenticated owner context is present** (never treating an absent caller as privileged).

### 3.2 Schema Specification Across Phases

| Entity / Table | Phase | API, Authz & Cache Posture | Columns & Cross-Engine Constraints |
|---|---|---|---|
| `MJ: Sensitive Data Policies` (`SensitiveDataPolicy`) | Phase 1 | Owner-only writes (fail-closed on null caller), `TrackRecordChanges=1`, `AllowCaching=1` | `ID`, `Name` (`UQ`), `PolicyRevision` (`BIGINT` monotonic), `DetectionProfile` (validated Stage-1-only for sync policies), `EntityTypesJSON`, `DefaultAction` (`Off` \| `AuditOnly` \| `RedactHard` \| `BlockSave`), `TypeActionsJSON`, `RedactionModeID` (FK; `IsReversible=0` required for `RedactHard`), `IngestBlockBehavior` (`RedactAndQuarantine` \| `HoldPending` \| `Reject`), `MinConfidence` (`0.50`–`1.00`), `MaxSyncScanBytes`, `UserGuidance`, `IsPlatformDefault` (filtered unique index), `IsSystem`, `Status` |
| `MJ: Entity Sensitive Data Policies` (`EntitySensitiveDataPolicy`) | Phase 1 | Owner-only writes (fail-closed), `TrackRecordChanges=1`, hydrated into `EntityInfo` | `ID`, `EntityID`, `EntityFieldID` (`NULL` = entity default; composite check/trigger enforcing that `EntityFieldID` belongs to `EntityID`), `SensitiveDataPolicyID`, `ExplicitlyExempt` (XOR with `SensitiveDataPolicyID`), `ContentFormat` (`Auto` \| `PlainText` \| `HTML` \| `JSON` \| `RichText`), `JSONPathRulesJSON`, `TreatWholeValueAs`, `AllowDetectionOnly`, `Status`. Uniqueness: SQL Server `UQ(EntityID, EntityFieldID)` and PostgreSQL `UNIQUE NULLS NOT DISTINCT (EntityID, EntityFieldID)` (PG ≥ 15) |
| `MJ: Sensitive Data Dispositions` (`SensitiveDataDisposition`) | Phase 2 | Server-internal writes (`IncludeInAPI=0` mutations, read-only admin view), `TrackRecordChanges=0` | `ID`, `TenantID`, `EntityID`, `RecordID` (`NVARCHAR(750)`), `Disposition` (`Pending` \| `Clean` \| `Redacted` \| `Quarantined` \| `Uninspectable` \| `Failed` \| `Released`), `ReasonCode`, `PolicyRevision`, `DetectorVersion`, `ContentRevision`, `ReleasedByUserID`, `ReleaseJustification`, `ExpiresAt` |
| `MJ: Attachment Scans` (`AttachmentScan`) | Phase 2 | Shared cross-app disposition table (Inbox, Forms, Conversations, `MJ: Files`), server-internal writes | `ID`, `TenantID`, `SourceEntityID`, `SourceRecordID` (`NVARCHAR(750)`), `AttachmentKey`, `ObjectVersionHash`, `MimeType`, `ByteLength`, `Disposition` (10-state machine), `PolicyRevision`, `ScannerRevision`, `CoverageFlags`, `ClaimLeaseUntil`, `RetryCount`, `ReleasedByUserID`, `ReleaseJustification` |
| `MJ: Sensitive Data Scan Runs` (`SensitiveDataScanRun`) | Phase 2 | Compliance Admin only; zero raw values | `ID`, `TenantID`, `Phase` (`Discovery` \| `Remediation`), `ScopeJSON`, `PolicyRevision`, `HighWaterMarkJSON`, `CheckpointJSON`, `StatsJSON`, `RequestedByUserID`, `ApprovedByUserID`, `ApprovalExpiresAt`, `Status` |
| `MJ: Sensitive Data Findings` (`SensitiveDataFinding`) | Phase 2 | Compliance Admin only; zero raw values, no `MaskedHint` by default | `ID`, `TenantID`, `ScanRunID`, `Store`, `StoreEntityID`, `RecordScopeHash` (fixed 64-char SHA-256 to remain well within SQL Server's 1,700-byte nonclustered index limit), `StoreRecordID` (`NVARCHAR(750)`), `FieldPath`, `SourceRevision`, `TypeCountsJSON`, `InspectabilityStatus`, `Status` |
| `MJ: Sensitive Data Remediation Work Items` (`SensitiveDataRemediationWorkItem`) | Phase 2 | Server-internal durable workflow ledger | `ID`, `ScanRunID`, `FindingID`, `Stage` (`Restrict` \| `PrimaryRow` \| `RecordChanges` \| `AuditLogs` \| `DerivedStores` \| `Complete`), `AttemptCount`, `LastErrorCode`, `CompletedAt`, `Status` |
| `MJ: Sensitive Data Vault Entries` (`SensitiveDataVaultEntry`) | **Track 3** | `IncludeInAPI=0`, `AllowCreate/Update/DeleteAPI=0`, `TrackRecordChanges=0`, `AllowCaching=0`; `mj_credentials` read authority + Tenant RLS | `ID`, `TenantID` (`NOT NULL`), `EntityID`, `RecordID` (`NVARCHAR(750)`), `RecordGeneration`, `EntityFieldID` (`NOT NULL`), `TokenID` (opaque CSPRNG, `[[PIIR:<opaque-id>]]`), `DataCategory`, `PolicyID`, `PolicyRevision`, `KeyVersion`, `ValueCiphertext` (AEAD-bound to `{v, tenantId, entityId, recordId, gen, fieldId, tokenId, category, policyRev, keyVer}`), `ExpiresAt`, `RevokedAt`, `Status` |

**Schema Hygiene Requirements:**
- Every polymorphic `(EntityID, RecordID)` pair declares `EntityField.EntityIDFieldName` in `metadata/entities/`.
- Every new `BIT` column is registered in `packages/SQLConverter/src/rules/CoreMetadataBooleanColumns.ts`.
- All `RecordID` columns storing canonical composite keys (`Key1|Val1||Key2|Val2`) use `NVARCHAR(750)` matching `MJ: Record Changes.RecordID`, paired with `RecordScopeHash` (`CHAR(64)`) for composite unique/lookup indexes.

### 3.3 Cascade Resolution, Modes & Track 3 Vault Deferral

Policy resolution combines **three independent layers**:

1. **Scope Cascade (`Platform → Entity → Field`):**
   - **Hard-Exempt from Content Scanning:** Protected encrypted fields (`IsProtectedEncryptedField`), primary keys, foreign keys (`RelatedEntityID != null`), `__mj_*` system columns, virtual/computed columns, and values already carrying MJ encryption markers (`$ENC$...` / `[!ENCRYPTED$]`).
   - **Precedence:** Explicit Field binding (`EntityFieldID = field.ID`) overrides Entity binding (`EntityFieldID IS NULL`), which overrides Platform Default (`IsPlatformDefault = 1`, excluding `__mj` system entities unless explicitly bound).
   - **Encrypted Column Opt-In:** `Encrypt=1` fields never inherit entity or platform DLP policies; only an explicit Owner-created field binding applies, and execution order is strictly **redact first, then encrypt**.
   - **Separate Detection vs. Mutation Eligibility:** Numeric fields (such as form answers), code fields, and `CodeType='HTML'` fields remain eligible for **detection, `AuditOnly`, and `BlockSave`** even when generic in-place span mutation is disabled.
2. **Supported Policy Modes (Phase 1–2):**
   - `Off` — no content DLP scan on this scope (subject to non-overridable code/category floors).
   - `AuditOnly` — detects and emits value-free compliance telemetry without modifying or blocking saves (disallowed for prohibited PCI SAD categories and operational-log credentials).
   - `RedactHard` — irreversibly replaces detected spans using a non-reversible `MJ: Redaction Modes` operator before persistence, history, and derived indexing.
   - `BlockSave` — rejects interactive saves with a value-free validation error (`ValidationErrorInfo.Value = null`), or applies the policy's `IngestBlockBehavior` (`RedactAndQuarantine` | `HoldPending` | `Reject`) on non-interactive ingress channels.
3. **Track 3 Reversible `TokenizeVault` Design Contract (Explicitly Deferred):**
   - Uses a distinct opaque token grammar **`[[PIIR:<opaque-id>]]`** with mandatory server issuance provenance so durable record tokens never collide with ephemeral AI-egress session tokens (`[[PII:LABEL_N]]`) and externally pasted token strings can never trigger reveal or bypass scanning (`W6`).
   - Requires mandatory `TenantID`, `EntityFieldID`, `RecordGeneration`, and `KeyVersion` inside authenticated AEAD associated data using per-tenant KEK/DEK key hierarchy, preventing cross-tenant, cross-record, or cross-field token substitution.
   - Commits encrypted envelopes inside the primary save transaction via a narrowly scoped write-only database procedure so the application role (`mj_app`) holds **zero `SELECT` grants** on the vault table; reveal requests route exclusively through a dedicated credential-authority role (`mj_credentials`) enforcing FLS, RLS, and audited reveal permissions.

---

## 4. Hard PCI-DSS 4.0.1 Req 3.3.1 Retention Floor & Recognizer Precision Architecture

### 4.1 Non-Overridable Category & Config Retention Floors
Instead of a single linear severity ladder that could let a misconfigured policy retain prohibited payment data via `AuditOnly` or a reversible vault, the engine enforces **hard category retention floors** (configured in code / `mj.config.cjs` and non-lowerable via database metadata):

| Data Category | Interactive Save | Inbound (`Ingest` Channel) | Reversible Vault (Track 3) | `AuditOnly` Permitted? |
|---|---|---|---|---|
| **CVV/CVC, Magnetic Stripe / Track Data, PIN (`CARD_CVV` / PCI SAD)** | **Mandatory `BlockSave`** | **Immediate irreversible removal or reject** | **Strictly Forbidden** (PCI-DSS 4.0.1 Req 3.3.1) | **No** |
| **Credit Card PAN (`CREDIT_CARD`)** | `BlockSave` (default) or `RedactHard` | `RedactAndQuarantine` or `Reject` | **Forbidden by default** *(explicit PCI CDE opt-in only)* | **No** once enforcing policy active |
| **Card Expiry (`CARD_EXPIRY`, paired with PAN/CVV)** | `BlockSave` or `RedactHard` | `RedactHard` | **Forbidden by default** | **No** once enforcing policy active |
| **Credentials in Operational Logs** | **Mandatory `RedactHard`** (Phase 0 floor) | **Mandatory `RedactHard`** | **Strictly Forbidden** | **No** |
| **Banking (ABA, Account, IBAN, SWIFT/BIC, UK/CA/AU)** | Policy-driven (`AuditOnly` → `BlockSave` / `RedactHard`) | Policy-driven (`AuditOnly` initial → `RedactAndQuarantine`; sender-auth failure → `Quarantined`) | Permitted in Track 3 (tenant + field bound) | Yes (initial rollout) |
| **Government / Tax IDs (SSN, ITIN, EIN, SIN, NINO)** | Policy-driven (`AuditOnly` → `BlockSave` / `RedactHard`) | Policy-driven | Permitted in Track 3 | Yes (supports org allowlist for public 501(c)(3) EINs) |

### 4.2 Stage-1-Only Detection Profiles
Existing AI-egress profiles (`StructuredPII` and `PCIDSS`, which permits Stage-2 model detection with fail-closed behavior) remain untouched for backwards compatibility. Synchronous write-time enforcement introduces dedicated deterministic Stage-1 profiles (`DefaultStage2Mode: 'Off'`, zero LLM calls, bounded linear/near-linear execution):

- **`FinancialAndPCI_Stage1` (Default write-time financial profile):** `CREDIT_CARD`, `CARD_CVV`, `CARD_EXPIRY`, `US_ABA_ROUTING`, `US_BANK_ACCOUNT`, `IBAN_CODE`, `SWIFT_BIC`, `UK_SORT_CODE`, `UK_BANK_ACCOUNT`, `CA_BANK_ACCOUNT`, `AU_BSB`, `AU_BANK_ACCOUNT`, `US_SSN`, `US_ITIN`, `US_EIN`, `CA_SIN`, `UK_NINO`, plus the expanded `CREDENTIAL_ENTITY_TYPES`.
- **`PCIDSS_Stage1` (Narrow payment-card floor):** `CREDIT_CARD`, `CARD_CVV`, `CARD_EXPIRY`, plus `CREDENTIAL_ENTITY_TYPES`.
- **`CredentialsOnly` (Upgraded Phase 0 operational floor):** `API_KEY` (expanded), `JWT`, `BEARER_TOKEN`, `PEM_PRIVATE_KEY`, `DB_CONNECTION_STRING`, `CLOUD_SECRET_KEY`, and `PASSWORD_OR_SECRET`.

### 4.3 Stage-1 Financial, Banking, PCI & Credential Recognizer Suite

| Category | Recognizer Type | Status | Deterministic Validation & Precision Guard |
|---|---|---|---|
| **Cards (PCI)** | `CREDIT_CARD` | Existing | BIN prefix validation + Luhn checksum + degenerate sequence rejection (base 0.92) |
| | `CARD_CVV` | **New** | 3–4 digits **only** with explicit keyword within 24 chars (`cvv`/`cvc`/`cid`/`csc`/`security code`) OR within ±64 chars of a detected `CREDIT_CARD` with separator; **bypasses ≥4-digit prefilter**; never matches bare digits |
| | `CARD_EXPIRY` | **New** | `MM/YY` or `MM/YYYY` (valid month, bounded year) **only** paired with `CREDIT_CARD`/`CARD_CVV` within ±64 chars OR explicit `exp`/`valid thru` + card brand cue |
| **US Banking** | `US_ABA_ROUTING` | Existing | Federal Reserve prefix + 3-7-1 checksum; anchors collected **before** context-threshold pruning so cross-field and cross-row correlation works reliably |
| | `US_BANK_ACCOUNT` | **New** | Maximal 4–17 digit run + **(a)** strong cue (`account number`, `acct`, `checking`, `savings`, `DDA`, `ACH`, `wire`, `direct deposit`, `beneficiary account`) OR **(b)** co-occurring `US_ABA_ROUTING` anchor (same field, same record, or aggregate form/thread) OR **(c)** field-name hint; bare `account` is weak (+0.15) to avoid GL codes; `<6` digits requires both (a) and (b) |
| | `MICR_LINE` | **New** (OCR) | Check transit glyphs (`⑆\d{9}⑆` + OCR glyph fallbacks) + ABA checksum → emits paired `US_ABA_ROUTING` + `US_BANK_ACCOUNT` |
| **Intl Banking** | `IBAN_CODE` | Existing | ISO-7064 mod-97 + per-country length table (base 0.95) |
| | `SWIFT_BIC` | **New** | 8/11-char uppercase + ISO-3166 alpha-2 country lookup **+ mandatory banking/wire cue or nearby `IBAN_CODE`** (prevents common English-word false positives); **bypasses digit prefilter** |
| | `UK_SORT_CODE` / `UK_BANK_ACCOUNT` | **New** | `XX-XX-XX` (rejecting date patterns unless sort-code cue is present) + paired 8-digit account within ±80 chars |
| | `CA_BANK_ACCOUNT` / `AU_BSB` + `AU_BANK_ACCOUNT` | **New** | Valid institution/BSB lookup tables + mandatory `transit`/`institution`/`EFT`/`BSB` cues |
| **Gov / Tax IDs** | `US_SSN`, `US_ITIN`, `US_EIN`, `US_PASSPORT`, `US_DRIVER_LICENSE` | Existing | Retained with organization allowlist support for public 501(c)(3) nonprofit EINs |
| | `CA_SIN`, `UK_NINO` | **New** | Luhn + `SIN` cue (`CA_SIN`); strict prefix-exclusion grammar (`UK_NINO`) |
| **Credentials (Phase 0)** | `API_KEY` | Upgraded | Adds Stripe (`sk_live_`/`rk_live_`/`whsec_`, excluding `pk_*`), GCP `AIza...`, Twilio `SK...`, Plaid `access-*`, Square, Braintree, PayPal, npm `npm_`, GitLab `glpat-`, Slack/Discord webhooks, and sensitive URL query params (`token=`, `sig=`, `key=` — value-only replacement) |
| | `DB_CONNECTION_STRING` | **New** | URI schemes (`postgres(ql)://`, `mssql://`, `mongodb(+srv)://`, `redis(s)://`, `mysql://`, `amqp(s)://`) with `user:pass@` (masks password only) + ADO.NET `Password=`/`Pwd=` paired with `Server=`/`Data Source=` |
| | `CLOUD_SECRET_KEY` | **New** | Azure Storage `AccountKey=`, SAS `sig=` (paired with `sv=` + `se=`/`sp=`), Entra `Q~` secrets, contextual AWS 40-char secret near `AKIA`/`aws_secret_access_key`, GCP `private_key_id` |
| | `PASSWORD_OR_SECRET` | **New** | HTTP `Basic <b64>` (bounded ≤512-char decode verifying `user:pass`, never retaining decoded value) + generic `password`/`client_secret`/`x-api-key`/`refresh_token` assignments (≥6 chars, skipping placeholders like `***`, `${...}`, `[REDACTED_*]`) |

### 4.4 Precision Controls & Corpus Gating
1. **Fix `ContextBooster` Negative-Penalty Suppression:** Currently, a single weak positive context match suppresses all negative context penalties. Update scoring so strong negative domain indicators (`order`, `invoice`, `po`, `sku`, `gl`, `general ledger`, `chart of accounts`, `cost center`, `ticket`, `case`, `member`, `tracking`, `zip`, `postal`) always apply a real score penalty alongside weak positive words unless overridden by a checksummed financial anchor (`CREDIT_CARD`, `US_ABA_ROUTING`, `IBAN_CODE`).
2. **Always-Active Competing Phone Classifier:** Even when `PHONE_NUMBER` is not configured for redaction in `FinancialAndPCI_Stage1`, run a competing phone-format classifier (including E.164 international formats) during span arbitration so phone numbers are never misclassified as `US_BANK_ACCOUNT`.
3. **Organization Allowlists for Public Identifiers:** Separate detection confidence from approved business use by supporting organization-level allowlists for public 501(c)(3) nonprofit EINs and published corporate remit-to wire instructions in email signatures and invoice footers.
4. **Standards-Compatible HTML & Rich-Text Adapters (Phase 2):** Use a bounded standards-compatible HTML tokenizer that maps normalized characters across inline tags (`<b>4111</b>-<span>1111</span>`) back to multi-range source spans, inspects `<textarea>`, `<title>`, `alt=`, and `title=` independently, re-parses and re-scans transformed output to verify clean removal, routes inline `data:image/*;base64,...` URIs to the Attachment Scan Service (never treating inline images as immune), and adds adapters for structured rich-text JSON (`ProseMirror`, `TipTap`, `Slate`, `Lexical`).
5. **Real-Corpus Precision Gate Before Enforcement Flip:** Synthetic unit negative suites are required for CI regression, but flipping any financial/banking entity from `AuditOnly` to `RedactHard` or `BlockSave` requires measured precision/recall validation on authorized representative business corpora segmented by entity, country, and channel.

---

## 5. Protected-Write Contract Closing All 16 Secondary Sinks

### 5.1 Compiled Field Transformation Capability Matrix
Before accepting any in-place replacement (`RedactHard`, and Track 3 `TokenizeVault`), the guard evaluates a per-entity compiled capability matrix cached on `EntityInfo`:

- **Unbounded Narrative Strings (`NVARCHAR(MAX)` / `TEXT`):** Support `AuditOnly`, `RedactHard`, `BlockSave` (and Track 3 `TokenizeVault`).
- **Bounded Strings (`MaxLength` / `MaxByteLength`):** Compute exact UTF-16 code-unit and UTF-8/DB byte width of the transformed value *before* SQL generation. Because SQL Server silently truncates assignments to `DECLARE @p <SQLFullType>`, any replacement that exceeds column width must **block (`Interactive`) or hold/quarantine (`Ingest`)**—never clip a redaction marker or token.
- **Unique Keys, Organic Keys & Indexed Business Keys:** Generic span mutation (`RedactHard` / `TokenizeVault`) is **prohibited by default** so two redacted records never collide on `UNIQUE` constraints; only `AuditOnly` or `BlockSave` is permitted.
- **Typed `JSONType` Columns:** Apply schema-compatible leaf scrubbing only—never coerce a required numeric JSON leaf into a string literal; either block/quarantine or set nullable leaves to `null` when explicitly contracted.
- **Authorization & Lifecycle Columns:** Tenant IDs, RLS discriminator columns, ownership fields, and workflow status columns are strictly excluded from generic content mutation (`W8`).

### 5.2 Save Pipeline Ordering & `ImmutableWritePlan`
To ensure zero divergence between validated values, authorized RLS post-images, SQL parameters, and history snapshots:

1. **Ingress & Private-vs-Projected State Separation:** Maintain private original field values (`OldValue`) strictly for concurrency and dirty-state tracking while projecting only permitted values to hooks, actions, errors, and telemetry (`W3`).
2. **Final Delta-Rescan Before Final RLS:** After `OnValidateBeforeSave`, `BeforeSave` entity/AI actions, and auto-numbering run, execute `FinalizeProtectedImage` on any hook-mutated fields and re-verify column capacities, `JSONType` contracts, and unique-key rules **strictly before** final create/update post-image RLS evaluation (`W2`, `W8`).
3. **`ImmutableWritePlan` Freeze:** Freeze the exact protected field values, `PolicyRevision`, preserved `EntitySaveOptions`, and history snapshot mode into an `ImmutableWritePlan` prior to SQL generation and `capturePreSaveValues` (for `datestamps_only` return mode).
4. **`TransactionGroup` & IS-A Graph Consistency:**
   - Forward `EntitySaveOptions` (including `SensitiveDataChannel`) through `GenerateSaveSQLReadingOn` and across IS-A parent/child saves.
   - Re-verify any field mutated via `TransactionGroup` transaction variables or deferred numbering before SQL execution.
   - Enforce single transaction ownership across initially empty `TransactionGroup` callbacks and abort the entire group atomically on any `BlockSave` violation.

### 5.3 Complete 16-Sink Closure Matrix

| # | Secondary Sink / Surface | Required Closure |
|---:|---|---|
| 1 | `EntityField.OldValue`, pre-provider snapshots, `SaveContext.Fields[].OldValue`, `entityResult.OriginalValues` | Separate private original state (concurrency/dirty tracking) from projected consumer state; never emit raw `OldValue` to actions, errors, or telemetry. |
| 2 | `BaseEntity.Validate()`, `PreSave` hooks, `BeforeSave` / `Validate` entity & AI actions | Server-side preparation before hooks + final delta-rescan before final RLS; force `ValidationErrorInfo.Value = null` on all sensitive-data refusals. |
| 3 | `capturePreSaveValues` (`datestamps_only` return mode) | Capture strictly **after** `ImmutableWritePlan` freeze so in-memory entities never revert to raw values post-save. |
| 4 | `MJ: Record Changes` diffs (`ChangesJSON`) & `ChangesDescription` | Compute dirty diffs against private state so changes still register, then pass both old and new values through `guard.SanitizeForAudit` prior to JSON and description serialization. |
| 5 | `MJ: Record Changes.FullRecordJSON` (SQL Server `FOR JSON` / PostgreSQL `row_to_json` + TS paths) | Enable **continuous protected snapshot generation** for every entity with an active enforcing policy (never gated on prior discovery findings), preferring in-transaction sanitized snapshots of the persisted row. |
| 6 | IS-A parent/child saves & sibling `FullRecordJSON` snapshots | Propagate `SensitiveDataChannel` and graph context across IS-A hierarchies; apply continuous snapshot protection to IS-A sibling `FOR JSON` / `row_to_json` paths as well. |
| 7 | Delete snapshots | Route delete-time `RecordChange` payloads through `BuildRecordChangePayload` sanitization so deleting a legacy record never snapshots raw sensitive data into history. |
| 8 | `TransactionGroup` variables, options & callback transactions | Attach per-item `ImmutableWritePlan`, forward `EntitySaveOptions`, re-verify variable-bound fields, enforce single tx ownership, and abort cleanly on refusal. |
| 9 | Save SQL, diagnostic SQL logs, and `RunView` / `RunQuery` error & audit logs | Render SQL exclusively from protected `ImmutableWritePlan` values; scrub SQL literals, bound parameters, and exception messages in diagnostic/audit log paths. |
| 10 | `MJ: AI Prompt Runs` (`Messages` / `Result`) | **Phase 0:** Always run `CredentialsOnly` scrubbing pre-insert and at finalization even when no `piiPolicy` is attached. |
| 11 | `MJ: AI Agent Runs` & `MJ: AI Agent Run Steps` (`InputData.conversationMessages`, payloads) | **Phase 0:** Persist scrubbed wire snapshots into `InputData.conversationMessages` when PII policy is active; scrub `StartingPayload`, `FinalPayload`, `PayloadAtStart`, `PayloadAtEnd`, `InputData`, and `OutputData` via the credentials floor. |
| 12 | `MJ: Action Execution Logs` & `MJ: Queue Tasks` (`ParamRedaction`, exception logs, `Data`) | **Phase 0:** Bounded-recursive `maskSecretKeys` (depth ≤ 8, ≤ 5,000 nodes, cycle-safe `WeakSet`, arrays, `BaseEntity`) + `CredentialsOnly` value scan + action exception sanitization; **separate executable `QueueTask.Data` inputs from redacted human audit projections** so worker retry/recovery never breaks. |
| 13 | GraphQL variable logs (`secretRedactor`), OpenTelemetry spans, `.mjdiag` bundles | **Phase 0:** Recursive secret/value redaction on GraphQL variables; strip sensitive URL query params and raw exception strings from OTel spans; enforce mandatory credential floor in `.mjdiag` capture buffers. |
| 14 | `MJ: Audit Logs` & `MJ: Error Logs` | **Phase 0:** Server-startup registered `PreSave` floor (verified installed once across MJAPI, workers, and CLI hosts) with an **operation-local reentrancy guard** (never emitting nested per-detection audit rows while saving audit/error/compliance records, with fixed safe fallback text on detector error). |
| 15 | Direct SQL / bulk write paths | Introduce CI source guard `sensitive-data-direct-write` (backed by `.sensitive-data-direct-write-allowlist.json`), maintained inventory, least-privilege DB roles, and review of custom stored procedures/triggers. |
| 16 | Derived stores (`MJ: Entity Record Documents`, Vector DBs, FTS, `MJ: Record Digests` / `MJ: Artifact Versions.Content`) | Scrub rendered text at `entityVectorSync` before `DocumentText`/embedding/metadata persistence; scrub digest evidence before LLM synthesis, bind `MJ: Record Digest Citations` and managed `Artifact Versions.Content`, and invalidate via `AdvanceEpoch`. Account for asynchronous SQL Server FTS population during verification. |

### 5.4 Phase 0 LTS Backport Architecture (`dbImpact: none`)
Active LTS branches (`lts/6.2`, `lts/6.1`, `lts/5`) do not ship `packages/PIIProtection/*`, while all three contain `PreSaveHook`, `ParamRedaction`, and `secretRedactor`. To guarantee zero pattern drift across branches:
- Generate a single authoritative minimal `SecretScrubber.ts` artifact from `CredentialRecognizers.ts`, validated in CI against a shared `credential-golden.json` test corpus.
- Pair it with minimal branch-specific adapters for the `PreSave` operational log floor, recursive `ParamRedaction`, and `secretRedactor`.
- Do **not** backport metadata policy tables, vaults, or OCR pipelines to LTS lines.

---

## 6. High-Risk Channels, Isolated Attachments, Performance & Remediation

### 6.1 Unified Inbox & `MJ: Communication Logs`
1. **Protect Before `CanonicalDigest`, Snippets & Routing:**
   - In `BaseInboxChannelProvider.upsertSyncedMessage`, run sensitive-data protection (`Channel='Ingest'`) **before** computing `CanonicalDigest`, thread `Snippet`, quote anchors, triage inputs, and reply/forward bindings so downstream reply/forward digest verification remains intact.
   - Separate upstream external sync identity (`AccountID` + `ProviderMessageID` + ETag/`changeKey`) from MJ's `CanonicalDigest` so subsequent Gmail/Microsoft Graph syncs converge without spurious updates (`W7`).
   - Persist quarantine/disposition state in `MJ: Sensitive Data Dispositions` rather than solely inside `MetadataJSON`, preventing object-spread sync merges from overwriting security state.
   - In `InboundCommsProcessor`, scrub `normalizedMessage` **before** handing off to the wake/agent router and before persisting `MJ: Communication Logs.MessageContent` (preserving ingress MACs that do not hash `MessageContent`).
   - **Customer Responsibility Boundary (PCI SSC FAQ 1157):** Document clearly that MemberJunction-side redaction does not delete raw messages from the customer's upstream Gmail/Exchange mailbox or mail backups; pair with admin playbooks and upstream mail-gateway guidance.
2. **Promotion & Server-Authoritative Outbound DLP:**
   - Upgrade Shared-Snapshot promotion redaction from ad-hoc regexes to `MJPIIProtectionEngine.DetectSync` (`FinancialAndPCI_Stage1` + `CredentialsOnly`) while preserving `PRIVILEGED_NOTICE` and `UnresolvedRedactionError`.
   - Enforce server-authoritative outbound DLP at both Inbox dispatch (`beforeDispatch`) and `CommunicationEngine` / `CommunicationSendService`: unconditionally `Block` PAN/CVV; `Warn` + audited acknowledgement (`GovernanceDecisionJSON`) for banking details; `RedactOutbound` for autonomous agent sends.
3. **Sender-Authentication Failure + Financial-Data Composition:**
   - When banking or wire details (`US_BANK_ACCOUNT`, `IBAN_CODE`, `SWIFT_BIC`, `US_ABA_ROUTING`) arrive with `SenderAuthVerified === false` (`EvaluateInboundEmailSenderAuth`) or from a first-seen sender, auto-escalate disposition to `Quarantined` (`PaymentInstructionUnverifiedSender`) and emit a high-severity audit alert.

### 6.2 Shared Attachment Disposition Service & Sandboxed OCR
Because Inbox fetches attachment bytes on demand, `FileStorageEngine` writes blobs to object storage prior to saving `MJ: Files`, `MJConversationDetailAttachmentEntityServer` materializes artifact versions from files/inline data, and `bizapps-forms` uploads files prior to final submission, attachment inspection is unified behind **`MJ: Attachment Scans`**:

- **Fail-Closed Consumption Gate:** Every download (`GetAttachmentContent`), signed URL issuance, thumbnail cache, preview render, search/vector indexing (`IndexAttachment`), snapshot promotion, and form automation checks `MJ: Attachment Scans` keyed by `(TenantID, ObjectVersionHash, PolicyRevision)`, failing closed on `Pending`, `Uninspectable`, and `Failed` (`W12`).
- **Comprehensive Format Extraction:** Inspect PDF text layers **and embedded images on every page** (even when a page already contains selectable text, catching pasted check or card photos), DOCX headers/footers/comments/tracked changes/embedded objects, XLSX hidden sheets/formulas/comments, SVG XML text (with external entities disabled), `.eml`/`.msg` recursive parts, inline HTML `data:image/*` URIs, and nested archives under strict decompression ratio, depth, entry-count, memory, and wall-clock caps.
- **Isolated Low-Privilege Execution:** Execute untrusted document parsers and local OCR (`tesseract.js` / native decoders) in **isolated low-privilege subprocesses or containers** (no network egress, no DB or vault credentials, ephemeral tmpfs, strict CPU/memory/wall-clock kills)—never inside the MJAPI Node.js event loop or worker thread. Cloud OCR is strictly opt-in under explicit tenant data-processing and data-residency agreements.

### 6.3 `bizapps-forms` Logical Whole-Submission Correlation & Integration Sync
- **`bizapps-forms`:** Because form answers persist as individual `FormResponseAnswer` rows, `FormSubmissionEngine.SaveResponse` evaluates the **entire submission as one logical aggregate** *before* entering `RunInEntityTransaction`:
  - Correlate paired banking questions (e.g., routing number + account number) within the same section or repeating-group instance (including numeric answers and JSON leaves) without bleeding across unrelated repeating-group rows.
  - Enforce prohibited card/banking rules on **partial autosaves** as well as final submissions, returning respondent-safe `FieldError { QuestionID, Message }` without echoing sensitive values.
  - Pass the single prepared protected plan consistently into `answersMatchStored`, partial-save automation fingerprinting (`queued-automations`), and `persistSubmission` so re-saves converge cleanly (`W7`).
  - Support intentional regulated collection through explicitly declared question types routed to encrypted/designated storage boundaries.
- **Integration Sync (`IntegrationEngine`):** Include `PolicyRevision` in `ContentHash` and sync checkpoints so strengthening a policy invalidates cached skip-hashes while unchanged records under an unchanged policy never trigger update loops—and never write irreversible `[REDACTED_*]` markers back upstream as authoritative overwrites.

### 6.4 Bounded Performance, Oversized Payloads & Multi-Tenant Fairness
- **No Partial Head+Tail Persistence:** Reject partial head+tail scanning of oversized payloads. Either complete bounded streaming inspection prior to persistence, hold an unindexed restricted intake shell / provider pointer (`Pending` disposition), or reject/defer (`W1`).
- **Tier Z (Zero-Cost Fast Path, `<0.01ms`):** `WeakMap<EntityInfo, CompiledPlan>` paired with durable monotonic `PolicyRevision` invalidated across replicas; unbound entities incur a single cached lookup.
- **Tier 0 (Synchronous Bounded Detection, `<1ms` typical CRM note; target `≤25ms` / 100 KB):** Enforce multi-dimensional resource budgets (encoded bytes, decoded UTF-16 code units, normalized length, candidate/interval counts, JSON depth/node counts, expansion ratio, aggregate active scan RAM, and wall-clock deadline). Bound `OffsetMappedNormalizer` allocations and `O(k log k)` overlap arbitration via candidate caps and stateful streaming for large bodies.
- **Workload-Isolated Pools:** Separate scheduling queues for **Interactive**, **Ingest**, **Discovery**, and **Document/OCR** workloads with weighted byte admission and per-tenant fairness—never falling back to scanning multi-MB payloads on the MJAPI event loop.
- **Tier 1 (Optional Async Deep Enrichment):** Queue tasks carry **record IDs only** (never raw text). `LocalGLiNER` or trust-gated Stage-2 detectors run strictly outside database transactions and apply updates via optimistic concurrency re-save.

### 6.5 Two-Phase Retroactive Discovery & Approval-Gated Remediation
1. **Phase A — Resumable High-Water-Mark Discovery (`mj sensitive-data scan` + L3 Explorer Dashboard):**
   - Captures a consistent snapshot high-water mark, traverses tables via composite-key-safe keyset pagination on both SQL Server and PostgreSQL, reconciles concurrent writes, and persists **zero raw values** (and no `MaskedHint` by default) to `MJ: Sensitive Data Findings`.
   - Provides a non-persisting **dry-run report mode**.
   - Reads standard business tables via read-only pools where permitted and accesses restricted historical audit/log tables exclusively through a **dedicated compliance read interface** (never widening general query roles).
2. **Phase B — Durable Multi-Stage Approval-Gated Remediation (`mj sensitive-data approve | remediate`):**
   - Enforces **two-person approval** (`ApprovedByUserID != RequestedByUserID`, explicit tenant/run scope, approval expiration, and legal-hold verification).
   - Never combines primary rows, history tables, audit logs, and external vector stores in a single distributed transaction; executes as a resumable durable workflow (`MJ: Sensitive Data Remediation Work Items`):
     1. *Restrict distribution:* Suspend affected derived views and digests.
     2. *Primary row update:* Short concurrency-checked `BaseEntity.Save(Channel='Remediation')` with adaptive batch throttling (monitoring lock waits, transaction-log/WAL growth, replica lag, and deadlocks).
     3. *Historical `MJ: Record Changes`:* Dedicated `MJRecordChangeEntityServer` `SensitiveDataScrub` mode (inaccessible via client options; bound to signed approval plan; reloads authoritative row; structurally scrubs `ChangesJSON` and `FullRecordJSON` without corrupting JSON; regenerates `ChangesDescription`; scrubs `Comments`/`RestoreReason`/`ChangeContext`; records dedicated remediation provenance rather than overloading `Restore`/`Sync`).
     4. *Historical `MJ: Audit Logs`:* Executed exclusively via a dedicated execute-only **`mj_compliance`** database identity (never widening `mj_app` or repurposing deployment roles) invoking `spSensitiveDataScrubAuditLog` (SQL Server + PostgreSQL), server-recomputing sanitized `Details`/`Description`, verifying row revision, and appending an immutable `Compliance Redaction Applied` audit event.
     5. *Derived-store cleanup:* Durable idempotent delete + re-sync on `MJ: Entity Record Documents` and external vector stores; `AdvanceEpoch` + citation and managed `Artifact Versions.Content` cleanup on `MJ: Record Digests`; verification of asynchronous SQL Server FTS population.
     6. *Honest Lifecycle & Backup/PITR Reporting:* Reports distinct remediation states—live rows cleared, searchable history cleared, derived stores cleared, pending SQL transaction-log / PostgreSQL WAL backup retention expiry, held under legal hold, and external upstream mailbox copies outside MJ control.

---

## 7. Six Resolved Architecture Decisions

| # | Architecture Decision | Final Design Ruling | Rationale |
|---:|---|---|---|
| 1 | **Default Posture on Upgrade** | **Differentiated defaults:** (a) Enforced irreversible `RedactHard` for credentials in operational logs (Phase 0); (b) Mandatory `BlockSave`/removal floor for `CARD_CVV`/SAD wherever protection is enabled; (c) `AuditOnly` initially for financial/banking fields in Inbox/CRM/Forms until corpus precision gates pass | Immediately closes credential leaks and PCI SAD exposure while avoiding disruption to legitimate accounting, nonprofit, or remit-to business workflows on upgrade |
| 2 | **Record-Token Grammar (Track 3)** | **Distinct opaque namespace `[[PIIR:<opaque-id>]]`** with mandatory server issuance provenance | Cleanly separates durable multi-tenant record vault lifecycles from ephemeral `[[PII:LABEL_N]]` AI-egress session tokens and eliminates counter-collision and pasted-token forgery risks |
| 3 | **LTS Backport Scope** | **All 3 supported LTS lines (`lts/6.2`, `lts/6.1`, `lts/5`)** for the narrow Phase 0 operational secret floor only, generated from one authoritative source with CI-verified golden-corpus equivalence (5–8 eng-days); zero policy-table, vault, or OCR backports | Protects active LTS deployments immediately with `dbImpact: none` and zero regex drift |
| 4 | **Document Parsing & OCR Isolation** | **Isolated low-privilege subprocess/container** (no network, no DB/vault credentials, ephemeral tmpfs, strict CPU/memory/wall-clock limits); cloud OCR strictly opt-in under explicit tenant DPA/residency agreement | Eliminates in-process native parser / OCR crash, OOM, and memory-safety blast radius inside MJAPI |
| 5 | **Historical Audit-Log Scrub Identity** | **Dedicated execute-only `mj_compliance` DB identity** invoking `spSensitiveDataScrubAuditLog` (SQL Server + PostgreSQL) | Preserves append-only audit integrity for `mj_app` and avoids repurposing deployment identities; if role separation is not yet deployed, use an isolated offline compliance runner or defer historical audit rewrites |
| 6 | **Quarantine & Attachment State Storage** | **Dedicated `MJ: Attachment Scans` and `MJ: Sensitive Data Dispositions` tables from day one**, shared across Inbox, Forms, Conversations, and `MJ: Files` | Prevents provider sync `MetadataJSON` object-spread merges from clobbering quarantine state and provides one consistent enforcement contract across every upload surface |

---

## 8. Phased Roadmap & Effort Estimates

### 8.1 Sequencing Dependency Graph

```mermaid
flowchart LR
    P0["Phase 0: Operational Secret Floor (dbImpact: none, 22-32d, incl. 3 LTS lines)"]
    P1A["Phase 1A: Stage-1 Financial/PCI Recognizers + ContextBooster / Phone Fix + Corpus Eval"]
    P1B["Phase 1B: Policy Tables, Capability Compiler & Protected-Write Contract (SQL + PG)"]
    P1C["Phase 1C: Continuous History / IS-A / TG Protection + Admin UI & Refusal UX (65-95d total P1)"]
    P2A["Phase 2A: Inbox Digest/Sync/Outbound DLP + Auth-Fail Quarantine + Forms Aggregate"]
    P2B["Phase 2B: Shared Attachment Scans + Isolated OCR Sandbox + HTML / Rich-Text"]
    P2C["Phase 2C: Derived-Store Scrubbing + Resumable Phase A Discovery"]
    ROLES["Prereq: Least-Privilege DB Roles & Credential Isolation"]
    COMP["Prereq: mj_compliance Execute-Only Identity"]
    T3["Track 3: Multi-Tenant Record Vault ([[PIIR:...]], Same-Tx Envelope, 30-50d)"]
    P2D["Phase 2D: Phase B Approval-Gated Remediation (95-140d total P2)"]

    P0 --> P1A
    P0 --> P1B
    P1A --> P1B
    P1B --> P1C
    P1C --> P2A
    P1C --> P2B
    P2B --> P2A
    P1C --> P2C
    ROLES --> T3
    ROLES --> COMP
    P2C --> P2D
    COMP --> P2D
```

### 8.2 Phase-by-Phase PR Breakdown

#### Phase 0 — Operational Secret Scrubbing Floor (`dbImpact: none`, **22–32 eng-days**)
| Workstream | Proposed PR Title | Scope & Packages | Est. |
|---|---|---|---:|
| **P0.1** | `feat(pii-protection): expand credential format recognizers` | `PIIProtection/Core`: DB connection strings, cloud/payment keys, `Basic` auth, generic secrets, prefilter updates, ReDoS & golden-corpus suite | 4–6 d |
| **P0.2** | `fix(actions): recursive parameter masking and exception sanitization` | `Actions/Base` (bounded-recursive `ParamRedaction` + value scan), `Actions/Engine` (exception sanitization), separate executable `QueueTask.Data` from redacted audit projections | 3–4 d |
| **P0.3** | `fix(server,diagnostics): recursive variable masking and telemetry scrubbing` | `MJServer` (`secretRedactor`, `OtelHttpPropagation`, `OtelSpanBridge`), `Diagnostics/Core` mandatory credential floor, `RunView`/`RunQuery` error scrubbing | 4–6 d |
| **P0.4** | `fix(ai): consistent credential masking across prompt and agent runs` | `AI/Prompts` (pre-insert + finalization credential scrub), `AI/Agents` (`AgentPromptExecutionHelper`, `AgentMessagingHelper`, `AgentActionExecutionHelper`) | 4–5 d |
| **P0.5** | `feat(pii-protection-mj): server-side operational log masking hook` | `PIIProtection/MJ` (`PIIProtectionStartup` `PreSave` floor, single-install boot verification, operation-local reentrancy guard, integration tests) | 2–3 d |
| **P0.6** | `[lts/x] fix(server): align operational log masking` (×3 LTS lines) | `lts/6.2`, `lts/6.1`, `lts/5`: single-source generated `SecretScrubber.ts` + CI golden-corpus parity + `PreSave` floor + recursive `ParamRedaction` | 5–8 d |

#### Phase 1 — Metadata-Driven Write-Time Engine (`minor` migration, **65–95 eng-days**, vault excluded)
| Workstream | Proposed PR Title | Scope & Packages | Est. |
|---|---|---|---:|
| **P1.1** | `feat(pii-protection): stage-1 financial and payment recognizers` | `PIIProtection/Core`: `US_BANK_ACCOUNT`, `CARD_CVV`, `CARD_EXPIRY`, `SWIFT_BIC`, UK/CA/AU, `CA_SIN`, `UK_NINO`, `MICR_LINE`, `FinancialAndPCI_Stage1`, `PCIDSS_Stage1`, `ContextBooster` negative-penalty fix, competing phone classifier, real-corpus precision evaluation | 10–15 d |
| **P1.2** | `feat(pii-protection): bounded structured scanning and resource caps` | `PIIProtection/Core`: multi-dimensional scan budgets, precision-preserving typed JSON scrubbing, stateful streaming, workload-isolated worker pool | 8–12 d |
| **P1.3** | `feat(metadata): sensitive data policy schema and hydration` *(changeset: `minor`)* | Dual-engine SQL Server + PG (`mj migrate convert --split --bake-codegen`) migration for `SensitiveDataPolicy` & `EntitySensitiveDataPolicy`, `PolicyRevision`, `MJ_Metadata` hydration, `EntityInfo` caches + `cacheReset` test, `CoreMetadataBooleanColumns.ts`, Owner-only fail-closed guards | 10–14 d |
| **P1.4** | `feat(core): protected write contract across save and transaction pipelines` | `MJCore` (`sensitiveDataGuard.ts`, capability compiler, private-vs-projected state, pre-RLS final delta-rescan, `ImmutableWritePlan`, `BaseEntityResult.SensitiveDataViolation`, `TransactionGroup` atomicity/options forwarding, IS-A propagation), `GenericDatabaseProvider`, `SQLServerDataProvider`, `PostgreSQLDataProvider`, `MJServer` refusal extensions, `GraphQLDataProvider` | 15–22 d |
| **P1.5** | `feat(core): continuous protected snapshots for record history` | `MJCore`, `GenericDatabaseProvider`, SQL Server & PG providers: continuous protected `FullRecordJSON`/diff/description, delete snapshots, IS-A sibling snapshots, `sensitive-data-direct-write` CI guard | 8–12 d |
| **P1.6** | `feat(explorer): sensitive data policy administration and refusal UX` | Admin policy management UI, value-free client refusal UX, pre-submit browser guidance | 6–9 d |
| **P1.7** | `test(integration): dual-database write-time protection certification` | SQL Server + PG deterministic & live-model suites (`SD-01`–`SD-31`), percentile latency & memory benchmarks | 8–11 d |

#### Phase 2 — Channels, Sandboxed Attachments, Forms, Derived Stores & Remediation (**95–140 eng-days**)
| Workstream | Proposed PR Title | Scope & Packages | Est. |
|---|---|---|---:|
| **P2.1** | `feat(pii-protection): html and rich-text document adapters` | Standards-compatible HTML tokenizer with inline-tag multi-range mapping, re-parse verification, ProseMirror/TipTap/Slate/Lexical adapters | 9–14 d |
| **P2.2** | `feat(storage,document-parsing): shared attachment scan disposition and isolated extraction` *(changeset: `minor`)* | `MJ: Attachment Scans` + `MJ: Sensitive Data Dispositions`, isolated low-privilege parser/OCR subprocess/container, PDF embedded images, DOCX/XLSX/SVG/EML/nested-archive limits, `FileStorageEngine` + `GetAttachmentContent` + `MJConversationDetailAttachment` gates | 19–28 d |
| **P2.3** | `feat(inbox,communication): channel content protection and outbound checks` | `inbox-server` (`upsertSyncedMessage` protect-before-digest/snippet, `CanonicalDigest` alignment, promotion upgrade, `beforeDispatch` outbound gate), `Communication/engine` (`InboundCommsProcessor` pre-router scrub, outbound gate, unverified-sender payment quarantine), `IntegrationEngine` `PolicyRevision` hash key | 18–27 d |
| **P2.4** | `feat(forms): submission-level sensitive answer handling` | `bizapps-forms`: aggregate pre-flight correlation across `FormResponseAnswer` rows (incl. partial autosaves), `answersMatchStored` & `queued-automations` convergence, respondent-safe `FieldError`, intentional regulated question types | 8–12 d |
| **P2.5** | `feat(ai): derived content protection for vectors and record digests` | `AI/Vectors/Sync` (scrub at render + durable delete/re-sync), `RecordDigests` (evidence scrub + citations + managed `Artifact Versions.Content` + `AdvanceEpoch`) | 8–12 d |
| **P2.6** | `feat(pii-protection-mj): resumable sensitive data discovery` *(changeset: `minor`)* | Phase A high-water-mark keyset inventory, `SensitiveDataScanRun`/`Finding` tables (zero raw values, `RecordScopeHash`), dry-run mode, CLI + L3 Explorer dashboard | 13–18 d |
| **P2.7** | `feat(pii-protection-mj): approval-gated historical remediation` | Phase B durable multi-stage workflow (`SensitiveDataRemediationWorkItem`), two-person approval, `MJRecordChangeEntityServer` `SensitiveDataScrub`, `mj_compliance` execute-only audit proc (SQL Server + PG), backup/PITR lifecycle reporting | 20–29 d |

#### Track 3 — Decoupled Multi-Tenant Record Vault (**30–50 eng-days**)
- `MJ: Sensitive Data Vault Entries` with mandatory `TenantID`, `EntityFieldID`, `RecordGeneration`, and `KeyVersion`; per-tenant KEK/DEK AEAD context binding; opaque `[[PIIR:<opaque-id>]]` namespace with server provenance; same-transaction write-only proc (zero `mj_app` `SELECT` grants); `mj_credentials`-backed audited Reveal API; clone/merge/delete/rotation reconciliation. **Permanently prohibits `CARD_CVV`/SAD.**

---

## 9. Verification & Acceptance Matrix (`SD-01`–`SD-31`)

Every phase must pass **all four verification tiers** on **both SQL Server and PostgreSQL** (fresh install and upgrade paths):

1. **Unit & Corpus Gates (`pnpm test`):** Positive + adversarial-negative recognizer suites, `ContextBooster` negative-penalty + competing phone classifier tests, HTML multi-range round-trips, typed JSON precision/nullability tests, bounded recursion/reentrancy tests, and real-corpus precision/recall gating prior to enforcement flips.
2. **Deterministic Integration Suite (`pnpm run test:integration` — `SD-01` through `SD-31`):**

| IDs | Domain | Verification Contract (SQL Server + PostgreSQL) |
|---|---|---|
| **`SD-01`–`SD-04`** | **Phase 0 Operational Secret Floor** | Credentials in prompt templates, agent conversations, nested action params/exceptions, queue audit projections, GraphQL vars, OTel spans, `.mjdiag` bundles, and audit/error logs are irreversibly masked; executable queue payloads remain functional; reentrancy guard prevents infinite audit loops |
| **`SD-05`–`SD-08`** | **Policy Cascade, Floors & Authz** | `Platform → Entity → Field` precedence; fail-closed Owner-only policy writes (rejecting absent callers); `CARD_CVV`/SAD cannot be downgraded to `AuditOnly` or vault; `IsProtectedEncryptedField` hard-exempt & explicit `Encrypt=1` runs redact-then-encrypt |
| **`SD-09`–`SD-11`** | **Interactive `BlockSave` & `RedactHard`** | `BlockSave` returns value-free `ValidationErrorInfo.Value = null` with zero DB/history persistence; `RedactHard` persists exact protected image with zero raw leaks across primary rows, `RecordChanges`, and `AuditLogs` |
| **`SD-12`–`SD-14`** | **Field Capability & Type Safety** | `SD-12`: narrow `VARCHAR`/`NVARCHAR` byte/UTF-16 width guards block/hold rather than silently truncating markers; `SD-13`: `UNIQUE`/organic keys reject generic mutation; `SD-14`: typed `JSONType` columns preserve schema types without coercing numeric leaves to strings |
| **`SD-15`–`SD-17`** | **Pipeline Ordering & RLS/FLS** | `SD-15`: hook-mutated fields are delta-rescanned **before** final post-image RLS; `SD-16`: tenant/RLS/ownership columns are never mutated; `SD-17`: `datestamps_only` return mode reflects frozen `ImmutableWritePlan` values |
| **`SD-18`–`SD-20`** | **Transactions, IS-A & Record Lifecycle** | `SD-18`: `TransactionGroup` atomic abort, initially empty group single-tx ownership, `EntitySaveOptions` forwarding, and transaction-variable re-verification; `SD-19`: IS-A parent/child channel propagation and sibling `FullRecordJSON` protection; `SD-20`: clone, merge, restore, and delete snapshot protection |
| **`SD-21`–`SD-23`** | **Channels, Forms & Sync Convergence** | `SD-21`: Inbox protect-before-`CanonicalDigest`, reply/forward digest integrity, resync convergence (`W7`), outbound DLP, and unverified-sender payment quarantine; `SD-22`: `bizapps-forms` cross-row aggregate correlation, partial autosave enforcement, `answersMatchStored` & automation convergence; `SD-23`: `IntegrationEngine` `PolicyRevision`-keyed `ContentHash` invalidation |
| **`SD-24`–`SD-27`** | **Oversized Payloads, Attachments & Derived Stores** | `SD-24`: oversized payload rejection/pending hold (zero partial head+tail persistence) & multi-tenant worker pool fairness; `SD-25`: `MJ: Attachment Scans` fail-closed gate across downloads, signed URLs, thumbnails, indexing, and isolated PDF-embedded-image OCR; `SD-26`: HTML inline-tag multi-range redaction + `data:image/*` routing; `SD-27`: vector sync, FTS, and `MJ: Record Digests` / `Artifact Versions.Content` scrubbing & `AdvanceEpoch` |
| **`SD-28`–`SD-31`** | **Multi-Replica Sync & Retroactive Remediation** | `SD-28`: monotonic `PolicyRevision` cache invalidation across replicas; `SD-29`: Phase A resumable keyset discovery (zero raw values, dry-run parity); `SD-30`: Phase B two-person approval, structural `RecordChanges` scrub, and `mj_compliance` audit-log scrub; `SD-31`: derived cleanup & honest backup/WAL/upstream lifecycle reporting |

3. **Live-Model Integration Suite (`MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1 pnpm mj test suite "Integration Tests — Live Model"`):** Confirms credentials in live prompt/tool loops never land raw in `MJ: AI Prompt Runs`, `Run Steps`, or `Action Execution Logs`, and verifies AI-egress `[[PII:...]]` interacts cleanly with durable `[[PIIR:...]]` tokens.
4. **Performance Benchmarks & Synthetic Zero-Leak Sweep:**
   - Measure p50/p95/p99 save latency, event-loop lag, peak RSS, and worker queue delay at 4 KB, 100 KB, 500 KB, 1 MB, and 5 MB payloads.
   - Execute an end-to-end synthetic zero-leak sweep across primary tables, `MJ: Record Changes`, `MJ: Audit Logs`, `MJ: Error Logs`, `MJ: Queue Tasks`, `MJ: AI Prompt Runs`, `MJ: AI Agent Runs`/`Run Steps`, `MJ: Action Execution Logs`, `MJ: Entity Record Documents`, vector metadata, OTel traces, `.mjdiag` bundles, and object storage—verifying **zero raw occurrences** of synthetic Luhn-valid test PAN, CVV, ABA routing, bank account, and API key markers across every covered sink.
