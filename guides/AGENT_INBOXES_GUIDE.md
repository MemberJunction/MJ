# Agent Inboxes on the MJ Unified Inbox

**Agent Inboxes** give each personal or shared MemberJunction AI Agent its own dedicated email address and optional SMS phone line directly inside the MJ Unified Inbox — while enforcing defense-in-depth prompt-injection isolation, zero autonomous external replies by default, durable rate/spend caps, and standard L0–L5 MJ UI components.

> **Related guides:** [Unified Inbox Guide](UNIFIED_INBOX_GUIDE.md) · [UI Layering Guide](UI_LAYERING_GUIDE.md) · [Remote Operations Guide](REMOTE_OPERATIONS_GUIDE.md) · [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md) · [Unified Permissions Guide](UNIFIED_PERMISSIONS_GUIDE.md)

---

## 1. End-to-End Inbound & Outbound Architecture

```mermaid
flowchart LR
  SG["SendGrid Inbound Parse<br/>(Email + Attachments)"] --> INGEST["SendGridInboxChannelProvider<br/>(Tier-0 Sanitizer + Storage Refs)"]
  TW["Twilio SMS Webhook<br/>(Verified Owner Phone)"] --> SMS["InboundCommsWakeRouter<br/>(Instant Wake + Challenge Word)"]
  INGEST --> DB["MJ: Inbox Accounts (AgentID)<br/>MJ: Inbox Threads / Messages"]
  INGEST --> RATER["Tool-Less AIDecisionRunner<br/>Facts-Only Trust Rater"]
  DB --> POLICY["Channel Policy Rule Engine<br/>(CompositeFilterDescriptor)"]
  SMS --> POLICY
  POLICY --> ENV["Monotonic CapabilityEnvelope<br/>(CleanContext / Taint / BoundParams)"]
  ENV --> AGENT["BaseAgent Runtime<br/>(MJ: AI Agent Runs)"]
  AGENT --> APPROVE["Owner Approval Queue<br/>(Unified Inbox / SMS Confirm)"]
  APPROVE --> OUT["Outbound Mail / M365 Notification<br/>(Zero Auto-Send Default)"]
  POLICY --> DECLINE["RFC 3834 Polite Decline<br/>(Fixed Template, 1/day/sender)"]
```

### Key Data & Transport Guarantees

1. **Dedicated Agent-Owned Inbox Accounts (`MJ: Inbox Accounts.AgentID`):**
   - Each agent mailbox is stored as a first-class `MJ: Inbox Accounts` row with `AgentID` set and permanent retention (`BodyRetentionDays = NULL` preserved without clamping).
   - Binary email attachments are persisted into MJ File Storage (capped at 25 MB/email, zero UTF-8 coercion) with opaque storage references stored in `WorkQueue`.
   - Agent Inboxes appear in their own **Agent Inboxes** rail section in Unified Inbox and are excluded from the user's Combined View by default (`?account=<id>` URL round-trip supported).
   - Shared org-level agents reuse `AccountScope = 'Org Shared'` with a custodian `OwnerUserID` and MJ RBAC roles (`InboxThread.OwnerUserID` and `InboxMessage.OwnerUserID` remain `NOT NULL` to preserve strict RLS).
2. **SMS Instant Wake & Challenge-Word Confirmation:**
   - Verified owner SMS lines wake the agent immediately without polling.
   - Read-only queries (such as brief lookups) return directly; state-changing actions (such as rescheduling a meeting) require an explicit challenge-word confirmation (`"Reply yes <word>"`).
3. **M365 Shared Mailbox Notifications & Admin Turnkey Setup:**
   - Administrative notifications route through Microsoft Graph with Exchange RBAC propagation awareness and credential-expiry early warnings.

---

## 2. Security & Prompt-Injection Defense Model

Agent Inboxes treat every inbound external, forwarded, or multi-party email as an adversarial input until proven otherwise:

| Defense Layer | Mechanism | Guarantee |
|---|---|---|
| **1. Ingress Auth & Sender Classification** | DKIM/SPF verification + canonical `OwnerUser` / `ColleagueDomains` (default `[]`, org-configurable in `AgentInbox.OrgPoliciesJSON`) | Unauthenticated or spoofed senders fail closed to `external` / `Untrusted`; zero hardcoded org domains in code. |
| **2. Tier-0 Sanitizer & Quarantine** | Deterministic inbound sanitization marks suspicious payloads `SanitizerStatus = 'Held'` / `TrustState = 'Quarantined'` | Held messages never wake tools and display quarantine provenance banners in Unified Inbox. |
| **3. Tool-Less Facts-Only Trust Rater** | `RateUntrustedInboxMessageFactsOnly` (`@memberjunction/inbox-server`) via `AIDecisionRunner` (`Kind: 'Choice'`, zero tools) | Classifies untrusted messages into enum `TrustRating` + `RatingReasonCode` without free-form prose; `$0` fast-path skips `Held` messages. |
| **4. Channel Policy Rules (`CompositeFilterDescriptor`)** | `MJ: AI Agent Channel Policy Rules` evaluated deterministically via `EvaluateChannelPolicyRules` | Rules intersect monotonically (narrowest allowed action/skill/sub-agent set wins); unmatched messages run zero tools. |
| **5. Server-Persisted `CapabilityEnvelope`** | Persisted on `MJ: AI Agent Runs.CapabilityEnvelopeJSON` & `MJ: Conversations.CapabilityEnvelopeJSON` | Enforced across sub-agents, `lastRunId` continuations, checkpoint resumes, and realtime tool relays; fails closed if missing or corrupt. |
| **6. `CleanContext` Isolation & Forced Taint** | `IsolationMode = 'CleanContext'` skips Home Thread, personal memory, and private data source preloading; `IsRunTainted = true` on shared/forwarded/external threads | Prevents indirect prompt injection from exfiltrating owner memory or mutating external systems without owner approval. |
| **7. Server-Bound Parameters (`BoundActionParamsJSON`)** | Colleague Free/Busy preset pins `Operation = 'GetFreeBusy'` on `Get My Calendar Events and Availability` | Server-bound parameters override any model-supplied arguments, hiding event titles and attendee details from colleagues. |
| **8. Zero Auto-Send Launch Invariant** | All launch presets and server save operations enforce `AllowExternalSend = false` and `RequiresApproval = true` | Every external reply is drafted into `Pending Approval` for human review. |
| **9. RFC 3834 Polite Decline** | `AgentPoliteDeclineService` + `AgentChannelSafetyGuard.TryClaimDailyPoliteDecline` | Fixed non-leaking template with `Auto-Submitted: auto-replied` and `X-Auto-Response-Suppress: All`, suppressed for newsletters/bounces/auto-replies, durably rate-limited to max 1/day/sender. |
| **10. Durable Spend & Turn Ledgers** | `MJ: AI Agent Channel Rate Ledgers` + org kill switch (`AllAgentInboxesPaused`) | Atomic daily org cap, per-sender daily cap, thread turn cap, and instant org-wide Emergency Pause. |

---

## 3. L0–L5 UI Layering & Standard Filter Builder Reuse

All Agent Inboxes and My Agents UX surfaces follow the [UI Layering Guide](UI_LAYERING_GUIDE.md) bottom-up architecture with zero Explorer monoliths and zero hand-rolled filter controls:

| Layer | Package | Exports & Responsibilities |
|---|---|---|
| **L0 / L1 (Filter)** | `@memberjunction/filter-core` (`packages/UI/filter-core`) | Canonical L0 filter protocol (`CompositeFilterDescriptor`), operator catalog, summary formatter, pill builder; L1 vanilla DOM `MJFilterBuilderController` & `MJFilterPillBarController` (`--mj-*` semantic tokens). |
| **L1R (Filter)** | `@memberjunction/filter-react` (`packages/UI/filter-react`) | Thin React 19 `MJFilterBuilder` and `MJFilterPillBar` wrappers. |
| **L1A (Filter)** | `@memberjunction/ng-filter-builder` (`packages/Angular/Generic/filter-builder`) | Angular Filter Builder delegating operator/protocol core to `@memberjunction/filter-core` (100% backwards-compatible with `@memberjunction/ng-entity-viewer`) + `<mj-generic-filter-builder>`. |
| **L0 / L1 (Agent UX)** | `@memberjunction/agent-ux-core` (`packages/UI/agent-ux-core`) | Pure L0 state/preset/validation engines + 5 L1 vanilla DOM controllers: `MJAgentSimpleOverviewController`, `MJAgentGuidedSetupWizardController`, `MJAgentSetupHelperController`, `MJCommsTurnkeySetupController`, and `MJAgentRuleBuilderSimulatorController` (directly composing `MJFilterBuilderController` + `MJFilterPillBarController`). |
| **L1R (Agent UX)** | `@memberjunction/agent-ux-react` (`packages/UI/agent-ux-react`) | Thin React 19 wrappers for all 5 Agent UX controllers. |
| **L3A (Angular Generic)** | `@memberjunction/ng-agents` (`packages/Angular/Generic/agents`) | Router-free MJ-connected Angular components (`<mj-agent-simple-overview>`, `<mj-agent-guided-setup-wizard>`, `<mj-agent-setup-helper>`, `<mj-comms-turnkey-setup>`, `<mj-agent-rule-builder-simulator>`) wired to `ProviderToUse.RouteOperation`. |
| **L4A (Explorer Host)** | `@memberjunction/ng-dashboards` (`packages/Angular/Explorer/dashboards`) | Ultra-thin Explorer hosts owning only `NotifyLoadComplete`, `NavigationService` deep links, query-param round-trip, and `[Provider]="ProviderToUse"`. |

---

## 4. High-Level Remotable Operations Reference

Every multi-entity read, uniqueness check, atomic policy mutation, simulation, and scoped setup turn executes through server-enforced `BaseRemotableOperation` RPCs (`ContextUser` + ownership + FLS/RLS + `AllowScopeLimitedPrincipals = false`):

| Operation Key | Server Package | Purpose |
|---|---|---|
| `AgentInbox.GetAgentOverview` | `@memberjunction/ai-agents` | Loads an agent's inbox account, phone identities, email channel policy rules, plain-English summary, and recent activity in one RPC. |
| `Inbox.CheckAgentEmailAvailability` | `@memberjunction/inbox-server` | Non-enumerating server uniqueness check + safe handle suggestions across agents and inbox accounts. |
| `AgentInbox.UpdateAgentHandle` | `@memberjunction/ai-agents` | Validates handle syntax & uniqueness, updates `MJ: AI Agents.EmailAddress` and the agent email `MJ: Inbox Accounts.AddressOrHandle`, with best-effort rollback if account synchronization fails. |
| `AgentInbox.ApplyPolicyPreset` | `@memberjunction/ai-agents` | Ensures the Email channel policy row exists and saves a starter Safety Preset with `AllowExternalSend = false` & `RequiresApproval = true`. |
| `AgentInbox.CreatePersonalAgent` | `@memberjunction/ai-agents` | Creates or configures an owned personal agent, email handle, optional E.164 phone identity, governance policy, and starter safety preset from the Guided Setup Wizard (propagating any save failures). |
| `AgentInbox.SaveChannelPolicyRule` | `@memberjunction/ai-agents` | Server-validated atomic save or Active/Paused toggle of a `CompositeFilterDescriptor` channel policy rule. |
| `AgentInbox.SimulateChannelPolicy` | `@memberjunction/ai-agents` | Server-authoritative policy simulation reading org `ColleagueDomains`, evaluating persisted + draft rules, and computing Polite Decline eligibility. |
| `AgentInbox.GetUntrustedMessageSummary` | `@memberjunction/inbox-server` | Facts-only metadata + sanitizer status + enum-validated `TrustRating`/`RatingReasonCode` with zero raw body leakage. |
| `MyAgents.RunScopedSetupTurn` | `@memberjunction/ai-agents` | Executes a setup-helper turn pinned to an immutable setup-only `CapabilityEnvelope` on `MJ: Conversations` (zero inbox content access, draft-only proposals). |
| `CommsSetup.GetState` | `@memberjunction/ai-agents` | Admin-only read of M365, SendGrid, Twilio provider readiness and persisted org Agent Inbox policies. |
| `CommsSetup.SaveOrgAgentPolicies` | `@memberjunction/ai-agents` | Admin-only persistence of `AgentInbox.OrgPoliciesJSON` (`AllAgentInboxesPaused`, `DailySpendCapUSD`, `PerSenderDailySpendCapUSD`, `ColleagueDomains`, `AgentEmailSubdomain`). |

---

## 5. Setup & Operations Runbook

### Administrator Checklist (Communications Setup)
1. Open **Communications Setup** (`CommunicationsTurnkeySetupResource`) as an Administrator.
2. Verify **Notifications** (M365 Shared Mailbox + Exchange RBAC; monitor secret expiry banners).
3. Verify **Agent Email** (SendGrid Inbound Parse MX record + Basic Auth credentials + subdomain).
4. Verify **Sender DKIM** (SPF/DKIM/DMARC alignment on outbound sender domain).
5. Optional: Configure **Texting (SMS)** (Twilio + A2P 10DLC) for verified owner SMS wake.
6. Configure **Org Policies**:
   - Set **Org Daily Spend Cap (USD)** and **Per-Sender Daily Spend Cap (USD)**.
   - Enter **Configured Colleague Domains** (defaults to empty `[]`; add your organization's domain(s) only when enabling Colleague Free/Busy rules).
   - Use **Emergency Pause ALL Agent Inboxes** whenever you need an immediate org-wide kill switch.

### Personal Agent Owner Checklist (My Agents)
1. Open **My Agents** and launch **Guided Setup** (or edit an existing personal agent in **Simple Overview**).
2. Choose a unique email handle (validated via non-enumerating availability check) and optional verified E.164 phone number.
3. Start with a ready-made safety preset:
   - **Only me — simple tasks** (owner + agent alone, no quoted text)
   - **Only me — draft & review on shared threads** (`CleanContext` + forced approval)
   - **Only me — read & organize only** (zero tools)
   - **Colleagues — check when I'm free** (`CleanContext` + `Operation = GetFreeBusy` server-bound parameter)
   - **External senders — polite decline (1/day)** (zero tools + fixed RFC 3834 template)
4. Open **Advanced Settings → Rules & Simulator** to customize nested AND/OR filter conditions using the standard MJ Filter Builder and verify behavior across all 5 built-in sample scenarios before saving.
