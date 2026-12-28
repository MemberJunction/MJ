# @memberjunction/entity-forms-core

> **Layer `L2` (MJ-Aware Headless Forms Runtime)** — **Framework-agnostic TypeScript. Zero Angular. Zero React. Zero Svelte.**
>
> Turns any MemberJunction `EntityInfo` + `BaseEntity` into a complete, permission-checked, validated, metadata-driven form — **with zero per-entity CodeGen required** — powering React (`@memberjunction/forms-react`), Svelte (`@memberjunction/forms-svelte`), and Angular (`@memberjunction/ng-base-forms`) from one shared controller kernel.

![Zero-CodeGen Live React EntityForm powered by @memberjunction/entity-forms-core on More Cheese Order Headers](../../../guides/assets/viewing-and-queries/react-entity-form-morecheese-orders.png)

---

## Architecture

```mermaid
flowchart LR
    L0["@memberjunction/forms-core (L0)\nSchemas · Events · Placement"]
    MJ["@memberjunction/core\nMetadata · BaseEntity · RunView · Permissions & FLS"]

    subgraph EFC["@memberjunction/entity-forms-core (L2)"]
        AD["MJFormSchemaAdapter\nEntityInfo → IFormLayoutSchema (Zero CodeGen!)"]
        FC["MJFormController\nLoad · EditMode · Dirty · Validate · Save · Delete · Cancelable Events"]
        FLC["MJFieldController\nField Value · FLS Read/Update · FK Lookup Search · Coercion"]
        CC["MJFormChromeController\nLeft-Nav vs Accordion · Section Search · Live Related Counts · Badges"]
        CE["MJFormContributionEngine\nUser / Role / Global Precedence · Declarative KPI & View Evaluation"]
    end

    L0 --> EFC
    MJ --> EFC
    EFC --> RE["@memberjunction/forms-react (L2R)"]
    EFC --> SV["@memberjunction/forms-svelte (L2S)"]
    EFC --> NG["@memberjunction/ng-base-forms (L3A)"]
```

---

## Core Classes & Functions

| Export | Responsibility |
|---|---|
| `MJFormSchemaAdapter` | Synthesizes a full `IFormLayoutSchema` (categorized field sections, FK links, value lists, read-only system metadata, and related-entity sections) directly from `EntityInfo` — giving React & Svelte **all 562+ entity forms on Day 1** with zero generated files |
| `MJFormController` | Manages record lifecycle (`Load`, `StartEdit`, `CancelEdit`, `Save`, `Delete`, `Refresh`), entity/field permission snapshots (`MJFormPermissionsSnapshot`), async validation, dirty tracking, and cancelable `Before*` / `After*` events |
| `MJFieldController` | Drives individual field values, formatting, coercion, FLS read/update enforcement, and async foreign-key lookup search (`MJFieldLookupState`) |
| `MJFormChromeController` | Manages Left-Nav vs Accordion mode, section search filtering, empty-section `"More"` rail placement, dirty/invalid badges, and live related-entity row counts |
| `MJFormContributionEngine` | Resolves winning Form Contributions across `User` → `Role` → `Global` scope precedence and evaluates `DeclarativeFormContribution` items (KPI strips, field groups, related views) |
| `BuildRelatedSectionFilter` / `BuildRelatedSectionViewParams` | Generates safe `RunView` filter clauses & parameters for 1:N and M:N related-entity sections |

---

## Installation

```bash
pnpm add @memberjunction/entity-forms-core @memberjunction/forms-core @memberjunction/core
```

---

## Quick Start (Framework-Agnostic Headless Usage)

```typescript
import { Metadata } from '@memberjunction/core';
import {
  MJFormController,
  MJFormChromeController,
  MJFormSchemaAdapter,
} from '@memberjunction/entity-forms-core';

const controller = new MJFormController({
  Provider: Metadata.Provider,
  EntityName: 'MJ_BizApps_Orders: Order Headers',
});

controller.On('BeforeSave', (args) => {
  console.log('Saving record:', args.Record.PrimaryKey.ToConcatenatedString());
});

await controller.Load('B668A75C-11D8-58BE-AE66-0000028542A3');

// Access synthesized zero-CodeGen schema & reactive state snapshot
const snapshot = controller.GetSnapshot();
const chrome = new MJFormChromeController({ Schema: snapshot.Schema! });
console.log(snapshot.Schema?.Sections.map(s => s.Label), chrome.GetSnapshot().ActiveSectionKey);
```

---

## Related Guides & Packages

- **[Forms Architecture Guide](../../../guides/FORMS_ARCHITECTURE_GUIDE.md)** — Complete `L0 → L5` Forms architecture & Form Contributions
- [`@memberjunction/forms-core`](../forms-core/README.md) — L0 Pure Forms Core
- [`@memberjunction/forms-react`](../forms-react/README.md) — L2R React `<EntityForm />` components & hooks
- [`@memberjunction/forms-svelte`](../forms-svelte/README.md) — L2S Svelte 5 Runes `EntityForm.svelte`
- [`@memberjunction/ng-base-forms`](../../Angular/Generic/base-forms/README.md) — L3A Angular Forms & `BaseFormPanel`
