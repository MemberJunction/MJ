---
"@memberjunction/auth-providers": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
---

Add a generic, pluggable Identity Directory & Provisioning provider primitive (`IIdentityDirectoryProvider`, `BaseIdentityDirectoryProvider`, `IdentityDirectoryProviderFactory`, and shared `ValidateOrganizationEmailDomain`) with built-in drivers for WorkOS, Auth0, Microsoft Entra ID (`msal`), and Google Workspace (`google`), wired into `MJServer` environment discovery and `AuthProviderEngine` metadata/credential initialization.
