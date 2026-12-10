---
"@memberjunction/ng-base-application": patch
"@memberjunction/ng-explorer-core": patch
---

Add a per-application shell layout hook to MJ Explorer. `BaseApplication.GetShellLayout()` lets an application replace the stock header with its own component (`TopRegion`), add a component below the main region (`BottomRegion`) and hide the workspace tab strip (`TabStrip: 'hidden'`). Regions extend `BaseAppShellRegion`, are registered with `@RegisterClass` and receive an `AppShellContext` with the active application, nav items, user, resolved chrome flags and the commands the stock header offers. The default is null, so existing applications are unchanged. The shell keeps the skip link and the main landmark, and moves focus to the main region when chrome is swapped under the user.
