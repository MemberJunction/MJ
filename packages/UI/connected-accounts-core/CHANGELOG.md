# @memberjunction/connected-accounts-core

## 6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 29a9a26: Introduce the Universal Binding Request Card (`L0 → L1 → L1R → L2 → L3`) and Pluggable Actionable Commands architecture (`@RegisterClass` server sanitizers/headless handlers + UI card renderers) with the Loop Agent `request:binding` wire protocol (`enableBindingRequests` opt-in gate, default OFF, enabled on Chief of Staff / derived personal agents like Pepper and Sage, plus deterministic tool-error upgrade and GraphQL headless exposure).

### Patch Changes

- 061d8d4: Refactor Connected Accounts Access & Bindings UX onto the MemberJunction L0-L5 single-source-of-truth architecture (`@memberjunction/connected-accounts-core` L0 headless engine + L1 DOM controllers & tokenized styles, `@memberjunction/connected-accounts-react` L1R thin React wrappers, and thin L4A Angular wrappers in `@memberjunction/ng-dashboards`). Adds 3-tier Agent grouping (Bound, Recommended for provider, collapsible All Other Agents with auto-expand on search), scope projection with Select all / Unselect all, and a 2.0s debounced batch-save engine with Undo/Retry, partial-failure reconciliation, and auto-hiding MJ Explorer shell toasts.
- 5ac2250: Add strictly sandboxed HTML and formatted Markdown attachment previews with a Preview | Source toggle across Inbox L0–L5 and React wrappers, reuse a shared L2 Connected Account OAuth dialog directly inside Unified Inbox, and upgrade the post-connect binding step to surface both Applications (with Unified Inbox channel toggles) and AI Agents.
