---
"@memberjunction/agent-ux-core": patch
"@memberjunction/agent-ux-react": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-agents": patch
"@memberjunction/inbox-server": patch
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-react": patch
"@memberjunction/ng-agents": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Add dedicated Agent Inboxes section in the Unified Inbox (excluded from Combined View by default, with `?account=` URL round-trip and quarantine/provenance banners), lift the Simple My Agents Overview into L0/L1 `@memberjunction/agent-ux-core`, L1R `@memberjunction/agent-ux-react`, and L3A `@memberjunction/ng-agents` with an ultra-thin L4A Explorer host, and back overview loading, handle updates, and safety preset application with server-enforced Remotable Operations (`AgentInbox.GetAgentOverview`, `AgentInbox.UpdateAgentHandle`, `AgentInbox.ApplyPolicyPreset`).
