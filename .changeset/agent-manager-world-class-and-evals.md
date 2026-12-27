---
"@memberjunction/core": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-agent-manager": minor
"@memberjunction/testing-engine": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/task-graph": minor
"@memberjunction/ng-dashboards": minor
---

Upgrades `Agent Manager` with grounded Connected Account/Category/AgentType metadata, `#8324` Entity-Layer Inbox Binding Guard and `#8305` Universal Binding Request Card least-privilege guidance, pure `AgentSpec` diagnostics & modification-safety diffing (`DiagnoseAgentSpec`, `ComputeAgentSpecDiff`), hardened `AgentArchitectAgent` and `PlanningDesignerAgent` validation gates, `CategoryID`/`AgentTypePromptParams` round-tripping on `AgentSpec`/`AgentSpecSync`, and a comprehensive 7-scenario MJ Testing Framework evaluation suite + `Agent Manager Quality` rubric.

Publishes the Agent Manager rubric, updates model routing and adds an instantiable Flow template. Makes agent saves transactional, preserves input artifacts and workflow settings, and reports conversion losses and trigger failures.
