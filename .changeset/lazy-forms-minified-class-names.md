---
"@memberjunction/ng-base-forms": patch
"@memberjunction/ng-explorer-core": patch
---

Record forms load again after a page refresh or from a direct link in a minified build. The on-demand forms bundle is found by its base class's name, which minifying shortens, so `BaseFormComponent`, `BaseFormSectionComponent`, `BaseFormPanel` and `BaseFormToolbarAction` now record their real names with `StampClassName`.
