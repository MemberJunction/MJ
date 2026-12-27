---
"@memberjunction/core": minor
"@memberjunction/inbox-core": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/record-preview-core": minor
"@memberjunction/ai-agents": minor
"@memberjunction/browser-extension-host": minor
---

Update Inbox app, resource, and workspace brand/onboarding icons to `fa-solid fa-envelope`, compact the Explorer shell top-nav search bar and action gaps below 1400px so `mj-app-nav` does not prematurely overflow at 1280×720, sync `prompt-categories` before `prompts` in regression DB setup so Inbox prompt category lookups resolve on fresh databases, and resolve pre-existing CI baseline hygiene issues (Turbo remote-cache PR gating in `browser-extension-ci.yml`, stale Angular/Server class-registration manifests, `__mj.ts` GraphQL schema import order, spec anti-pattern casts in `browser-extension-host`, and `check:standards` compliance).
