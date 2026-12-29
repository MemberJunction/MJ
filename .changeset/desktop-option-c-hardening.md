---
"@memberjunction/desktop-app": patch
---

Harden `@memberjunction/desktop-app` for Option C white-label Connected Explorer builds: enforce Decision D1 default-OFF desktop OS control with conditional macOS Apple Events entitlements (`entitlements.mac.plist` vs `entitlements.mac.desktop-control.plist`), eliminate hardcoded `MemberJunction` brand leaks across menus, tray, offline fallback, window titles, monogram logo fallback, and packaging metadata, gate local dev authentication and direct bearer token entry behind `!isPackaged || MJ_DESKTOP_ALLOW_DEV_AUTH=1`, support App Store Connect API Key notarization (`ASC_API_KEY*`) and outer `.dmg` stapling in `build/notarize.mjs`, wire `DesktopNotetakerController` end-to-end in `electron-main`, and add `<scheme>://inbox/:threadKey` deep-link routing with Inbox quick-launch actions in Quick Summon and System Tray.
