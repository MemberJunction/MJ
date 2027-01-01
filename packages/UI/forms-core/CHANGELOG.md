# @memberjunction/forms-core

## 6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 326b44a: Holistic security, formatting, lift-and-shift parity, and L0–L5 layering hardening across display, viewing, forms, entity/query viewers, and standards checks.
  - Removed unused pre-release `DrilldownTabsPaneComponent` (`@memberjunction/ng-entity-viewer`) and `LegacyViewRendererBridge` (`@memberjunction/ng-data-viewer`).

### Patch Changes

- 133cb5f: Introduce the L0-L2 framework-agnostic MJ Forms architecture (`@memberjunction/forms-core`, `@memberjunction/entity-forms-core`, `@memberjunction/forms-react`, `@memberjunction/forms-svelte`), add Svelte UI layer support (`L1S`-`L5S`) to `@memberjunction/standards`, delegate shared pure helpers in `@memberjunction/ng-base-forms` without breaking changes, and wire a live `<EntityForm />` drawer into `@memberjunction/react-display-showcase`.
