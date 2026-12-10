---
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-settings": minor
"@memberjunction/ng-explorer-core": minor
---

Keep the `@RegisterClass` classes of `@memberjunction/ng-dashboards`, `@memberjunction/ng-explorer-settings` and `@memberjunction/ng-explorer-core` in production builds of MJ Explorer. These packages now set `"sideEffects": true`. Before, a build with `optimization.scripts: true` removed every registered class that no code referred to by name, and most dashboards (Home, Actions, AI, Admin > Users / Roles / Applications / Permissions / SQL Logging, Chat > Tasks, Notifications) showed "not registered".
