# `@memberjunction/ng-connected-accounts`

Generic L2 Angular widget library (`mjUILayer: "L2A"`, zero `@angular/router` or `@memberjunction/ng-shared` dependencies) wrapping the L0/L1 `@memberjunction/connected-accounts-core` Universal Binding Request Card primitive and provider-scoped OAuth PKCE / binding data client.

## Exported Components & Services

- **`ConnectedAccountsClientService`**: Provider-scoped (`IMetadataProvider`) hydration, OAuth PKCE popup flow (`RunOAuthPopupFlow`), single-binding save (`SaveBinding`), org enablement (`EnableProviderForOrg`), and batch drawer commits (`CommitBindingBatch`).
- **`<mj-binding-request-card>`**: Inline, dialog-body, or drawer-header binding request card loading L1 `--mj-*` semantic token styles cleanly via `styleUrls` + `ViewEncapsulation.None`.
- **`<mj-binding-request-dialog>`**: Modal dialog wrapper hosting `<mj-binding-request-card>` inside `<mj-dialog>`.
- **`<mj-binding-request-drawer>`**: Slide-in drawer composing `<mj-binding-request-card Presentation="drawer-header">` with `MJAccessBindingsDrawerController`.
- **`BindingRequestCommandRenderer`**: `@RegisterClass(BaseActionableCommandRenderer, 'request:binding')` plugin auto-registered by `ConnectedAccountsWidgetsModule` so `<mj-actionable-command-host>` in `@memberjunction/ng-conversations` renders binding requests inline automatically.

See [`guides/ACTIONABLE_COMMANDS_PLUGIN_GUIDE.md`](../../../../guides/ACTIONABLE_COMMANDS_PLUGIN_GUIDE.md) for the complete architecture and plugin authoring guide.
