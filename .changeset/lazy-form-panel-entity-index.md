---
"@memberjunction/codegen-lib": minor
"@memberjunction/ng-base-forms": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-explorer-app": minor
"@memberjunction/ng-core-entity-forms": minor
---

Entity forms load the lazily loaded chunks that register form panels for their entity before they mount, so a deep link or reload shows those panels. The lazy-config generator now records each registration's literal `metadata.entity` and emits `LAZY_FEATURE_ENTITY_INDEX`; `LazyModuleRegistry` gains `RegisterEntityIndex`, `LoadRegistrationsForEntity` and `LoadFormPanelsForEntity`, and `<mj-entity-form-host>` reaches it through the new `LAZY_FORM_PANEL_LOADER` token. The AI Agent Run form hosts an `after-fields` panel slot.
