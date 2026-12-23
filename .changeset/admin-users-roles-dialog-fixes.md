---
"@memberjunction/ng-explorer-settings": patch
---

Fix three defects in the Admin Roles screen and the user and role dialogs. The Roles screen and Edit Role dialog now treat every role MemberJunction ships as a System role, which cannot be edited or deleted from that screen: `Developer`, `Integration` and `UI` (the server's own list), plus `System`, `Widget Guest`, `Magic Link Baseline`, `Feedback Reviewer` and `Support & Compliance`. Before, the list was `Administrator`, `User`, `Guest` and `Developer`. The Edit Role dialog no longer shows a refused save's error on the next role opened, and its permissions note points to the Security Center instead of the removed Permissions tab. The user and role dialogs now react when bound through `[Data]` / `[Visible]`, not only through the deprecated `[data]` / `[visible]` aliases.
