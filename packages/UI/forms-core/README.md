# @memberjunction/forms-core

> **Layer `L0` (Pure Headless Forms Core)** — **Zero MemberJunction runtime. Zero Angular. Zero React. Zero Svelte. Zero DOM.**
>
> Defines the framework-free schema, layout placement algorithms, cancelable form lifecycle events, field rendering/coercion utilities, and cross-framework **Declarative Form Contribution** descriptors shared by Angular (`@memberjunction/ng-base-forms`), React (`@memberjunction/forms-react`), and Svelte (`@memberjunction/forms-svelte`).

---

## Architecture

```mermaid
flowchart TB
    L0["@memberjunction/forms-core (L0 — Pure MJ-Free TS)\nIFormLayoutSchema · FormSectionSchema · FormFieldSchema\nFieldRenderDescriptor · FormatFieldValue · CoerceFieldValue\nMJCancellableFormEventArgs (BeforeSave / BeforeDelete / BeforeNavigate)\nDeclarativeFormContribution (KpiStrip · FieldGroup · RelatedView · EmbeddedDisplay)\nChrome Layout & Section Placement (Accordion / Left-Nav / Indicators)"]

    L0 --> L2["@memberjunction/entity-forms-core (L2 — MJ-Aware)\nMJFormController · MJFieldController · MJFormChromeController · MJFormSchemaAdapter"]
    L2 --> NG["L3A: @memberjunction/ng-base-forms\n(562 Gen Forms + ~100 BaseFormPanels)"]
    L2 --> RE["L2R: @memberjunction/forms-react\n(<EntityForm/> · <FormSection/> · <FormField/>)"]
    L2 --> SV["L2S: @memberjunction/forms-svelte\n(Svelte 5 Runes EntityForm)"]
```

---

## Key Exports

| Category | Exports |
|---|---|
| **Form Schema** | `IFormLayoutSchema`, `FormSectionSchema`, `FormFieldSchema`, `FormRelatedSectionSchema`, `FormFieldOption`, `FormEditorKind`, `FormLinkType`, `FormSectionVariant`, `FormChromeLayoutMode`, `FormWidthMode` |
| **Field Rendering & Coercion** | `FieldRenderDescriptor`, `ForeignKeyTargetDescriptor`, `FormatFieldValue`, `FormatDateInputValue`, `CoerceFieldValue`, `ComputeFieldLinkHref`, `IsFieldValueEmpty`, `IsSafeCssColor` |
| **Layout & Chrome Placement** | `FormConfigSpec`, `TAB_FORM_CONFIG_SPEC`, `DIALOG_FORM_CONFIG_SPEC`, `SLIDEIN_FORM_CONFIG_SPEC`, `ResolveFormShowToolbar`, `ResolveFormShowRelatedEntities`, `ResolveFormWidthMode`, `ResolveChromeLayoutMode`, `ComputeSectionIndicator`, `ClassifySectionByCount`, `FilterSectionsBySearch`, `SortFormSections`, `SlotDisplayOrder`, `ANCHORED_SLOTS` |
| **Cancelable Events** | `MJCancellableFormEventArgs`, `BeforeSaveFormEventArgs`, `AfterSaveFormEventArgs`, `BeforeDeleteFormEventArgs`, `AfterDeleteFormEventArgs`, `BeforeCancelFormEventArgs`, `BeforeRefreshFormEventArgs`, `BeforeNavigateFormEventArgs`, `BeforeLayoutResolveFormEventArgs`, `BeforeSectionActivateFormEventArgs`, `FieldValueChangedEventArgs` |
| **Declarative Contributions** | `DeclarativeFormContribution`, `KpiStripContribution`, `FieldGroupContribution`, `RelatedViewContribution`, `EmbeddedDisplayContribution`, `FormPanelSlot` |

---

## Installation

```bash
pnpm add @memberjunction/forms-core
```

---

## Quick Start: Pure Layout Resolution & Declarative KPI Strip Contribution

```typescript
import {
  DIALOG_FORM_CONFIG_SPEC,
  ResolveChromeLayoutMode,
  ComputeSectionIndicator,
  FormatFieldValue,
  type KpiStripContribution,
} from '@memberjunction/forms-core';

// 1. Resolve chrome layout (left-nav vs accordion) purely from viewport + section count
const chromeMode = ResolveChromeLayoutMode({
  ViewportWidth: 1280,
  VisibleSectionCount: 6,
  PreferredMode: 'left-nav',
});

// 2. Define a cross-framework Declarative Form Contribution (works in Angular, React, Svelte & Grid Detail!)
const membershipKpis: KpiStripContribution = {
  Id: 'member-kpis',
  Kind: 'kpi-strip',
  Slot: 'top',
  Title: 'Membership Snapshot',
  Items: [
    { Label: 'Lifetime Value', FieldName: 'LifetimeGross', Format: 'currency', Tone: 'brand' },
    { Label: 'Renewal Probability', FieldName: 'RenewalProbability', Format: 'percent', Tone: 'success' },
  ],
};

// 3. Compute dirty/invalid section badges identically in every framework
const indicator = ComputeSectionIndicator({ DirtyCount: 2, InvalidCount: 0 });
```

---

## Related Guides & Packages

- **[Forms Architecture Guide](../../../guides/FORMS_ARCHITECTURE_GUIDE.md)** — Full `L0 → L5` Forms architecture, Form Contributions & overlay shells
- **[UI Layering Guide](../../../guides/UI_LAYERING_GUIDE.md)** — `L0 → L5` layer rules
- [`@memberjunction/entity-forms-core`](../entity-forms-core/README.md) — L2 MJ-aware headless form controllers
- [`@memberjunction/forms-react`](../forms-react/README.md) — L2R React Forms
- [`@memberjunction/forms-svelte`](../forms-svelte/README.md) — L2S Svelte 5 Forms
- [`@memberjunction/ng-base-forms`](../../Angular/Generic/base-forms/README.md) — L3A Angular Forms
