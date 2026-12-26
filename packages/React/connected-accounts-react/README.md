# `@memberjunction/connected-accounts-react`

Thin **L1R** React wrappers over `@memberjunction/connected-accounts-core/dom` with zero duplicated rendering or state logic.

## Components

- `<MJAccessBindingsDrawer />`: Mounts `MJAccessBindingsDrawerController` and exposes `{ FlushNow, UndoPending, GetState }` via `forwardRef`.
- `<MJAgentConnectedAccountsPanel />`: Mounts `MJAgentConnectedAccountsController` and exposes `{ FlushNow, UndoPending, GetState }` via `forwardRef`.

## Host Integration Notes

- Import `@memberjunction/connected-accounts-core/styles/styles.css` once in your application stylesheet alongside MemberJunction semantic design tokens (`--mj-*`).
- When switching `AgentId` on `<MJAgentConnectedAccountsPanel />`, update `Rows` together with `AgentId` (or pass `IsLoading={true}` and empty `Rows={[]}` while loading the new agent's rows), and populate `AgentId` on every `AgentAccountBindingRow` (and `AccountId` on every `TargetBindingState`) so stale rows from a previous selection are automatically ignored.
- Provide `OnOrphanedCommitError` if you switch `Account` or `AgentId` externally while changes may still be flushing and want to surface background save failures to the user.
