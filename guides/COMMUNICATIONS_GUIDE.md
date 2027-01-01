# Communications Guide

How MemberJunction decides whether a message may be sent, what it adds to the message, and what it does with
the bounces, complaints, opens, clicks and unsubscribes that come back. Read this before you send to people
outside your own organization, before you deploy the public `/comms` routes, and before you write a rule
driver, a principal driver, a suppression policy or provider support for delivery events.

The Communication framework provides a compliance-gated send pipeline (`Send`, `EvaluateEligibility`, `ResolveEndpoints`) on `CommunicationEngine` alongside the direct send path (`SendSingleMessage`, `SendMessages`, and `RunEntityCommunication`). Direct sends keep working as before; section 10 explains how they opt in to compliance gating.

| Package | Role |
|---|---|
| [`@memberjunction/communication-types`](../packages/Communication/base-types/README.md) | DTOs (`DispatchTypes.ts`), driver base classes (`DispatchDrivers.ts`), provider contract additions |
| [`@memberjunction/communication-engine`](../packages/Communication/engine/README.md) | `CommunicationEngine.Send()` / `EvaluateEligibility()`, the compliance gate, built-in rule drivers, the activity worker |
| [`@memberjunction/entity-communications-server`](../packages/Communication/entity-comm-server/README.md) | `TemplatedCommunicationService` (templated sends), opt-in compliance routing for `RunEntityCommunication()` |
| [`@memberjunction/communication-sendgrid`](../packages/Communication/providers/sendgrid/README.md) | Event Webhook parsing, sending-domain authentication, suppression removal |
| [`@memberjunction/communication-postmark`](../packages/Communication/providers/postmark/README.md) | Outbound sending, Event & Inbound Webhook parsing, sending-domain authentication, suppression removal |
| [`@memberjunction/server`](../packages/MJServer/README.md) | Public `/comms` routes, work-queue handlers, admin Remote Operations |
| [`@memberjunction/ng-communications`](../packages/Angular/Generic/communications/README.md) | `<mj-comms-preference-center>` component and custom element |
| [`@memberjunction/ng-dashboards`](../packages/Angular/Explorer/dashboards/README.md) | "Compliance & Admin" tab of the Communication application |

---

## 1. Data flow

```mermaid
flowchart TD
    A[Caller: CommunicationEngine.Send / TemplatedCommunicationService.RenderAndSend] --> B{More recipients than<br/>AsyncThreshold and a<br/>work-queue publisher?}
    B -- yes --> Q1[(comms.dispatch / comms.render)]
    Q1 --> W1[MJAPI work-queue host] --> C
    B -- no --> C[Resolve endpoints<br/>principal driver]
    C --> D[Compliance gate<br/>per recipient]
    D -- Blocked --> X[Outcome: Blocked]
    D -- Deferred or ScheduledAt --> P[Log saved Pending<br/>scheduled sweep sends later]
    D -- Allowed --> E[Write log, add footer,<br/>List-Unsubscribe, tracking]
    E --> F[Provider.SendSingleMessage]
    F --> G[Recipient mailbox]
    G -- provider webhook --> R[POST /comms/webhooks/sendgrid]
    G -- open, click, unsubscribe --> R2[GET /comms/open, /comms/click<br/>POST /comms/unsubscribe]
    R --> Q2[(comms.activity)]
    R2 --> Q2
    Q2 --> H[CommsActivityWorker]
    H --> I[Endpoint status, suppressions,<br/>principal preferences, consent audit log,<br/>activity rows]
    I -. read by the gate on the next send .-> D
```

1. **Send.** A caller passes an envelope (sender, channel, message class, optional preference), a payload and
   recipients. The engine checks the sender, the caller's permission to use it, the provider and, when the
   provider requires one, a verified sending domain.
2. **Gate.** Each recipient is resolved to an endpoint (one normalized address) and evaluated. The result is
   `Allowed`, `Blocked` or `Deferred`, plus the obligations the message must carry.
3. **Dispatch.** For allowed recipients the engine writes an `MJ: Communication Logs` row, appends the
   compliance footer, sets the unsubscribe headers, rewrites links and adds the open pixel as the obligations
   allow, and hands the message to the provider.
4. **Activity.** Provider webhooks and MJ's own open, click and unsubscribe routes publish onto the
   `comms.activity` work-queue topic. The worker correlates each event to its log, updates the endpoint's
   health, creates suppressions, records opt-outs, and writes an audit trail.
5. **Next send.** The gate reads those suppressions, endpoint statuses and preferences. Nothing else connects
   the two halves.

---

## 2. Entities

All names carry the `MJ: ` prefix. The generated classes in `packages/MJCoreEntities/src/generated/` are the
source of truth for fields and value lists.

| Entity | What a row is |
|---|---|
| `MJ: Communication Senders` | An identity messages are sent as: from address, postal address, jurisdiction, provider, credential, branding (`TemplateContext`), `EnforcementMode`. Senders form a tree through `ParentSenderID`. Exactly one active sender should have `IsDefault = 1`. |
| `MJ: Communication Sender Types` | A kind of sender, optionally with a `DriverClass` that supplies template data. |
| `MJ: Communication Sender Permissions` | Who may send as a sender (`View`, `Send`, `Manage`), by user or role; `AppliesToChildSenders` extends a grant down the tree. A sender chain with no permission rows is unrestricted. |
| `MJ: Communication Sending Domains` | A domain registered with a provider for SPF/DKIM, with its DNS records and `Status`. |
| `MJ: Communication Principals` | An entity whose records receive messages, with the `DriverClass` and `Configuration` used to read their addresses and attributes. |
| `MJ: Communication Endpoints` | One address on one channel: `NormalizedValue`, `ValueHash` (SHA-256), `Status`, bounce counters and last-activity timestamps. |
| `MJ: Communication Endpoint Principals` | Which principal records share an endpoint. |
| `MJ: Communication Preferences` | A topic a recipient can opt in to or out of, with its `MessageClass` and `DefaultState`. |
| `MJ: Communication Principal Preferences` | One principal's state for one preference (`Opted In`, `Opted Out`, `Pending`) and the evidence of consent. |
| `MJ: Communication Suppressions` | A reason not to send: scoped to an endpoint and/or a principal, optionally to a sender, a preference and a channel. |
| `MJ: Communication Suppression Policies` | An automated rule that creates suppressions from activity, with a `DriverClass` and `Parameters`. |
| `MJ: Communication Consent Audit Logs` | Append-only history of every suppression and preference change. The database enforces it: the trigger `trgCommunicationConsentAuditLog_AppendOnly` refuses every update and every delete, through MJ or raw SQL. The one exception is `spDeleteEntityWithCoreDependencies`, which removes the audit rows of the preferences and principal-only suppressions it deletes when their entity is deleted (section 7). |
| `MJ: Communication Activities` | One delivery or engagement event. |
| `MJ: Communication Provider Events` | Provider event IDs already processed (the deduplication ledger). |
| `MJ: Communication Run Chunks` | One row per finished chunk of a chunked run; the run ends when its `ChunkCount` chunks are recorded. |
| `MJ: Jurisdictions`, `MJ: Jurisdiction Members` | Countries, subdivisions and groups (`EU`, `EEA`), and which jurisdictions belong to which group. |
| `MJ: Communication Compliance Regimes` | A body of rules (CAN-SPAM, GDPR, ...) with how it applies (`AppliesBy`) and whether it applies when the jurisdiction is unknown. |
| `MJ: Communication Compliance Regime Jurisdictions` | The jurisdictions a regime is attached to. |
| `MJ: Communication Compliance Rule Types` | A kind of rule, with the `DriverClass` that evaluates it and a `ParameterSchema`. |
| `MJ: Communication Compliance Regime Rules` | One rule of one regime: rule type, optional channel and message class, JSON `Parameters`. |

The compliance schema also adds columns to existing entities: `MJ: Communication Logs` gains the sender, preference, endpoint,
principal (`EntityID`/`RecordID`), `RecipientAddress`, `MessageClass`, `ScheduledAt`, `UnsubscribeToken`, `TrackingToken`,
`ProviderMessageID`, `CorrelationData` and `ComplianceDecision`; `MJ: Communication Providers` gains
`RequireVerifiedDomain`.

Record Changes tracking is off for activities, provider events and endpoints: they are high-volume and the
activity rows are themselves the history.

---

## 3. Message classes

Every send declares a `MessageClass`. It is the main switch for how strictly the send is gated.

| Class | Use for | How the gate treats it |
|---|---|---|
| `Transactional` | Messages the recipient needs: receipts, password resets, security notices | The built-in rule drivers let it through. Only `Hard Bounce` and `Invalid Address` suppressions apply, plus any suppression scoped to the envelope's preference. Still blocked by a `Hard Bounced`, `Invalid` or `Erased` endpoint, and by an opt-out of the envelope's preference when one is named. |
| `Operational` | Service messages that are useful but not required | Non-transactional: every suppression reason applies, and so do quiet hours, consent and sender-identification rules that match its class. |
| `Marketing` | Promotional content | As `Operational`. The seeded regimes attach all of their rules to this class. |

**A `Marketing` message must be sent under a preference** (`Envelope.PreferenceID`). The preference is the topic
the recipient opts in to or out of, and it is what the one-click unsubscribe header and the preference page act
on: unsubscribing from a message opts the recipient out of the preference it was sent under. A `Marketing`
message with no preference is blocked with `PreferenceRequired`, in every enforcement mode. `Operational` and
`Transactional` messages do not need one.

The classes are ordered `Transactional` < `Operational` < `Marketing`. An envelope may not use a class less
strict than its preference's class: sending a `Marketing` preference as `Transactional` is blocked with
`MessageClassMismatch`.

---

## 4. The compliance gate

`ComplianceGate.Evaluate()` is synchronous and does no I/O. It evaluates one recipient in this order; the first
block wins.

1. **Endpoint status.** `Hard Bounced`, `Invalid` and `Erased` block every class. `Complained` blocks
   non-transactional sends.
2. **Suppressions.** A suppression applies when it is `Active`, not expired, matches the endpoint or the
   principal, and its sender (if any) is the sender or one of its ancestors, its channel (if any) is the
   envelope's channel, and its preference (if any) is the envelope's preference. `Hard Bounce` and
   `Invalid Address` cover every class; `Spam Complaint` and `Admin Block` cover non-transactional sends;
   `User Unsubscribe` and `Policy` cover non-transactional sends, or every class when scoped to a preference.
3. **Regimes.** The gate expands the recipient's and sender's jurisdictions through their groups, selects the
   active regimes that apply, groups their rules by rule type, merges each group to its strictest form, and
   evaluates it. Rules contribute blocks, a quiet-hours deferral, and obligations.
4. **Preference.** Runs only when the envelope names a preference. A disabled preference, a class mismatch, an
   `Opted Out` or (for non-transactional sends) `Pending` principal preference, or a preference whose
   `DefaultState` is `Opted Out` with no opt-in on record blocks the send.
5. **Quiet hours.** A deferral from step 3 becomes `Deferred` with a `DeferUntil` time.

An unsubscribe-all (a `User Unsubscribe` suppression with no preference) can be overridden by a later opt-in to
the envelope's preference, but only if that opt-in is newer than the suppression, came from a `Signup Form` or
the `Preference Center`, and is either a `Double` opt-in or linked to a log. The audit snapshot then records
`OverrideApplied: 'OptionB:PreferenceResubscribe'`.

### Reasons

`BlockedRecipient.Reason` and `SendRecipientOutcome.Reason` take these values:

| Reason | Meaning |
|---|---|
| `SenderNotFound` | No active sender matched the envelope (and no default sender exists). |
| `PrincipalIneligible` | The entity's `BaseCommunicationPrincipal.CheckEligibility` hook returned `Eligible: false` for the recipient (or an `Agent` endpoint's `OwnerPrincipal`). Applied in every enforcement mode (`Enforce`, `Shadow`, `Off`) before endpoint creation, consent bridges, or gate rules. |
| `PrincipalEligibilityError` | The entity's `CheckEligibility` hook threw, returned a non-`Map` or malformed decision, or named a custom `DriverClass` not registered in this process. Direct `EvaluateEligibility` calls isolate the failure to the affected entity group; `Send()`, `TemplatedCommunicationService.RenderAndSend()`, and `SendToAudience()` throw `PrincipalEligibilityCheckError` for the batch so work-queue chunks retry instead of dropping messages; `ProcessDueScheduledLogs` marks the message `Failed`, keeps its content (`DeferredPayload`), and does not retry it (matching any other error thrown during a sweep), while unregistered `Agent` owner drivers remain `Pending` with `ScheduledAt` pushed forward. |
| `NoEndpoint`, `EndpointNotFound` | No address could be resolved for the recipient. |
| `Hard Bounce`, `Invalid Address`, `Spam Complaint`, `Admin Block`, `User Unsubscribe`, `Policy` | The endpoint's status or a suppression with this reason. |
| `Erased` | The endpoint was erased. |
| `ComplianceRegime` | A rule driver failed the send; `Detail` has its explanation. Also returned when a rule's driver class cannot be loaded or its `Parameters` are not a JSON object (the gate fails closed). |
| `PreferenceRequired` | A `Marketing` message was sent with no `Envelope.PreferenceID`. Not waived by `Shadow` or `Off`. |
| `PreferenceDisabled`, `MessageClassMismatch`, `DoubleOptInPending`, `OptedOut` | Preference step. |
| `QuietHours` | Deferral (any rule that returns `Decision: 'Deferred'` is reported under this reason). |
| `ObligationValidationFailed` | The final body lacked a required unsubscribe link or postal address (dispatch-time check, `Enforce` mode only). |

### Enforcement mode

`MJ: Communication Senders`.`EnforcementMode` controls what happens to a block or deferral. A sender with no
value uses `CommunicationDispatchConfig.InstanceEnforcementMode`, then `Enforce`.

| Mode | Effect |
|---|---|
| `Enforce` | Decisions are applied. |
| `Shadow` | The message is sent. The gate's own result keeps the reason and a `Shadow mode: would have ...` detail, which the gate simulator shows; `Send()` and `EvaluateEligibility()` report the recipient as sendable and do not return or store that reason. |
| `Off` | The message is sent with no reason recorded. |

`Hard Bounce`, `Invalid Address`, `Erased`, `PreferenceRequired`, and `PrincipalIneligible` blocks are applied in every mode.

### What the dispatcher adds

Given the gate's obligations, the dispatcher:

- appends a compliance footer (`<div data-mj-compliance-footer="true">`) containing the sender's postal address
  and an unsubscribe link, when either is required;
- sets `List-Unsubscribe: <.../comms/unsubscribe/<token>>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
  when the one-click header is required, which is always the case for a `Marketing` email. A recipient who uses
  it is opted out of the preference the message was sent under;
- rewrites `http(s)` links in the HTML body to `/comms/click/<token>?u=...&sig=...` when click tracking is
  allowed, the envelope did not set `TrackClicks: false`, and an HMAC secret is configured (the unsubscribe and
  preference-center links are never rewritten, and neither is a link whose tracked form would be longer than
  2,000 characters);
- adds a 1x1 image pointing at `/comms/open/<token>.gif?sig=...` when open tracking is allowed and the envelope
  did not set `TrackOpens: false` (the signature is left off when no HMAC secret is configured);
- tells the provider to turn its own open and click tracking off (`Message.DisableProviderTracking`) and passes
  the log ID for webhook correlation (`Message.CorrelationLogID`).

The sender address, recipient address, unsubscribe headers, footer and log ID are frozen before principal hooks
run and checked afterwards; a hook cannot change them.

---

## 5. Jurisdictions, regimes and rule types

These are metadata, synced from `metadata/` with `mj sync push`:

| Folder | Seeds |
|---|---|
| `metadata/jurisdictions`, `metadata/jurisdiction-members` | 41 jurisdictions: countries, a few subdivisions (`US-CA`, `CA-QC`, ...), and the `EU` and `EEA` groups with their members |
| `metadata/communication-compliance-rule-types` | The nine rule types below, each with a JSON Schema for its parameters |
| `metadata/communication-compliance-regimes` | CAN-SPAM, GDPR, UK GDPR, CASL, TCPA, CCPA, with their jurisdictions and rules |
| `metadata/communication-principals` | `MJ: Users` as a principal |
| `metadata/entity-communication-message-types` | The address mapping for that principal: `MJ: Users`, `Email` channel, read from the `Email` field |
| `metadata/communication-sender-types`, `metadata/communication-senders` | The `Company` sender type and a `Default Organization` sender (`IsDefault = 1`) |
| `metadata/communication-preferences` | `General updates` (`Marketing`, default `Opted In`) |
| `metadata/communication-suppression-policies` | `SoftBounceThresholdPolicy` |
| `metadata/work-queue-topics`, `metadata/work-queue-subscriptions` | The three `comms.*` topics and their workers |
| `metadata/authorizations`, `metadata/authorization-roles` | `Communications: Admin`, granted to the `Developer` role |

**Every seeded regime ships with `Status = 'Disabled'`.** Until you enable the regimes that apply to you, the
gate enforces endpoint status, suppressions and preferences only. No unsubscribe footer or postal address is
added to any message, and open and click tracking stay allowed. The one exception is the one-click unsubscribe
header: every `Marketing` email carries `List-Unsubscribe` and `List-Unsubscribe-Post`, with or without a
regime, because mailbox providers require it (RFC 8058) wherever the sender and recipient are. A regime can add
obligations to that; it cannot remove it. The seeded regimes are a starting point, not legal advice: review each rule with counsel before
enabling it. Fill in the default sender's `FromEmail`, `PostalAddress` and `JurisdictionID` first; a regime
that requires a postal address blocks marketing sends from a sender that has none.

### How a regime is selected

A regime applies to a send when it is `Active` and the side named by `AppliesBy` (`Recipient`, `Sender`, or
`Recipient or Sender`) has a jurisdiction, or a group containing it, attached to the regime. When that side's
jurisdiction is unknown, the regime applies if `AppliesWhenJurisdictionUnknown` is set. All seeded regimes set
it, so an unknown recipient is treated under every enabled regime: the strictest reading.

A rule of an applicable regime is used when its channel (`BaseMessageTypeID`) and `MessageClass` match the
envelope; a rule with either left empty matches all.

### Built-in rule types

When several regimes define the same rule type, the driver merges their parameters to the strictest value.
Parameter keys are accepted in camelCase or PascalCase.

| Rule type (`Name`) | Parameters | Strictest merge | Effect |
|---|---|---|---|
| `ConsentModel` | `model`: `opt-in` \| `opt-out`; `softOptIn`: boolean | `opt-in` wins; soft opt-in only if every opt-in regime allows it | Under `opt-in`, blocks non-transactional sends unless the principal is `Opted In`, or soft opt-in is allowed and the principal is an existing customer with no choice on record. |
| `RequireDoubleOptIn` | `required`: boolean | `true` wins | Blocks non-transactional sends unless the principal preference is `Opted In` with `OptInMethod = 'Double'`. |
| `ConsentEvidence` | `requireSource`, `requireTimestamp`, `requireConsentText`: boolean | `true` wins per field | Blocks non-transactional sends when the named evidence is missing from the principal preference. |
| `ConsentExpiry` | `maxDays`: number; `impliedOnly`: boolean | Shortest `maxDays`; `impliedOnly` only if every regime sets it | Blocks when the preference's `ExpiresAt` has passed or `ConsentAt + maxDays` has passed. |
| `UnsubscribeMechanism` | `oneClickHeader`, `footerLink`: `required` \| `optional` \| `none` | `required` > `optional` > `none` | Sets the one-click header and footer link obligations. Never blocks. A `Marketing` email keeps the header whatever the rule says. |
| `UnsubscribeHonorWindow` | `maxHours`: number | Shortest | Recorded in the audit snapshot only. The CAN-SPAM and CASL seeds use 240 hours (10 calendar days), stricter than the statutes' 10 business days. |
| `SenderIdentification` | `requirePostalAddress`, `requireSenderName`: boolean | `true` wins | Blocks non-transactional sends from a sender missing the address or name; sets the postal address obligation. |
| `QuietHours` | `windows`: `[{ startHour, endHour }]` (local hours 0-23, may wrap midnight) | Union of windows | Defers non-transactional sends to the next hour outside every window. The time zone is the principal's, else the recipient jurisdiction's, else the sender's `Configuration.timezone`, else UTC. |
| `TrackingConsent` | `openPixel`, `clickTracking`: `allowed` \| `consent-required` \| `prohibited` (or `requireConsentForOpenPixel` / `requireConsentForClickTracking`: boolean) | `prohibited` > `consent-required` > `allowed` | Sets `AllowOpenPixel` and `AllowClickTracking`. Never blocks. |

The gate also reads the merged `ConsentModel` result by that exact rule type name in its preference step, so
keep the name if you replace the driver.

---

## 6. Sending

### Direct send

```typescript
import { CommunicationEngine } from '@memberjunction/communication-engine';
import type { SendToPrincipalsParams } from '@memberjunction/communication-types';

await CommunicationEngine.Instance.Config(false, contextUser);

const params: SendToPrincipalsParams = {
    Envelope: {
        // SenderID omitted: the active sender with IsDefault = 1
        ChannelID: emailChannelID,          // MJ: Communication Base Message Types ID
        MessageClass: 'Marketing',
        PreferenceID: newsletterPreferenceID,
    },
    Payload: {
        Subject: 'October newsletter',
        HTMLBody: '<p>Hello</p>',
        Body: 'Hello',
    },
    Recipients: [
        { Principal: { EntityID: contactsEntityID, RecordID: contactID } },
        { Endpoint: { CommunicationEndpointID: knownEndpointID } },
    ],
};

const result = await CommunicationEngine.Instance.Send(params, contextUser);
if (!result.Success) {
    throw new Error(result.ErrorMessage);          // the send could not start
}
for (const outcome of result.Outcomes ?? []) {     // present for inline sends
    console.log(outcome.Status, outcome.Reason, outcome.Detail);
}
```

`Success` is `false` only when the send could not start. A recipient that is blocked or whose provider call
fails is reported in `Outcomes` and the counts, not in `Success`.

A send with more recipients than `AsyncThreshold` (default 100) is split into `comms.dispatch` work items of
`ChunkSize` recipients (default 50) when a work-queue publisher is configured. The result then has
`IsAsyncRun: true` and no `Outcomes`; read the run's `MJ: Communication Logs` rows for per-recipient results.
Those rows cover only recipients that reached a log row: a recipient blocked by the compliance gate
(`NoEndpoint`, `EndpointNotFound`, a suppression or a consent rule) is never logged, so it is invisible in an
async run (see [section 16.3](#163-audience-sends-sendtoaudience) for the full list and how to account for it).

### Check before sending

```typescript
const eligibility = await CommunicationEngine.Instance.EvaluateEligibility(
    { Envelope: params.Envelope, Recipients: params.Recipients },
    contextUser,
);
// eligibility.Sendable[i].Obligations, eligibility.Blocked[i].Reason
```

Nothing is sent and no log is written. Endpoint rows may be created, because resolving a principal's address
registers it.

### Templated send

```typescript
import { TemplatedCommunicationService } from '@memberjunction/entity-communications-server';

const result = await TemplatedCommunicationService.Instance.RenderAndSend(
    {
        Envelope: params.Envelope,
        EntityID: contactsEntityID,
        Recipients: [{ Principal: { EntityID: contactsEntityID, RecordID: contactID } }],
        Templates: { SubjectTemplateID: subjectID, HTMLBodyTemplateID: htmlID },
        AutoAppendComplianceFooter: true,
    },
    contextUser,
);
```

Eligibility is evaluated before anything is rendered, so no template data is loaded for a blocked recipient.
Templates receive `Sender` (the sender's merged `TemplateContext`), `Recipient` (the record's data, the
principal attributes and `Endpoint`) and `Comms.Obligations`, in addition to their own parameters.
`Comms.Obligations.UnsubscribeURL` is empty at render time, because each recipient's unsubscribe link is created
with its log at dispatch. Templates do not need to render the link: the dispatcher appends the compliance footer
after rendering whenever the gate requires it.

### Delivery guarantee: a missed message or a duplicate

Every send records a log before it calls the provider. If the worker dies, or saving the log fails after
the provider accepted the message, the log is left `In-Progress` with no `ProviderMessageID`, and nobody
knows whether the message went out. There are only two safe answers, and you choose one:

| `DeliveryGuarantee` | When a log is stuck `In-Progress` for over 15 minutes | Risk you accept |
|---|---|---|
| **`At Most Once`** (default) | Reported `Failed` with reason `OutcomeUnknown`. Never resent. | **A recipient may miss the message.** |
| **`At Least Once`** | Reclaimed and sent again. | **A recipient may get the message twice.** |

Pick `At Most Once` for anything where a duplicate is worse than a gap: invoices, payment notices,
marketing. Pick `At Least Once` where a gap is worse than a duplicate: password resets, security alerts,
one-time codes.

Set it at whichever level fits; the most specific one wins:

1. `Envelope.DeliveryGuarantee`, for one send.
2. `MJ: Communication Runs`.`DeliveryGuarantee`, for every send in a run (a chunked send stores the
   envelope's value on its run).
3. `MJ: Communication Senders`.`DeliveryGuarantee`, then each ancestor sender's, nearest first.
4. `MJ: Communication Providers`.`DeliveryGuarantee`, which is never empty and defaults to `At Most Once`.

If the setting cannot be read, `At Most Once` is used, because it never sends twice. Either way, two
workers never send the same run and endpoint at the same moment: each log is claimed with one conditional
`UPDATE` before the provider call.

### Scheduling and deferral

A recipient deferred by quiet hours, or any recipient when `Envelope.ScheduledAt` is in the future, is stored
as a `Pending` log with its rendered message in `DeferredPayload`, which is cleared once it is sent. `CommunicationEngine.StartScheduledDeferralSweep()` (started by MJAPI,
every 60 seconds) picks up due logs, evaluates them again, and sends, fails or re-defers each one.

---

## 7. Activity, suppression and consent

`CommsActivityWorker.ProcessActivityBatch()` applies `NormalizedActivityEvent`s:

| Event | Endpoint | Suppression / consent |
|---|---|---|
| `Delivered` | Sets `LastDeliveredAt`; resets `SoftBounceCount` and returns a `Soft Bouncing` endpoint to `Active` | - |
| `Soft Bounce` | Increments `SoftBounceCount`; `Active` becomes `Soft Bouncing` | Suppression policies run (see below) |
| `Hard Bounce` | `Hard Bounced` | `Hard Bounce` suppression, all senders |
| `Dropped` | By drop reason: `Invalid`, `Hard Bounced` or `Complained` | `Invalid Address` / `Hard Bounce` (all senders), `User Unsubscribe` / `Spam Complaint` (this sender). Other drop reasons are only recorded. |
| `Spam Complaint` | `Complained` | `Spam Complaint` suppression for the sender |
| `Unsubscribed` | - | With a principal and a preference on the log: the principal preference becomes `Opted Out` and a suppression scoped to that preference is created. With a principal and no preference: a sender-scoped unsubscribe-all. With no principal: an endpoint suppression. |
| `Opened`, `Clicked` | Sets `LastEngagedAt`, unless the event is a machine event | - |

Every suppression and preference change appends an `MJ: Communication Consent Audit Logs` row. Events carrying a
`ProviderEventID` are processed at most once per provider. Opens and clicks from mail proxies and link scanners
(Apple Mail Privacy Protection, Google image proxy, Microsoft SafeLinks, Proofpoint, Barracuda) are flagged
`IsMachineEvent` and do not count as engagement.

The seeded `SoftBounceThresholdPolicy` creates a `Policy` suppression that expires after `cooldownDays`
(default 30) once an endpoint's `SoftBounceCount` reaches `threshold` (default 5).

**Erasure.** `CommsActivityWorker.EraseEndpointPII(endpointIdOrAddress, channelID, contextUser)` marks the
endpoint `Erased`, removes its address while keeping the hash, clears the address on its logs and the IP
address, user agent and raw payload on its activity rows. Suppressions are kept, so an erased address stays
suppressed if it is ever supplied again. The consent audit log is not changed.

**Removing an entity.** When CodeGen removes an entity with `spDeleteEntityWithCoreDependencies`, the
principals, endpoint links and principal preferences of its records are deleted, and so are principal-only
suppressions, with the consent audit rows that reference them. A suppression that also names an endpoint (a
hard bounce or complaint recorded against a principal) is kept with its principal link cleared, so the address
stays blocked, and its audit rows are kept.

---

## 8. Public routes

`MountPublicCoreRoutes` mounts the router from `CreateCommsWebhookHandler()` at `ApiRoute('/comms')`, before the
authentication middleware. No route requires a signed-in user; each checks its own capability. `/comms` is a
reserved root that server extensions cannot claim.

| Route | Capability | What it does |
|---|---|---|
| `POST /comms/webhooks/sendgrid/:credentialId`<br/>`POST /comms/webhooks/sendgrid` | SendGrid ECDSA signature over the raw body, within a 10-minute replay window | Publishes the batch to `comms.activity`. `202` on success, `401` on a missing key or bad signature, `503` when the queue rejects it. |
| `GET /comms/open/:token.gif?sig=<hmac>` | HMAC-SHA256 over `token:open`. Without a valid `sig`, the `TrackingToken` of an existing log | Records an `Opened` event. Always answers with a 1x1 GIF, whatever the signature. |
| `GET /comms/click/:token?u=<url>&sig=<hmac>` | HMAC-SHA256 over `token:url` | Records a `Clicked` event and redirects to `u`. `400` when the signature does not verify, so the route cannot be used as an open redirect. |
| `POST /comms/unsubscribe/:token`<br/>`POST /comms/unsubscribe` | `UnsubscribeToken` (UUID v4) of an existing log | RFC 8058 one-click target. Publishes an `Unsubscribed` event. |
| `GET /comms/unsubscribe/:token` | `UnsubscribeToken` | Redirects to the sender's `PreferenceCenterURL` with `?token=`, or to `/comms/preferences/:token`. |
| `GET /comms/preferences/:token` | `UnsubscribeToken` | The preference center page, or its data as JSON when the request asks for `application/json`. |
| `POST /comms/preferences/:token` | `UnsubscribeToken` | Saves choices (`{ Preferences: [{ PreferenceID, State }] }`) or `{ UnsubscribeAll: true }`. Written immediately, not through the queue. |
| `GET /comms/confirm/:token`<br/>`POST /comms/confirm/:token` | `ConfirmationToken` of a principal preference | `GET` renders a page with a button; only `POST` confirms, so a link scanner that prefetches the link cannot confirm an opt-in. |
| `GET /comms/preferences-element.js` | none | Serves the preference center custom element bundle, or `404` when it is not built. |

The two webhook URLs differ in where the verification key comes from: with `:credentialId`, from that
`MJ: Credentials` row's `webhookVerificationKey` value (the credential's type or name must contain "sendgrid");
without it, from `COMMUNICATION_VENDOR_WEBHOOK_KEY__SENDGRID`. Use the credential form when more than one
SendGrid account posts to the same MJAPI.

Preference pages are served with a per-response CSP nonce, `frame-ancestors 'none'` and `Cache-Control: no-store`.

### Open and click hits do no database work on the request

A mail scanner can follow every link in a message, so these two routes are the busiest in the package. They
are built to answer without touching the database:

1. The route checks the signature. That is the whole capability: a request that passes is a link or pixel this
   system issued for that tracking token. Nothing is looked up.
2. The hit goes into an in-memory buffer and the route answers.
3. The buffer publishes what it holds to `comms.activity` in one call, one second later or as soon as 500 hits
   are waiting.
4. The `comms.activity` worker matches the tracking token to a message. A hit whose token matches no message
   (the message was deleted, for example) is dropped there: it is not recorded and not retried.

Two consequences to know about:

- **Hits can be lost.** A hit still in the buffer when the process dies is gone, and a batch the queue refuses
  is dropped, not retried. A graceful shutdown publishes what is held. Open and click counts are statistics;
  unsubscribes and provider webhooks never go through the buffer and are published before the route answers.
- **An open pixel with no valid signature is still looked up.** Mail sent before pixels were signed, or with no
  HMAC secret configured, carries a bare `/comms/open/<token>.gif`. Nothing but a read of
  `MJ: Communication Logs` can tell that from a guessed token, so that one request still costs a read. A
  request whose `sig` does not verify is handled the same way: it is never an error and never a shortcut.

The buffer is `CommsTrackingEventBuffer` in `@memberjunction/server`. A host that mounts
`CreateCommsWebhookHandler` itself can tune it with `TrackingBuffer` (`FlushIntervalMs`, `MaxBatchSize`,
`MaxBufferedEvents`) or pass its own as `TrackingEventBuffer`.

### Preference center

`GET /comms/preferences/:token` renders `<mj-comms-preference-center>` when the element bundle is available
(`MJ_COMMS_PREFERENCE_ELEMENT_SRC`, or the built `@memberjunction/ng-communications` package), and otherwise a
built-in page with the same functions, so footer links always work. The page lists the sender's active,
user-visible preferences (and those not tied to a sender) with the recipient's state. Per-preference choices
need the token's log to identify a single principal; an address shared by several records can only use
"unsubscribe from all".

### Double opt-in

Call `CommunicationEngine.Instance.InitiateDoubleOptIn(params, contextUser)` (or `RecordPublicConsent` with `RequireDoubleOptIn: true`) to create or update a `Pending` principal preference with `OptInMethod = 'Double'`, generate a single-use UUID v4 `ConfirmationToken` (and optional `ConfirmationURL`), and write a `MJ: Communication Consent Audit Logs` entry. Send the confirmation message (as a `Transactional` message linking to `/comms/confirm/<token>`) through `CommunicationEngine`; `POST /comms/confirm/:token` then moves the `Pending` preference to `Opted In` and records `ConfirmedAt` and its confirmation audit entry.

---

## 9. Administration

The Communication application's **Compliance & Admin** tab (`CommunicationComplianceAdminResource`) manages
senders and permissions, sending domains, regimes and jurisdictions, policies and principals, endpoints and
suppressions, and includes a gate simulator.

Operations that need the server are [Remote Operations](REMOTE_OPERATIONS_GUIDE.md) in the `Communications`
category, implemented in `packages/MJServer/src/operations/CommsAdminOperations.ts`:

| Operation key | Purpose |
|---|---|
| `Communications.SimulateComplianceGate` | Runs the gate for a sender, optional principal record, preference, message class and jurisdiction, and returns the full result. Sends nothing. |
| `Communications.CreateSendingDomain` | Registers a sending domain with its provider and stores the DNS records to publish. |
| `Communications.VerifySendingDomain` | Asks the provider to validate the DNS records, stores the per-record results, and sets the status to `Verified`, `Pending` or `Failed`. |
| `Communications.DeleteSendingDomain` | Removes the registration from the provider and marks the row `Revoked`. |
| `Communications.RevokeSuppression` | Revokes a suppression, writes the audit entry, clears the matching suppression at the provider when it supports that, and returns the endpoint to `Active` when no active suppression remains. |
| `Communications.BlockEndpoint` | Creates an `Admin Block` suppression for an endpoint. An address has at most one active Admin Block (a filtered unique index enforces it); blocking an already-blocked address returns the existing block. |

Each requires the caller to be an Owner or to hold the **`Communications: Admin`** authorization.

A provider with `RequireVerifiedDomain = 1` refuses to send unless a `Verified` sending-domain row exists for
the sender's `SendingDomain`, provider and credential.

---

## 10. Direct send behavior and opt-in compliance routing

**Direct sends are unchanged unless you opt in.** `CommunicationEngine.SendSingleMessage()` and `SendMessages()`
call the provider directly as before. Two switches turn on a check against endpoint status and active suppression data:

- per message, `Message.CheckComplianceGate = true`;
- for the whole instance, the environment variable `MJ_COMMS_COMPLIANCE_GATE=true`.

With either set, the To, CC and BCC addresses are checked against endpoint status and active suppressions before
the provider is called. The class is `Message.MessageClass`, defaulting to `Transactional`, so a direct send that
does not set one is blocked only by hard bounces, invalid addresses and erased endpoints. An address MJ has
never seen is always allowed. A blocked direct send returns `Success: false` with the reason in `Error` and marks
its log `Failed`. Regimes, preferences, footers and tracking are never applied to direct sends.

`RunEntityCommunication()` sets `MessageClass = 'Operational'` on direct sends unless the message already carries
one. So when the check is on, entity communications are also stopped by complaints, unsubscribes, admin blocks
and policy suppressions.

**Opting in to the compliance pipeline.** Set `EntityCommunicationParams.UseCompliancePipeline = true` (or `Message.ContextData.UseCompliancePipeline = true`) to
route `RunEntityCommunication()` through the full compliance-gated send pipeline:

- the default sender, `MessageClass = 'Operational'`, no preference, the channel of the entity message type and
  the provider named in the params;
- each record becomes a principal (`EntityID` + primary key) with its address as the endpoint;
- templated messages go through `TemplatedCommunicationService` with the compliance footer appended; untemplated
  messages go straight to `CommunicationEngine.Send()`;
- the result keeps the `EntityCommunicationResult` shape, with blocked and deferred recipients reported as
  skipped items.

The opt-in is ignored, and the direct send path used, when the message sets `From`, CC or BCC recipients, or combines a
literal `Subject` with a body template: the compliance pipeline takes the from address from the sender and sends one message per
recipient. `UseCompliancePipeline` defaults to `false`.

---

## 11. Deployment requirements

| Requirement | Why | What happens without it |
|---|---|---|
| Migration `V202611231029__v6.3.x__Communications_V2_Schema.sql` applied, CodeGen run, `mj sync push` run | Tables, generated entities, and the metadata in section 5 | The engine fails to load its metadata. |
| A public URL: `MJAPI_PUBLIC_URL` (and `MJAPI_BASE_PATH` when a proxy forwards a prefix) | Unsubscribe, open and click links in emails are built from `ApiRoute('/comms', { absolute: true })` | Links point at the internal host and port and do not work for recipients. |
| `/comms/*` reachable from the internet, without authentication | Recipients' mail clients and the provider call it | Unsubscribes, tracking and webhooks fail. |
| `MJ_COMMS_HMAC_SECRET`, identical on every MJAPI instance | Signs and verifies click links and open pixels | Links are not rewritten and `/comms/click` answers `400`; open pixels are unsigned and each open costs a database read. |
| The provider's webhook verification key | Authenticates delivery events | `/comms/webhooks/sendgrid` answers `401`; bounces and complaints never reach MJ. |
| Work queue enabled (`workQueue.enabled`, on by default) and at least one MJAPI instance whose server role runs background workers (`all` or `worker`) | `comms.dispatch`, `comms.render` and `comms.activity` are consumed by the work-queue host | With `workQueue.enabled: false`, sends of any size run inline in the calling process. The public routes still publish to `comms.activity`; with no instance consuming it, bounces, complaints, unsubscribes, opens and clicks wait in the queue and no suppression is created. A rejected publish answers `503` for webhooks and unsubscribes; opens and clicks are dropped. |
| A default sender with `FromEmail` set | The envelope's sender supplies the from address | `Send()` fails with `Sender not found`, or sends with an empty from address. |
| A provider on the sender (`CommunicationProviderID`), or `Envelope.ProviderID` on each send | Chooses which provider delivers | The send uses the first provider the engine has loaded, whichever that is. |
| A `MJ: Communication Provider Message Types` row for that provider and channel | Tells the dispatcher how the provider sends on the channel | The recipient fails with `MissingProviderMessageType`. |
| For each principal entity: a `MJ: Entity Communication Message Types` row per channel, with at least one `MJ: Entity Communication Fields` row naming the address field | This is how a record's address is found | The recipient is blocked with `NoEndpoint`. Seeded for `MJ: Users` and `Email` only. |
| The provider configured to post events to `/comms/webhooks/...`, and its own unsubscribe handling left off | MJ owns suppression | Provider and MJ suppression lists diverge. |

The work-queue handlers run as the work-queue system user (`workQueue.systemUserEmail`), and the scheduled
sweep as the engine's context user. API-only instances still publish to the queue; only worker instances
consume it. The scheduled sweep is started on every MJAPI instance.

### Minimum setup to send one email

A new installation can evaluate the gate straight away, but it cannot send until each of these is in place.
They are listed in the order a send needs them.

1. **A sender.** `Default Organization` is seeded and is the default. Set its `FromEmail` and `FromName`.
2. **A provider on the sender.** Set the sender's `CommunicationProviderID`. The provider's `Status` must be
   `Active`. Leave `CredentialID` empty to use the provider's environment credentials, or point it at an
   `MJ: Credentials` row.
3. **A provider message type for the channel.** The provider needs a `MJ: Communication Provider Message Types`
   row for `Email`. SendGrid and Microsoft Graph have one; a provider you add yourself does not.
4. **An address mapping for the recipient's entity.** A `MJ: Entity Communication Message Types` row for the
   entity and the `Email` channel, with a `MJ: Entity Communication Fields` row naming the field that holds the
   address. `MJ: Users` is seeded. Every other principal entity (contacts, members, customers) needs its own,
   along with a `MJ: Communication Principals` row.
5. **A recipient that is a principal record**, as `{ Principal: { EntityID, RecordID } }`. Resolving a principal
   is what registers its address as an endpoint. A recipient given only as `{ Endpoint: { Address } }` is
   matched against endpoints that already exist and is blocked with `NoEndpoint` when the address is new.
6. **A preference, for `Marketing`.** A `Marketing` message must name one in `Envelope.PreferenceID`.
   `General updates` is seeded for the default sender; define your own topics alongside it.
7. **Something that calls `Send`.** There is no screen for it. Call `CommunicationEngine.Instance.Send()` on the
   server, or use `RunEntityCommunication` with `UseCompliancePipeline = true`.

For links in the message to work, also set `MJAPI_PUBLIC_URL` and `MJ_COMMS_HMAC_SECRET` from the table above.

To try this without a mail service, use the `Local JSON Mock` provider: set its `Status` to `Active`, add its
`Email` provider message type, set `MJ_MOCK_COMM_DIR` to a writable folder, and make it the sender's provider.
Each message is written to a JSON file per mailbox in that folder.

---

## 12. Configuration reference

### Environment variables

| Variable | Read by | Required | Default | Purpose and notes |
|---|---|---|---|---|
| `MJ_COMMS_HMAC_SECRET` | MJAPI (`ConfigureCommsWorkQueue`, `/comms/click`), `CommunicationSendService` | For click tracking | none | Secret for the HMAC-SHA256 signature on click-tracking links and open pixels. **Secret**: use a long random value (`openssl rand -hex 32`), keep it out of source control, and set the same value on every instance. Unset: links are left unrewritten, `/comms/click` rejects every request, and open pixels are unsigned. Changing it invalidates the click links in mail already sent (they answer `400`) and stops opens of that mail being recorded (the pixel is still served); unsubscribe links are unaffected. |
| `COMMUNICATION_VENDOR_WEBHOOK_KEY__SENDGRID` | MJAPI (`POST /comms/webhooks/sendgrid`) | For the webhook URL without a credential ID | none | SendGrid Event Webhook **public** verification key (PEM, or the base64 key SendGrid shows). Not a secret, but it must match the signing key SendGrid uses. Unset: that route answers `401`. Not used by `/comms/webhooks/sendgrid/:credentialId`, which reads the key from the credential. |
| `MJ_COMMS_PREFERENCE_ELEMENT_SRC` | MJAPI (`GET /comms/preferences/:token`) | No | none | URL of the `<mj-comms-preference-center>` bundle to load in the preference page, for example a CDN copy. Unset: MJAPI serves the bundle from the installed `@memberjunction/ng-communications` package at `/comms/preferences-element.js`, and falls back to the built-in page when that bundle is not built. The script is loaded with the page's CSP nonce; only point this at a URL you control. |
| `MJ_COMMS_COMPLIANCE_GATE` | `CommunicationEngine.SendSingleMessage` | No | off | Set to `true` to check every direct send against endpoint status and active suppressions (section 10). Unset: direct sends are not checked unless the message sets `CheckComplianceGate`. |
| `COMMS_ELEMENT_SOURCEMAP` | `@memberjunction/ng-communications` build (`scripts/build-element.mjs`) | No | off | Set to `1` to emit a source map for the element bundle. Build-time only; leave it off for published builds. |
| `COMMUNICATION_VENDOR_API_KEY__SENDGRID` | `@memberjunction/communication-sendgrid` | When the sender has no credential | none | SendGrid API key. Used for sends and for sending-domain operations when no `MJ: Credentials` row is linked. **Secret.** A sender with a `CredentialID` never falls back to it. |
| `COMMUNICATION_VENDOR_API_KEY__POSTMARK` | `@memberjunction/communication-postmark` | When the sender has no credential | none | Postmark Server API token (`X-Postmark-Server-Token`). Used for sends, inbound webhook setup, and suppression removal when no `MJ: Credentials` row is linked. **Secret.** |
| `COMMUNICATION_VENDOR_SERVER_TOKEN__POSTMARK` | `@memberjunction/communication-postmark` | No | none | Alias for `COMMUNICATION_VENDOR_API_KEY__POSTMARK`, read only when that variable is unset. **Secret.** |
| `COMMUNICATION_VENDOR_ACCOUNT_TOKEN__POSTMARK` | `@memberjunction/communication-postmark` | For Postmark sending-domain operations without a credential | none | Postmark Account API token (`X-Postmark-Account-Token`) for `/domains` create/verify/delete. **Secret.** |
| `COMMUNICATION_VENDOR_MESSAGE_STREAM__POSTMARK` | `@memberjunction/communication-postmark` | No | `outbound` | Default Postmark Message Stream ID used when the credential does not set `messageStream`. |
| `COMMUNICATION_VENDOR_WEBHOOK_SECRET__POSTMARK` | `@memberjunction/communication-postmark` | For global Postmark Event Webhooks without a `:credentialId` | none | Shared secret verified via constant-time comparison on Postmark Event Webhooks. **Secret.** |
| `MJAPI_PUBLIC_URL`, `MJAPI_BASE_PATH` | MJAPI | For any real deployment | derived from host and port | Base of every link placed in a message. See [`packages/MJAPI/CLAUDE.md`](../packages/MJAPI/CLAUDE.md). |
| `MJ_SERVER_ROLE` | MJAPI | No | `all` | `all` and `worker` instances run the work-queue host and so the `comms.*` handlers; `api` instances do not. |

### `mj.config.cjs`

| Key | Default | Purpose |
|---|---|---|
| `workQueue.enabled` | `true` | Runs the work-queue host and lets sends and public routes publish. See the [Work Queue engine README](../packages/WorkQueue/engine/README.md). |
| `workQueue.subscriptions` | `[{ name: '*', concurrency: 4 }]` | Which subscriptions this instance works, including `comms.dispatch-worker`, `comms.render-worker` and `comms.activity-worker`. |
| `rateLimiting.routes.commsWebhooks` | `{ enabled: true, windowMs: 60000, maxRequests: 1200 }` | Per-IP limit for `POST /comms/webhooks/*`. |
| `rateLimiting.routes.commsTracking` | `{ enabled: true, windowMs: 60000, maxRequests: 1200 }` | Per-IP limit for `/comms/open/*` and `/comms/click/*`. |
| `rateLimiting.routes.commsUnsubscribe` | `{ enabled: true, windowMs: 60000, maxRequests: 300 }` | Per-IP limit for `/comms/unsubscribe*`, `/comms/preferences/*` and `/comms/confirm/*`. |
| `rateLimiting.routes.comms` | `{ enabled: true, windowMs: 60000, maxRequests: 600 }` | Passed to the handler as the fallback for the three groups above. |
| `serverRole` | `all` | Same as `MJ_SERVER_ROLE`. |

The per-route limiters are independent of the global `rateLimiting.enabled` switch. Behind a proxy, make sure
Express sees the client's IP, or every request shares one budget. Opens arriving through a mail provider's
image proxy come from few addresses; raise `commsTracking` if legitimate opens are being limited.

### Programmatic settings

| Setting | Where | Default |
|---|---|---|
| `CommunicationDispatchConfig.ChunkSize`, `AsyncThreshold` | `CommunicationEngine.Instance.ConfigureDispatch()` | 50, 100 |
| `CommunicationDispatchConfig.BaseTrackingURL`, `TrackingHMACSecret`, `EnqueueWork` | same; set by MJAPI at startup | `ApiRoute('/comms', { absolute: true })`, `MJ_COMMS_HMAC_SECRET`, a `WorkQueueEngine` publisher |
| `CommunicationDispatchConfig.InstanceEnforcementMode` | same | `Enforce` (MJAPI does not set it) |
| `TemplatedCommunicationConfig.BatchSize`, `EnqueueWork`, `ResolveUser` | `TemplatedCommunicationService.Instance.Configure()` | 50; the last two set by MJAPI |
| `CommsWebhookHandlerOptions` | `CreateCommsWebhookHandler()` | See its TSDoc; every data hook can be replaced |

A host that calls `ConfigureDispatch()` itself must call it after MJAPI's startup configuration, since each
call merges over the previous one.

### Settings stored in metadata

| Row | Field | Effect |
|---|---|---|
| `MJ: Communication Senders` | `EnforcementMode` | Section 4. |
| `MJ: Communication Senders` | `Configuration` JSON, key `timezone` (or `defaultTimezone`) | Fallback time zone for quiet hours. |
| `MJ: Communication Senders` | `TemplateContext` JSON | Template data under `Sender`; `BrandName`, `LogoURL`, `PrimaryColor` and `FooterText` also brand the preference center. |
| `MJ: Communication Senders` | `PreferenceCenterURL` | Sends `GET /comms/unsubscribe/:token` to your own page. |
| `MJ: Communication Providers` | `RequireVerifiedDomain` | Section 9. |
| `MJ: Communication Principals` | `Configuration` JSON, `Slots` | Field names for `FullName`, `Jurisdiction`, `Timezone`, `PreferredLanguage`, `IsExistingCustomer`. |
| `MJ: Communication Suppression Policies` | `Parameters` JSON | For `SoftBounceThresholdPolicy`: `threshold`, `cooldownDays`. |

---

## 13. Extension points

Every driver is a class registered with `@RegisterClass(<base class>, '<DriverClass>')` and named in a metadata
row. The class must be loaded in the server process. MJ's class-registration manifests pick up decorated classes
from the packages MJAPI depends on (see [`packages/CodeGenLib/CLAUDE.md`](../packages/CodeGenLib/CLAUDE.md));
a driver in a package nothing imports is never registered. For a rule driver the gate then blocks with
`ComplianceRegime`; the other driver kinds are simply not used.

| Extension point | Base class | Named in |
|---|---|---|
| Compliance rule | `BaseComplianceRule` | `MJ: Communication Compliance Rule Types`.`DriverClass` |
| Principal | `BaseCommunicationPrincipal` | `MJ: Communication Principals`.`DriverClass` |
| Sender type | `BaseCommunicationSender` | `MJ: Communication Sender Types`.`DriverClass` |
| Suppression policy | `BaseCommunicationSuppressionPolicy` | `MJ: Communication Suppression Policies`.`DriverClass` |
| Provider domain authentication and delivery events | `BaseCommunicationProvider` | `MJ: Communication Providers`.`Name` |

The base classes and DTOs are in `@memberjunction/communication-types`.

### 13.1 Writing a compliance rule driver

A rule driver does two things: `MergeStrictest` reduces the parameters of every applicable regime's rule to one
requirement, and `Evaluate` applies it to one recipient. `Evaluate` is synchronous and must not query: read
only the context.

This driver holds marketing mail over the weekend when any applicable regime asks for it:

```typescript
import { RegisterClass } from '@memberjunction/global';
import {
    BaseComplianceRule,
    ComplianceEvalContext,
    ComplianceRuleOutcome,
} from '@memberjunction/communication-types';

interface WeekendHoldMerged {
    HoldWeekends: boolean;
}

@RegisterClass(BaseComplianceRule, 'WeekendHoldRuleDriver')
export class WeekendHoldRuleDriver extends BaseComplianceRule<WeekendHoldMerged> {
    public MergeStrictest(parameterSets: ReadonlyArray<Record<string, unknown>>): WeekendHoldMerged {
        // Strictest wins: one regime asking for the hold is enough.
        return { HoldWeekends: parameterSets.some((p) => p['holdWeekends'] === true) };
    }

    public Evaluate(merged: WeekendHoldMerged, ctx: ComplianceEvalContext): ComplianceRuleOutcome {
        if (!merged.HoldWeekends || ctx.MessageClass === 'Transactional') {
            return { Passed: true };
        }
        const day = ctx.Now.getUTCDay();               // use ctx.Now, never new Date()
        if (day !== 0 && day !== 6) {
            return { Passed: true };
        }
        const monday = new Date(ctx.Now);
        monday.setUTCDate(monday.getUTCDate() + (day === 6 ? 2 : 1));
        monday.setUTCHours(0, 0, 0, 0);
        return {
            Passed: false,
            Decision: 'Deferred',
            DeferUntil: monday,                         // a deferral without DeferUntil is ignored
            FailureReason: 'Marketing mail is held until Monday',
        };
    }
}
```

Register it in metadata and attach a rule to a regime (see [`metadata/CLAUDE.md`](../metadata/CLAUDE.md) for
`primaryKey` and `@lookup` conventions):

```json
{
  "fields": {
    "Name": "WeekendHold",
    "Description": "Defers marketing mail sent on a weekend to Monday.",
    "DriverClass": "WeekendHoldRuleDriver",
    "ParameterSchema": "@file:schemas/weekend-hold.schema.json",
    "Status": "Active"
  },
  "primaryKey": { "ID": "<uuidgen>" }
}
```

```json
{
  "fields": {
    "CommunicationComplianceRegimeID": "@parent:ID",
    "CommunicationComplianceRuleTypeID": "@lookup:MJ: Communication Compliance Rule Types.Name=WeekendHold",
    "MessageClass": "Marketing",
    "Parameters": { "holdWeekends": true },
    "Status": "Active"
  },
  "primaryKey": { "ID": "<uuidgen>" }
}
```

What to know:

- Return `{ Passed: false }` (optionally with `Decision: 'Blocked'` and a `FailureReason`) to block. The gate
  reports the block as `ComplianceRegime` with your reason as `Detail`.
- Return `ObligationsPatch` to require something of the message, such as `{ RequireFooterUnsubscribe: true }`.
  Patches are applied in rule-type order with `Object.assign`, so a later rule overwrites an earlier one for
  the same field; do not relax an obligation another rule may have set.
- The merged value is stored in the audit snapshot under the rule type's `Name`. Keep it small and
  serializable.
- The gate fails closed: an unknown driver class or `Parameters` that are not a JSON object block the send.
  `ParameterSchema` documents the parameters and drives the admin UI; the gate does not validate against it, so
  validate inside `MergeStrictest`.
- Test with `ComplianceGate` directly; `JurisdictionResolver` accepts a plain `ComplianceMetadataSource`, so no
  database is needed. `packages/Communication/engine/src/__tests__/ComplianceRules.test.ts` is the model.

### 13.2 Writing a principal driver

A principal driver tells the engine how to reach a record and what it knows about it. Without one, an entity
uses `DefaultCommunicationPrincipal`, which reads addresses from the entity's Entity Communication Fields and
attributes from the fields named in the principal row's `Configuration.Slots`. That covers most entities with
metadata alone:

```json
{
  "fields": {
    "EntityID": "@lookup:MJ: Entities.Name=Contacts",
    "Name": "Contacts",
    "DriverClass": null,
    "Configuration": {
      "Slots": { "FullName": "FullName", "Jurisdiction": "CountryCode", "Timezone": "Timezone", "IsExistingCustomer": "IsCustomer" }
    },
    "Status": "Active"
  },
  "primaryKey": { "ID": "<uuidgen>" }
}
```

Write a driver when a value has to be computed or looked up, or when you want the hooks. Extending the default
keeps endpoint handling:

```typescript
import { RegisterClass } from '@memberjunction/global';
import { UserInfo } from '@memberjunction/core';
import {
    BaseCommunicationPrincipal,
    NormalizedActivityEvent,
    PrincipalMessageContext,
    PrincipalRecordRef,
} from '@memberjunction/communication-types';
import { DefaultCommunicationPrincipal, PrincipalRecordKey } from '@memberjunction/communication-engine';

@RegisterClass(BaseCommunicationPrincipal, 'MemberCommunicationPrincipal')
export class MemberCommunicationPrincipal extends DefaultCommunicationPrincipal {
    public override async ResolveJurisdiction(
        records: PrincipalRecordRef[],
        contextUser: UserInfo,
    ): Promise<Map<string, string | null>> {
        const countryByMember = await LoadMemberCountries(records.map((r) => r.RecordID), contextUser); // one query
        const result = new Map<string, string | null>();
        for (const ref of records) {
            // An MJ: Jurisdictions ID or Code; null when unknown
            result.set(PrincipalRecordKey(ref), countryByMember.get(ref.RecordID) ?? null);
        }
        return result;
    }

    public override async PreProcess(contexts: PrincipalMessageContext[]): Promise<void> {
        for (const ctx of contexts) {
            ctx.AddContent('footer', { html: '<p>Member services: 555-0100</p>', text: 'Member services: 555-0100' });
            ctx.SetHeader('X-Member-Segment', 'standard');
        }
    }

    public override async OnActivity(events: NormalizedActivityEvent[], contextUser: UserInfo): Promise<void> {
        const bounced = events.filter((e) => e.EventType === 'Hard Bounce' && e.Principal);
        await FlagMembersForAddressReview(bounced.map((e) => e.Principal!.RecordID), contextUser);
    }
}
```

`LoadMemberCountries` and `FlagMembersForAddressReview` stand for your own data access. Then set
`DriverClass` to `MemberCommunicationPrincipal` on the entity's principal row.

Contract:

- All three resolve methods and `CheckEligibility` are batch-shaped: take the whole array, run one query,
  return a map keyed by `PrincipalRecordKey(ref)` (`<EntityID lower-cased>:<RecordID>`). The engine may pass
  an entire audience or dispatch chunk in a single call, so drivers backed by SQL `IN (...)` clauses must
  chunk internally.
- `CheckEligibility(records, context, contextUser)` is optional (default returns an empty map and blocks
  nothing). Return `{ Eligible: false, ReasonCode?, Detail? }` for inactive, archived, merged, or otherwise
  ineligible records; omit eligible records. Keys are normalized via `PrincipalRecordKey(ref)` (UUID record
  IDs case-insensitive, non-UUID record IDs case-sensitive); malformed decisions for requested records fail
  closed with `InvalidReturn`, conflicting duplicate keys prefer `Eligible: false`, and unmatched keys log a
  warning via `LogError`. Note that `SendToAudience` calls `CheckEligibility` before reading recipient rows
  as the caller and `Detail` is surfaced to callers, so drivers must respect `contextUser` and keep `Detail`
  free of private facts. Ineligible principals hard-block across `Enforce`, `Shadow`, and `Off` modes on
  `EvaluateEligibility`, `Send`, `TemplatedCommunicationService.RenderAndSend`, `ProcessDueScheduledLogs`,
  `SendToAudience`, `EntityCommunicationsEngine.RunEntityCommunication` (both compliance and default paths),
  and the compliance gate simulator (`Communications.SimulateComplianceGate`). The check has no per-call
  timeout (matching `ResolveEndpoints`).
- `ResolveEndpoints` must return endpoints that exist in `MJ: Communication Endpoints`. If you implement it
  yourself, normalize with `NormalizeEndpointAddress`, look up by `ValueHash`, and create missing rows. The
  first endpoint returned for a record is the one used.
- `PreProcess` and `PostProcess` receive a controlled context: they can add header or footer content, set
  non-protected headers and replace the subject. They cannot change the addresses, the unsubscribe headers or
  the compliance footer.
- `OnActivity` runs after a batch has been applied, with the events of your entity. Throwing only logs.
- Run every query as the `contextUser` you are given.

### 13.3 Writing a sender type driver

A sender type driver adds template data for senders of its type, on top of the `TemplateContext` JSON stored
on the sender and its ancestors.

```typescript
import { RegisterClass } from '@memberjunction/global';
import { UserInfo } from '@memberjunction/core';
import type { MJCommunicationSenderEntity } from '@memberjunction/core-entities';
import { BaseCommunicationSender } from '@memberjunction/communication-types';

@RegisterClass(BaseCommunicationSender, 'ChapterSender')
export class ChapterSender extends BaseCommunicationSender {
    public override async ResolveTemplateContext(
        sender: MJCommunicationSenderEntity,
        _ancestors: MJCommunicationSenderEntity[],
        contextUser: UserInfo,
    ): Promise<Record<string, unknown>> {
        const chapter = await LoadChapter(sender.RecordID, contextUser);   // RecordID points at the sender's source record
        return { ChapterName: chapter?.Name, ChapterPhone: chapter?.Phone };
    }
}
```

Set `DriverClass = 'ChapterSender'` on the `MJ: Communication Sender Types` row. Templates then read
`{{ Sender.ChapterName }}`. The result is cached per sender for 60 seconds.

### 13.4 Writing a suppression policy

A suppression policy turns a pattern of activity into a suppression. It runs once per processed batch, after
endpoint health has been updated, for each `Active` policy row naming its class.

```typescript
import { RegisterClass } from '@memberjunction/global';
import { UserInfo } from '@memberjunction/core';
import { BaseCommunicationSuppressionPolicy, NormalizedActivityEvent } from '@memberjunction/communication-types';
import { CommsActivityWorker } from '@memberjunction/communication-engine';

const MS_PER_DAY = 86_400_000;

/** Rests an address for a while after the provider drops a message for a reason MJ does not map. */
@RegisterClass(BaseCommunicationSuppressionPolicy, 'DroppedCooldownPolicy')
export class DroppedCooldownPolicy extends BaseCommunicationSuppressionPolicy {
    public async Evaluate(
        events: NormalizedActivityEvent[],
        parameters: Record<string, unknown>,
        contextUser: UserInfo,
    ): Promise<void> {
        const days = typeof parameters['cooldownDays'] === 'number' ? parameters['cooldownDays'] : 7;
        const worker = new CommsActivityWorker();
        const seen = new Set<string>();
        for (const ev of events) {
            const endpointID = ev.CommunicationEndpointID;
            if (ev.EventType !== 'Dropped' || !endpointID || seen.has(endpointID.toLowerCase())) continue;
            seen.add(endpointID.toLowerCase());
            await worker.CreatePolicySuppression(
                {
                    CommunicationEndpointID: endpointID,
                    Reason: 'Policy',
                    Source: 'Policy',
                    EffectiveAt: ev.OccurredAt,
                    ExpiresAt: new Date(ev.OccurredAt.getTime() + days * MS_PER_DAY),
                    CommunicationLogID: ev.CommunicationLogID ?? null,
                    Notes: `Dropped: ${ev.DropReason ?? 'unknown reason'}`,
                },
                contextUser,
            );
        }
    }
}
```

```json
{
  "fields": {
    "Name": "DroppedCooldownPolicy",
    "DriverClass": "DroppedCooldownPolicy",
    "Parameters": { "cooldownDays": 7 },
    "Status": "Active"
  },
  "primaryKey": { "ID": "<uuidgen>" }
}
```

What to know:

- `events` is the whole batch, every event type and endpoint. Filter first.
- A work item can be delivered more than once. Events with a provider event ID are deduplicated before your
  policy runs; for others, check for an existing active suppression before creating one.
- `Policy` suppressions block non-transactional sends. Give them an `ExpiresAt` unless the block is meant to be
  permanent; an admin can revoke them from the dashboard.
- `CreatePolicySuppression` writes the consent audit entry for you.

### 13.5 Adding delivery events and domain authentication to a provider

A provider takes part in the compliance and delivery-event pipeline at three levels. Each is independent.

**Sending.** No special send method is needed, but `SendSingleMessage` should honor three `Message` fields and
return one result field:

| Field | What to do |
|---|---|
| `Message.Headers` | Pass through unchanged; they carry `List-Unsubscribe`. |
| `Message.CorrelationLogID` | Attach to the outgoing message as provider metadata so webhook events echo it back (SendGrid: `customArgs.mj_log_id`). Never attach `CorrelationData`. |
| `Message.DisableProviderTracking` | When `true`, turn the provider's own open and click tracking off for this message. |
| `MessageResult.ProviderMessageID` | Return the provider's message ID. It is stored on the log and used to correlate events that do not carry the log ID. |

**Domain authentication.** Override the three methods and list them in `getSupportedOperations()`. The admin
operations in section 9 then work for your provider with no further code.

```typescript
public override getSupportedOperations(): ProviderOperation[] {
    return ['SendSingleMessage', 'CreateDomainAuthentication', 'VerifyDomainAuthentication', 'DeleteDomainAuthentication'];
}

public override async CreateDomainAuthentication(
    params: CreateDomainAuthParams,
    credentials?: ProviderCredentialsBase,
): Promise<CreateDomainAuthResult> {
    const created = await this.api(credentials).createDomain(params.Domain);   // your provider client
    return {
        Success: true,
        ProviderDomainID: String(created.id),
        DNSRecords: created.records.map((r) => ({
            Type: r.type,              // 'CNAME' | 'TXT' | 'MX'
            Purpose: r.purpose,        // 'DKIM' | 'SPF' | 'DMARC' | 'ReturnPath'
            Host: r.host,
            Value: r.value,
            Validated: false,
        })),
    };
}
```

`VerifyDomainAuthentication` returns the same records with `Validated` set, and `Verified: true` only when all
required records validate. `DeleteDomainAuthentication` should treat "already gone" as success. Report failures
through `Success: false` and `ErrorMessage`, not by throwing. The base class answers "not supported" for a
provider that overrides none of them.

To let admins lift provider-side suppressions when they revoke one in MJ, add a public
`RemoveSuppression(email, suppressionType?, credentials?)` method returning `BaseMessageResult`; the revoke
operation calls it when it exists.

**Delivery events.** Normalize the provider's webhook payload into `NormalizedActivityEvent`s. Implement
`ParseNotification` so it verifies the provider's signature and returns notifications with `Kind: 'activity'`
and `ActivityEvents`:

```typescript
public override async ParseNotification(
    input: WebhookNotificationInput,
    credentials?: ProviderCredentialsBase,
): Promise<ParseNotificationResult> {
    if (!this.verifySignature(input.RawBody, input.Headers, credentials)) {
        return { Success: false, ErrorMessage: 'Invalid signature', SignatureValid: false, Notifications: [], SuggestedResponseStatus: 401 };
    }
    const events: NormalizedActivityEvent[] = this.mapEvents(JSON.parse(input.RawBody));
    return {
        Success: true,
        SignatureValid: true,
        Notifications: [{ Kind: 'activity', ActivityEvents: events }],
        SuggestedResponseStatus: 200,
    };
}
```

For each event set `EventType`, `OccurredAt`, `NormalizedAddress` (lower-cased), `IsMachineEvent`, and whatever
identifies the message: `CommunicationLogID` if the provider echoes your metadata, else `ProviderMessageID`.
Set `ProviderEventID` so retried webhooks are not applied twice, and `CommunicationProviderID` to your
`MJ: Communication Providers` row.

The ingest route is the part that is not yet generic. `POST /comms/webhooks/sendgrid` and the `comms.activity`
handler are written for SendGrid, and `CommsActivityWorkPayload.Source` is a closed list. A new provider
therefore brings its own route and handler:

1. Mount a route with `ApiRoute()` (in MJServer, or in a [server extension](SERVER_EXTENSIONS_GUIDE.md)) that
   reads the raw body, verifies the signature, and publishes the raw body to a work-queue topic of your own.
   Verify at the edge and answer `2xx` only after the publish succeeds, so the provider retries on failure.
2. Register a `BaseWorkHandler` for that topic that parses the body with your provider and calls the worker:

```typescript
// BaseWorkHandler: @memberjunction/work-queue-engine; Outcome, WorkJson, WorkMessage, WorkOutcome: @memberjunction/work-queue-core
@RegisterClass(BaseWorkHandler, 'comms.activity.acme')
export class AcmeActivityHandler extends BaseWorkHandler<AcmeWebhookPayload & WorkJson> {
    public async Handle(message: WorkMessage<AcmeWebhookPayload & WorkJson>): Promise<WorkOutcome> {
        await CommunicationEngine.Instance.Config(false, this.ContextUser);
        const provider = CommunicationEngine.Instance.GetProvider('Acme Mail');
        const parsed = await provider.ParseNotification({ RawBody: message.Payload.RawBody, Headers: message.Payload.Headers, QueryParams: {} });
        if (!parsed.Success) return Outcome.DeadLetter(parsed.ErrorMessage ?? 'Unparseable webhook');
        const events = (parsed.Notifications ?? []).flatMap((n) => n.ActivityEvents ?? []);
        const result = await new CommsActivityWorker().ProcessActivityBatch(events, this.ContextUser);
        return result.ErrorCount > 0 ? Outcome.Retry(`${result.ErrorCount} event(s) failed`) : Outcome.Complete();
    }
}
```

Read the [Work Queue Consumer Guide](WORK_QUEUE_CONSUMER_GUIDE.md) first: the payload cap, idempotency and retry
rules there apply. `ProcessActivityBatch` is idempotent for events with a `ProviderEventID`.

### 13.6 Reacting to activity

There is no general event bus for communication activity. The two hooks are the ones above:

| You want to | Use |
|---|---|
| Update your own records when a message to them bounces, is opened, or is unsubscribed | `BaseCommunicationPrincipal.OnActivity` (13.2): called with the events of your entity |
| Create suppressions from patterns across any recipients | `BaseCommunicationSuppressionPolicy` (13.4): called with every event in the batch |
| Report on activity | Query `MJ: Communication Activities`; `CorrelationData` carries what the sender attached to the envelope |

Both run inside the `comms.activity` worker, after the batch's own effects are saved, and neither can fail the
batch.

### 13.7 External consent bridges, suppression lists, audience sends, and agent endpoints

- **External consent bridges (`BaseCommunicationConsentBridge`)**: Register a subclass in `@memberjunction/communication-types` with `@RegisterClass(BaseCommunicationConsentBridge, '<BridgeKey>')` to integrate external consent stores without coupling MJ Core to external schemas. `ComplianceGate.EvaluateWithBridges`, `CommunicationEngine.EvaluateEligibility`, `CommsActivityWorker`, and `CommunicationEngine.Instance.SyncExternalConsent` discover bridges dynamically through `ClassFactory`, enforce timestamp recency, and skip re-notifying any bridge whose `BridgeKey` matches `OriginBridgeKey` to prevent echo loops.
- **Consent lifecycle APIs**: `CommunicationEngine.Instance.InitiateDoubleOptIn`, `RecordPublicConsent`, and `BulkImportConsent` issue double opt-in confirmation tokens, record public opt-in/opt-out choices, and ingest chronologically ordered historical consent into `MJ: Communication Consent Audit Logs`.
- **Managed suppression lists (`SuppressionListService.SyncList`)**: Performs non-destructive delta sync from an `MJ: Lists` segment into `MJ: Communication Suppressions` rows tagged with `CommunicationSuppressionListID`, revoking only rows owned by that list ID while preserving manual `Admin Block`, `User Unsubscribe`, `Hard Bounce`, and other-list rows.
- **Audience sends (`CommunicationEngine.Instance.SendToAudience`)**: Resolves recipients from an `AudienceSource`, subtracts `ExcludeSources` (such as split-test holdout segments), injects `PerRecipientCorrelation` onto each recipient's `CommunicationLog.CorrelationData`, and supports `PreviewOnly: true` dry-run estimation without dispatching.
- **AI Agent endpoints (`EndpointKind = 'Agent'`)**: Inherits suppressions and opt-outs from the linked `OwnerPrincipalEntityID` / `OwnerPrincipalRecordID` and dispatches dual-format human HTML/text alongside embedded JSON-LD structured payloads and `X-MJ-Endpoint-Kind` / `X-MJ-Agent-Protocol` / `X-MJ-Agent-Schema` headers.
- **Pluggable provider webhooks (`CommsWebhookRouter`)**: Mounted strictly via `ApiRoute('/comms/webhooks')` at `POST /comms/webhooks/:provider` and `POST /comms/webhooks/:provider/:credentialId`, supporting SendGrid, custom `CommsWebhookProviderAdapter` registrations, and dynamic `BaseCommunicationProvider.ParseNotification` providers with fail-closed signature verification.

---

## 14. Known limitations

Check these against the code before relying on the opposite; they describe the implementation as it stands.

- **Open and click hits can be lost.** They wait up to a second in memory before they are published (section
  8), so a process crash loses that second, and a batch the queue refuses is dropped. The buffer's settings are
  options of `CreateCommsWebhookHandler`, not `mj.config.cjs` keys.
- **Long links are not click-tracked.** The target travels inside the tracked link, so a link whose tracked
  form would exceed 2,000 characters (`MAX_TRACKED_LINK_LENGTH`) is left as written. It works for the recipient;
  its clicks are not recorded. A clicked URL reported by a provider is stored shortened to 2,000 characters.
- **Mixed-entity sends.** Jurisdiction and attributes are resolved with the principal driver of the first
  recipient's entity. Send one entity per call when entities use different drivers.
- **`MessagePayload.PreviewText`** is carried through hooks but not passed to the provider.
- **Async results.** An async `Send()` returns counts only, and an async templated send reports
  `DeferredCount: 0`; the logs hold the outcome.
- **`Shadow` mode leaves no record.** The would-be block reason is on the gate's result only; `Send()`,
  `EvaluateEligibility()` and the log's `ComplianceDecision` do not carry it.
- **`ParameterSchema`** on a rule type is not enforced when the gate reads a rule's `Parameters`.
- **`Communication Endpoints`.`LastSentAt`** is not maintained by the send pipeline.
- **`QuietHours` `days`.** The parameter schema allows a `days` array per window; the driver ignores it and
  applies every window on every day.
- **Quiet-hours time zones by jurisdiction** come from a built-in table of common jurisdictions. Others fall
  back to the sender's time zone or UTC unless the principal supplies one.
- **`UnsubscribeHonorWindow`** is informational. Unsubscribes take effect when their event is processed.
- **Record keys.** The default principal driver loads records by a single string primary key.

---

## 15. Testing

- Unit tests: `cd packages/Communication/engine && pnpm test` (gate, rules, send service, activity worker),
  and the same in `entity-comm-server`, `providers/sendgrid`, `MJServer` and `Angular/Generic/communications`.
- Integration bundles IT188 to IT192 (`comms-core`, `-compliance`, `-send`, `-activity`, and `-wire`, which
  drives the public routes over HTTP against a running MJAPI) run in the deterministic tier:
  `pnpm run test:integration`. See the
  [Integration Testing Quickstart](INTEGRATION_TESTING_QUICKSTART.md).
- To see a decision without sending, use the gate simulator in the dashboard or
  `CommunicationEngine.Instance.EvaluateEligibility()`. To send without delivering, set `Envelope.DryRun`.
- To preview a regime, enable it with the sender in `Shadow` mode and run representative recipients through
  the gate simulator, which shows the `Shadow mode: would have ...` detail. Sends in `Shadow` mode go out and do
  not record what would have been blocked.

---

## 16. Audience sends, suppression lists, consent bridges and agent endpoints

This section is the developer reference for the APIs that sit on top of the compliance gate: sending to a whole
audience, keeping a suppression list in step with an `MJ: Lists` segment, recording and importing consent,
synchronizing consent with an external system of record, addressing AI agents, and accepting delivery webhooks
from any provider.

### 16.1 Where each API lives

| API | Package | Source |
|---|---|---|
| `SendToAudience()` and `CommunicationEngine.Instance.SendToAudience()` | `@memberjunction/communication-engine` | `packages/Communication/engine/src/SendToAudience.ts` |
| `SuppressionListService` | `@memberjunction/communication-engine` | `packages/Communication/engine/src/SuppressionListService.ts` |
| `InitiateDoubleOptIn`, `RecordPublicConsent`, `BulkImportConsent`, `SyncExternalConsent` (functions, also `CommunicationEngine.Instance` methods) | `@memberjunction/communication-engine` | `packages/Communication/engine/src/ConsentService.ts` |
| `BaseCommunicationConsentBridge`, `ExternalConsentDecision`, `ExternalConsentEvalContext`, `ConsentChangeEvent` | `@memberjunction/communication-types` | `packages/Communication/base-types/src/BaseCommunicationConsentBridge.ts` |
| `StructuredAgentPayload`, `CommunicationJsonObject`, `PrincipalRecordRef` | `@memberjunction/communication-types` | `packages/Communication/base-types/src/DispatchTypes.ts` |
| `CommsWebhookRouter`, `MountCommsWebhookRouter`, `CreateCommsWebhookRouter`, `CommsWebhookProviderAdapter` | `@memberjunction/server` | `packages/MJServer/src/comms/CommsWebhookRouter.ts`, `CommsWebhookRouterCore.ts` |
| `AudienceSource` | `@memberjunction/lists-base` | `packages/Lists/base/src/types.ts` |

`@memberjunction/communication-types` is published from `packages/Communication/base-types/`; the
`packages/Communication/types/` folder contains links to the same source files, not a second package. There is
no separate `communication-base-types` package — import the bridge base class from
`@memberjunction/communication-types`.

### 16.2 How the pieces fit

```mermaid
flowchart TD
    A["SendToAudience(params)"] --> B["Resolve Source: list, view or adhoc"]
    B --> C["Subtract ExcludeSources holdouts"]
    C --> D["Load RecipientField, FullNameField, AdditionalFields"]
    D --> E["PerRecipientCorrelation per record"]
    E --> F{"PreviewOnly?"}
    F -- yes --> P["Return counts and PreviewRecipients, nothing sent"]
    F -- "no, Envelope given" --> G["Upsert endpoints, then CommunicationEngine.Send"]
    F -- "no, classic" --> H["SendMessages with ProviderName and Message"]
    G --> I["Compliance gate per recipient"]
    I --> J["Suppressions, including list-owned rows"]
    I --> K["Principal preferences and consent bridges"]
    I --> L["Agent endpoint: owner principal inheritance"]
    J --> M["Provider send, log with CorrelationData"]
    K --> M
    L --> M
    M --> N["Provider webhook: POST /comms/webhooks/:provider"]
    N --> O["comms.activity worker"]
    O --> Q["Suppressions, preferences, consent audit log"]
    Q --> R["NotifyConsentBridgesBatch: OnConsentChanged"]
    S["SuppressionListService.SyncList"] --> J
    T["InitiateDoubleOptIn / RecordPublicConsent / BulkImportConsent"] --> K
    U["External system push: SyncExternalConsent"] --> K
```

### 16.3 Audience sends (`SendToAudience`)

`SendToAudience(args)` is a standalone function; `CommunicationEngine.Instance.SendToAudience(params)` calls it
with the engine's provider and, when `ContextUser` is omitted, the engine's context user.

**Parameters (`SendAudienceParams`, alias `SendToAudienceParams`)**

| Option | Required | Meaning |
|---|---|---|
| `Source` | yes | An `AudienceSource`: `{ kind: 'list', listId }`, `{ kind: 'view', viewId, runtimeParams? }` or `{ kind: 'adhoc', entityName, extraFilter, alternateBaseView? }`. |
| `ExcludeSources` | no | More `AudienceSource`s whose record IDs are removed before any field is loaded: holdout lists, recent-contact views, campaign suppression segments. An exclude source that resolves records of a different entity makes the call throw. |
| `RecipientField` | yes | Field holding the address (`'Email'`, `'PhoneNumber'`). Records whose value is empty or whitespace are reported in `Skipped` as `MISSING_RECIPIENT_FIELD`; the value is not otherwise validated here. |
| `FullNameField` | no | Field copied to `MessageRecipient.FullName`. |
| `AdditionalFields` | no | Extra fields to load for `PerRecipientCorrelation` or templates. |
| `PerRecipientCorrelation` | no | `(record, recordId) => CommunicationJsonObject \| undefined`, or a map of record ID to object. Merged over `Envelope.CorrelationData` (per-recipient keys win) and stored on each recipient's `MJ: Communication Logs.CorrelationData`. |
| `Envelope` + `Payload` | no | Compliance path: dispatches through `CommunicationEngine.Send()`. |
| `ProviderName` + `ProviderMessageTypeName` + `Message` | no | Classic path: dispatches through `SendMessages()`; `Message.To` is overwritten per recipient. |
| `Credentials` | no | Per-request provider credentials, forwarded to `SendMessages`. |
| `PreviewOnly` | no | Resolve, exclude and build the recipient list without sending. |
| `ContextUser` | yes on the function | Authorization for resolution and sending. |
| `Provider` | no | Metadata provider scope for resolution and `RunView`. |

**Result (`SendToAudienceResult`)**

| Field | Meaning |
|---|---|
| `TotalAudienceSize` | Records the `Source` resolved to, before exclusions |
| `WillReceiveCount` | **Pre-gate candidates**: records left after exclusions whose `RecipientField` is non-empty. It is not a delivery count — addresses are not validated, and suppressions, preferences, consent bridges and regimes are evaluated afterwards, per recipient, by the gate. Read `SendResult` for what actually happened. |
| `SkippedCount`, `Skipped` | `AudienceSkipDetail[]` with `Reason`: `EXCLUDED_BY_SOURCE` (removed by `ExcludeSources`), `PRINCIPAL_INELIGIBLE` (refused by `BaseCommunicationPrincipal.CheckEligibility` before loading rows or creating endpoints), `MISSING_RECIPIENT_FIELD` (empty address) or `INVALID_RECIPIENT_FIELD` (reported for every record of an entity with a composite primary key, which `SendToAudience` does not support; it is not an address-format check) |
| `ExcludedCount` | Records removed by `ExcludeSources`. **Present only when `ExcludeSources` was supplied** — treat a missing value as "no exclusion sources", not as zero excluded |
| `Results` | `MessageResult[]` on the classic path; empty in preview and on the compliance path |
| `SendResult` | The `CommunicationSendResult` on the compliance path |
| `PreviewRecipients` | `RecordID`, `To`, `FullName`, `CorrelationData`, in preview only |
| `PreviewOnly` | Echoes the request |

On the compliance path, `SendToAudience` batch-resolves (and creates when missing) the
`MJ: Communication Endpoints` row for each address and its `MJ: Communication Endpoint Principals` link, then
passes each recipient as a principal without column-projected `RecordData`, so the principal driver loads
jurisdiction and attributes from the database exactly as a direct `Send()` would. Exclusions happen before
the gate; suppressions, preferences and regimes are still enforced per recipient by the gate.

```typescript
import type { UserInfo } from '@memberjunction/core';
import { CommunicationEngine, type SendToAudienceResult } from '@memberjunction/communication-engine';
import type { CommunicationJsonObject, CommunicationRecordData } from '@memberjunction/communication-types';

export interface SummitInviteIDs {
  AudienceListID: string;
  HoldoutListID: string;
  SenderID: string;
  PreferenceID: string;
  EmailChannelID: string; // MJ: Communication Base Message Types ID for email
  SplitTestID: string;
}

function correlationFor(ids: SummitInviteIDs) {
  return (record: CommunicationRecordData, recordId: string): CommunicationJsonObject => ({
    Campaign: 'summit-2027-invite',
    SplitTestID: ids.SplitTestID,
    Region: typeof record['Region'] === 'string' ? record['Region'] : null,
    SubjectRecordID: recordId,
  });
}

export async function SendSummitInvite(ids: SummitInviteIDs, contextUser: UserInfo): Promise<SendToAudienceResult> {
  const engine = CommunicationEngine.Instance;
  const shared = {
    Source: { kind: 'list' as const, listId: ids.AudienceListID },
    ExcludeSources: [{ kind: 'list' as const, listId: ids.HoldoutListID }],
    RecipientField: 'Email',
    FullNameField: 'FullName',
    AdditionalFields: ['Region'],
    PerRecipientCorrelation: correlationFor(ids),
    ContextUser: contextUser,
  };

  const preview = await engine.SendToAudience({ ...shared, PreviewOnly: true });
  if (preview.WillReceiveCount === 0) {
    return preview;
  }

  const result = await engine.SendToAudience({
    ...shared,
    Envelope: {
      SenderID: ids.SenderID,
      PreferenceID: ids.PreferenceID,
      MessageClass: 'Marketing',
      ChannelID: ids.EmailChannelID,
      CorrelationData: { Campaign: 'summit-2027-invite' },
    },
    Payload: {
      Subject: 'Northstar Labs Summit 2027: your invitation',
      HTMLBody: '<p>Join Northstar Labs at Summit 2027.</p>',
    },
  });
  if (result.SendResult && !result.SendResult.Success) {
    throw new Error(result.SendResult.ErrorMessage ?? 'Summit 2027 invite send failed');
  }
  return result;
}
```

`SendResult.Success` is `false` only when the send could not start (no sender, permission, provider or verified
domain). Individual recipients the gate blocked or the provider failed leave it `true`; read `BlockedCount`,
`DeferredCount` and, for inline sends, `Outcomes`. When `SendResult.IsAsyncRun` is `true` the recipients were
handed to the work queue, `Outcomes` is absent, and per-recipient results arrive later on the
`MJ: Communication Logs` rows of `SendResult.CommunicationRunID`.

Those log rows are **not** a complete per-recipient record of an async run. Some recipients are stopped before a
log row is created, and their outcome exists only in the inline `Outcomes` that an async caller never sees:

- Recipients the compliance gate blocks (`NoEndpoint`, `EndpointNotFound`, an active suppression, a consent or
  jurisdiction rule). `EvaluateEligibility` writes no log, so a blocked recipient leaves no row.
- Recipients whose log row could not be created or claimed (`Status: 'Failed'`, `Reason` such as
  `LogCreationFailed`).
- Every recipient of a chunk refused before it processed anyone (a pre-send check failed or the chunk threw).
  Such a chunk writes no logs; its `MJ: Communication Run Chunks` row has `Status = 'Failed'` and an
  `ErrorMessage`.

A missing log row therefore proves neither delivery nor a pending send. Reconcile `TotalCount` against the run's
logs and its `Failed` chunks, and call `EvaluateEligibility` with the same `Envelope` and recipients before the
send when you need the blocked recipients and their reasons. (`SendToAudience` with `PreviewOnly: true` does not
run the compliance gate, so its `WillReceiveCount` does not reveal them.)

### 16.4 Managed suppression lists (`SuppressionListService`)

An `MJ: Communication Suppression Lists` row binds an `MJ: Lists` segment (`ListID`) to suppression scope:

| Field | Meaning |
|---|---|
| `Name`, `Description` | Display |
| `ListID` | The `MJ: Lists` segment whose members are suppressed. "Member" means any `MJ: List Details` row whose `Status` is **not** `Disabled`, `Rejected` or `Error` — so `Active`, `Pending`, `Complete`, `Other` and a blank status all count, not only `Active` |
| `Reason` | `Admin Block` or `Policy`. A `Policy` list creates `Policy` suppressions only when the sync is given a `SuppressionPolicyID`; without one, its new rows are written with `Reason = 'Admin Block'` (still `Source = 'Policy'`) |
| `CommunicationSenderID`, `CommunicationPreferenceID`, `BaseMessageTypeID` | Optional scope copied to every suppression the list creates; `null` means all |
| `AutoSync` | Include in `SyncAllActiveLists` |
| `LastSyncedAt` | Set at the end of every sync that reaches the write phase — **including one that collected per-member `Errors`**. It is not set by a skipped or aborted sync. A recent `LastSyncedAt` therefore does not prove the last sync was clean; check `Success` and `Errors` |
| `Status` | `Active`, `Paused` or `Disabled` |

`SuppressionListService.Instance.SyncList(suppressionListID, contextUser, options?)` (or the static
`SuppressionListService.SyncList`) performs a delta sync:

- Members that are new to the list get an active `MJ: Communication Suppressions` row with
  `CommunicationSuppressionListID` set to the list.
- Members that left the list (or whose `MJ: List Details` status is `Disabled`, `Rejected` or `Error`) have
  **only** rows owned by that same `CommunicationSuppressionListID` revoked (`Status = 'Revoked'`). Every other
  status — `Active`, `Pending`, `Complete`, `Other` — keeps the record suppressed. A segment that parks
  not-yet-approved or finished members in `Pending` or `Complete` therefore suppresses them too; move them to
  `Disabled` (or remove the row) when they should become reachable again.
- Rows with no `CommunicationSuppressionListID` — unsubscribes, bounces, complaints, admin blocks, policy
  blocks — and rows owned by other lists are never touched.
- On a provider with real entity transactions, every suppression write and its
  `MJ: Communication Consent Audit Logs` row commit together. On a provider without them the service writes the
  suppression, then the audit row, and on an audit failure runs a best-effort compensating delete or restore;
  that compensation is not atomic and can itself fail (it is logged), leaving a suppression without its audit
  row to reconcile. Per-member errors are collected in `Errors`; the rest of the sync continues.
- Reads are complete or nothing: a partial read aborts before any revoke, so a large list can never lose
  suppressions to a truncated page.

`SyncSuppressionListOptions`: `Provider`, `SuppressionPolicyID`, `Force`, `Now`. Without `Force`, any list whose
`Status` is not `Active` is skipped (`Success: true`, `Skipped: true`, `SkipReason`). `Force: true` syncs the list
whatever its status — `Paused` **and** `Disabled` — so reserve it for deliberate operator action.
`SyncSuppressionListResult`: `Success`, `SuppressionListID`, `ListID`, `Skipped`, `SkipReason`, `AddedCount`,
`RevokedCount`, `UnchangedCount`, `TotalMemberCount`, `SyncedAt`, `Errors`.
`SyncAllActiveLists(contextUser, options?)` runs every `Status = 'Active'` and `AutoSync = 1` list and returns one
result per list. Nothing in the framework calls it on a timer; schedule it from your host (a scheduled job or
a Record Process) at the cadence your lists change.

```typescript
import { Metadata, type UserInfo } from '@memberjunction/core';
import type { MJCommunicationSuppressionListEntity } from '@memberjunction/core-entities';
import { SuppressionListService, type SyncSuppressionListResult } from '@memberjunction/communication-engine';

export async function CreateAndSyncPartnerBlockList(
  partnerListID: string,
  marketingPreferenceID: string,
  contextUser: UserInfo,
): Promise<SyncSuppressionListResult> {
  const md = new Metadata();
  const list = await md.GetEntityObject<MJCommunicationSuppressionListEntity>('MJ: Communication Suppression Lists', contextUser);
  list.NewRecord();
  list.Name = 'Northstar Labs partner contacts';
  list.Description = 'Partners are invited directly, never through Summit 2027 marketing sends.';
  list.ListID = partnerListID;
  list.Reason = 'Admin Block';
  list.CommunicationPreferenceID = marketingPreferenceID;
  list.AutoSync = true;
  list.Status = 'Active';
  if (!(await list.Save())) {
    throw new Error(`Suppression list save failed: ${list.LatestResult?.CompleteMessage ?? 'unknown error'}`);
  }

  const result = await SuppressionListService.Instance.SyncList(list.ID, contextUser);
  // Success is false when any member failed, even though the other members were written.
  if (!result.Success || result.Errors.length > 0) {
    throw new Error(`Suppression list sync incomplete: ${result.Errors.join('; ')}`);
  }
  return result;
}
```

### 16.5 Consent lifecycle APIs

Each write saves `MJ: Communication Principal Preferences` and an immutable `MJ: Communication Consent Audit Logs`
row together — in one transaction on a provider with entity transactions; on a provider without them, with a
best-effort compensating rollback that is not atomic — and then notifies applicable consent bridges. Each is
also a method on `CommunicationEngine.Instance` taking `(params, contextUser?)`.

| Function | Use it for | Key parameters | Key results |
|---|---|---|---|
| `InitiateDoubleOptIn` | A signup that must be confirmed by email | `Principal`, `PreferenceID`, `SenderID`, `ConsentSource` (default `'Signup Form'`), `ConsentText`, `ConfirmationBaseURL`, `Force`, `IPAddress`, `UserAgent` | `ConfirmationToken`, `ConfirmationURL` (`<base>/comms/confirm/<token>`), `State`, `AlreadyConfirmed`, `SkippedAsStale`, `AuditLogID` |
| `RecordPublicConsent` | A self-service opt-in or opt-out | `Principal`, `PreferenceID`, `State` (`'Opted In'` or `'Opted Out'`), `RequireDoubleOptIn`, `OptInMethod`, `ConsentText`, `ExpiresAt`, `Force` | `State`, `ConfirmationToken`/`ConfirmationURL` when double opt-in was delegated, `SkippedAsStale` |
| `BulkImportConsent` | Migrating historical consent | `Items: BulkConsentImportItem[]`, `RecordAuditForOlderEntries` (default `true`), `NotifyBridges` (default `true`) | `Success`, `TotalProcessed`, `ImportedCount`, `AuditEntriesCreated`, `SkippedStaleCount`, `ErrorCount`, `Errors` (`Index`, `Message`) |
| `SyncExternalConsent` | Applying a change pushed by an external system | a `ConsentChangeEvent` with `OriginBridgeKey`, plus `SyncExternalConsentOptions` | `Applied`, `Reason` (`StaleTimestamp`, `NoChange`, `MissingOriginBridgeKey`, ...), `NotifiedBridgeKeys`, `SkippedOriginBridgeKey`, `BridgeErrors` |

Recency and `Force` are handled per operation. "Stale" means older than the stored `max(ConsentAt, ConfirmedAt)`:

| Operation | Stale change | Existing `'Opted In'` row | `Force` |
|---|---|---|---|
| `InitiateDoubleOptIn` | Not applied: `SkippedAsStale` | Left alone: `AlreadyConfirmed`, no new token | Bypasses both checks and starts a new `Pending` with a new token |
| `RecordPublicConsent` `'Opted In'` | Not applied: `SkippedAsStale` | Overwritten by a non-stale opt-in | Bypasses the recency check |
| `RecordPublicConsent` `'Opted Out'` | **Always applied** — clamped to the stored timestamp (the requested time is kept on the audit row as `RequestedConsentAt`) | Overwritten | Not needed |
| `RecordPublicConsent` `'Opted In'` with `RequireDoubleOptIn` | Delegates to `InitiateDoubleOptIn` | As `InitiateDoubleOptIn` | Passed through |
| `SyncExternalConsent` | Not applied: `Applied: false`, `Reason: 'StaleTimestamp'` — opt-outs included | Overwritten by a non-stale change; an identical state and timestamp is `NoChange` | No `Force` option |
| `BulkImportConsent` item | Not applied to live state (counted in `SkippedStaleCount`) — opt-outs included; an audit-only row is still appended when `RecordAuditForOlderEntries` is on | Overwritten by a non-stale item — **including one whose `ConsentAt` equals the stored timestamp** | No `Force` option |

Staleness is a **strictly-older** comparison: a change whose timestamp equals the stored
`max(ConsentAt, ConfirmedAt)` is not stale and is applied (only `SyncExternalConsent` short-circuits an equal
timestamp, and only when the state is also identical). Two different decisions recorded at the same instant are
therefore resolved by whichever write lands last, not by which one was "first".

Other rules:

- **Confirmation tokens.** Only `InitiateDoubleOptIn` mints a live confirmation token. A successful confirmation
  (`POST /comms/confirm/:token`) moves the row to `Opted In` and **keeps** the token on the row, so a repeated
  visit to the same link is recognized and answered as already confirmed without writing anything. Every later
  consent transition — `RecordPublicConsent`, `SyncExternalConsent`, a `BulkImportConsent` item that is applied —
  clears `ConfirmationToken`, so a consumed or superseded token can never be reactivated.
- **`Pending` is always double opt-in.** An explicit `OptInMethod: 'Single'` on a `Pending` state is rejected;
  `Pending` rows default to `OptInMethod = 'Double'` and `ConfirmedAt = null`.
- **Bulk imports commit item by item.** `BulkImportConsent` validates every item's dates first (invalid items
  are reported in `Errors` and never written), then replays the valid items in ascending `ConsentAt` order.
  Each item commits on its own, so the call can **partially commit**: `Success` is `false` whenever any item
  failed, while every item before and after it that succeeded stays written. Inspect `Errors` by `Index`, fix
  those items and re-import only them. Within one call, items with the same `ConsentAt` for the same
  principal, preference and sender are applied in their array order, so the last one wins. Bridges are notified
  once, after the loop, with each principal-preference-sender's final applied state.
- **Re-importing an applied item can reverse a later decision.** Replay is not idempotent against changes made
  since the first import, and even an identical item is written again with a new audit row. Example: an import
  applies `'Opted In'` with `ConsentAt` T (and no later `ConfirmedAt`); the recipient then unsubscribes
  through `RecordPublicConsent` with a requested time earlier than T, which is clamped to T and stored as
  `'Opted Out'` at T. Re-importing the original `'Opted In'` item at T is **not** stale (T is not strictly older
  than T), so it overwrites the opt-out and re-subscribes the recipient. Any other write that lands at exactly
  the item's `ConsentAt` is exposed the same way. Before replaying, re-import only the failed `Errors[].Index`
  items, never the whole file, and for each item read the current `MJ: Communication Principal Preferences` row:
  when its effective timestamp equals the item's `ConsentAt` and its `State` differs, reconcile the conflicting
  decisions first (an opt-out normally wins) and drop or correct the item instead of replaying it. An item older
  than the stored timestamp is skipped as stale and only appends an audit-only row when
  `RecordAuditForOlderEntries` is on.

The confirmation message itself is an ordinary `Transactional` send. Three details decide whether it reaches the
right inbox and whether you can tell:

- **Address the endpoint you verified, not a raw address.** An `Endpoint: { Address }` that matches no existing
  `MJ: Communication Endpoints` row for the channel silently falls back to the principal's **first** resolved
  endpoint, so a typed signup address the principal record does not hold would send the confirmation to a
  different address. Resolve the principal's endpoints with `ResolveEndpoints`, require the one whose hash
  matches the signup address, and pass its `CommunicationEndpointID`. Do this **before** calling
  `InitiateDoubleOptIn`, which writes a `Pending` row and an audit entry as soon as it succeeds.
- **Branch on each `InitiateDoubleOptIn` outcome separately.** `AlreadyConfirmed: true` means the row is already
  `Opted In`; `SkippedAsStale: true` means a newer stored decision won. Neither writes anything or returns a
  `ConfirmationURL`, and they need different handling. A successful start with no `ConfirmationURL` means the
  `ConfirmationBaseURL` was empty: the `Pending` row and token were saved but there is no link to send.
- **`Send().Success` is not delivery.** It is `false` only when the send could not start; a recipient the gate
  blocked or the provider failed leaves it `true`. Inspect the inline `Outcomes`, or, when `IsAsyncRun` is
  `true`, record `CommunicationRunID` and follow the run's `MJ: Communication Logs` rows — remembering that a
  gate-blocked recipient never gets a log row (section 16.3), so a confirmation that never shows up in the logs
  may have been blocked rather than delayed.

```typescript
import type { UserInfo } from '@memberjunction/core';
import type { MJCommunicationPrincipalPreferenceEntity } from '@memberjunction/core-entities';
import { CommunicationEngine, NormalizeEndpointAddress } from '@memberjunction/communication-engine';
import type { PrincipalRecordRef, ResolvedEndpoint, SendOutcomeStatus } from '@memberjunction/communication-types';

export interface NewsletterSignup {
  Principal: PrincipalRecordRef;
  Email: string;
  PreferenceID: string;   // "Summit 2027 updates"
  SenderID: string;
  EmailChannelID: string;
  IPAddress: string | null;
  UserAgent: string | null;
}

export type ConfirmationDispatch =
  | { Kind: 'AlreadyConfirmed' }
  | { Kind: 'SkippedAsStale'; State?: MJCommunicationPrincipalPreferenceEntity['State'] }
  | { Kind: 'Dispatched'; Status: SendOutcomeStatus; CommunicationLogID?: string }
  | { Kind: 'QueuedAsync'; CommunicationRunID?: string };

/** Inline outcomes that mean the provider accepted the message or it is scheduled. */
const DISPATCHED_STATUSES: ReadonlySet<SendOutcomeStatus> = new Set<SendOutcomeStatus>(['Sent', 'Queued', 'Deferred']);

async function resolveSignupEndpoint(signup: NewsletterSignup, contextUser: UserInfo): Promise<ResolvedEndpoint> {
  const wanted = NormalizeEndpointAddress(signup.Email, 'email');
  if (!wanted) {
    throw new Error('The signup email address is empty');
  }
  const byPrincipal = await CommunicationEngine.Instance.ResolveEndpoints([signup.Principal], signup.EmailChannelID, contextUser);
  for (const endpoints of byPrincipal.values()) {
    const match = endpoints.find((endpoint) => endpoint.ValueHash === wanted.ValueHash);
    if (match) {
      return match;
    }
  }
  throw new Error('The signup address is not an address of this principal; the confirmation was not sent');
}

export async function StartSummitNewsletterOptIn(
  signup: NewsletterSignup,
  contextUser: UserInfo,
): Promise<ConfirmationDispatch> {
  const engine = CommunicationEngine.Instance;
  // Verify the typed address belongs to this principal BEFORE writing anything: a mismatch must not
  // leave a Pending row and an audit entry behind.
  const endpoint = await resolveSignupEndpoint(signup, contextUser);

  const optIn = await engine.InitiateDoubleOptIn(
    {
      Principal: signup.Principal,
      PreferenceID: signup.PreferenceID,
      SenderID: signup.SenderID,
      ConsentText: 'Send me Northstar Labs Summit 2027 updates.',
      ConfirmationBaseURL: 'https://api.northstar-demo.example',
      IPAddress: signup.IPAddress,
      UserAgent: signup.UserAgent,
    },
    contextUser,
  );
  if (!optIn.Success) {
    throw new Error(optIn.ErrorMessage ?? 'Double opt-in could not be started');
  }
  if (optIn.AlreadyConfirmed) {
    // The row is already 'Opted In'; nothing was written and no new token was minted.
    return { Kind: 'AlreadyConfirmed' };
  }
  if (optIn.SkippedAsStale) {
    // The stored decision is newer than this request; nothing was written and no URL was built.
    return { Kind: 'SkippedAsStale', State: optIn.State };
  }
  if (!optIn.ConfirmationURL) {
    // A Pending row and token were saved, but no URL could be built (empty ConfirmationBaseURL).
    throw new Error('Double opt-in started without a ConfirmationURL; check ConfirmationBaseURL');
  }

  const sent = await engine.Send(
    {
      Envelope: { SenderID: signup.SenderID, MessageClass: 'Transactional', ChannelID: signup.EmailChannelID },
      Payload: {
        Subject: 'Confirm your Summit 2027 updates',
        HTMLBody: `<p><a href="${optIn.ConfirmationURL}">Confirm your subscription</a></p>`,
      },
      Recipients: [{ Principal: signup.Principal, Endpoint: { CommunicationEndpointID: endpoint.CommunicationEndpointID } }],
    },
    contextUser,
  );
  if (!sent.Success) {
    throw new Error(sent.ErrorMessage ?? 'The confirmation send could not start');
  }
  if (sent.IsAsyncRun) {
    return { Kind: 'QueuedAsync', CommunicationRunID: sent.CommunicationRunID };
  }
  const outcome = sent.Outcomes?.[0];
  if (!outcome || !DISPATCHED_STATUSES.has(outcome.Status)) {
    throw new Error(`Confirmation email not sent: ${outcome?.Status ?? 'no outcome'} ${outcome?.Reason ?? ''}`.trim());
  }
  return { Kind: 'Dispatched', Status: outcome.Status, CommunicationLogID: outcome.CommunicationLogID };
}
```

`GET /comms/confirm/:token` shows a confirmation button and `POST /comms/confirm/:token` completes it (section 8);
the preference becomes `Opted In` with `ConfirmedAt` and its own `Confirmed` audit entry, and bridges are
notified after the response is sent. The token stays on the confirmed row, so a second `POST` reports
`AlreadyConfirmed` and writes nothing; the next consent transition clears it.

### 16.6 External consent bridges (`BaseCommunicationConsentBridge`)

A bridge lets an external system of record (a CRM, an association management system, a consent platform)
take part in every compliance decision without MemberJunction knowing its schema. Bridges are discovered only
through `MJGlobal.Instance.ClassFactory`.

| Member | Contract |
|---|---|
| `BridgeKey` (getter) | Stable unique key, also the `@RegisterClass` key and the echo-loop guard. |
| `AppliesToEntity(entityID, entityName?)` | Return `true` for the principal entities this bridge governs. |
| `EvaluateExternalConsent(ctx, contextUser)` | Return `ExternalConsentDecision` (`State`: `'Opted In'`, `'Opted Out'`, `'Pending'` or `'Unknown'`, plus `ConsentAt`, `Reason`, `Source`, `Metadata`). `'Unknown'` defers to MemberJunction's own state. |
| `OnConsentChanged(event, contextUser)` | Receive MemberJunction-side consent changes. Never called for the bridge whose key equals `event.OriginBridgeKey`. |

A bridge is consulted for **every** governed send to a principal of its entity, whatever the preference,
sender or channel. If the external system holds one consent flag that stands for one MemberJunction scope — say,
"Summit 2027 updates" email from one sender — the bridge must answer for exactly that scope and return
`'Unknown'` for everything else. A bridge that maps every preference, sender and channel onto one external
boolean lets an unrelated opt-in in the CRM supersede an applicable opt-out in MemberJunction, and pushes
unrelated MemberJunction opt-outs into the CRM. Restrict both directions to explicitly mapped scopes.

How decisions are applied:

- Bridges are discovered once per send (`ConsentBridgeDiscoveryCache`) and evaluated with bounded concurrency
  (`EvaluateConsentBridgesBatch`). A bridge that throws during creation, `BridgeKey` or `AppliesToEntity` is
  isolated and the others still run.
- Each evaluation has a timeout (`DEFAULT_BRIDGE_EVAL_TIMEOUT_MS`, 5,000 ms). A timeout or exception counts as
  `'Opted Out'` — bridges fail closed.
- An external `'Opted In'` overrides a local `'Opted Out'` or `'Pending'` row only when its `ConsentAt` is
  strictly newer than the local `max(ConsentAt, ConfirmedAt)`; equal or missing timestamps fail closed. It
  never overrides a local `User Unsubscribe` suppression, and it never fabricates double opt-in or consent-text
  evidence, so `RequireDoubleOptIn` and `ConsentEvidence` rules still fail closed.
- Decisions are recorded on the audit snapshot as `ExternalBridgeDecisions`, each tagged with its `BridgeKey`
  and `Principal`.
- Notifications (`NotifyConsentBridgesBatch`) have their own timeout (`DEFAULT_BRIDGE_NOTIFY_TIMEOUT_MS`,
  5,000 ms); public confirmation and preference-center changes notify after the HTTP response finishes.

```typescript
import type { UserInfo } from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  BaseCommunicationConsentBridge,
  type ConsentChangeEvent,
  type ExternalConsentDecision,
  type ExternalConsentEvalContext,
} from '@memberjunction/communication-types';

/** Your own typed client for the external CRM; not part of MemberJunction. */
export interface CrmConsentClient {
  GetEmailConsent(contactID: string): Promise<{ OptedIn: boolean; ChangedAt: Date } | null>;
  SetEmailConsent(contactID: string, optedIn: boolean, changedAt: Date): Promise<void>;
}

/** The single MemberJunction consent scope the CRM's email flag stands for. */
export interface CrmEmailConsentScope {
  PreferenceID: string;   // MJ: Communication Preferences ID, e.g. "Summit 2027 updates"
  SenderID: string;       // MJ: Communication Senders ID whose consent the flag records
  EmailChannelID: string; // MJ: Communication Base Message Types ID for email
}

export const NORTHSTAR_CRM_BRIDGE_KEY = 'northstar-crm';
const CONTACT_ENTITY_NAME = 'Contacts';

function sameID(value: string | null | undefined, expected: string): boolean {
  return typeof value === 'string' && UUIDsEqual(value, expected);
}

@RegisterClass(BaseCommunicationConsentBridge, NORTHSTAR_CRM_BRIDGE_KEY)
export class NorthstarCrmConsentBridge extends BaseCommunicationConsentBridge {
  public static Client: CrmConsentClient | null = null;
  public static Scope: CrmEmailConsentScope | null = null;

  public get BridgeKey(): string {
    return NORTHSTAR_CRM_BRIDGE_KEY;
  }

  public AppliesToEntity(_entityID: string, entityName?: string): boolean {
    return entityName === CONTACT_ENTITY_NAME;
  }

  public async EvaluateExternalConsent(ctx: ExternalConsentEvalContext, _contextUser: UserInfo): Promise<ExternalConsentDecision> {
    const client = NorthstarCrmConsentBridge.Client;
    const scope = NorthstarCrmConsentBridge.Scope;
    const inScope =
      scope !== null &&
      sameID(ctx.PreferenceID, scope.PreferenceID) &&
      sameID(ctx.SenderID, scope.SenderID) &&
      sameID(ctx.ChannelID, scope.EmailChannelID);
    if (!client || !inScope || ctx.MessageClass === 'Transactional') {
      return { State: 'Unknown' }; // no opinion outside the one mapped scope
    }
    const consent = await client.GetEmailConsent(ctx.Principal.RecordID);
    if (!consent) {
      return { State: 'Unknown' };
    }
    return {
      State: consent.OptedIn ? 'Opted In' : 'Opted Out',
      ConsentAt: consent.ChangedAt,
      Source: 'Northstar CRM',
    };
  }

  public async OnConsentChanged(event: ConsentChangeEvent, _contextUser: UserInfo): Promise<void> {
    const client = NorthstarCrmConsentBridge.Client;
    const scope = NorthstarCrmConsentBridge.Scope;
    // Push only changes to the mapped preference and sender. A null ChannelID means "all channels",
    // which includes email; a change scoped to another channel is ignored. Sender-global (null SenderID)
    // and preference-global changes are deliberately not mapped onto the CRM flag.
    const inScope =
      scope !== null &&
      sameID(event.PreferenceID, scope.PreferenceID) &&
      sameID(event.SenderID, scope.SenderID) &&
      (event.ChannelID == null || sameID(event.ChannelID, scope.EmailChannelID));
    if (!client || !inScope || event.State === 'Pending') {
      return;
    }
    await client.SetEmailConsent(event.Principal.RecordID, event.State === 'Opted In', event.ConsentAt);
  }
}
```

When the CRM pushes a change to you, apply it with `SyncExternalConsent`, setting `OriginBridgeKey` so the
change is not echoed back to the CRM. Apply it to the **same** mapped scope, including its sender: a preference
row is keyed by principal, preference **and** sender, so dropping `SenderID` would write a sender-global row
instead of the one the CRM flag represents:

```typescript
import type { UserInfo } from '@memberjunction/core';
import { CommunicationEngine, type SyncExternalConsentResult } from '@memberjunction/communication-engine';
import type { PrincipalRecordRef } from '@memberjunction/communication-types';
import { NORTHSTAR_CRM_BRIDGE_KEY, type CrmEmailConsentScope } from './NorthstarCrmConsentBridge';

export async function ApplyCrmOptOut(
  principal: PrincipalRecordRef,
  scope: CrmEmailConsentScope,
  changedAt: Date,
  contextUser: UserInfo,
): Promise<SyncExternalConsentResult> {
  const result = await CommunicationEngine.Instance.SyncExternalConsent(
    {
      Principal: principal,
      PreferenceID: scope.PreferenceID,
      SenderID: scope.SenderID,
      ChannelID: scope.EmailChannelID,
      State: 'Opted Out',
      ConsentAt: changedAt,
      Source: 'API',
      OriginBridgeKey: NORTHSTAR_CRM_BRIDGE_KEY,
    },
    contextUser,
  );
  if (!result.Success) {
    throw new Error(result.ErrorMessage ?? `External consent sync failed: ${result.Reason ?? 'unknown'}`);
  }
  // Applied: false with Reason 'StaleTimestamp' or 'NoChange' is a successful no-op, not an error.
  return result;
}
```

### 16.7 AI agent endpoints (`EndpointKind = 'Agent'`)

`MJ: Communication Endpoints.EndpointKind` is `Human`, `Agent`, `Shared` or `Unknown`. An `Agent` endpoint is an
address that an AI agent reads on someone's behalf, and carries:

| Field | Meaning |
|---|---|
| `AgentProtocol` | `Email`, `SMS`, `A2A`, `MCP`, `Webhook` or `Other` |
| `OwnerPrincipalEntityID`, `OwnerPrincipalRecordID` | The person or organization the agent acts for |
| `AgentMetadataJSON` | `AgentCardURL`, `SupportedSchemas`, `AuthScheme`, `CredentialID`, `PreferDualFormat`, `Custom` |

Behavior:

- **The owner's choices bind the agent.** The gate evaluates the owner principal's suppressions, preferences,
  pending double opt-in, consent expiry and bridge decisions separately from the agent principal's, under
  these conditions:
  - **Scope.** Suppressions match the owner like the recipient (same sender chain, channel and preference
    scope). The owner's preference row is the one for the envelope's `PreferenceID` within the sender chain; an
    envelope without a `PreferenceID` has no owner preference row to inherit.
  - **Precedence.** An owner `Opted Out` for the envelope's preference blocks the send whatever its class; an
    owner `Pending` blocks `Marketing` and `Operational`. An opt-out or block on either side blocks the send, and the agent principal's own opt-in
    never overrides the owner's opt-out. The one exception is recency: a bridge decision for the **owner**
    that is `'Opted In'` with a `ConsentAt` strictly newer than the owner's local row supersedes that local
    `Opted Out` or `Pending`, exactly as for any other principal. A bridge block for the owner is checked
    before the recipient's own bridge decisions.
  - **Fallback.** When the agent principal has no preference row, the owner's is used for regime rules,
    including consent expiry.
  - **Enforcement mode.** These are ordinary gate decisions, so the sender's `EnforcementMode` applies: under
    `Shadow` the message is allowed and the would-be reason is kept on the result; under `Off` it is allowed
    with no reason. Only `Hard Bounce`, `Invalid Address` and `Erased` blocks (from endpoint status or a
    suppression) are enforced in every mode.
- **Machine-readable payload.** Set `MessagePayload.AgentPayload` (`StructuredAgentPayload`: `Data`, optional
  `Schema`, `Protocol`, `Action`, `CorrelationData`). With `PreferDualFormat` not `false`, HTML messages embed a
  `<script type="application/ld+json" data-mj-agent-payload="true">` block beside the human body, and plain-text
  messages append the JSON envelope. With `PreferDualFormat: false`, the message is the JSON envelope, with the
  required unsubscribe URL and postal address inside it and the compliance footer after it.
- **Headers.** Agent sends add `X-MJ-Endpoint-Kind: Agent`, `X-MJ-Agent-Protocol` and `X-MJ-Agent-Schema`
  (sanitized; control characters and overlong values fall back to safe defaults).
- **No leakage.** Only the caller's `AgentPayload.CorrelationData` goes into the envelope; the log's internal
  `CorrelationData` does not.

```typescript
import type { MessagePayload } from '@memberjunction/communication-types';

export const SummitAgendaPayload: MessagePayload = {
  Subject: 'Summit 2027 agenda update',
  HTMLBody: '<p>The Summit 2027 keynote moved to 9:30.</p>',
  AgentPayload: {
    Schema: 'https://schema.org/Event',
    Action: 'UpdateCalendar',
    Data: {
      name: 'Northstar Labs Summit 2027 keynote',
      startDate: '2027-05-12T09:30:00-05:00',
      organizer: 'Northstar Labs',
    },
    CorrelationData: { Campaign: 'summit-2027-agenda' },
  },
};
```

### 16.8 Provider delivery webhooks (`/comms/webhooks/:provider`)

`CreateCommsWebhookHandler` mounts `CreateCommsWebhookRouter` under `/comms/webhooks`, so MJAPI serves:

| Route | Verification key source |
|---|---|
| `POST /comms/webhooks/:provider/:credentialId` | The `MJ: Credentials` row named in the URL |
| `POST /comms/webhooks/:provider` | The provider's default (for SendGrid, `COMMUNICATION_VENDOR_WEBHOOK_KEY__SENDGRID`) |

`:provider` is a slug (`^[a-z0-9][a-z0-9_-]{1,39}$`, case-insensitive). A request is resolved in this order:

1. **Registered adapters.** `sendgrid` is built in. Add more through `CommsWebhookRouterOptions.Providers` (or
   `CreateCommsWebhookHandler`'s `WebhookProviders`), or `RegisterProvider(adapter)` on a `CommsWebhookRouter`.
2. **Dynamic providers.** Otherwise the slug is matched against the loaded `MJ: Communication Providers` by
   name, and that provider's `BaseCommunicationProvider.ParseNotification` parses the request. Two kinds of
   request are distinguished:
   - **Notifications** must report `SignatureValid: true`; anything else is `401`. Their normalized
     `ActivityEvents` are published to `comms.activity` with `Source: 'provider-webhook'`.
   - **Endpoint-validation handshakes** (`ParseNotification` returns a `Handshake`) are answered with the
     provider's echo response and publish nothing. An explicitly invalid signature is still `401`. An
     unsigned handshake is accepted only when the provider's `GetSubscriptionCapabilities().RequiresEndpointValidation`
     is `true` **and** the request carries no notifications; its response is forced to `text/plain`. A
     provider that does not declare `RequiresEndpointValidation` gets no unsigned handshake, and a validation
     request never doubles as a channel for unsigned notifications.
3. Neither: `404`.

Responses carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. The router reads the raw body
itself (limit 10 MB), so mount `/comms` before any global JSON body parser, or keep the raw bytes on
`req.rawBody`, or signature verification fails. Large SendGrid batches are split into queue-sized chunks.

A host that is not MJAPI can mount the router on its own app through `ApiRoute()` with
`MountCommsWebhookRouter(app, options)` or `new CommsWebhookRouter(options).Mount(app)`.

The `comms.activity` worker reads a `provider-webhook` item's `RawBody` as a JSON array of
`NormalizedActivityEvent`s, so an adapter verifies the signature, normalizes the provider's events itself, and
publishes the normalized array:

Validate everything before publishing: the signature's format and value, that the body is JSON at all, and each
event's field types, event mapping and timestamp. A malformed body gets a controlled `400`, and nothing is
published unless the whole batch is valid:

```typescript
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CommunicationJsonValue, NormalizedActivityEvent } from '@memberjunction/communication-types';
import type {
  CommsWebhookDispatchResponse,
  CommsWebhookProviderAdapter,
  CommsWebhookRequestContext,
} from '@memberjunction/server';

/** The provider's own event shape (illustrative). */
interface AcmeMailEvent {
  id: string;
  type: AcmeMailEventType;
  email: string;
  messageId: string;
  timestamp: number; // Unix seconds
}
type AcmeMailEventType = 'delivered' | 'bounce' | 'complaint';

const ACME_EVENT_TYPES: Readonly<Record<AcmeMailEventType, NormalizedActivityEvent['EventType']>> = {
  delivered: 'Delivered',
  bounce: 'Hard Bounce',
  complaint: 'Spam Complaint',
};

/** Acme signs with hex-encoded HMAC-SHA256: exactly 64 hex characters. */
const ACME_SIGNATURE_PATTERN = /^[0-9a-f]{64}$/i;
/** Tolerated clock skew for event timestamps that claim to be in the future (5 minutes). */
const ACME_MAX_FUTURE_SKEW_SECONDS = 5 * 60;

function isAcmeEventType(value: string): value is AcmeMailEventType {
  return Object.prototype.hasOwnProperty.call(ACME_EVENT_TYPES, value);
}

function toAcmeMailEvent(item: CommunicationJsonValue, nowSeconds: number): AcmeMailEvent | null {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    return null;
  }
  const { id, type, email, messageId, timestamp } = item;
  if (typeof id !== 'string' || id.trim().length === 0) return null;
  if (typeof type !== 'string' || !isAcmeEventType(type)) return null;
  if (typeof email !== 'string' || !email.includes('@')) return null;
  if (typeof messageId !== 'string' || messageId.trim().length === 0) return null;
  if (typeof timestamp !== 'number' || !Number.isInteger(timestamp) || timestamp <= 0) return null;
  if (timestamp > nowSeconds + ACME_MAX_FUTURE_SKEW_SECONDS) return null;
  return { id, type, email, messageId, timestamp };
}

function signatureMatches(secret: string, rawBody: Buffer, signature: string): boolean {
  if (!ACME_SIGNATURE_PATTERN.test(signature)) {
    return false;
  }
  const expected = Buffer.from(createHmac('sha256', secret).update(rawBody).digest('hex'), 'utf8');
  const supplied = Buffer.from(signature.toLowerCase(), 'utf8');
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

function parseJson(rawBody: Buffer): CommunicationJsonValue | undefined {
  try {
    const parsed: CommunicationJsonValue = JSON.parse(rawBody.toString('utf8'));
    return parsed;
  } catch {
    return undefined;
  }
}

/** `communicationProviderID` is the `MJ: Communication Providers` ID registered for Acme Mail. */
export function CreateAcmeMailWebhookAdapter(communicationProviderID: string): CommsWebhookProviderAdapter {
  return {
    ProviderKey: 'acme-mail',
    async HandleWebhook(ctx: CommsWebhookRequestContext): Promise<CommsWebhookDispatchResponse> {
      const secret = await ctx.ResolveWebhookKey(ctx.CredentialID);
      const signature = ctx.Headers['x-acme-signature'];
      if (!secret || !signature || !signatureMatches(secret, ctx.RawBody, signature)) {
        return { Status: 401, Body: { error: 'Invalid signature' } };
      }
      const parsed = parseJson(ctx.RawBody);
      if (parsed === undefined) {
        return { Status: 400, Body: { error: 'Body is not valid JSON' } };
      }
      if (!Array.isArray(parsed)) {
        return { Status: 400, Body: { error: 'Expected a JSON array' } };
      }
      const nowSeconds = ctx.NowSeconds();
      const items = parsed.map((item) => toAcmeMailEvent(item, nowSeconds));
      const invalidCount = items.filter((item) => item === null).length;
      if (invalidCount > 0) {
        return { Status: 400, Body: { error: `${invalidCount} event(s) are malformed; nothing was accepted` } };
      }
      const events: NormalizedActivityEvent[] = items
        .filter((item): item is AcmeMailEvent => item !== null)
        .map((item) => ({
          CommunicationProviderID: communicationProviderID,
          NormalizedAddress: item.email.trim().toLowerCase(),
          EventType: ACME_EVENT_TYPES[item.type],
          OccurredAt: new Date(item.timestamp * 1000),
          ProviderEventID: item.id,
          ProviderMessageID: item.messageId,
          IsMachineEvent: false,
        }));
      await ctx.PublishActivity({
        Source: 'provider-webhook',
        ProviderKey: ctx.ProviderKey,
        OccurredAt: new Date(nowSeconds * 1000).toISOString(),
        RawBody: JSON.stringify(events),
        SignatureVerifiedAtIngress: true,
      });
      return { Status: 202, Body: { accepted: events.length } };
    },
  };
}
```

An adapter's `ResolveWebhookKey` is the router's (by default the SendGrid key lookup); supply
`CommsWebhookRouterOptions.ResolveWebhookKey` when your adapter keeps its key elsewhere. When the provider
already has a `BaseCommunicationProvider` driver, implementing `ParseNotification` there is usually simpler:
the router's dynamic path then verifies, normalizes and publishes for you.

### 16.9 Checklist for these APIs

- [ ] Audience sends that need consent and suppression enforcement use `Envelope` + `Payload`, not the classic
      `ProviderName` path.
- [ ] Holdouts are `ExcludeSources`, not suppressions — a holdout member should stay reachable for other sends.
- [ ] Send results are read past `Success`: blocked and failed recipients are counted in `BlockedCount` and
      `Outcomes`, and async runs are followed through their `CommunicationRunID` — reconciling `TotalCount`
      against the logs and `Failed` run chunks, because gate-blocked recipients leave no log row.
- [ ] Single-recipient sends to a typed address pass a verified `CommunicationEndpointID`, never a raw
      `Address` that can fall back to another endpoint.
- [ ] `SyncAllActiveLists` is scheduled, `Policy` lists are synced with a `SuppressionPolicyID`, and every
      result's `Success` and `Errors` are checked.
- [ ] `BulkImportConsent` results are inspected item by item (`Errors[].Index`); failed items are re-imported
      on their own, after reconciling any item whose `ConsentAt` equals a live row's timestamp with a different
      `State` — an equal-time replay overwrites, so it can undo a later opt-out.
- [ ] Consent bridges answer within the 5-second timeout, map only explicitly configured preference, sender
      and channel scopes, and return `'Unknown'` for everything else.
- [ ] Every inbound external consent change goes through `SyncExternalConsent` with its `OriginBridgeKey`.
- [ ] Agent endpoints always have `OwnerPrincipalEntityID` / `OwnerPrincipalRecordID` set, and senders that
      address agents run with `EnforcementMode = 'Enforce'`.
- [ ] Webhook routes are mounted before any global body parser, and every custom adapter verifies a
      signature over the raw body before publishing.

---

## Related Guides & Package References

- [Anchored Conversations and Record Comments Guide](ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md) — Notification delivery for record comment mentions
- [User Routines Guide](USER_ROUTINES_GUIDE.md) — Automated email and in-app routine notifications
- [MJ Meet Guide](MJ_MEET_GUIDE.md) — Meeting invites, `.ics` attachments, and participant communications
- [Visitors and Engagement Events Guide](VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md) — Consent, suppression, and erasure for outbound messages
- [Public-Facing Architecture Guide](PUBLIC_FACING_ARCHITECTURE_GUIDE.md) — Public webhook endpoints and compliance-gated sends
- [Split Tests Guide](SPLIT_TESTS_GUIDE.md) — Attributing `Comms Activity` goals across experiment variants
- [`packages/Communication/README.md`](../packages/Communication/README.md) — Communications monorepo overview and providers
- [`packages/Communication/engine/README.md`](../packages/Communication/engine/README.md) — `CommunicationEngine` orchestration and template dispatch
