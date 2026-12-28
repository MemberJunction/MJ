---
"@memberjunction/core": minor
"@memberjunction/action-runtime": minor
"@memberjunction/ai-agent-harness": minor
"@memberjunction/db-auto-doc": minor
"@memberjunction/inbox-core": minor
"@memberjunction/inbox-server": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-entity-communications": minor
"@memberjunction/query-gen": minor
---

Scrub sensitive QA credentials, personal/third-party email addresses, residual real thread fixtures, and local developer home paths across shipped runtime code, onboarding prompt metadata, test fixtures, scripts, and documentation. In `@memberjunction/ng-entity-communications`, derive the preview sender address from the active provider's current user email with a neutral `sender@example.com` fallback.
