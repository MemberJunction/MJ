# Credentials Dashboard

Angular dashboard components for managing MemberJunction encrypted credentials, credential types, categories, and audit logs (`@memberjunction/ng-dashboards`).

## Components & Primitives Adoption

- **Dashboard Shell (`CredentialsDashboardComponent`)**: Extends `BaseDashboard` (`BaseResourceComponent`), wraps content in `<mj-page-layout>`, preserves `NotifyLoadComplete()`, and renders sidebar counts and security posture pills using `<mj-badge>`.
- **Overview (`CredentialsOverviewResourceComponent`)**: Renders security alert indicators using `<mj-badge>`, displays the 5 summary KPI cards (`Total`, `Active`, `Expiring Soon`, `Expired`, `Types`) inside `<mj-surface>` + `<mj-stat-tile>`, and uses `var(--mj-shadow-sm)` / `var(--mj-shadow-md)` semantic elevation tokens.
- **Credentials List (`CredentialsListResourceComponent`)**: Renders active/expiring/expired status pills using `<mj-badge>`.
