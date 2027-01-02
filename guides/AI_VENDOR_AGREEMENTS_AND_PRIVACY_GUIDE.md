# AI Vendor Agreements & Privacy Metadata Guide

> **Read this before configuring zero-data-retention (ZDR) policies, linking AI vendor credentials to contracts, or calling AI model drivers outside `BaseModelRunner`.**

MemberJunction provides a metadata-driven, fail-closed **AI Vendor Agreements & Privacy Metadata** subsystem that enforces data-handling requirements (zero data retention, no training, memory-only caching, no human review, hosting boundaries, vendor add-on restrictions, and term verification freshness) across every AI call path.

When **no** `MJ: AI Privacy Requirements` policy is configured anywhere in the hierarchy, enforcement is a zero-overhead no-op — existing workloads continue to run with zero behavior change. Once a policy is attached at any tier (instance setting, AI configuration, agent, prompt, or run), every AI execution is verified before any bytes leave the process.

---

## 1. Core Principles

1. **Terms are account-scoped, not just vendor-scoped.** Two API keys for the same inference vendor frequently live under different contracts (for example, an enterprise `Custom` ZDR agreement vs. a pay-as-you-go `Standard` agreement). `MJ: AI Vendor Agreement Credentials` maps each `MJ: Credentials` record to the `MJ: AI Vendor Agreements` contract governing that account.
2. **Term history is effective-dated and append-only.** Vendor policies change over time. `MJ: AI Vendor Agreement Terms` stores half-open `[EffectiveFrom, EffectiveTo)` windows. Once a term row is effective, its privacy fields cannot be mutated in place — operators close `EffectiveTo` and insert a new row so historical runs remain auditable against the exact terms in force when the call executed.
3. **Per-model exceptions and developer mandates compose deterministically.** Agreements can specify both a general default (`ModelID IS NULL`) and per-model overrides (`ModelID IS NOT NULL`). When a model is hosted by a third-party cloud (`Inference Provider`), any `Model Developer` vendor row with `AppliesOnAllPlatforms = true` overlays its stricter terms unless the customer holds a `Custom` model-specific exemption on the inference host's agreement.
4. **Fail closed on unknown, disabled, or missing metadata.** Any privacy field left `NULL` evaluates as **Unknown** and fails any requirement that constrains that field. Disabled policies, invalid configuration IDs, and missing agreements always fail closed — never silently downgrading.
5. **Zero real vendor terms are shipped in MJ metadata.** Vendor terms vary by plan, contract, region, and effective date. MemberJunction seeds **only** two generic `MJ: AI Privacy Requirements` policies (`True ZDR` and `No Training`); each organization enters and verifies its own agreements and terms.

---

## 2. Schema & Typed `JSONType` Configuration Extensions

### 2.1 Four New Tables

| Table / Entity | Purpose |
|---|---|
| `AIVendorAgreement` (`MJ: AI Vendor Agreements`) | Contract or standard terms document for a vendor (`AgreementType`: `Standard` or `Custom`; `Status`: `Draft`, `Active`, `Superseded`, `Expired`). |
| `AIVendorAgreementTerm` (`MJ: AI Vendor Agreement Terms`) | Effective-dated privacy facts (`MaxRetentionDays`, `CacheStorage`, `TrainsOnData`, `HumanReview`, `ClaimsContentRights`, `AppliesOnAllPlatforms`, `EffectiveFrom`, `EffectiveTo`, `LastVerifiedAt`, `SourceURL`). `ModelID IS NULL` is the agreement default; `ModelID IS NOT NULL` is a model-specific term/exception. |
| `AIVendorAgreementCredential` (`MJ: AI Vendor Agreement Credentials`) | Links an `MJ: Credentials` row to its governing `AIVendorAgreement` with optional `EffectiveFrom`/`EffectiveTo` and `Status`. |
| `AIPrivacyRequirement` (`MJ: AI Privacy Requirements`) | Reusable privacy policy (`MaxRetentionDays`, `MaxCacheStorage`, `AllowTraining`, `MaxHumanReview`, `AllowContentRights`, `AllowPartnerHosted`, `AllowProxied`, `AllowVendorAddOnFeatures`, `RequireCredentialAgreement`, `MaxTermAgeDays`). |

### 2.2 Five Additive Table Alterations

| Table | Added Columns |
|---|---|
| `AIModelVendor` | `HostingType` (`'Self-Hosted'`, `'Partner-Hosted'`, `'Proxied'`, `'Unknown'`, default `'Unknown'`) |
| `AIConfiguration` | `DefaultPrivacyRequirementID` (nullable FK → `AIPrivacyRequirement`) |
| `AIAgent` | `PrivacyRequirementID` (nullable FK → `AIPrivacyRequirement`) |
| `AIPrompt` | `PrivacyRequirementID` (nullable FK → `AIPrivacyRequirement`) |
| `AIPromptRun` | `CredentialID`, `PrivacyRequirementID`, `VendorAgreementTermID`, `DeveloperAgreementTermID`, `PrivacyEvaluationJSON` |

### 2.3 Typed `Configuration` (`JSONType`) Extensions

All four new tables include a nullable `Configuration NVARCHAR(MAX)` column registered with MJ `JSONType` metadata (`metadata/entities/.ai-vendor-agreements-json-types.json`). CodeGen emits live `.ConfigurationObject` getters/setters on each entity class, and the runtime evaluator actively uses these attributes:

| Entity | Interface (`ConfigurationObject`) | Key Attributes | Runtime & Audit Usage |
|---|---|---|---|
| `MJAIVendorAgreementEntity` | `AIVendorAgreementConfiguration` | `AccountIdentifier?: string`, `ContractReference?: string`, `RenewalReminderDays?: number` | `AccountIdentifier` and `ContractReference` are stamped into `PrivacyEvaluationJSON.Agreement` on every evaluated run. |
| `MJAIVendorAgreementTermEntity` | `AIVendorAgreementTermConfiguration` | `ExemptionApprovalReference?: string`, `VerificationNotes?: string` | `ExemptionApprovalReference` is stamped into `PrivacyEvaluationJSON.Terms.ExemptionApprovalReference` when a `Custom` model-specific exemption overrides a developer `AppliesOnAllPlatforms` mandate. |
| `MJAIVendorAgreementCredentialEntity` | `AIVendorAgreementCredentialConfiguration` | `ProviderOrganizationId?: string`, `BillingProjectId?: string`, `RegionBinding?: string` | `ProviderOrganizationId` is stamped into `PrivacyEvaluationJSON.Credential.ProviderOrganizationId` when present. |
| `MJAIPrivacyRequirementEntity` | `AIPrivacyRequirementConfiguration` | `StaleTermWarningDays?: number`, `AuditTag?: string` | `StaleTermWarningDays` controls the warning threshold when `MaxTermAgeDays` is `NULL`; `AuditTag` is collected across all merged policies into `PrivacyEvaluationJSON.AuditTags`. |

### 2.4 Seeded Privacy Requirements

MemberJunction seeds two policies in `metadata/ai-privacy-requirements/.ai-privacy-requirements.json`:

| Name | MaxRetentionDays | MaxCacheStorage | AllowTraining | MaxHumanReview | AllowContentRights | AllowPartnerHosted | AllowProxied | AllowVendorAddOnFeatures | RequireCredentialAgreement | MaxTermAgeDays | Configuration |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **True ZDR** | `0` | `Memory Only` | `false` | `Never` | `false` | `false` | `false` | `false` | `false` | `null` (warn only) | `{ "StaleTermWarningDays": 90, "AuditTag": "true-zdr" }` |
| **No Training** | `null` (any) | `Persisted` | `false` | `Allowed` | `false` | `true` | `true` | `true` | `false` | `null` (warn only) | `{ "StaleTermWarningDays": 180, "AuditTag": "no-training" }` |

---

## 3. Step-by-Step Operator Setup

All examples below use fictional vendor names (`Acme Inference`, `Hyperion Cloud`, `OmniModel Labs`, `SubProc Partners`) and fictional models (`Titan-X`, `Titan-Lite`).

### Scenario A: Environment-Variable API Keys (`Standard` Agreement Fallback)

When your deployment uses `AI_VENDOR_API_KEY__<DRIVER>` environment variables instead of `MJ: Credentials` rows, no `CredentialID` is present at runtime. Under policies with `RequireCredentialAgreement = false` (the default on `True ZDR` and `No Training`), the evaluator falls back to the vendor's active **`Standard`** agreement.

1. Set `HostingType` on the `MJ: AI Model Vendors` inference row (e.g., `'Self-Hosted'`).
2. Create an `MJ: AI Vendor Agreements` row for `Acme Inference`:
   - `AgreementType`: `'Standard'`
   - `Status`: `'Active'`
   - `Configuration`: `{ "AccountIdentifier": "std-paygo", "ContractReference": "PUBLIC-TOS-2027" }`
3. Create an `MJ: AI Vendor Agreement Terms` row under that agreement:
   - `ModelID`: `null` (general default for all models under this agreement)
   - `MaxRetentionDays`: `0`, `CacheStorage`: `'Memory Only'`, `TrainsOnData`: `false`, `HumanReview`: `'Never'`, `ClaimsContentRights`: `false`
   - `EffectiveFrom`: contract effective timestamp, `EffectiveTo`: `null`
   - `LastVerifiedAt`: today's timestamp, `SourceURL`: link to the vendor's published privacy documentation
4. Attach `True ZDR` to a prompt, agent, configuration, or the instance setting `AI.DefaultPrivacyRequirementID`.

### Scenario B: `MJ: Credentials` Accounts (`Custom` Agreements & Strict Mode)

When different accounts for the same vendor have different contracts (e.g., an enterprise ZDR account and a standard 30-day sandbox account):

1. Create two `MJ: Credentials` records (e.g., `Acme Enterprise ZDR Key` and `Acme Sandbox Key`) and bind them via `MJ: AI Credential Bindings` (or pass `params.credentialId`, or attach `credentialId` to a runtime `AIAPIKey` entry).
2. Create two `MJ: AI Vendor Agreements` rows for `Acme Inference`:
   - `Acme Enterprise ZDR` (`AgreementType = 'Custom'`, `Status = 'Active'`, `Configuration = { "AccountIdentifier": "org-ent-01", "ContractReference": "MSA-ZDR-2027", "RenewalReminderDays": 30 }`)
   - `Acme Standard 30-Day` (`AgreementType = 'Standard'`, `Status = 'Active'`)
3. Add the corresponding `MJ: AI Vendor Agreement Terms` rows under each agreement.
4. Create `MJ: AI Vendor Agreement Credentials` rows linking:
   - `Acme Enterprise ZDR Key` → `Acme Enterprise ZDR` (`Configuration = { "ProviderOrganizationId": "org_acme_zdr", "RegionBinding": "us-east" }`)
   - `Acme Sandbox Key` → `Acme Standard 30-Day`
5. *(Optional Strict Mode)* To forbid unlinked environment variables or runtime keys altogether, create a custom `MJ: AI Privacy Requirements` policy with `RequireCredentialAgreement = true` (and optionally `MaxTermAgeDays = 90` to fail closed if terms haven't been re-verified within 90 days).

### Scenario C: Recording Vendor Term Changes Over Time (Append-Only)

`MJAIVendorAgreementTermEntityExtended` blocks mutating any privacy field (`MaxRetentionDays`, `CacheStorage`, `TrainsOnData`, `HumanReview`, `ClaimsContentRights`, `AppliesOnAllPlatforms`, `ModelID`, `AgreementID`, `EffectiveFrom`) on a row that is already effective (`EffectiveFrom <= now`). It also rejects overlapping `[EffectiveFrom, EffectiveTo)` windows for the same `(AgreementID, ModelID)`.

To record a policy change effective on `2027-04-01T00:00:00Z`:
1. Edit the current active term row and set **only** `EffectiveTo = '2027-04-01T00:00:00Z'` (and optionally update `Notes` or `LastVerifiedAt`). Save.
2. Insert a **new** `MJ: AI Vendor Agreement Terms` row for the same `(AgreementID, ModelID)` with `EffectiveFrom = '2027-04-01T00:00:00Z'`, `EffectiveTo = null`, and the new privacy values. Save.

Before `2027-04-01T00:00:00Z`, the old row governs; at and after `2027-04-01T00:00:00Z`, the new row governs automatically.

---

## 4. Model-Specific Exceptions, Developer Mandates & Signed Exemptions

### 4.1 Per-Model Exceptions
Suppose `Acme Enterprise ZDR` grants `MaxRetentionDays = 0` generally (`ModelID = NULL`), except preview model `Titan-Beta` retains data for 30 days.
- Add a second term row on `Acme Enterprise ZDR` with `ModelID = <Titan-Beta ID>` and populate all verified privacy fields for `Titan-Beta` (with `MaxRetentionDays = 30`).
- When resolving terms for `(Acme, Titan-Beta)`, the model-specific row replaces the general agreement row whole (any field left `NULL` on the model-specific row evaluates as `Unknown` and fails closed rather than silently inheriting from the general row). All other models continue to use the general 0-day row.

### 4.2 Developer `AppliesOnAllPlatforms` Mandates (Including Multi-Developer Models)
Suppose `OmniModel Labs` is listed as a `Model Developer` (`AIModelVendor.TypeID = Model Developer`) for `Titan-X`, while `Hyperion Cloud` is the `Inference Provider`.
- `Hyperion Cloud`'s `Standard` agreement promises `MaxRetentionDays = 0`.
- `OmniModel Labs`'s `Standard` agreement has a model-specific term row for `Titan-X` with `AppliesOnAllPlatforms = true` and `MaxRetentionDays = 30` (for example, mandatory cross-platform safety logging).
- At runtime, Step 4 of evaluation checks **every** `Model Developer` vendor linked to `Titan-X` (some models have multiple developer rows) and composes all active `AppliesOnAllPlatforms = true` developer terms via the customer-unfavorable meet (`⊓`):
  - `MaxRetentionDays = max(host, dev)` (or `null` if unknown)
  - `CacheStorage = worse(host, dev)` (`None < Memory Only < Persisted`)
  - `TrainsOnData = host || dev`
  - `HumanReview = worse(host, dev)` (`Never < When Flagged < Allowed`)
  - `ClaimsContentRights = host || dev`
- Result: `Titan-X` on `Hyperion Cloud` resolves to `MaxRetentionDays = 30` and is **refused** under `True ZDR`, naming the exact `DeveloperTerm` ID.

### 4.3 Custom Model-Specific Signed Exemption
If your organization holds a signed enterprise addendum with `Hyperion Cloud` explicitly exempting `Titan-X` from `OmniModel Labs`'s cross-platform logging:
1. Link your credential to a **`Custom`** `AIVendorAgreement` on `Hyperion Cloud`.
2. Add a **model-specific** term row (`ModelID = <Titan-X ID>`) with `MaxRetentionDays = 0` and set `ConfigurationObject.ExemptionApprovalReference = "APPROVAL-2027-EXEMPT-99"`.
3. Because the inference agreement is `AgreementType = 'Custom'` AND has an explicit `ModelID`-specific term for `Titan-X`, the developer `AppliesOnAllPlatforms` overlay is suppressed and `PrivacyEvaluationJSON.Terms` records `CustomExemptionApplied: true` along with `ExemptionApprovalReference`.

---

## 5. Monotonic Requirement Inheritance (Lattice Join `⊔`)

Privacy requirements combine across every active scope tier using a **field-wise strictest-wins lattice join (`⊔`)**. A lower tier can **tighten** a policy, but can **never** loosen or bypass a stricter ancestor policy (there is no bypass flag):

```text
EffectiveRequirement =
    Instance Setting (AI.DefaultPrivacyRequirementID)
  ⊔ AIConfiguration chain (root -> leaf DefaultPrivacyRequirementID)
  ⊔ BaseAgent prototype chain (root -> leaf PrivacyRequirementID)
  ⊔ Calling / Parent Agent scope (AsyncLocalStorage + InheritedPrivacyRequirementIDs)
  ⊔ Child Prompts (depth-first)
  ⊔ Prompt (AIPrompt.PrivacyRequirementID)
  ⊔ Per-Run override (params.PrivacyRequirementID)
```

For each field across all collected requirements:
- `MaxRetentionDays`: `min` of non-null caps (so `0 ⊔ null = 0`, `0 ⊔ 30 = 0`)
- `MaxCacheStorage`: strictest (`None < Memory Only < Persisted`)
- `AllowTraining`, `AllowContentRights`, `AllowPartnerHosted`, `AllowProxied`, `AllowVendorAddOnFeatures`: logical `AND` (`false` always wins)
- `MaxHumanReview`: strictest (`Never < When Flagged < Allowed`)
- `RequireCredentialAgreement`: logical `OR` (`true` always wins)
- `MaxTermAgeDays`: `min` of non-null caps
- `StaleTermWarningDays` (from `ConfigurationObject`): `min` of positive values
- `AuditTags` (from `ConfigurationObject.AuditTag`): deduplicated union of all contributing policies

**FLS-Safe Resolution:** If Field-Level Security hides `PrivacyRequirementID` or `DefaultPrivacyRequirementID` from the acting user on a passed entity object, `AIPrivacyPolicyEvaluator` reads the authoritative value from server-side `AIEngineBase` metadata so FLS can never weaken privacy enforcement.

---

## 6. Runtime 6-Step Resolution & Dual-Check Enforcement

```mermaid
flowchart TD
    Start["AI Execution Request"] --> ResolveReq["Resolve Effective Requirement (Monotonic Lattice Join)"]
    ResolveReq --> HasReq{"Any Requirement Set?"}
    HasReq -- No --> FastPath["Zero-Overhead Pass-Through (Still records CredentialID on AIPromptRun)"]
    HasReq -- Yes --> Check1["Check #1: Candidate Selection / ExecutionPlanner (Non-decrypting credential peek)"]
    Check1 --> Step1["1. Check HostingType & VendorAddOnFeatures"]
    Step1 --> Step2["2. Resolve Governing Agreement (Credential Link -> Standard Fallback or Strict Refusal)"]
    Step2 --> Step3["3. Resolve Active Agreement Term (Model-Specific -> General Default)"]
    Step3 --> Step4["4. Overlay Model Developer AppliesOnAllPlatforms Terms (Unless Custom Model Exemption)"]
    Step4 --> Step5["5. Check Term Staleness (MaxTermAgeDays / StaleTermWarningDays)"]
    Step5 --> Step6["6. Compare Every Field Against Effective Requirement (Fail Closed on Null/Unknown)"]
    Step6 --> AnyLeft{"Any Compliant Candidate?"}
    AnyLeft -- No --> Throw1["Throw AIPrivacyViolationError (Names Policy, Every Candidate & Failing Fields)"]
    AnyLeft -- Yes --> Decrypt["Decrypt Real Credential (Preserving CredentialID & Source)"]
    Decrypt --> Check2["Check #2: Pre-Call Verification with Real CredentialID (Re-run on Every Failover/Retry)"]
    Check2 --> Pass2{"Compliant?"}
    Pass2 -- No --> Throw2["Throw AIPrivacyViolationError (Zero Silent Downgrade)"]
    Pass2 -- Yes --> Stamp["Stamp AIPromptRun Audit Columns / Non-Prompt Audit Log"]
    Stamp --> AuthDriver["RunWithAuthorizedPrivacyDriver (L0 AsyncLocalStorage Guard)"]
    AuthDriver --> Invoke["Invoke Provider Driver"]
```

### Coverage of Non-`BaseModelRunner` Call Paths

Every AI invocation path outside `BaseModelRunner` is also protected:
- **Direct engine helpers (`AIEngine`):** `PrepareLLMInstance`, `EmbedText`, `EmbedContent`, `ExecuteAIAction`, `SimpleLLMCompletion`, and `RunAIPromptResolver.ExecuteSimplePrompt` route through `AIEngine.Instance.CreateGovernedAIDriver(...)` / `AssertPrivacyCompliance(...)`.
- **Realtime sessions & bridges:** `RealtimeClientSessionService` enforces `AssertPrivacyCompliance` (including add-on tool checks for `web_search`/`file_search`/`x_search`/`mcp`) before minting tokens or wiring bridges, and stamps all 5 privacy columns onto co-agent `AIPromptRun` records.
- **External agent harnesses:** `HarnessAgentBase` enforces `AssertAgentPrivacyCompliance` with the active grant's `CredentialID` before launching a harness session.
- **Rerankers & templates:** `RerankerService`, `CohereReRanker`, `VoyageReRanker`, and `AIPrompt.extension` enforce `AssertPrivacyCompliance` before driver calls.
- **L0 `AsyncLocalStorage` Backstop (`@memberjunction/ai`):** `BaseAgent.Execute` wraps execution in `RunWithAIPrivacyScope(...)`. `BaseModel` (constructor, `CustomFetch`, `BoundFetch`), `BaseLLM.ChatCompletion`, `BaseEmbeddings`, and `BaseReranker` assert `AssertBaseModelPrivacyGuard(...)` so even a rogue direct `new SomeLLM(key)` inside a privacy-scoped agent fails closed unless created inside `RunWithAuthorizedPrivacyDriver(...)`.

---

## 7. Governance Hub UI & 5-Group AI App (MJ Explorer)

Operators manage agreements, privacy requirements, credential bindings, redaction modes, and live dry-run simulations directly inside the **AI** application in MJ Explorer (`metadata/applications/.ai-application.json`), organized into five top-level workspace groups:

| Top-Level Group | DriverClass | Left-Rail Subsections |
|---|---|---|
| **Operate** *(default)* | `AIOperateResource` | **Command Center** (`AIMonitorResource` with ZDR posture strip & alerts), **Agent Requests** (`AIAgentRequestsResource`), **Live Executions & Traces** (`AIExecutionMonitoringResource`) |
| **Govern** | `AIGovernanceResource` | **Vendor Agreements & Terms** (`AIGovernanceAgreementsResource`), **Privacy Requirements** (`AIGovernanceRequirementsResource`), **Credential Bindings** (`AIGovernanceCredentialsResource`), **Policy Simulator** (`AIGovernanceSimulatorResource`), **Redaction Modes** (`AIGovernanceRedactionResource`), **Compliance Audit** (`AIGovernanceAuditResource`) |
| **Infra** | `AIInfraResource` | **Models & Vendors** (`AIModelsResource` — Grid / List / Vendor Matrix + Vendors Directory with `HostingType` & ZDR badges), **Configurations & Routing** (`AIConfigResource` — `ParentID` & `DefaultPrivacyRequirementID` badges), **Realtime Bridges** (`AIRealtimeBridgesResource`), **Credentials** (`CredentialsListResource`) |
| **Build** | `AIBuildResource` | **Agents** (`AIAgentsResource` — Grid / List / Category Tree + Privacy policy filter/badge + embedded Hierarchy & Editor tab), **Prompts** (`AIPromptsResource` — Grid / List / Model Priority Matrix + Privacy policy filter/badge + embedded Version History tab), **MCP** (`MCPResource`) |
| **Observe** | `AIObserveResource` | Unified single-rail **AI Analytics** (`AIAnalyticsResource`: Executive Summary, Prompt Runs, Agent Runs, Model Performance, Cost & Token Usage, Error Analysis, Usage Patterns, Usage Explorer, Realtime Overview/Sessions/Transcripts) + **Testing & Feedback** (`ConversationFeedbackResource`) |

### Key Governance Hub Capabilities

1. **Vendor Agreements & Terms (`?section=agreements`)**: Master-detail vendor directory with freshness badges (`Verified` / `Stale` / `Expired` / `Unverified`), renewal alerts (`ConfigurationObject.RenewalReminderDays`), Draft/Active/Ended agreement CRUD, one-click **Verify Terms** (`LastVerifiedAt`), and an **Append New Term Version** rollover dialog that atomically closes the prior open-ended term (`EffectiveTo = new EffectiveFrom`) and inserts the new immutable row inside a `TransactionGroup`.
2. **Privacy Requirements (`?section=requirements`)**: Reusable policy CRUD with usage counts across Configurations, Agents, and Prompts, plus an interactive **Monotonic Inheritance (`⊔`) Visualizer** demonstrating strictest-wins joining across Instance → Configuration → Agent → Prompt.
3. **Credential Bindings (`?section=credentials`)**: Links `MJ: Credentials` to governing `MJ: AI Vendor Agreements` (with `ProviderOrganizationId` / `RegionBinding` JSONType fields) and surfaces an explicit **Agreements & Credentials Are Optional** banner explaining `Standard` agreement fallback for environment-variable keys.
4. **Live 6-Step Policy Simulator (`?section=simulator`)**: Runs the real `AIPrivacyPolicyEvaluator` client-side across any `(Model, Endpoint, Configuration, Agent, Prompt, Run Policy, Credential Mode, As-Of Timestamp, Vendor Add-On Toggle)` combination — displaying the 6-step resolution trace, exact Allow / Warn / Refused verdict, actionable remediation deep-links, and failover candidate posture.
5. **Redaction Modes (`?section=redaction`)**: Read/toggle catalog of `MJ: Redaction Modes` (`PIIEgressInterceptor` plugins), cross-linked from Knowledge Hub → Configuration.
6. **Compliance Audit (`?section=audit`)**: Queryable log of governed `MJ: AI Prompt Runs` with side-by-side `PrivacyEvaluationJSON` inspector.

> **Backwards-Compatible URLs & Home Pins:** All 9 legacy flat AI navigation items (`Overview`, `Agents`, `Agent Requests`, `Prompts`, `Models`, `MCP`, `Feedback`, `Analytics`, `Configuration`) and the retired `Agent Feedback` app redirect cleanly via `MOVED_NAV_ITEMS` (`packages/Angular/Explorer/shared/src/lib/moved-nav-items.ts`) to their new group + `?section=` destination.

---

## 8. Audit Trail Queries

### 7.1 Prompt Runs (`MJ: AI Prompt Runs`)

Every governed prompt run records `CredentialID`, `PrivacyRequirementID`, `VendorAgreementTermID`, `DeveloperAgreementTermID`, and the full `PrivacyEvaluationJSON` snapshot (including `Agreement.AccountIdentifier`, `Agreement.ContractReference`, `Credential.ProviderOrganizationId`, `Terms.ExemptionApprovalReference`, and `AuditTags`).

**SQL Server:**
```sql
SELECT TOP 50
    pr.ID AS PromptRunID,
    pr.RunAt,
    m.Name AS ModelName,
    v.Name AS VendorName,
    c.Name AS CredentialName,
    req.Name AS PrivacyRequirement,
    pr.VendorAgreementTermID,
    pr.DeveloperAgreementTermID,
    JSON_VALUE(pr.PrivacyEvaluationJSON, '$.Agreement.ContractReference') AS ContractReference,
    JSON_VALUE(pr.PrivacyEvaluationJSON, '$.Credential.ProviderOrganizationId') AS ProviderOrgId,
    JSON_VALUE(pr.PrivacyEvaluationJSON, '$.Terms.ExemptionApprovalReference') AS ExemptionApprovalRef
FROM [__mj].[vwAIPromptRuns] pr
LEFT JOIN [__mj].[vwAIModels] m ON m.ID = pr.ModelID
LEFT JOIN [__mj].[vwAIVendors] v ON v.ID = pr.VendorID
LEFT JOIN [__mj].[vwCredentials] c ON c.ID = pr.CredentialID
LEFT JOIN [__mj].[vwAIPrivacyRequirements] req ON req.ID = pr.PrivacyRequirementID
WHERE pr.PrivacyRequirementID IS NOT NULL
ORDER BY pr.RunAt DESC;
```

**PostgreSQL:**
```sql
SELECT
    pr."ID" AS "PromptRunID",
    pr."RunAt",
    m."Name" AS "ModelName",
    v."Name" AS "VendorName",
    c."Name" AS "CredentialName",
    req."Name" AS "PrivacyRequirement",
    pr."VendorAgreementTermID",
    pr."DeveloperAgreementTermID",
    (pr."PrivacyEvaluationJSON"::jsonb #>> '{Agreement,ContractReference}') AS "ContractReference",
    (pr."PrivacyEvaluationJSON"::jsonb #>> '{Credential,ProviderOrganizationId}') AS "ProviderOrgId",
    (pr."PrivacyEvaluationJSON"::jsonb #>> '{Terms,ExemptionApprovalReference}') AS "ExemptionApprovalRef"
FROM __mj."vwAIPromptRuns" pr
LEFT JOIN __mj."vwAIModels" m ON m."ID" = pr."ModelID"
LEFT JOIN __mj."vwAIVendors" v ON v."ID" = pr."VendorID"
LEFT JOIN __mj."vwCredentials" c ON c."ID" = pr."CredentialID"
LEFT JOIN __mj."vwAIPrivacyRequirements" req ON req."ID" = pr."PrivacyRequirementID"
WHERE pr."PrivacyRequirementID" IS NOT NULL
ORDER BY pr."RunAt" DESC
LIMIT 50;
```

### 7.2 Non-Prompt AI Calls (`MJ: Audit Logs`)

Governed calls that do not create an `AIPromptRun` (such as `AIEngine.EmbedText`, `RerankerService`, or `ExecuteSimplePrompt`) emit a lightweight `MJ: Audit Logs` entry with `Status = 'Success'` (or `'Failed'` on refusal) and the same `PrivacyEvaluationJSON` payload in `Details`.

---

## 9. Troubleshooting

| Error / Warning | Likely Cause | Fix |
|---|---|---|
| `Field "Agreement": No active agreement found` | Neither a credential-linked agreement nor an active `Standard` agreement exists for the inference vendor. | Create an active `MJ: AI Vendor Agreements` row (and link your `MJ: Credentials` record via `MJ: AI Vendor Agreement Credentials` if using a `Custom` contract). |
| `Field "CredentialAgreement": RequireCredentialAgreement is enabled` | The policy requires an explicit credential-linked agreement, but the call resolved an env var or unlinked key. | Bind an `MJ: Credentials` record linked to an active agreement (or pass `credentialId` on `AIPromptParams` / `AIAPIKey`). |
| `Field "HostingType": Actual "Partner-Hosted" or "Unknown"` | `AIModelVendor.HostingType` is `'Unknown'` (default), `'Partner-Hosted'`, or `'Proxied'`, and the policy disallows it (`True ZDR`). | Verify hosting architecture with the vendor and set `AIModelVendor.HostingType = 'Self-Hosted'` where accurate, or select a self-hosted vendor. |
| `Field "<X>": Actual "Unknown"` | One of the five privacy fields on the active `AIVendorAgreementTerm` is `NULL`. | Populate the verified value on a new effective-dated term row (null fields always fail closed). |
| `Field "MaxRetentionDays" (Source: DeveloperTerm)` | A `Model Developer` vendor has an active `AppliesOnAllPlatforms = true` term imposing retention on that model. | Switch to a compliant model, or if you have a signed contract exemption with your inference host, add a `Custom` agreement with a model-specific term row and set `ExemptionApprovalReference`. |
| `Field "VendorAddOnFeatures"` | Request enabled provider-hosted add-on features (`web_search`, `file_search`, `code_interpreter`, etc.) while policy has `AllowVendorAddOnFeatures = false`. | Disable vendor-hosted add-on features for that run or use a policy that allows them. |
| `Field "TermStaleness"` / `⚠️ [AI Privacy] Term ... last verified N days ago` | `LastVerifiedAt` is older than `MaxTermAgeDays` (hard block) or `ConfigurationObject.StaleTermWarningDays` (warning). | Re-verify vendor terms against the vendor's current documentation and update `LastVerifiedAt` on the active term row. |
| `AI privacy guard blocked unverified driver instantiation` | Code instantiated a `BaseModel`/`BaseLLM` subclass directly inside a privacy-scoped agent without going through `BaseModelRunner` or `AIEngine.CreateGovernedAIDriver`. | Route driver creation through `AIEngine.Instance.CreateGovernedAIDriver(...)` or `BaseModelRunner`. |
