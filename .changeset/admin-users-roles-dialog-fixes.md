---
"@memberjunction/ng-explorer-settings": patch
---

Fix four defects in the Admin Users and Roles screens. In the Create/Edit User dialog, clicking a role's checkbox now selects or clears the role; before, only a click elsewhere on the card did, because the checkbox click reached the card's handler twice and cancelled itself out. The Roles screen and Edit Role dialog now recognize the roles MemberJunction ships (`Developer`, `Integration`, `UI`, the server's own list) as System roles instead of `Administrator`, `User`, `Guest` and `Developer`. The Edit Role dialog no longer shows a refused save's error on the next role opened, and its permissions note points to the Security Center instead of the removed Permissions tab. Both dialogs now react when bound through `[Data]` / `[Visible]`, not only through the deprecated `[data]` / `[visible]` aliases.
