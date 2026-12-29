---
"@memberjunction/ng-base-forms": patch
"@memberjunction/ng-core-entity-forms": patch
"@memberjunction/ng-bootstrap": patch
---

Upgrade AI Agent Run skill observability and add a custom left-nav `MJ: AI Skills` form:
- Fix timeline skill pill spacing, make pills clickable to open `MJ: AI Skills` without selecting the step row, and attach a cached rich Skill Hovercard (`AISkillRecordPreviewPopoverComponent`) displaying Activation Mode, Category/Status, Description snippet, Linked Actions & Bound Agents counts, and a leftmost primary "Open Skill →" action.
- Upgrade the AI Agent Run step inspector Skills tab with the same Skill Hovercard + "Open Skill" navigation link, fix horizontal right-edge clipping in the Provenance of Authority card, and prevent raw JSON from rendering beneath the Skills/Workflow tabs.
- Introduce a modern left-nav `MJ: AI Skills` form (`MJAISkillFormComponentExtended`, `AISkillFormPolicy`, `AISkillOverviewPanel`, `AISkillInstructionsPanel`, `AISkillActionsPanel`, `AISkillAgentsPanel`) with inline edit support, KPI stat chips, quick-jump action/agent links, and full MJ Forms Architecture integration.
