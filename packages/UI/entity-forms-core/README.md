# @memberjunction/entity-forms-core (L2)

Framework-agnostic MemberJunction entity forms runtime (zero Angular, React, or Svelte imports).

## Core Modules
- `MJFormSchemaAdapter`: transforms any `EntityInfo` + `EntityFieldInfo[]` + `EntityRelationshipInfo[]` into a canonical `IFormLayoutSchema` respecting Field-Level Security (enabling zero-codegen forms for all 562+ MJ entities in React, Svelte, and Angular).
- `MJFormController`: headless `BaseEntity` lifecycle state machine (`Load`, `BindRecord`, `CreateNew`, `Validate`, `Save`, `Cancel`, `Delete`, `Refresh`, `Navigate`, reactive `Subscribe` / `GetSnapshot`).
- `MJFieldController`: headless field render descriptor, type-safe coercion, and debounced FK autocomplete search via `RunView.FromMetadataProvider`.
- `MJFormChromeController`: layout mode resolution (`accordion` vs `left-nav`), section search, single-round-trip `UNION ALL` related-entity count prefetching, and `UserInfoEngine`-persisted chrome preferences.
- `MJFormContributionEngine`: contribution winner resolution, user-hidden panel filtering, and `DeclarativeFormContribution` runtime evaluation.
