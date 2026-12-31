---
"@memberjunction/connected-accounts-core": patch
"@memberjunction/connected-accounts-react": patch
"@memberjunction/ng-dashboards": patch
---

Refactor Connected Accounts Access & Bindings UX onto the MemberJunction L0-L5 single-source-of-truth architecture (`@memberjunction/connected-accounts-core` L0 headless engine + L1 DOM controllers & tokenized styles, `@memberjunction/connected-accounts-react` L1R thin React wrappers, and thin L4A Angular wrappers in `@memberjunction/ng-dashboards`). Adds 3-tier Agent grouping (Bound, Recommended for provider, collapsible All Other Agents with auto-expand on search), scope projection with Select all / Unselect all, and a 2.0s debounced batch-save engine with Undo/Retry, partial-failure reconciliation, and auto-hiding MJ Explorer shell toasts.
