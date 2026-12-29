---
"@memberjunction/integration-engine": patch
"@memberjunction/server": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/cli": patch
---

Fix legacy multi-connection Shared table guard (#7865) to ignore inactive sibling connections (`CompanyIntegration.IsActive = 0`), grandfather pre-#7592 `NULL`-code connection pairs sharing single-PK mirror tables with a warning, and add `mj integrations upgrade-shared` + `BuildSharedMultiInstanceUpgradePlan` for in-place composite-PK upgrades without a full re-sync.
