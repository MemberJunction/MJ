---
"@memberjunction/filter-core": patch
"@memberjunction/filter-react": patch
"@memberjunction/ng-filter-builder": patch
"@memberjunction/agent-ux-core": patch
"@memberjunction/agent-ux-react": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-agents": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-agents": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Lift MJ's canonical Filter Builder and Filter Pill Bar into L0/L1 `@memberjunction/filter-core` and L1R `@memberjunction/filter-react` (with true lift-and-shift delegation in `@memberjunction/ng-filter-builder`), build the Agent Channel Rule Builder & Live Sample-Message Simulator on `@memberjunction/filter-core/dom` inside L0/L1 `@memberjunction/agent-ux-core`, L1R `@memberjunction/agent-ux-react`, and L3A `@memberjunction/ng-agents`, add server-enforced Remotable Operations (`AgentInbox.SaveChannelPolicyRule`, `AgentInbox.SimulateChannelPolicy`, `AgentInbox.GetUntrustedMessageSummary`), add Colleague Free/Busy and External Polite Decline presets with configurable `ColleagueDomains` (default `[]`), tool-less facts-only untrusted trust ratings, RFC 3834 1/day/sender polite decline enforcement, and the persistent `guides/AGENT_INBOXES_GUIDE.md` guide.
