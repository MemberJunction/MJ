---
"@memberjunction/server": patch
"@memberjunction/mobile-app": patch
"@memberjunction/desktop-app": patch
---

Add public unauthenticated `GET /client-version-policy` endpoint (registered via `ApiRoute()`) with SemVer 2.0.0 minimum/recommended version evaluation, wire runtime `GET /auth/login-screen?appSlug=` + `GET /client-version-policy` hydration and non-dismissible hard-update modals into both `MobileApp` and `DesktopApp` with offline `brand-stamped.json` `themeFallback`, honor `desktopControlEnabled` in DesktopApp's renderer, and apply desktop visual polish (official MJ bowtie SVG fallback logo, non-truncating local dev email placeholder, and high-contrast light text on red opt-in control CTAs).
