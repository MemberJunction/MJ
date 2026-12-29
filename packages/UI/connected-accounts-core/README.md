# `@memberjunction/connected-accounts-core`

Framework-agnostic **L0** headless logic and **L1** single-source-of-truth DOM controllers for the MemberJunction Connected Accounts Access & Bindings UX.

## Entrypoints

- `@memberjunction/connected-accounts-core` (**L0**): Pure TypeScript types, strict OAuth scope projection & validation (`ParseStrictBindingAllowedScopes`, `ValidateAllowedScopes`, `ToggleScopeSelection`), 3-tier Agent & 2-tier Application grouping (`GroupDrawerAgents`, `GroupDrawerApplications`), and the 2.0s debounced batch-save state machine (`ConnectedAccountBindingsBatcher`). Zero DOM, framework, or MemberJunction runtime dependencies.
- `@memberjunction/connected-accounts-core/dom` (**L1**): `MJAccessBindingsDrawerController` and `MJAgentConnectedAccountsController` — single-source-of-truth DOM controllers mounted by both Angular (`@memberjunction/ng-dashboards`) and React (`@memberjunction/connected-accounts-react`).
- `@memberjunction/connected-accounts-core/styles/styles.css` (**L1 CSS**): 100% MemberJunction semantic design-token (`--mj-*`) stylesheet supporting both Dark and Light mode.
