---
"@memberjunction/ng-dashboards": patch
---

Fix Home app page pins (such as the seeded `Conversations` pin of the `Chat` app) doing nothing when clicked. Home now finds a pin's app by `ApplicationID` or by a case-insensitive, trimmed name, so `appName: 'chat'` opens the `Chat` app, and a custom Home dashboard (such as Power User Home) now follows `OpenNavItem` and `OpenApplication` requests from its widgets the same way the default Card Grid Home does.
