---
"@memberjunction/ng-bootstrap": patch
"@memberjunction/ng-bootstrap-lite": patch
---

Regenerate browser class-registration manifests with built package declarations so unexported symbols from `@memberjunction/ng-auth-services` (subpath-only auth providers), `@memberjunction/ng-explorer-core`, and `@memberjunction/ng-dashboards` are excluded while retaining `@memberjunction/core-entities` registrations added in #7504.
