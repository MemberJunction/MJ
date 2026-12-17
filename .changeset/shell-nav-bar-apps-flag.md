---
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-explorer-app": patch
---

Shell: the header app buttons (apps placed by `TopNavLocation`) no longer follow the app switcher. A new `ShellChromeFlags.navBarApps` flag, and a matching `showNavBarApps` in the chrome policy service's role rules and user preferences, gate them on their own. Hiding the switcher through a host policy, a role rule, a user preference or `Shell.AppSwitcher.Enabled` keeps the buttons again, as before 6.3.0-edge.2. Restricted participants still get neither by default; a role rule that grants them the switcher must also set `showNavBarApps` to show them the buttons.
