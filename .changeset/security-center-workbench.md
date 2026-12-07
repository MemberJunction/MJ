---
"@memberjunction/core": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-entity-permissions": minor
"@memberjunction/ng-explorer-settings": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-agents": minor
"@memberjunction/ng-file-storage": minor
---

Admin → Identity & Access gains a Security Center that replaces the Permissions section: an entity browser with field-level security status, the field × role matrix for Allow/Deny/No Access rules with an atomic Save All, the enable-and-snapshot flow for turning field-level security on, entity-level permissions as a second tab, and an effective-access simulator that previews unsaved edits for a user or a set of roles. The Admin containers also stop mounting two sections at once when a `?section=` link opens a tab that had a different section restored.
