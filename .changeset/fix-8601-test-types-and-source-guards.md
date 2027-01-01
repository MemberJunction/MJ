---
"@memberjunction/agent-ux-core": patch
"@memberjunction/filter-core": patch
"@memberjunction/inbox-core": patch
"@memberjunction/ng-agents": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-inbox-workspace": patch
---

Fix remaining #8601 test-type and Source guards CI failures for the edge.9 release:

- Update `InboxAccountRow` and `InboxMessageRow` mock fixtures in `@memberjunction/ng-inbox-workspace` (`mj-inbox-workspace.dom.test.ts`) and typed mock internals in `@memberjunction/ng-dashboards` (`agent-inbox-1e-simple-my-agents.test.ts`) so `test:types` passes cleanly with zero errors.
- Move the three `*.dom.test.ts` suites out of `__tests__/` into `src/dom/` in `@memberjunction/agent-ux-core`, `@memberjunction/filter-core`, and `@memberjunction/inbox-core` (and include `src/**/*.dom.test.ts` in `packages/UI/inbox-core/vitest.config.ts`) so `check-dom-spec-placement.mjs` passes and all DOM suites execute.
- Add solid `.component.dom.test.ts` suites for all five new `#8601` Angular Generic components in `@memberjunction/ng-agents` (`MJAgentGuidedSetupWizardComponent`, `MJAgentRuleBuilderSimulatorComponent`, `MJAgentSetupHelperComponent`, `MJAgentSimpleOverviewComponent`, and `MJCommsTurnkeySetupComponent`), bringing the Generic DOM coverage ratchet down from 137 to 132 (within the `--max-none=134` gate).
