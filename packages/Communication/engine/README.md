# @memberjunction/communication-engine

Server-side communication engine for MemberJunction. This package extends `CommunicationEngineBase` from `@memberjunction/communication-types` to provide the concrete implementation for sending messages, creating drafts, and managing communication runs through registered providers.

## Architecture

```mermaid
graph TD
    subgraph engine["@memberjunction/communication-engine"]
        CE["CommunicationEngine\n(Singleton)"]
        PMS["ProcessedMessageServer"]
    end

    subgraph base["@memberjunction/communication-types"]
        CEB["CommunicationEngineBase"]
        BCP["BaseCommunicationProvider"]
        MSG["Message"]
    end

    subgraph providers["Registered Providers"]
        SG["SendGrid"]
        GM["Gmail"]
        TW["Twilio"]
        MSP["MS Graph"]
    end

    subgraph templates["@memberjunction/templates"]
        TE["TemplateEngineServer"]
    end

    CEB --> CE
    CE -->|GetProvider| BCP
    CE -->|processes| MSG
    MSG --> PMS
    PMS -->|renders via| TE
    BCP --> SG
    BCP --> GM
    BCP --> TW
    BCP --> MSP

    style engine fill:#7c5295,stroke:#563a6b,color:#fff
    style base fill:#2d6a9f,stroke:#1a4971,color:#fff
    style providers fill:#2d8659,stroke:#1a5c3a,color:#fff
    style templates fill:#b8762f,stroke:#8a5722,color:#fff
```

## Installation

```bash
npm install @memberjunction/communication-engine
```

## Key Classes

### CommunicationEngine

Singleton engine that orchestrates message sending across all registered providers. Handles provider lookup via the MJGlobal class factory, message processing (template rendering), communication run lifecycle, and logging.

```typescript
import { CommunicationEngine } from '@memberjunction/communication-engine';
import { Message, MessageRecipient } from '@memberjunction/communication-types';

const engine = CommunicationEngine.Instance;
await engine.Config(false, contextUser);
```

### Sending a Single Message

```typescript
const message = new Message();
message.From = 'sender@example.com';
message.To = 'recipient@example.com';
message.Subject = 'Welcome';
message.HTMLBody = '<h1>Hello</h1>';

const result = await engine.SendSingleMessage(
    'SendGrid',           // provider name
    'Email',              // provider message type name
    message,
    undefined,            // optional CommunicationRunEntity
    false                 // previewOnly
);

if (result.Success) {
    console.log('Message sent');
}
```

### Sending to Multiple Recipients

```typescript
const recipients: MessageRecipient[] = [
    { To: 'alice@example.com', FullName: 'Alice', ContextData: { role: 'admin' } },
    { To: 'bob@example.com', FullName: 'Bob', ContextData: { role: 'user' } }
];

const message = new Message();
message.From = 'noreply@example.com';
message.BodyTemplate = templateEntity; // uses template for personalization
message.Subject = 'Update';

const results = await engine.SendMessages(
    'SendGrid',
    'Email',
    message,
    recipients,
    false // previewOnly
);
// results is MessageResult[] - one per recipient
```

### Creating a Draft

```typescript
const message = new Message();
message.From = 'user@example.com';
message.To = 'recipient@example.com';
message.Subject = 'Draft Email';
message.HTMLBody = '<p>Content here</p>';

const result = await engine.CreateDraft(
    message,
    'Microsoft Graph', // only providers with SupportsDrafts
    contextUser
);

if (result.Success) {
    console.log(`Draft ID: ${result.DraftID}`);
}
```

### Per-Request Credentials

All send methods accept an optional `credentials` parameter for per-request credential overrides:

```typescript
import { SendGridCredentials } from '@memberjunction/communication-sendgrid';

const result = await engine.SendSingleMessage(
    'SendGrid',
    'Email',
    message,
    undefined,
    false,
    { apiKey: 'SG.customer-specific-key' } // per-request credentials
);
```

### ProcessedMessageServer

Server-side implementation of `ProcessedMessage` that renders templates using `TemplateEngineServer`. Automatically processes body, HTML body, and subject templates with the provided context data.

```mermaid
sequenceDiagram
    participant App as Application
    participant CE as CommunicationEngine
    participant PMS as ProcessedMessageServer
    participant TE as TemplateEngineServer
    participant P as Provider

    App->>CE: SendSingleMessage(providerName, messageType, message)
    CE->>CE: GetProvider(providerName)
    CE->>PMS: new ProcessedMessageServer(message)
    CE->>PMS: Process()
    PMS->>TE: RenderTemplate(bodyTemplate, contextData)
    TE-->>PMS: rendered content
    PMS-->>CE: ProcessResult
    CE->>P: SendSingleMessage(processedMessage, credentials)
    P-->>CE: MessageResult
    CE-->>App: MessageResult
```

## API Reference

| Method | Description |
|--------|-------------|
| `Config(forceRefresh, contextUser, provider)` | Initialize the engine and load metadata |
| `GetProvider(providerName)` | Retrieve a provider instance from the class factory |
| `SendSingleMessage(provider, type, message, run?, preview?, credentials?)` | Send one message |
| `SendMessages(provider, type, message, recipients, preview?, credentials?)` | Send to multiple recipients |
| `CreateDraft(message, providerName, contextUser?, credentials?)` | Create a draft message |
| `Send(params, contextUser?)` | Compliance-gated send to principals and endpoints |
| `SendToAudience(params)` | Resolve an audience (`list`, `view`, `query`, or `ids`), subtract `ExcludeSources` (such as split-test holdouts), filter ineligible principals via `BaseCommunicationPrincipal.CheckEligibility` (`PRINCIPAL_INELIGIBLE`), attach `PerRecipientCorrelation`, and either estimate (`PreviewOnly: true`) or dispatch |
| `EvaluateEligibility(params, contextUser?)` | Run `BaseCommunicationPrincipal.CheckEligibility` (for both recipients and `Agent` endpoint `OwnerPrincipal`s) and the compliance gate (including owner-principal inheritance and registered `BaseCommunicationConsentBridge` evaluators) without sending |
| `ResolveEndpoints(records, channelID, contextUser?)` | Resolve (and register) the endpoints of principal records |
| `InitiateDoubleOptIn(params, contextUser)` | Record a `Pending` double opt-in preference, issue a single-use UUID v4 `ConfirmationToken`, and append a `CommunicationConsentAuditLog` entry |
| `RecordPublicConsent(params, contextUser)` | Record a public opt-in or opt-out (such as from a form or landing page) with consent audit logging and consent bridge notification |
| `BulkImportConsent(params, contextUser)` | Ingest historical consent records sorted chronologically per principal/preference into `CommunicationConsentAuditLog` and reconcile current preference state |
| `SyncExternalConsent(params, contextUser, options?)` | Ingest a consent update from an external bridge with timestamp recency enforcement and `OriginBridgeKey` loop prevention |
| `ConfigureDispatch(config)` | Set chunking, tracking URL, HMAC secret, enforcement default and work-queue publisher |
| `StartScheduledDeferralSweep(intervalMs?)` / `StopScheduledDeferralSweep()` | Periodically send due deferred and scheduled messages |
| `ProcessDueScheduledLogs(contextUser?, batchSize?, asOfUtc?)` | Run one dual-DBMS sweep pass using portable UTC timestamp parameters (SQL Server and PostgreSQL) |
| `CheckComplianceGate(channelID, address, messageClass?, contextUser?)` / `CheckComplianceGateBatch(...)` | Endpoint-status and suppression check used by direct sends (`SendSingleMessage` / `SendMessages`) |
| `ResolveSenderTemplateContext(senderID?, contextUser?)` | Resolve a sender's effective template context merged across `ParentSenderID` ancestry and linked `BrandKitID` metadata |

### Sender BrandKit Template Context Inheritance

When a `MJ: Communication Senders` record (or an ancestor along `ParentSenderID`) links a `BrandKitID`, `CommunicationEngine.ResolveSenderTemplateContext(senderID?, contextUser?)` (and direct sends/`CreateDraft` calls when `ContextData.SenderID` is provided) merges the active `BrandKit`'s `WebTokens`, `AssetSnapshot`, `EditorialVoice`, `Style`, `NeverInvent`, `LogoURL`, `PrimaryColor`, and `AccentColor` into template `ContextData`. Senders without a `BrandKitID` inherit their parent's resolved `BrandKit` context, while explicit sender `TemplateContext` fields and `BaseCommunicationSender.ResolveTemplateContext` driver extensions layer on top of inherited values. Sender, ancestry, and merged template-context caches are isolated per provider and calling user (`UserScopedCacheKey`), enforce entity/row/field-level visibility before materialization, and refresh automatically when `BrandKit.CurrentPublishedVersionID` advances.

## Compliance Send Pipeline

Compliance-gated sends (`Send()`) are addressed to principals (records) and endpoints (addresses) under a sender, a channel and a message
class. Every recipient passes through a compliance gate before anything reaches the provider, and delivery
events flow back into suppressions and consent. Read the
[Communications Guide](../../../guides/COMMUNICATIONS_GUIDE.md) for the data flow, the entities, the
deployment requirements and the extension points; this section is the package's API.

### What this package adds

| Export | Purpose |
|--------|---------|
| `CommunicationEngine.Send()`, `EvaluateEligibility()`, `ResolveEndpoints()` | The compliance-pipeline entry points (table above) |
| `CommunicationSendService`, `CommunicationDispatchConfig` | The pipeline behind those methods and its settings. Use it through the engine. |
| `ComplianceGate`, `ComplianceGateEvalOptions` | The gate. Synchronous, no I/O; usable directly in tests and simulators. |
| `JurisdictionResolver`, `ComplianceMetadataSource` | Jurisdiction expansion and regime/rule selection over the cached metadata |
| `ConsentModelRuleDriver`, `RequireDoubleOptInRuleDriver`, `ConsentEvidenceRuleDriver`, `ConsentExpiryRuleDriver`, `UnsubscribeMechanismRuleDriver`, `UnsubscribeHonorWindowRuleDriver`, `SenderIdentificationRuleDriver`, `QuietHoursRuleDriver`, `TrackingConsentRuleDriver` | The nine built-in rule drivers |
| `ReadParamValue`, `ReadBooleanParam`, `ReadNumberParam`, `ReadStringParam` | Helpers for reading rule parameters in camelCase or PascalCase |
| `DefaultCommunicationPrincipal` | Metadata-driven principal driver, used for any entity without its own |
| `EvaluatePrincipalEligibilityBatch`, `AssertNoFatalPrincipalEligibilityError`, `PrincipalEligibilityCheckError` | Shared batch runner and fatal-error guard for `BaseCommunicationPrincipal.CheckEligibility` with `PrincipalRecordKey` normalization, `CommunicationEngineBase` auto-load, and per-entity error isolation |
| `PrincipalRecordKey`, `NormalizeEndpointAddress`, `ComputeEndpointHash` | Keys, address normalization and the endpoint hash |
| `CommsActivityWorker` | Applies `NormalizedActivityEvent`s: endpoint health, suppressions, opt-outs, audit log, activity rows, post-commit consent bridge batch fan-out (`NotifyConsentBridgesBatch`); `EraseEndpointPII()` |
| `SuppressionListService` | Non-destructive delta sync of `MJ: Lists` members into `MJ: Communication Suppressions` strictly scoped by `CommunicationSuppressionListID` |
| `SendToAudience`, `SendAudienceParams`, `SendToAudienceResult` | Audience-level send helper with `ExcludeSources`, `PerRecipientCorrelation`, and `PreviewOnly` dry-run estimation |
| `InitiateDoubleOptIn`, `RecordPublicConsent`, `BulkImportConsent`, `SyncExternalConsent`, `DiscoverConsentBridges`, `ConsentBridgeDiscoveryCache`, `EvaluateConsentBridges`, `EvaluateConsentBridgesBatch`, `NotifyConsentBridges`, `NotifyConsentBridgesBatch` | Consent lifecycle APIs (atomic preference + audit persistence) and cached, bounded-concurrency `BaseCommunicationConsentBridge` ClassFactory orchestration |
| `SoftBounceThresholdPolicy` | Built-in suppression policy |
| `ComputeTrackingSignature`, `VerifyTrackingSignature`, `RewriteLinksForTracking`, `InjectOpenPixel`, `ComputeProtectedElementsHash` | Tracking and integrity helpers |

### Sending

A new installation cannot send until a sender, a provider, a provider message type and an address mapping for
the recipient's entity are configured. See
[Minimum setup to send one email](../../../guides/COMMUNICATIONS_GUIDE.md#minimum-setup-to-send-one-email)
in the guide.

```typescript
import { CommunicationEngine } from '@memberjunction/communication-engine';

await CommunicationEngine.Instance.Config(false, contextUser);

const result = await CommunicationEngine.Instance.Send(
    {
        Envelope: {
            ChannelID: emailChannelID,             // MJ: Communication Base Message Types ID
            MessageClass: 'Marketing',
            PreferenceID: newsletterPreferenceID,  // optional; enables the opt-in check
            // SenderID omitted: the active sender with IsDefault = 1
        },
        Payload: { Subject: 'October newsletter', HTMLBody: '<p>Hello</p>', Body: 'Hello' },
        Recipients: [{ Principal: { EntityID: contactsEntityID, RecordID: contactID } }],
    },
    contextUser,
);

if (!result.Success) {
    throw new Error(result.ErrorMessage);          // the send could not start
}
for (const outcome of result.Outcomes ?? []) {
    // Status: 'Sent' | 'Blocked' | 'Deferred' | 'Failed' | 'DryRun'
    console.log(outcome.Status, outcome.Reason, outcome.Detail);
}
```

`Send()` checks, in order: an active sender (the default one when `SenderID` is omitted), the caller's
permission on it (`MJ: Communication Sender Permissions`; a sender chain with no rows is unrestricted), the
provider, and a verified sending domain when the provider has `RequireVerifiedDomain`. Any of these failing
returns `Success: false`. After that, blocked or failed recipients are reported per recipient and do not change
`Success`.

The provider is the envelope's `ProviderID`, else the sender's `CommunicationProviderID`. When neither is set,
`Send()` uses the only active sending provider for the channel, and fails if there are several rather than
pick one.

With more recipients than `AsyncThreshold` and a configured `EnqueueWork`, the send is published as
`comms.dispatch` chunks and returns `IsAsyncRun: true` without `Outcomes`. Each chunk carries the caller's
`ActingUserID`, so the worker sends as that user.

**Runs.** A send with no `CommunicationRunID` starts a run and ends it. A send given a `CommunicationRunID`
(a `comms.dispatch` chunk, a templated batch) adds to that run and leaves it open. A chunked run stores its
`ChunkCount`; each chunk, on every exit including refusals and errors, records a `MJ: Communication Run
Chunks` row (unique per run and chunk index, so a redelivered chunk is not counted twice). The chunk that
brings the count to `ChunkCount` sets the run's `Status` to `Complete`, or `Failed` if any chunk was
refused, and sets `EndedAt`.

**Delivery guarantee.** A log is claimed with one conditional `UPDATE` before the provider call, so two
workers never send the same run and endpoint at once; the database provider must support `ExecuteSQL`, and
without it nothing is sent. What happens when a log is found stuck `In-Progress` with no
`ProviderMessageID` for over 15 minutes (its worker died, or saving the log failed after the provider call)
depends on the send's `DeliveryGuarantee`:

| Setting | Stuck log is... | Consequence |
|---|---|---|
| `At Most Once` (default) | reported `Failed` with reason `OutcomeUnknown`, never resent | The recipient may miss the message. Settle it from the provider's delivery events. |
| `At Least Once` | reclaimed and sent again | The recipient may get the message twice. |

The setting comes from the first of these that has one: `Envelope.DeliveryGuarantee`, the run's
`DeliveryGuarantee`, the sender's, its ancestor senders' (nearest first), then the provider's (which defaults
to `At Most Once`). If resolving it fails, `At Most Once` is used. The atomic log claim computes its stale
cutoff against the database clock (`SYSDATETIMEOFFSET()` on SQL Server, `CURRENT_TIMESTAMP` on PostgreSQL)
to eliminate app-vs-database clock skew, and the scheduled deferral sweep issues dialect-appropriate SQL using
portable UTC timestamp parameters rather than SQL-Server-only `GETUTCDATE()`.

**Per-recipient correlation data.** `RecipientSendTarget.CorrelationData` is shallow-merged over
`Envelope.CorrelationData` (and any `PreProcess`/`PostProcess` mutations) and serialized onto each recipient's
`CommunicationLog.CorrelationData` for both inline and deferred sends. Target-to-recipient matching validates
principal presence/identity alongside explicit `CommunicationEndpointID` or normalized `Address` (including
ID-to-address fallback) and consumes each recipient index at most once so multi-endpoint and mixed batches never
cross-bind `CorrelationData` or `PayloadOverride`.

**Dry runs.** With `Envelope.DryRun`, an accepted message is reported `DryRun` and counted in `DryRunCount`,
not `QueuedCount`. Its log is `Complete` with `IsDryRun` set.

**Deferred sends.** A deferred or scheduled recipient's rendered message is stored in the log's
`DeferredPayload` and cleared once the message is dispatched. `CorrelationData` holds only the caller's data.

**Preferences across senders.** A principal's choice for a preference is read for the sender, its ancestors
and sender-less rows. An opt-out at any of those levels blocks the send; otherwise the nearest row wins.

### Checking eligibility

```typescript
const { Sendable, Blocked } = await CommunicationEngine.Instance.EvaluateEligibility(
    { Envelope: envelope, Recipients: recipients },
    contextUser,
);
for (const b of Blocked) console.log(b.Reason, b.Detail);
for (const s of Sendable) console.log(s.Decision, s.DeferUntil, s.Obligations);
```

### Using the gate directly

```typescript
import { ComplianceGate, JurisdictionResolver } from '@memberjunction/communication-engine';

const gate = new ComplianceGate(new JurisdictionResolver());   // reads CommunicationEngineBase.Instance
const decision = gate.Evaluate(
    {
        Sender: sender,                     // MJCommunicationSenderEntity
        SenderAncestors: [],
        Endpoint: endpoint,                 // MJCommunicationEndpointEntity
        MessageClass: 'Marketing',
        ChannelID: emailChannelID,
        Now: new Date(),
    },
    { Suppressions: suppressions, RecipientJurisdiction: 'DE' },
);
// decision.Decision: 'Allowed' | 'Blocked' | 'Deferred'
```

`JurisdictionResolver` takes an optional `ComplianceMetadataSource`, so tests can supply plain arrays instead of
a configured engine.

### Processing activity

```typescript
import { CommsActivityWorker } from '@memberjunction/communication-engine';

const worker = new CommsActivityWorker();
const batch = await worker.ProcessActivityBatch(events, contextUser);   // NormalizedActivityEvent[]
// batch.ProcessedCount, batch.DuplicateCount, batch.ErrorCount

const erased = await worker.EraseEndpointPII('person@example.org', emailChannelID, contextUser);
```

MJAPI calls `ProcessActivityBatch` from its `comms.activity` work-queue handler; call it yourself only when you
ingest events another way. `CommsActivityWorker` resolves endpoint hashes via `NormalizeEndpointAddress` (handling
URL, email, and phone addresses consistently), canonicalizes single-UUID principal `RecordID` values to lowercase
while matching both uppercase and lowercase stored variants on preference and suppression lookups (preserving exact
casing for non-UUID and composite primary keys), and clears `ConfirmationToken` and `ConfirmedAt` when applying an
`Unsubscribed` opt-out. For `Unsubscribed` events, `CommsActivityWorker` stages pending `ConsentChangeEvent`
notifications per event, appends them only after the event's persistence and database transaction commit succeed,
and flushes the committed batch outside open transactions via `NotifyConsentBridgesBatch` (catching and logging
bridge notification errors so external bridge failures cannot fail an already-committed activity batch).

### Configuration

```typescript
CommunicationEngine.Instance.ConfigureDispatch({
    ChunkSize: 50,                     // recipients per comms.dispatch item
    AsyncThreshold: 100,               // above this, publish to the work queue
    BaseTrackingURL: 'https://api.example.org/comms',
    TrackingHMACSecret: secret,
    InstanceEnforcementMode: 'Enforce',
    EnqueueWork: async (topic, payload) => { /* publish to your queue */ },
});
```

| Setting | Default | Notes |
|---------|---------|-------|
| `ChunkSize` | 50 | |
| `AsyncThreshold` | 100 | |
| `BaseTrackingURL` | none | Base of unsubscribe, open and click links. MJAPI sets it to its public `/comms` URL. Unset, links are relative and do not work in mail. |
| `TrackingHMACSecret` | `MJ_COMMS_HMAC_SECRET` | Signs click-tracking links and open pixels. With neither set, links are not rewritten and the pixel is unsigned. |
| `InstanceEnforcementMode` | `Enforce` | Used for senders with no `EnforcementMode`. |
| `EnqueueWork` | none | Without it every send runs inline. MJAPI supplies a work-queue publisher. |

Each call merges into the existing configuration and clears the 60-second caches of senders and preferences.

| Environment variable | Required | Purpose |
|----------------------|----------|---------|
| `MJ_COMMS_HMAC_SECRET` | For click tracking | Fallback for `TrackingHMACSecret`. A secret: long, random, the same on every instance. Unset, click links are left as written and open pixels are unsigned. |

MJAPI configures all of this at startup (`ConfigureCommsWorkQueue` in `@memberjunction/server`); a standalone
host must call `ConfigureDispatch()` and, if it wants deferred sends, `StartScheduledDeferralSweep()` itself.

### Audience Sends (`SendToAudience`)

`CommunicationEngine.Instance.SendToAudience(params)` (or the standalone `SendToAudience` function) resolves recipients from an `AudienceSource` (`list`, `view`, `query`, or `ids`), subtracts any `ExcludeSources` (such as split-test holdout segments), canonicalizes single-UUID primary keys to lowercase via `NormalizeUUID` (preserving exact casing for non-UUID keys) across `RecordID`, `PerRecipientCorrelation(row, recordId)`, `PreviewRecipients`, and principal links, and either returns a dry-run estimate when `PreviewOnly: true` or dispatches through either the compliance-gated `Send()` pipeline (when `Envelope` is supplied) or direct `SendMessages()`. On the `Envelope` compliance path, `SendToAudience` omits column-projected `RecordData` from `PrincipalRecordRef` so `DefaultCommunicationPrincipal` loads configured `Jurisdiction` and `PrincipalAttributes` slots from the database, and batch-resolves and upserts missing `MJ: Communication Endpoints` rows (and `MJ: Communication Endpoint Principals` links, with duplicate-key race re-read recovery) for each recipient's `RecipientField` address before invoking `CommunicationEngine.Instance.Send()`.

```typescript
const preview = await CommunicationEngine.Instance.SendToAudience({
    Source: { kind: 'list', listId: audienceListId },
    ExcludeSources: [{ kind: 'list', listId: holdoutListId }],
    RecipientField: 'Email',
    PerRecipientCorrelation: (row, recordId) => ({
        SplitTestArmID: recordId === controlId ? 'control' : 'treatment',
    }),
    PreviewOnly: true,
    ContextUser: contextUser,
});
// preview.TotalAudienceSize, preview.ExcludedCount, preview.WillReceiveCount, preview.PreviewRecipients
```

### Managed Suppression List Sync (`SuppressionListService`)

`SuppressionListService.SyncList(suppressionListID, contextUser, options?)` synchronizes members of an `MJ: Lists` segment referenced by a `MJ: Communication Suppression Lists` record into `MJ: Communication Suppressions`:

- Added members receive an active suppression row tagged with `CommunicationSuppressionListID = suppressionListID`.
- Removed members have **only** rows owned by that exact `CommunicationSuppressionListID` revoked (`Status = 'Revoked'`, `RevokedAt = now`).
- Manual `Admin Block`, `User Unsubscribe`, `Hard Bounce`, and suppressions owned by other suppression lists are never modified or revoked.
- Each suppression write and its corresponding `CommunicationConsentAuditLog` entry execute atomically inside `RunInEntityTransaction` (with compensating rollback on non-transactional providers), recording per-member errors in `SyncSuppressionListResult.Errors` without aborting the remaining sync.
- Reads use `IgnoreMaxRows: true` with a deterministic `OrderBy` and verify loaded row counts against `TotalRowCount`, aborting safely if a partial read is detected so large lists never revoke active suppressions or create duplicates.
- `RecordID` comparisons normalize with `NormalizeUUID` only when the source list entity's primary key is a single UUID column; non-UUID and composite keys are compared case-sensitively.

### Consent APIs and External Consent Bridges

- `InitiateDoubleOptIn(params, contextUser)` creates or updates a `Pending` `MJ: Communication Principal Preferences` record with `OptInMethod = 'Double'`, generates a single-use UUID v4 `ConfirmationToken` (and optional `ConfirmationURL`), enforces timestamp recency against `max(ConsentAt, ConfirmedAt)` while leaving existing `'Opted In'` preferences (Single or Double) unchanged unless `Force: true`, and atomically appends a `CommunicationConsentAuditLog` entry inside an entity transaction (with compensating rollback on non-transactional providers). Public confirmation (`POST /comms/confirm/:token`) and preference-center updates/unsubscribe-all (`POST /comms/preferences/:token`) fan out registered consent bridge notifications asynchronously after the HTTP response finishes via `NotifyConsentBridgesBatch`.
- `RecordPublicConsent(params, contextUser)` validates `ConsentAt` before any write, always honors public `'Opted Out'` requests regardless of clock skew, clears any stale `ConfirmationToken` on non-`Pending` transitions, persists the preference and audit log atomically, and notifies registered `BaseCommunicationConsentBridge` implementations.
- `BulkImportConsent(params, contextUser)` sorts historical consent events per `(Principal, Preference, Sender)` by ascending `ConsentAt`, validates `ConsentAt`, `ConfirmedAt`, and `ExpiresAt` dates, rejects explicit `OptInMethod = 'Single'` on `State = 'Pending'` (defaulting `Pending` rows to `OptInMethod = 'Double'` and `ConfirmedAt = null` to satisfy `CK_CommunicationPrincipalPreference_Pending`), records each event in `CommunicationConsentAuditLog`, reconciles the final preference state atomically (always clearing any prior `ConfirmationToken` across all state transitions, including `Pending`, so only `InitiateDoubleOptIn` mints an active confirmation token), and notifies applicable consent bridges via `NotifyConsentBridgesBatch`.
- `SyncExternalConsent(params, contextUser, options?)` validates `ConsentAt` and `ExpiresAt`, rejects explicit `OptInMethod = 'Single'` on `State = 'Pending'` (defaulting `Pending` rows to `OptInMethod = 'Double'` and `ConfirmedAt = null`), enforces timestamp recency against `max(ConsentAt, ConfirmedAt)` (ignoring stale events older than the stored confirmation/consent timestamp), always clears any prior `ConfirmationToken` across all state transitions (including `Pending`) so consumed tokens are never reactivated, persists preference + audit atomically, and enforces `OriginBridgeKey` loop prevention when broadcasting `OnConsentChanged` to peer bridges.
- `ComplianceGate.EvaluateWithBridges(...)` and `CommunicationEngine.EvaluateEligibility(...)` discover `@RegisterClass(BaseCommunicationConsentBridge, ...)` subclasses once per send via `ConsentBridgeDiscoveryCache`, isolate broken bridge `CreateInstance` / `BridgeKey` / `AppliesToEntity` failures without aborting discovery or notifications, evaluate recipients concurrently with a bounded worker pool (`EvaluateConsentBridgesBatch`), enforce configurable per-bridge timeouts (`BridgeEvalTimeoutMs` / `DEFAULT_BRIDGE_EVAL_TIMEOUT_MS` and `DEFAULT_BRIDGE_NOTIFY_TIMEOUT_MS`, default 5,000 ms), attribute every `ExternalConsentBridgeDecision` to its evaluated `Principal` so recipient and agent-owner decisions compare recency strictly against their own local preference (unconditionally inheriting owner external opt-outs and pending states), compare bridge recency against `max(ConsentAt, ConfirmedAt)` (allowing a strictly newer external `'Opted In'` to supersede a stale local `'Opted Out'`/`'Pending'` row while failing closed on equal/missing timestamps and never bypassing local `User Unsubscribe` suppressions), propagate qualifying external opt-in state (`ComplianceEvalContext.ExternalOptIn`) into `ConsentModel`, `TrackingConsent`, and `ConsentExpiry` rule drivers without fabricating double opt-in or consent-text evidence (so `RequireDoubleOptIn`, `ConsentEvidence`, and undated `ConsentExpiry` checks continue to fail closed), and fail closed (`Opted Out`) on evaluation timeouts or exceptions.

### AI Agent Endpoints

When a `MJ: Communication Endpoints` row has `EndpointKind = 'Agent'` and links an `OwnerPrincipalEntityID` + `OwnerPrincipalRecordID`:

- **URL-addressed endpoint normalization**: `NormalizeEndpointAddress` detects HTTP(S) URLs (and `Webhook`/`MCP`/`A2A`/`URL` channels) before phone-digit normalization, lowercasing scheme and authority while preserving path, query, and fragment casing, extracting `Domain`, and computing deterministic `ValueHash` digests across `Send`, `CheckComplianceGateBatch`, `CommsActivityWorker`, and `EraseEndpointPII` (returning `null` for malformed HTTP(S) URLs).
- **Opt-out, suppression, and regime inheritance**: `CommunicationSendService` batch-loads any `MJ: Communication Endpoints` entities omitted by custom `ResolveEndpoints` drivers (attaching `EndpointEntity` for downstream dual-format dispatch and preloading owner suppressions, preferences, and bridge decisions before gate evaluation). `ComplianceGate` partitions the owner principal's suppressions, local topic preferences, and external consent bridge decisions separately from the agent principal's so any local or external opt-out, pending double opt-in, consent expiry, or suppression on the human owner automatically blocks marketing/operational dispatches to the owner's agent endpoint without being overridden by the agent principal's local preference (and vice versa). When neither local preference row exists, a valid external bridge opt-in for the owner principal satisfies opt-in consent while remaining subject to `ConsentExpiry`. Inside compliance regime evaluation, `ComplianceGate` enforces `ConsentExpiryRuleDriver` (against local `OwnerPrincipalPreference` or external `OwnerExternalOptIn`) and direct `ExpiresAt <= Now` checks against `OwnerPrincipalPreference` unconditionally (even if the agent principal also carries its own unexpired preference row), and supplies `OwnerPrincipalPreference` as the effective `PrincipalPreference` to regime rule drivers (`ConsentModel`, `RequireDoubleOptIn`, `ConsentEvidence`, `ConsentExpiry`, `TrackingConsent`) when the agent principal has no preference row of its own. Every matching overridable `User Unsubscribe` suppression row is evaluated individually against its own target principal's resubscribe preference rather than stopping at the first matching row.
- **Dual-format and standalone payload dispatch**: Outgoing messages addressed to an agent endpoint preserve `CommunicationEndpointID` across deferred and scheduled dispatches (`ProcessDueScheduledLogs`), include `X-MJ-Endpoint-Kind: Agent` plus sanitized `X-MJ-Agent-Protocol` and `X-MJ-Agent-Schema` headers (rejecting control characters/CR/LF and overlong values with safe defaults), pass `MessagePayload.AgentPayload` in `ContextData.AgentPayload`, and support all payload/mode combinations:
  - **HTML dual-format (`PreferDualFormat !== false` with `HTMLBody`)**: embeds a `<script type="application/ld+json" data-mj-agent-payload="true">` structured payload block alongside the human-readable HTML body.
  - **Plain-text dual-format (`PreferDualFormat !== false` without `HTMLBody`)**: preserves non-empty human plain text alongside the appended serialized JSON envelope and verbatim compliance footer text.
  - **Standalone mode (`PreferDualFormat: false`, with or without `HTMLBody`)**: clears `HTMLBody`, strips any trailing compliance footer from `structuredEnvelope.text` so it is not duplicated, embeds required compliance metadata (`unsubscribeUrl`, `senderPostalAddress`) inside the JSON envelope, and preserves the verbatim compliance footer text after the envelope.
  - Only caller-explicit `AgentPayload.CorrelationData` is included in the outbound agent envelope; internal `CommunicationLog.CorrelationData` is never leaked externally.

### Direct sends can opt in to the suppression check

Direct `SendSingleMessage()` and `SendMessages()` calls are unchanged by default. Set `Message.CheckComplianceGate = true`
on a message, or `MJ_COMMS_COMPLIANCE_GATE=true` for the whole instance, to check the To, CC and BCC
addresses against endpoint status and active suppressions before the provider is called. The class is
`Message.MessageClass` (`Transactional` when absent), so a checked direct send is blocked by hard bounces, invalid
addresses and erased endpoints, and additionally by complaints, unsubscribes, admin blocks and policy
suppressions when the caller marks it `Operational` or `Marketing`. Suppressions on a principal that has used
the address (through `MJ: Communication Endpoint Principals`) count as well as suppressions on the address
itself. A blocked send returns `Success: false` and marks its log `Failed`. Addresses with no endpoint row are
always allowed.

## Dependencies

| Package | Purpose |
|---------|---------|
| `@memberjunction/communication-types` | Base engine, provider, and message types |
| `@memberjunction/core` | UserInfo, logging, metadata access |
| `@memberjunction/core-entities` | CommunicationRunEntity and related entities |
| `@memberjunction/global` | MJGlobal class factory for provider instantiation |
| `@memberjunction/templates` | Server-side template rendering engine |

## Development

```bash
npm run build    # Compile TypeScript
npm start        # Watch mode
```
