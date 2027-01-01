---
"@memberjunction/content-autotagging": patch
---

Add generic `COMMON_PUBLIC_ATS_HOST_PATTERNS` and `CreateSingleOrgExternalDestinationOptions` helper for bounded single-organization off-site ATS destination crawling, plus end-to-end `AutotagWebsite.Discover` tests covering RFC 9309 `robots.txt` obedience across root and external origins, tenant path-prefix isolation, session header non-leakage, and `ResolvePageSelection` wiring.
