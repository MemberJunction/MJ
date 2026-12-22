---
"@memberjunction/ng-shared-generic": patch
"@memberjunction/ng-workspace-initializer": patch
"@memberjunction/server": patch
---

Wire `ThemeEngine.ResolveThemeWithBrandKit()` into `ThemeService` (`RegisterBrandThemeWithBrandKit`) and `WorkspaceInitializerService` so themes linked via `MJ: Themes.BrandKitID` apply deterministic Brand Kit palette, typography, shape, density, and logo overrides while preserving light/dark mode contrast and pure-seed fallback when no Brand Kit is set. Extend `LoginScreenEngine` and `GET /auth/login-screen` with strictly validated `?appSlug=` and `Host`/`X-Forwarded-Host` scoping against configured `MJ: Brands`, `MJ: Applications`, and `MJ: Page Domains`, returning sanitized public pre-auth branding (`ThemeName`, `DisplayName`, `Design`, `Seeds`, `Logos`, `AuthProviders`) with safe fallback to the system default login screen.
