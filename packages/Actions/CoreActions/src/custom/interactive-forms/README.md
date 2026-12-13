# Interactive Forms & Form Contributions Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/interactive-forms/`)

Complete runtime authoring lifecycle for entity form overrides (`ComponentSpec` + `MJ: Entity Form Overrides`) and slot-based form contributions (`MJ: Entity Form Contributions`). Mutation actions enforce strict scope ownership checks (`User` -> caller, `Role` -> membership, `Global` -> admin) via shared helpers in `_shared.ts`.

---

## Action Catalog (12 actions)

### Read-Only Introspection & Scaffolding (5 actions)

| Action Name | Class Name | Key Parameters | Purpose |
|---|---|---|---|
| `__GetEntitySchemaForForm` | `GetEntitySchemaForFormAction` | `EntityName` | Returns curated `CuratedFormSchema` (FKs resolved to `{ entity, displayField }`, value lists annotated, audit fields stripped) |
| `__GetDefaultFormScaffoldForEntity` | `GetDefaultFormScaffoldForEntityAction` | `EntityName` | Generates a working baseline form-role `ComponentSpec` mirroring the CodeGen Angular form layout |
| `__GetActiveFormForEntity` | `GetActiveFormForEntityAction` | `EntityName` | Output `Result`: resolved Active override + all applicable variants for `(entity, ContextUser)` |
| `__GetFormCompositionForEntity` | `GetFormCompositionForEntityAction` | `EntityName` | Server-side metadata composition of an entity's form sections (for agents without a live browser snapshot) |
| `__GetFormContributionsForEntity` | `GetFormContributionsForEntityAction` | `EntityName` | Lists active/pending widget contributions for an entity with `ReplacesSectionKeys`, `ReplacesFieldNames`, `InSectionKey`, `SectionPosition` |

### Full-Form Override Lifecycle (4 actions)

| Action Name | Class Name | Key Parameters | Purpose |
|---|---|---|---|
| `__CreateInteractiveForm` | `CreateInteractiveFormAction` | `EntityName`, `Name`, `Description`, `Notes`, `Spec` | Net-new only — creates `MJ: Components` v1.0.0 + Active User-scope Override; fails `ALREADY_EXISTS` if an Active override exists |
| `__ModifyInteractiveForm` | `ModifyInteractiveFormAction` | `OverrideID`, `Spec`, `Notes`, `VersionBumpKind` | Modifies Pending component in place or creates new Pending v(N+1) + sibling Pending Override when source is Active (User-scope clamped) |
| `__ActivateInteractiveFormVersion` | `ActivateInteractiveFormVersionAction` | `OverrideID` | Promotes a Pending override to Active and atomically demotes the prior Active sibling |
| `__RevertInteractiveForm` | `RevertInteractiveFormAction` | `ActiveOverrideID`, `TargetComponentID` | Re-points an Active override to an older Component row in the same `Name` lineage (pure UPDATE, no new rows) |

### Slot-Based Form Contribution Lifecycle (3 actions)

| Action Name | Class Name | Key Parameters | Purpose |
|---|---|---|---|
| `__CreateFormContribution` | `CreateFormContributionAction` | `EntityName`, `Name`, `Description`, `Notes`, `Spec` (with `spec.formContribution`) | Creates a `Widget` Component v1.0.0 (`Draft`) + `MJ: Entity Form Contributions` row |
| `__ModifyFormContribution` | `ModifyFormContributionAction` | `ContributionID`, `Spec`, `VersionBumpKind` (`in-place` \| `patch` \| `minor` \| `major`), `Notes` | Updates caller's Pending contribution in place or forks a new bumped version |
| `__ActivateFormContributionVersion` | `ActivateFormContributionVersionAction` | `ContributionID` | Promotes caller's Pending contribution to Active and demotes any prior Active sibling sharing `(EntityID, ContributionKey)` |

---

## Recommended Agent Loop

1. Call `__GetEntitySchemaForForm` + `__GetActiveFormForEntity` (and optionally `__GetFormCompositionForEntity`).
2. If no active override exists, scaffold with `__GetDefaultFormScaffoldForEntity` and save with `__CreateInteractiveForm`; otherwise iterate with `__ModifyInteractiveForm`.
3. Preview, then promote via `__ActivateInteractiveFormVersion` (or roll back via `__RevertInteractiveForm`).

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
