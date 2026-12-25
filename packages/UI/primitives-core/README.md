# @memberjunction/ui-primitives-core

> **Layer `L0` (Foundation UI Primitives, Canonical Event Hierarchy, WCAG 2.1 AA Accessibility Core & Design Token Catalog)** — **Zero MemberJunction runtime. Zero DOM dependency at `./core`.**
>
> The mathematical and behavioral bedrock shared by `@memberjunction/display-core`, `@memberjunction/forms-core`, Angular (`./angular`), React (`./react`), React Native (`./react-native`), and AI-authored `ComponentSpec` workspaces.

---

## Architecture

```mermaid
flowchart TB
    CORE["@memberjunction/ui-primitives-core/core (L0 — Pure TS)\nMJEventArgs · MJCancellableEventArgs\nLiveAnnouncer · RovingTabindex · Design Tokens\nComputeSurface · ComputeRow · ComputeBadge · ComputeMetric · ComputeCard · ComputeIcon · ComputeStatTile\nAgentComponentRegistry"]
    CAT["./catalog — Gates G1–G7\nCSS Token Parser · Input Sensitivity · Binding Parity"]

    CORE --> DC["@memberjunction/display-core (L0/L1)"]
    CORE --> FC["@memberjunction/forms-core (L0)"]
    CORE --> NG["./angular (L1A Primitives)"]
    CORE --> RE["./react (L1R Primitives)"]
    CORE --> RN["./react-native (L1RN Primitives)"]
    CAT --> CORE
```

---

## Key Subpath Exports

| Subpath | Layer | Contents |
|---|---|---|
| `@memberjunction/ui-primitives-core` | `L0` | Core pure-TS primitive computers + catalog generators and G1–G7 verification gates |
| `@memberjunction/ui-primitives-core/core` | `L0` | Zero-DOM core: `MJEventArgs`, `MJCancellableEventArgs`, `LiveAnnouncer`, `RovingTabindex`, `ComputeSurface`, `ComputeRow`, `ComputeBadge`, `ComputeMetric`, `ComputeCard`, `ComputeIcon`, `ComputeStatTile`, `AgentComponentRegistry`, semantic design tokens |
| `@memberjunction/ui-primitives-core/angular` | `L1A` | Thin Angular primitive wrappers (`Surface`, `Row`, `Badge`, `Card`, `Icon`, `Metric`, `StatTile`, `WorkspaceList`, `AnnouncerService`) |
| `@memberjunction/ui-primitives-core/react` | `L1R` | Thin React primitive wrappers matching identical computed props & tokens |
| `@memberjunction/ui-primitives-core/react-native` | `L1RN` | React Native bindings for mobile parity |
| `@memberjunction/ui-primitives-core/catalog` | `L0` | Catalog metadata generator, token CSS emitter, and automated parity gates (`G1–G7`) |

---

## Canonical `Before*` / `After*` Event Contract

Every interactive widget across MemberJunction's `L0 → L5` stack inherits from the single canonical event hierarchy exported here (zero duplicate event classes across packages):

```typescript
import { MJEventArgs, MJCancellableEventArgs } from '@memberjunction/ui-primitives-core/core';

export class BeforeCardMoveEventArgs extends MJCancellableEventArgs {
  constructor(
    public readonly CardId: string,
    public readonly FromColumn: string,
    public readonly ToColumn: string,
  ) {
    super();
  }
}

// Consumers synchronously cancel any Before* transition:
function onBeforeCardMove(args: BeforeCardMoveEventArgs): void {
  if (args.ToColumn === 'Approved' && !canApprove) {
    args.Cancel = true;
    args.CancelReason = 'Approval permission required';
  }
}
```

## Singleton WCAG 2.1 AA `LiveAnnouncer`

```typescript
import { GetSharedLiveAnnouncer } from '@memberjunction/ui-primitives-core/core';

GetSharedLiveAnnouncer().Announce('Sorted Orders by Total descending (393 rows)', 'polite');
```

---

## Installation

```bash
pnpm add @memberjunction/ui-primitives-core
```

---

## Related Guides & Packages

- **[UI Layering Guide](../../../guides/UI_LAYERING_GUIDE.md)** — `L0 → L5` layering taxonomy & `mj standards check`
- **[User Views & Data Explorer Architecture Guide](../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** — How L0 primitives power all 13+ display modalities & WCAG 2.1 AA
- [`@memberjunction/display-core`](../display-core/README.md) — L0/L1 Display Core built on these events & tokens
- [`@memberjunction/forms-core`](../forms-core/README.md) — L0 Pure Forms Core
