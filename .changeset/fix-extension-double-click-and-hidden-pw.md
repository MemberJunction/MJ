---
"@memberjunction/browser-extension-builder": patch
---

Fix two MV3 content-script bugs in `ExtensionBrandBuilder.generateContentScriptBundle()`:

- Add a per-brand idempotency guard (`window.__MJ_EXT_CONTENT_SCRIPT_LOADED__`) so injecting `content-script.js` via both `manifest.json` `content_scripts` and `chrome.scripting.executeScript` never attaches duplicate `chrome.runtime.onMessage` listeners (which caused `MJ_CS_CLICK_ELEMENT` to fire twice and undo toggle switches).
- Filter password/OTP detection in `isCurrentPageAuthOrMfa()` through `isElementRenderedVisible()` so hidden inputs (e.g. inside inactive `display: none` tabs) do not trigger `auth_screen_paused` across unrelated sections of a page.
