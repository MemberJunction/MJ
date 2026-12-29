---
"@memberjunction/open-app-engine": patch
---

Refresh `MJVersionRange` and all other manifest-derived metadata columns (`DisplayName`, `Description`, `Publisher*`, `License`, `Icon`, `Color`, `ConfigurationSchemaJSON`) on `MJ: Open Apps` during `UpgradeApp` so upgraded databases stay in sync with fresh installs of the same version while preserving install-provenance fields (`RepositoryURL`, `Subpath`, `InstalledByUserID`).
