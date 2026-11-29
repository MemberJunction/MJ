# API Keys & Credentials Dashboards — UI Primitives Notes

Shared Core Ops UI primitives adoption notes across MemberJunction Explorer security & key management dashboards (`@memberjunction/ng-dashboards`):

## API Keys (`src/APIKeys/`)

- **Resource Overview (`APIKeysResourceComponent`)**: Extends `BaseResourceComponent`, wraps health summary details (`expired`, `expiring soon`, `never used`) with `<mj-badge>`, renders the 5 KPI cards (`Total Keys`, `Active`, `Expiring Soon`, `Revoked`, `Scope Categories`) inside `<mj-surface>` + `<mj-stat-tile>`, and uses semantic `--mj-border-default` stroke tokens on the ring gauge.
- **Key List (`APIKeyListComponent`)**: Renders total count and per-key active/expired/revoked status chips with `<mj-badge>`.
