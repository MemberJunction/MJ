---
"@memberjunction/ng-entity-viewer": patch
---

Apply User View GridState `columnSettings[].format.conditionalRules` in `EntityDataGridComponent` when building column definitions, evaluating rules in order (first match wins) with safe CSS color validation and recycled-cell style clearing (#6345).
