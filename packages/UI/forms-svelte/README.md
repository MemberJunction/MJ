# @memberjunction/forms-svelte

> **Layer `L2S` (Zero-CodeGen Svelte 5 Entity Forms)** — **All 562+ MemberJunction entity forms in Svelte 5 with zero per-entity generated files.**
>
> Idiomatic Svelte 5 components and reactive state factories backed 100% by `@memberjunction/entity-forms-core` (`L2`) and `@memberjunction/forms-core` (`L0`) — inheriting metadata-driven layout synthesis, FLS/RLS enforcement, Left-Nav / Accordion chrome, live related-entity counts, validation, and Declarative Form Contributions automatically.

---

## Architecture

```mermaid
flowchart LR
    EFC["@memberjunction/entity-forms-core (L2)\nMJFormController · MJFieldController · MJFormChromeController · MJFormSchemaAdapter"]
    STATE["Svelte 5 Reactive State\nCreateMJFormState · CreateMJFieldState · CreateMJFormChromeState"]
    COMPS["@memberjunction/forms-svelte (L2S)\nEntityForm.svelte · FormSection.svelte · FormField.svelte · DeclarativeFormContributionHost.svelte"]

    EFC --> STATE --> COMPS
```

---

## Exports

| Export | Kind | Purpose |
|---|---|---|
| `EntityForm.svelte` | Svelte 5 Component | Full metadata-driven entity form with Edit/Save/Cancel/Delete toolbar, Left-Nav / Accordion chrome, section search, live related-entity counts, and Declarative Form Contributions |
| `FormSection.svelte` | Svelte 5 Component | Section panel with dirty-field dot and validation error counter |
| `FormField.svelte` | Svelte 5 Component | Accessible native field control bound to `MJFieldController` |
| `DeclarativeFormContributionHost.svelte` | Svelte 5 Component | Renders cross-framework `DeclarativeFormContribution` descriptors (`kpi-strip`, `field-group`, `related-view`, `embedded-display`) |
| `CreateMJFormState` | State Factory | Reactive wrapper around `MJFormController` returning `MJFormSvelteState` |
| `CreateMJFieldState` | State Factory | Reactive wrapper around `MJFieldController` returning `MJFieldSvelteState` |
| `CreateMJFormChromeState` | State Factory | Reactive wrapper around `MJFormChromeController` returning `MJFormChromeSvelteState` |

---

## Installation

```bash
pnpm add @memberjunction/forms-svelte @memberjunction/entity-forms-core @memberjunction/forms-core
```

---

## Quick Start (Svelte 5)

```svelte
<script lang="ts">
  import EntityForm from '@memberjunction/forms-svelte/components/EntityForm.svelte';
  import { SLIDEIN_FORM_CONFIG_SPEC } from '@memberjunction/forms-core';

  let { orderId }: { orderId: string } = $props();
</script>

<EntityForm
  EntityName="MJ_BizApps_Orders: Order Headers"
  PrimaryKey={orderId}
  Config={SLIDEIN_FORM_CONFIG_SPEC}
  OnAfterSave={(args) => console.log('Saved:', args.Success)}
/>
```

---

## Related Guides & Packages

- **[Forms Architecture Guide](../../../guides/FORMS_ARCHITECTURE_GUIDE.md)** — Full `L0 → L5` Forms architecture & Form Contributions
- [`@memberjunction/forms-core`](../forms-core/README.md) — L0 Pure Forms Core
- [`@memberjunction/entity-forms-core`](../entity-forms-core/README.md) — L2 Headless Entity Form Controllers
- [`@memberjunction/forms-react`](../forms-react/README.md) — L2R React equivalent
- [`@memberjunction/ng-base-forms`](../../Angular/Generic/base-forms/README.md) — L3A Angular Forms
