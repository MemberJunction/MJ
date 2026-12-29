---
"@memberjunction/browser-extension-builder": patch
"@memberjunction/browser-extension-host": patch
---

Fix two MV3 content-script bugs and simplify the Side Panel default UX for end users:

- Add a per-brand idempotency guard (`window.__MJ_EXT_CONTENT_SCRIPT_LOADED__`) so injecting `content-script.js` via both `manifest.json` `content_scripts` and `chrome.scripting.executeScript` never attaches duplicate `chrome.runtime.onMessage` listeners (which caused `MJ_CS_CLICK_ELEMENT` to fire twice and undo toggle switches).
- Filter password/OTP detection in `isCurrentPageAuthOrMfa()` through `isElementRenderedVisible()` so hidden inputs (e.g. inside inactive `display: none` tabs) do not trigger `auth_screen_paused` across unrelated sections of a page.
- Open the Side Panel directly on the Agent chat/voice tab, replace technical jargon (`Exposure: DOM State`, `Mode 1/2/3`, `Grounded Elements`, `Extracted Page Signals`) with plain-English labels (`Read this page`, `Paused`, `This Page`, `Quick Help`, `Viewing: ...`), and tuck developer backend/element-count controls under a collapsed `Advanced (Developers)` section while preserving all existing DOM IDs and bindings.
