---
"@memberjunction/core-entities": patch
"@memberjunction/ng-base-application": minor
"@memberjunction/ng-ui-components": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-settings": minor
"@memberjunction/ng-bootstrap": patch
"@memberjunction/ng-entity-permissions": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-shared": patch
---

Redesign the MemberJunction Admin application into four authorization-gated tabs (`Overview`, `Analytics & Audit`, `Identity & Access`, `System & Dev`), move ERD into Data Explorer, add `AuthorizationName` nav-item gating, add accordion support to `<mj-left-nav>`, add the `inline` variant to `<mj-page-header>`, and add fluid wide layouts, responsive mobile support, a resizable slide-in user drawer, deep linking, and `UserInfoEngine` preference persistence.

**Upgrade note:** Built-in `Developer` and `Integration` roles are granted `Admin: Access` and `Data Explorer: ERD` automatically. Custom roles that have access to the Admin application (or need the ERD tab in Data Explorer) will see no Admin tabs until they are granted `Admin: Access` (or one of the granular `Admin: Overview`, `Admin: Analytics`, `Admin: Identity & Access`, `Admin: System & Dev` authorizations). Additionally, the `SystemHealthWidget` dashboard widget (available on Home and custom dashboards) now requires `Admin: Overview` or `Admin: System & Dev` authorization; users without either will see a permission message in place of telemetry metrics.
