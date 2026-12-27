---
"@memberjunction/mobile-app": patch
---

Add the extensible `BaseMobileModulePlugin` & `MobileModulePluginRegistry` framework SDK with built-in `MJInbox`, `MJApprovals`, and reference `BizAppsEvents` OpenApp plugins; upgrade Mobile Home (KPI pulse strip, 1-tap pending approvals, Continue on Desktop handoff) and Unified Inbox triage (filter chips, 10s Undo, 0px AI chrome); harden App Store / Google Play compliance (`PrivacyInfo.xcprivacy` verification, remove `READ_MEDIA_IMAGES`, eliminate hardcoded `id0` store URL); enforce zero-leak white-label branding across Face ID lock, version footer, and profile; and upgrade Login for Decision D2 dual-tier auth (`GET /auth/providers` discovery, Tier 1 server switcher, clickable https Terms/Privacy links, `__DEV__` dev-options gate, and Apple Sign In capability hook).
