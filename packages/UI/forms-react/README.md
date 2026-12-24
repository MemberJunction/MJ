# @memberjunction/forms-react

> **Layer `L2R` (Zero-CodeGen React Entity Forms)** — **All 562+ MemberJunction entity forms in React / Next.js on Day 1, with zero per-entity generated files.**
>
> Thin native React components and hooks powered by `@memberjunction/entity-forms-core` (`L2`) and `@memberjunction/forms-core` (`L0`), supporting Left-Nav & Accordion chrome, live related-entity counts, clickable foreign-key pills, FLS/RLS enforcement, Declarative Form Contributions, and DEV-only `L0 → L5` Layer X-Ray (`Ctrl+Shift+L`).

![Zero-CodeGen Live React EntityForm on More Cheese Order Headers with Left-Nav rail, live related-entity counts, and clickable FK pill](../../../guides/assets/viewing-and-queries/react-entity-form-morecheese-orders.png)

![10px Nested Layer X-Ray over React EntityFormDrawer and DataGrid — L5 to L2R to L1R to L1](../../../guides/assets/viewing-and-queries/react-entity-form-layer-xray.png)

---

## Architecture

```mermaid
flowchart LR
    EFC["@memberjunction/entity-forms-core (L2)\nMJFormController · MJFieldController · MJFormChromeController · MJFormSchemaAdapter"]
    HOOKS["React Hooks\nUseMJFormController · UseMJFieldController · UseMJFormChromeController"]
    COMPS["@memberjunction/forms-react (L2R)\n<EntityForm/> · <FormSection/> · <FormField/> · <DeclarativeFormContributionHost/>"]

    EFC --> HOOKS --> COMPS
```

---

## Exports

| Export | Kind | Purpose |
|---|---|---|
| `<EntityForm />` | Component | Complete metadata-driven entity form with toolbar (Edit/Save/Cancel/Delete), section search, Left-Nav / Accordion chrome, live related-entity counts, FK navigation links, and Declarative Form Contributions |
| `<FormSection />` | Component | Collapsible / tabbed form section with unsaved-changes dot and invalid-field badge |
| `<FormField />` | Component | Native accessible field control driven by `MJFieldController` (text, number, currency, date, select, checkbox, FK pill/picker, URL/email/phone links) |
| `<DeclarativeFormContributionHost />` | Component | Renders cross-framework `DeclarativeFormContribution` descriptors (`kpi-strip`, `field-group`, `related-view`, `embedded-display`) |
| `UseMJFormController` | Hook | Subscribes a React component to `MJFormController` state snapshots & actions |
| `UseMJFieldController` | Hook | Binds a single field to `MJFieldController` validation, coercion, and FK lookup search |
| `UseMJFormChromeController` | Hook | Drives Left-Nav/Accordion switching, section search, and related-section counts |

---

## Installation

```bash
pnpm add @memberjunction/forms-react @memberjunction/entity-forms-core @memberjunction/forms-core
```

---

## Quick Start (React / Next.js)

```tsx
import { EntityForm } from '@memberjunction/forms-react';
import { SLIDEIN_FORM_CONFIG_SPEC } from '@memberjunction/forms-core';

export function OrderSlideIn({ orderId, onNavigate }: {
  orderId: string;
  onNavigate: (entityName: string, recordId: string) => void;
}) {
  return (
    <EntityForm
      entityName="MJ_BizApps_Orders: Order Headers"
      primaryKey={orderId}
      config={{ ...SLIDEIN_FORM_CONFIG_SPEC, EnableRecordLinks: true }}
      onNavigate={(args) => onNavigate(args.EntityName, args.PrimaryKey)}
      onAfterSave={(args) => console.log('Saved order:', args.Success)}
    />
  );
}
```

---

## Related Guides & Packages

- **[Forms Architecture Guide](../../../guides/FORMS_ARCHITECTURE_GUIDE.md)** — Full `L0 → L5` Forms architecture & Form Contributions
- [`@memberjunction/forms-core`](../forms-core/README.md) — L0 Pure Forms Core
- [`@memberjunction/entity-forms-core`](../entity-forms-core/README.md) — L2 Headless Entity Form Controllers
- [`@memberjunction/forms-svelte`](../forms-svelte/README.md) — L2S Svelte 5 equivalent
- [`packages/React/display-showcase`](../../React/display-showcase/README.md) — Live L5R Showcase app running `<EntityForm />` against `MJAPI`
