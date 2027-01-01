---
"@memberjunction/desktop-app": patch
"@memberjunction/ng-auth-services": patch
"@memberjunction/ng-notifications": patch
"@memberjunction/ng-explorer-core": patch
---

Native OS Notifications PR 3: set Windows `AppUserModelID` from brand config before Electron readiness, add macOS/Windows OS notification settings shortcut (`OpenOSSettings`) and screen-share/pause shielding, implement Decision A3 hide-to-tray background resident mode (with one-time Windows tray notice, explicit Quit, and opt-in Launch-at-Login with `--launch-hidden`), add live unread count on macOS Menu Bar (`tray.setTitle`) and Windows badged tray/taskbar overlay icon, upgrade `DesktopTrayPopoverComponent` with Needs-You grouping, quick Mark Read, Pause 1h, and resident toggles, and wire `ElectronOSNotificationAdapter` + `ParseMjDeepLink` + `DesktopAppShell.OpenInbox` to wake and route directly to `/app/inbox?notification=<id>`.
