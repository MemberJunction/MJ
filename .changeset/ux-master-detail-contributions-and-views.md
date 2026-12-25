---
"@memberjunction/display-core": patch
"@memberjunction/viewing-core": patch
"@memberjunction/ng-data-viewer": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-base-forms": patch
"@memberjunction/ng-core-entity-forms": patch
"@memberjunction/ng-bootstrap": patch
"@memberjunction/ng-bootstrap-lite": patch
"@memberjunction/react-display-showcase": patch
---

Upgrade Grid Master-Detail row expansion to support 4-channel inbound FK discovery (1:N regardless of `DisplayInForm`, multi-FK OR groups, M:N `joinView` subqueries, and polymorphic `EntityIDFieldName` links), any accessible saved `MJ: User View` across all 13 built-in display modalities (plus `inherit`), and any registered Form Contribution (`BaseFormPanel` or metadata `MJ: Entity Form Contributions`) via a decoupled `BaseFormDetailContributionDriver` with frameless `EmbeddedInDetailRow` rendering and zero circular dependencies.
