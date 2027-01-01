# @memberjunction/ng-communications

## 6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.

## 6.3.0-edge.7

### Minor Changes

- 22fe5de: Upgraded the Communications workspace and supporting backend capabilities to the unified Communications compliance infrastructure:
  - **Communication Types, Engine & SendGrid**: Extended `CreateDomainAuthParams` with `AutomaticSecurity`, `CustomDkimSelector`, `CustomSpf`, and `Default`, updated `SendGridProvider` to forward all DNS provisioning options and map manual-security records (`mail_server`, `dkim`, `subdomain_spf`), and exposed `CommunicationLogID` on `MessageResult`.
  - **CoreActions (`Send To Audience`)**: Extended `SendToAudienceAction` and its metadata parameters to support `SendingEnvelope` + `MessagePayload` dispatch (`SenderID`, `PreferenceID`, `MessageClass`, `ChannelID`, `ProviderID`, `TemplateID`, `ExcludeSources`, `ScheduledAt`, `IsDryRun`, `DeliveryGuarantee`, `HTMLBody`) alongside redacted `PreviewRecipients` and compliance outcome outputs.
  - **MJCoreEntitiesServer (`MJJurisdictionMemberEntityServer`)**: Added server-side DAG integrity validation on `MJ: Jurisdiction Members` saves to prevent self-membership, duplicate edges, and multi-hop cycles.
  - **MJServer (`Communications.EraseEndpointPII`, `Communications.SendTestMessage`, `Communications.InspectJurisdiction`, `Communications.GetLogAggregates`, `Communications.TransitionPrincipalPreference`, Sending Domain DNS, Sandboxed Test Preview Routes)**: Exposed `Communications.EraseEndpointPII` (dry-run preview + live GDPR PII erasure), `Communications.SendTestMessage` (Preview, DryRun, and live single-recipient test sends with template rendering, optional FLS-projected Preview-as-Person hydration, automatic sandboxed preview unsubscribe/preference URLs, and optional compliance gate), `Communications.InspectJurisdiction` (authoritative transitive rollup, effective regimes, active rule counts, and quiet-hours IANA timezones), `Communications.GetLogAggregates` (server-side `count_only` aggregations for Monitor, Providers, and Bulk Runs), `Communications.TransitionPrincipalPreference` (atomic preference state transition + consent audit log write inside `RunInEntityTransaction`), non-mutating `preview` / `preview-<senderId>` token support on `/comms/unsubscribe/:token` and `/comms/preferences/:token` (returning allowlisted sender branding and static sample preferences without querying `MJ: Communication Preferences`), forwarded full DNS provisioning options in `Communications.CreateSendingDomain`, and added live DNS verification fallback (`VerifyDnsRecordsLive`) for custom/manual DNS records in `Communications.VerifySendingDomain`.
  - **Generic Communications (`@memberjunction/ng-communications`)**: Added `PreviewMode` test-send banner and simulated save/unsubscribe messaging to `CommsPreferenceCenterComponent` so test-send links render the real hosted preference center without mutating consent records.
  - **Explorer Dashboards (`Communication`)**: Upgraded New Message (with Audience vs. Single/Test Email mode and HTML body support), Monitor, Logs & Threads, Providers & Ingress (with Test Send modal), Templates (with Send Test Email modal), Bulk Runs, and Compliance & Admin (with full Sending Domains & DNS inline editor, provisioning options, custom DNS record CRUD, DMARC helper, copy buttons, validation error diagnostics, revoke confirmation modal, and Hybrid Jurisdictions & Hierarchy inspector with vanilla-form New/Edit links, parent/child membership management, transitive effective regimes/timezones rollup, and Gate Simulator handoff).
  - **Sending domain, erasure and audience-send hardening**: `MJCommunicationSendingDomainEntityServer` puts a saved sending domain back to `Pending` (clearing `VerifiedAt` and DNS record validation) when its domain name, provider, credential or provider domain ID changes; `Communications.VerifySendingDomain` and `Communications.CreateSendingDomain` refuse a `Revoked` domain, and live-DNS verification of hand-entered records is refused for a provider that issues its own domain-authentication records; `BaseEngine.StartLog` records `RecipientAddress`, and erasure also finds older classic-send logs by the `To` value in `MessageContent`; a templated `SendToAudience` loads and stores only the record fields its template references; Communication tabs embedded in the shell ignore other tabs' query-param changes.
  - **Sending domain status rules and reinstate**: `MJCommunicationSendingDomainEntityServer` now refuses a save that creates or changes a row to `Verified` outside `Communications.VerifySendingDomain`, refuses any change to a `Revoked` row, resets a row to `Pending` when its DNS records change, and clears a provider domain ID left over from a changed domain name, provider or credential. Added `Communications.ReinstateSendingDomain` (Communications admins only), which moves a `Revoked` domain back to `Pending` with its earlier verification and provider domain ID cleared, and a Reinstate action in the Sending Domains tab; settings and DNS records of a revoked domain are locked there. `Communications.DeleteSendingDomain` reports success for a domain that is already revoked.

## 6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- cdbe74b: Remove version numbers (`V2`/`V1`) from Communication framework source files, exported classes, types, methods, integration test check classes/keys, metadata descriptions, docs, and environment variables before `6.3.0` release:
  - Rename files `V2Types.ts` → `DispatchTypes.ts`, `V2Drivers.ts` → `DispatchDrivers.ts`, `V2SendService.ts` → `CommunicationSendService.ts`, `checks/comms-v2-*.ts` → `checks/comms-*.ts`, and `guides/COMMUNICATIONS_V2_GUIDE.md` → `guides/COMMUNICATIONS_GUIDE.md`.
  - Rename exported symbols: `V2SendService` → `CommunicationSendService`, `V2DispatchConfig` → `CommunicationDispatchConfig`, `SendV2Result` → `CommunicationSendResult`, `SendV2RecipientOutcome` → `SendRecipientOutcome`, `SendV2OutcomeStatus` → `SendOutcomeStatus`, `ConfigureV2Dispatch` → `ConfigureDispatch`, `CheckV1ComplianceGate` → `CheckComplianceGate`, `CheckV1ComplianceGateBatch` → `CheckComplianceGateBatch`, `EntityCommunicationParams.UseV2` → `EntityCommunicationParams.UseCompliancePipeline`, `ConfigureCommsV2WorkQueue` → `ConfigureCommsWorkQueue`, `CommsV2*Checks` → `Comms*Checks` (`comms-v2-*` → `comms-*`), and `MJ_COMMS_V1_COMPLIANCE_GATE` → `MJ_COMMS_COMPLIANCE_GATE`.
  - **Breaking pre-release switch renames (`6.3.0-edge.2`–`edge.4`):** `MJ_COMMS_V1_COMPLIANCE_GATE` and `Message.ContextData.UseV2` are no longer read; update edge deployments to `MJ_COMMS_COMPLIANCE_GATE` and `Message.ContextData.UseCompliancePipeline` (or `EntityCommunicationParams.UseCompliancePipeline`).

## 6.3.0-edge.4

## 6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- cd98580: Implement MemberJunction Communications V2 (Comms V2): schema, metadata seeds, compliance gate with 9 rule drivers, endpoint resolution, link/pixel tracking, SendGrid webhook/domain auth, public preference center and admin dashboard, templated delivery, and IT188–IT192 integration test suites.

  Key behavior details:
  - V1 `SendSingleMessage` and `CoreActions` remain unchanged by default; opt into V1 compliance gating via `Message.CheckComplianceGate = true` or `MJ_COMMS_V1_COMPLIANCE_GATE=true`.
  - `EntityCommunicationsEngine.RunEntityCommunication` supports V2 routing via `UseV2 = true` and tags V1 bulk sends as `Message.MessageClass = 'Operational'`.
  - `MessageClass = 'Transactional'` sends require Owner privileges or the `Communications: Send Transactional` authorization.
  - A `Marketing` message must be sent under a preference (`Envelope.PreferenceID`); without one it is blocked with `PreferenceRequired` in every enforcement mode.
  - Every `Marketing` email carries the one-click unsubscribe header (`List-Unsubscribe`, `List-Unsubscribe-Post`), whether or not a compliance regime is enabled. The unsubscribe footer still comes only from an enabled regime.
  - A link whose click-tracked form would exceed 2,000 characters is left untracked.
  - The `MJ: Users` principal's email mapping is seeded (`metadata/entity-communication-message-types`), so users are reachable on a new installation.
  - `spDeleteEntityWithCoreDependencies` removes an entity's communication principals, endpoint links, preferences and principal-only suppressions with it, including the consent audit rows that reference them. A suppression that also names an endpoint (a hard bounce or complaint recorded against a principal) is kept with its entity link cleared, so the address stays blocked. Communication logs and sender types keep their rows with the entity link cleared.
  - Delivery guarantee is a setting, not an accident: `DeliveryGuarantee` (`At Most Once` | `At Least Once`) on `MJ: Communication Providers` (default `At Most Once`), `MJ: Communication Senders`, `MJ: Communication Runs` and `Envelope.DeliveryGuarantee`, most specific first. A log stuck `In-Progress` for 15 minutes is never resent under At Most Once (reported `OutcomeUnknown`; the recipient may miss it) and is reclaimed and resent under At Least Once (the recipient may get it twice).
  - Chunked runs are tracked in the new `MJ: Communication Run Chunks` table (one row per chunk, unique per run) and `CommunicationRun.ChunkCount`; the last chunk sets the run's `Status` to `Complete`, or `Failed` if any chunk was refused.
  - `CommunicationLog.IsDryRun` marks dry-run sends, and `CommunicationLog.DeferredPayload` holds a deferred message until it is dispatched; `CorrelationData` holds only the caller's data.
  - The database enforces one active `Admin Block` per address (filtered unique index) and keeps `MJ: Communication Consent Audit Logs` append-only (a trigger refuses updates and deletes, except the entity-delete cleanup in `spDeleteEntityWithCoreDependencies`).
  - The log claim and scheduled-deferral sweep now write `OUTPUT ... INTO` a table variable; the previous bare `OUTPUT` clause is refused by SQL Server on a table with an enabled trigger, which stopped retries and deferred sends from being claimed.
  - GDPR erasure clears a pending deferred message body and fails loudly if any log or activity cannot be scrubbed.
