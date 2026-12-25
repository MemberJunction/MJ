# Angular Generic Packages — Development Rules

## Agent-aware widgets

Declare reusable interactions once in the widget via [`RegisterAgentComponent`](../../../guides/AGENT_AWARE_UI_GUIDE.md).
Read current inputs, permissions and active state lazily. Invoke the same callbacks as the UI. Project only safe
state and classify persisted operations explicitly. Leave agent transports and application tool registration to the host.

## Encapsulation Rule: No Router Imports

Components in `packages/Angular/Generic/` are reusable across **any** Angular application — MJ Explorer, custom apps, embedded widgets, etc. They **MUST NOT** depend on Angular Router.

### Prohibited Imports

```typescript
// ❌ NEVER import these in Generic components
import { Router } from '@angular/router';
import { ActivatedRoute } from '@angular/router';
import { NavigationEnd } from '@angular/router';
import { RouterModule } from '@angular/router';
import { Location } from '@angular/common';  // for navigation purposes
```

### How to Handle State That Comes From Routes

Use `@Input()` / `@Output()` / method contracts. The parent component (which lives in Explorer or a custom app) handles routing and passes state down.

```typescript
// ✅ CORRECT — Generic component receives state via Input
@Component({ ... })
export class MyGenericComponent {
    @Input() SelectedEntityName: string | null = null;
    @Input() IsVisible = true;
    @Output() EntitySelected = new EventEmitter<string>();
}
```

### Why This Rule Exists

- Generic components must work in apps that don't use Angular Router at all
- Different apps may use different routing strategies (hash, path, custom)
- Importing Router creates a hard dependency on `RouterModule` being configured
- MJ Explorer has `NavigationService` that wraps Router — Generic components should never bypass it

## This Rule Is Enforced, Not Just Documented

Packages here declare their canonical `L0–L5` layer in their own `package.json` and are checked by the gate:

```jsonc
{ "mjUILayer": "L1A" }     // standalone Angular (zero MJ core/entities/ng-base-*)
{ "mjUILayer": "L2A" }     // MJ-aware generic display/infra widget (source-agnostic)
{ "mjUILayer": "L3A" }     // source-bound / domain composite (Router-free)
```

```bash
npm run check:standards        # from the repo root — every adopted standard
mj standards check --check ui-layers   # just this one
```

The check ships in [`@memberjunction/standards`](../../Standards/README.md); this repo's adoption
lives in `.mj-standards.json`. (Legacy `"widgets"` remains accepted for downstream OpenApps.)

Beyond Router, `L1A`/`L2A`/`L3A` also ban `@memberjunction/ng-shared` (`SharedService`,
`BaseResourceComponent`, `NavigationService`), Explorer packages, and global-provider construction
(`new RunView()` / `new Metadata()` — use `this.ProviderToUse`, per [../CLAUDE.md](../CLAUDE.md)).
`L1A` additionally bans `@memberjunction/core*`, `core-entities`, and `@memberjunction/ng-base-*`.

**Every package in this tree is declared with its audited `L1A`/`L2A`/`L3A` layer and passing**
(see [UI_LAYER_MIGRATION_TABLE.md](../../../plans/archive/UI_LAYER_MIGRATION_TABLE.md); `@memberjunction/ng-file-storage`
remains `L4A` while it declares an unused `ng-shared` dependency).

**When you add a package here**, declare the strictest matching canonical layer (`"L1A"`, `"L2A"`,
or `"L3A"`) in its `package.json` from the first commit.

## Related Guides

- **[UI Layering Guide](../../../guides/UI_LAYERING_GUIDE.md)** — the `L0–L5` framework-suffix model, `mjUILayerExports`, `MJCancellableEventArgs` (`Before*`/`After*`) event contract, and enforcement gate.
- **[UI Layer Migration Table](../../../plans/archive/UI_LAYER_MIGRATION_TABLE.md)** — audited mapping of all 128 MJ packages.
- **[Navigation & Routing Guide](../../../guides/NAVIGATION_AND_ROUTING_GUIDE.md)** — How navigation, URL sync, and back/forward work in MJ Explorer. Explains why Generic components must not touch Router.
