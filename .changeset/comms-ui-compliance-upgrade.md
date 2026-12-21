---
"@memberjunction/communication-types": minor
"@memberjunction/communication-engine": minor
"@memberjunction/communication-sendgrid": minor
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/core-actions": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-communications": minor
"@memberjunction/ng-dashboards": minor
---

Upgraded the Communications workspace and supporting backend capabilities to the unified Communications compliance infrastructure:

- **Communication Types, Engine & SendGrid**: Extended `CreateDomainAuthParams` with `AutomaticSecurity`, `CustomDkimSelector`, `CustomSpf`, and `Default`, updated `SendGridProvider` to forward all DNS provisioning options and map manual-security records (`mail_server`, `dkim`, `subdomain_spf`), and exposed `CommunicationLogID` on `MessageResult`.
- **CoreActions (`Send To Audience`)**: Extended `SendToAudienceAction` and its metadata parameters to support `SendingEnvelope` + `MessagePayload` dispatch (`SenderID`, `PreferenceID`, `MessageClass`, `ChannelID`, `ProviderID`, `TemplateID`, `ExcludeSources`, `ScheduledAt`, `IsDryRun`, `DeliveryGuarantee`, `HTMLBody`) alongside redacted `PreviewRecipients` and compliance outcome outputs.
- **MJCoreEntitiesServer (`MJJurisdictionMemberEntityServer`)**: Added server-side DAG integrity validation on `MJ: Jurisdiction Members` saves to prevent self-membership, duplicate edges, and multi-hop cycles.
- **MJServer (`Communications.EraseEndpointPII`, `Communications.SendTestMessage`, `Communications.InspectJurisdiction`, `Communications.GetLogAggregates`, `Communications.TransitionPrincipalPreference`, Sending Domain DNS, Sandboxed Test Preview Routes)**: Exposed `Communications.EraseEndpointPII` (dry-run preview + live GDPR PII erasure), `Communications.SendTestMessage` (Preview, DryRun, and live single-recipient test sends with template rendering, optional FLS-projected Preview-as-Person hydration, automatic sandboxed preview unsubscribe/preference URLs, and optional compliance gate), `Communications.InspectJurisdiction` (authoritative transitive rollup, effective regimes, active rule counts, and quiet-hours IANA timezones), `Communications.GetLogAggregates` (server-side `count_only` aggregations for Monitor, Providers, and Bulk Runs), `Communications.TransitionPrincipalPreference` (atomic preference state transition + consent audit log write inside `RunInEntityTransaction`), non-mutating `preview` / `preview-<senderId>` token support on `/comms/unsubscribe/:token` and `/comms/preferences/:token` (returning allowlisted sender branding and static sample preferences without querying `MJ: Communication Preferences`), forwarded full DNS provisioning options in `Communications.CreateSendingDomain`, and added live DNS verification fallback (`VerifyDnsRecordsLive`) for custom/manual DNS records in `Communications.VerifySendingDomain`.
- **Generic Communications (`@memberjunction/ng-communications`)**: Added `PreviewMode` test-send banner and simulated save/unsubscribe messaging to `CommsPreferenceCenterComponent` so test-send links render the real hosted preference center without mutating consent records.
- **Explorer Dashboards (`Communication`)**: Upgraded New Message (with Audience vs. Single/Test Email mode and HTML body support), Monitor, Logs & Threads, Providers & Ingress (with Test Send modal), Templates (with Send Test Email modal), Bulk Runs, and Compliance & Admin (with full Sending Domains & DNS inline editor, provisioning options, custom DNS record CRUD, DMARC helper, copy buttons, validation error diagnostics, revoke confirmation modal, and Hybrid Jurisdictions & Hierarchy inspector with vanilla-form New/Edit links, parent/child membership management, transitive effective regimes/timezones rollup, and Gate Simulator handoff).
- **Sending domain, erasure and audience-send hardening**: `MJCommunicationSendingDomainEntityServer` puts a saved sending domain back to `Pending` (clearing `VerifiedAt` and DNS record validation) when its domain name, provider, credential or provider domain ID changes; `Communications.VerifySendingDomain` and `Communications.CreateSendingDomain` refuse a `Revoked` domain, and live-DNS verification of hand-entered records is refused for a provider that issues its own domain-authentication records; `BaseEngine.StartLog` records `RecipientAddress`, and erasure also finds older classic-send logs by the `To` value in `MessageContent`; a templated `SendToAudience` loads and stores only the record fields its template references; Communication tabs embedded in the shell ignore other tabs' query-param changes.
