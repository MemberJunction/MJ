---
"@memberjunction/ng-dashboards": patch
---

Fix three API Keys admin overview and creation-wizard defects (#7354): hide the Active KPI card percentage badge when no keys exist instead of displaying `100%`, guide admins to the Scopes tab (with a direct link button) when the create-key wizard encounters an empty scope list, and update `GetHealthScore()` and the health banner to deduct for and display active keys that never expire or have no assigned scopes.
