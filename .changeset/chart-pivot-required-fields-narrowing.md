---
"@memberjunction/viewing-core": patch
"@memberjunction/ng-entity-viewer": patch
---

Narrow `RunViewParams.Fields` for complete Chart and Pivot view configurations before renderer mount (including `<mj-data-viewer>` and `[ViewID]` loads) while preserving primary keys, `OrderBy`, master-detail bindings, and `universalSettings` filter/sort/format columns so large analytical views avoid hitting the 16 MiB `MaxResultBytes` limit, and automatically reload when Chart/Pivot studio edits or view switches change the required field set.
