---
"@memberjunction/core": minor
"@memberjunction/inbox-server": minor
"@memberjunction/integration-test-suite": minor
---

Prefer the governed `Inbox Management` Unified Inbox skill in Chief of Staff, package all 12 governed Inbox actions with hardened action/binding contracts, and add deterministic (`IT252`) and live-model (`IT253`) integration tests.

- **Chief of Staff prompt routing (`metadata/prompts/templates/chief-of-staff/chief-of-staff.template.md`):** Instructs Chief of Staff to prefer the governed `Inbox Management` skill first for Email and Microsoft Teams reading, searching, categorizing, tagging, drafting, and governance-checked sending (working seamlessly without requiring direct MS Email/Teams OAuth binding on Chief of Staff), while retaining direct OAuth tools as secondary fallbacks.
- **Complete `Inbox Management` skill packaging (`metadata/ai-skills/.inbox-management-skill.json`, `templates/inbox-management.skill.md`, `metadata/actions/.inbox-actions.json`):** Packages all 12 governed Inbox actions (`Search Inbox Messages`, `Get Inbox Thread`, `Draft Inbox Reply`, `Send Inbox Message`, `Categorize & Tag Inbox Thread`, `Attach Inbox Message to Record`, `Snooze or Archive Inbox Thread`, `Simulate Inbox Triage Plan`, `Apply Inbox Triage Plan`, `Rollback Inbox Triage Plan`, `Explain Inbox Thread Triage`, and `Execute Inbox Provider Action`), anchors all 12 in `LoadInboxServer()`, and aligns action parameter & result-code metadata (`PENDING_APPROVAL`, `AGENT_NOT_BOUND`, `Priority`, `UnreadOnly`, `TagName`, `AccountID`, `BodyPlainText`, `Subject`).
- **Inbox action & binding-gate fixes (`@memberjunction/inbox-server`):**
  - Forward `Priority`, `UnreadOnly`, `TagName`, and bounded `Limit` in `SearchInboxMessagesAction` and enrich projected `ThreadsJSON` rows with FLS-safe channel/sender/tag summary provenance.
  - Support direct `BodyPlainText` / `Subject` governed drafting in `DraftInboxReplyAction` / `InboxService.DraftReply` while continuing to enforce `AllowAgentDrafting` governance and canonical audience hashing.
  - Auto-resolve a single unambiguous Email account in `SendInboxMessageAction` when `AccountID` is omitted (failing closed on `AGENT_NOT_BOUND` or ambiguity) and allow omitting `AccountID`/`RecipientsJSON` on `Reply`/`Reply All` with `ThreadID`.
  - Normalize case-insensitive `Priority` and parse JSON-array or comma-separated `Tags` in `CategorizeAndTagInboxThreadAction`.
  - Enforce `TrustedAgentID` / `AGENT_NOT_BOUND` binding checks in `ApplyInboxTriagePlanAction` and `RollbackInboxTriagePlanAction`, and revalidate `INBOX_HMAC_SECRET` in `getActionInboxService()`.
- **Pure-MJ Integration Tests (`@memberjunction/integration-test-suite`, `metadata-optional/integration-test`):**
  - `IT252` (`inbox-management-skill`, deterministic `$0`): verifies all 12 governed Inbox actions end-to-end across Email + Teams, governance enforcement, cross-user RLS isolation, and fail-closed OAuth `AGENT_NOT_BOUND` checks.
  - `IT253` (`cos-inbox-skill-live`, live-model): verifies a derived personal Chief of Staff instance activating `Inbox Management` across synthetic Email + Teams threads with zero direct OAuth bound, tagging + drafting without sending, and blocking unapproved external sends under governance.
