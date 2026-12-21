---
"@memberjunction/core": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/ai-engine-base": minor
"@memberjunction/aiengine": minor
"@memberjunction/ai-agents": minor
"@memberjunction/conversations-runtime": minor
"@memberjunction/scheduling-engine": minor
"@memberjunction/core-actions": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/sql-converter": minor
---

Fix 3-level agent template routing, template-owner primary-instance isolation, L2 template fallbacks, and multi-level UI onboarding suppression (Slice 1 of metadata overrides & agent instantiation):

- Prevent template agents (`InstantiationMode !== 'None'`) from auto-promoting or persisting `IsPrimaryInstance = true` in `MJAIAgentEntityServer.Save()`, `findActiveSiblingsForOwnerAndRoot`, and `clearOtherPrimaryInstances`, paired with a SQL Server + PostgreSQL cleanup migration (`V202612071253__v6.3.x__Cleanup_Template_IsPrimaryInstance`).
- Exclude templates from `BaseAIEngine.GetUserDerivedAgents` (by default) and `ResolvePrimaryUserAgentInstance`, traverse full multi-hop inheritance chains, and add `ResolveNearestTemplateFallback` to prevent bypassing L2 org templates to raw L1 roots.
- Update `AgentWakeTriggerService`, `InboundCommsWakeRouter`, `UserRoutineDispatcherDriver`, `DefaultAgentResolver`, `SendInterAgentRequestAction`, `AgentChannelAction`, `ListAvailableRhythmsAction`, `ManageMyAgentInstanceAction`, and `AgentSubAgentExecutionHelper` for full 3+ level template hierarchies and L2 fallbacks.
- Fix `MyAgentsSectionComponent`, `SelectableAgentsForGovernance`, `PartitionAgentRoster`, `BaseChiefOfStaffPage`, and `ConversationAgentPickerComponent` so L2 templates are offered over superseded L1 roots, both disappear after L3 onboarding, and admin-owned L2 templates stay in Shared/Catalog rather than My Agents.
