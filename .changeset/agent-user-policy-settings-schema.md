---
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/server": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-engine-base": minor
"@memberjunction/aiengine": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-actions": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
---

Add base-agent-declared `UserPolicySettingsSchema` inside `AIAgent.Configuration` JSON, nullable `AIAgentUserPolicy.Settings` JSON column (`IAgentUserPolicySettings` / `UserPolicySettings` bag) with SQL Server and PostgreSQL migrations, schema validation/default inheritance in `AgentUserPolicyEngine` / `BaseAIEngine` / `MJAIAgentUserPolicyEntityServer` / prompt context, starter Chief of Staff settings schema metadata, and a redesigned dynamic Governance Policy UI that mixes standard and agent-specific settings with grouping, customization indicators, visibility gating, and reset-to-defaults controls.
