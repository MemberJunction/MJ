---
"@memberjunction/core": minor
"@memberjunction/ai-agents": minor
"@memberjunction/inbox-server": minor
"@memberjunction/server-bootstrap": minor
---

Pilot #1 of the MJ Core Workflows Dogfood Initiative: migrate Unified Inbox message triage (`InboxService.runIngestionPipeline`, `TriageThread`, and `ReTriageThread`) into a first-class shipped MJ Flow workflow (`Inbox: Message Triage Workflow`) with org-pluggable workflow resolution (`ResolveConfiguredWorkflow` / `Inbox.TriageWorkflow` application setting), 5 overrideable `@RegisterClass(BaseAction, ...)` step actions, `$0` deterministic rule short-circuiting, an extensible Urgent/VIP escalation hook, and narrow `#8324` Entity-Layer Agent Inbox Binding scope enforcement.
