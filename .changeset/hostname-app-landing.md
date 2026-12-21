---
'@memberjunction/ng-base-application': patch
'@memberjunction/ng-explorer-core': patch
---

Support hostname-based default landing application selection via app-scoped `LandingHostnames` and optional `LandingHostnamesOverrideWorkspace` entries in `MJ: Application Settings`. `ApplicationManager.GetHostnameLandingMatch()` / `GetDefaultLandingApp()` match exact hostnames and `*.` wildcard subdomains (preferring exact over wildcard, then lowest `DefaultSequence`) before falling back to the lowest `DefaultSequence` app, and `ShellComponent` honors `OverrideWorkspace` (default `true`) over saved tabs from other applications on bare-root (`/`) visits while preserving saved tabs across domains.
