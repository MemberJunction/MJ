---
"@memberjunction/ng-explorer-settings": patch
---

Fix three defects in the Admin Roles screen and the user and role dialogs. The Roles screen and Edit Role dialog now recognize the roles MemberJunction ships (`Developer`, `Integration`, `UI`, the server's own list) as System roles instead of `Administrator`, `User`, `Guest` and `Developer`. The Edit Role dialog no longer shows a refused save's error on the next role opened, and its permissions note points to the Security Center instead of the removed Permissions tab. The user and role dialogs now react when bound through `[Data]` / `[Visible]`, not only through the deprecated `[data]` / `[visible]` aliases.
