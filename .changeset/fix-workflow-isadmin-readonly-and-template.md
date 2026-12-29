---
"@memberjunction/core": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/clustering-engine": minor
"@memberjunction/communication-engine": minor
"@memberjunction/core-actions": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/inbox-server": minor
"@memberjunction/ng-connected-accounts": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-explorer-settings": minor
"@memberjunction/ng-workflow-studio": minor
"@memberjunction/task-graph": minor
---

Fix SQL Server `NCHAR(15)` trailing-space `User.Type` comparisons across Workflow Studio and the monorepo by using the canonical `UserInfo.IsOwner` getter (and trimming role names in `WorkflowReader.IsAdmin()`), add read-only viewer fallback with Safe Preview and Clone-to-Edit in Workflow Studio when a user has `canView` without `canEdit`, and wrap literal Nunjucks syntax examples in `agent-manager.template.md` inside `{% raw %}...{% endraw %}` with a regression test scanning Agent Manager and Workflow prompt templates.
