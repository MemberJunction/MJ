# `@memberjunction/connected-accounts-react`

Thin **L1R** React wrappers over `@memberjunction/connected-accounts-core/dom` with zero duplicated rendering or state logic.

## Components

- `<MJAccessBindingsDrawer />`: Mounts `MJAccessBindingsDrawerController` and exposes `{ FlushNow, UndoPending, GetState }` via `forwardRef`.
- `<MJAgentConnectedAccountsPanel />`: Mounts `MJAgentConnectedAccountsController` and exposes `{ FlushNow, UndoPending, GetState }` via `forwardRef`.

Import `@memberjunction/connected-accounts-core/styles/styles.css` once in your application stylesheet alongside MemberJunction semantic design tokens (`--mj-*`).
