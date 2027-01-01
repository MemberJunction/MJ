# @memberjunction/agent-ux-react

## 6.3.0-edge.9

### Minor Changes

- b50cb91: Add dedicated Agent Inboxes section in the Unified Inbox (excluded from Combined View by default, with `?account=` URL round-trip and quarantine/provenance banners), lift the Simple My Agents Overview into L0/L1 `@memberjunction/agent-ux-core`, L1R `@memberjunction/agent-ux-react`, and L3A `@memberjunction/ng-agents` with an ultra-thin L4A Explorer host, and back overview loading, handle updates, and safety preset application with server-enforced Remotable Operations (`AgentInbox.GetAgentOverview`, `AgentInbox.UpdateAgentHandle`, `AgentInbox.ApplyPolicyPreset`).
- 2c38356: Add 4-step Guided Agent Setup wizard, 5-step Turnkey Communications Setup screen, conversation-pinned CapabilityEnvelopeJSON enforcement across chat/resume/realtime sessions, scoped Agent Instance Setup actions, and caller-identity verification in BaseAgentManagementAction.
- 0f4c647: Lift MJ's canonical Filter Builder and Filter Pill Bar into L0/L1 `@memberjunction/filter-core` and L1R `@memberjunction/filter-react` (with true lift-and-shift delegation in `@memberjunction/ng-filter-builder`), build the Agent Channel Rule Builder & Live Sample-Message Simulator on `@memberjunction/filter-core/dom` inside L0/L1 `@memberjunction/agent-ux-core`, L1R `@memberjunction/agent-ux-react`, and L3A `@memberjunction/ng-agents`, add server-enforced Remotable Operations (`AgentInbox.SaveChannelPolicyRule`, `AgentInbox.SimulateChannelPolicy`, `AgentInbox.GetUntrustedMessageSummary`), add Colleague Free/Busy and External Polite Decline presets with configurable `ColleagueDomains` (default `[]`), tool-less facts-only untrusted trust ratings, RFC 3834 1/day/sender polite decline enforcement, and the persistent `guides/AGENT_INBOXES_GUIDE.md` guide.

### Patch Changes

- Updated dependencies [b50cb91]
- Updated dependencies [2c38356]
- Updated dependencies [0f4c647]
- Updated dependencies [c416f75]
  - @memberjunction/agent-ux-core@6.3.0-edge.9
