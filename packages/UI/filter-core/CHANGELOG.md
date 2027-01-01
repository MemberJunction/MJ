# @memberjunction/filter-core

## 6.3.0-edge.9

### Minor Changes

- 0f4c647: Lift MJ's canonical Filter Builder and Filter Pill Bar into L0/L1 `@memberjunction/filter-core` and L1R `@memberjunction/filter-react` (with true lift-and-shift delegation in `@memberjunction/ng-filter-builder`), build the Agent Channel Rule Builder & Live Sample-Message Simulator on `@memberjunction/filter-core/dom` inside L0/L1 `@memberjunction/agent-ux-core`, L1R `@memberjunction/agent-ux-react`, and L3A `@memberjunction/ng-agents`, add server-enforced Remotable Operations (`AgentInbox.SaveChannelPolicyRule`, `AgentInbox.SimulateChannelPolicy`, `AgentInbox.GetUntrustedMessageSummary`), add Colleague Free/Busy and External Polite Decline presets with configurable `ColleagueDomains` (default `[]`), tool-less facts-only untrusted trust ratings, RFC 3834 1/day/sender polite decline enforcement, and the persistent `guides/AGENT_INBOXES_GUIDE.md` guide.

### Patch Changes

- c416f75: Fix remaining #8601 test-type and Source guards CI failures for the edge.9 release:
  - Update `InboxAccountRow` and `InboxMessageRow` mock fixtures in `@memberjunction/ng-inbox-workspace` (`mj-inbox-workspace.dom.test.ts`) and typed mock internals in `@memberjunction/ng-dashboards` (`agent-inbox-1e-simple-my-agents.test.ts`) so `test:types` passes cleanly with zero errors.
  - Move the three `*.dom.test.ts` suites out of `__tests__/` into `src/dom/` in `@memberjunction/agent-ux-core`, `@memberjunction/filter-core`, and `@memberjunction/inbox-core` (and include `src/**/*.dom.test.ts` in `packages/UI/inbox-core/vitest.config.ts`) so `check-dom-spec-placement.mjs` passes and all DOM suites execute.
  - Add solid `.component.dom.test.ts` suites for all five new `#8601` Angular Generic components in `@memberjunction/ng-agents` (`MJAgentGuidedSetupWizardComponent`, `MJAgentRuleBuilderSimulatorComponent`, `MJAgentSetupHelperComponent`, `MJAgentSimpleOverviewComponent`, and `MJCommsTurnkeySetupComponent`), bringing the Generic DOM coverage ratchet down from 137 to 132 (within the `--max-none=134` gate).
