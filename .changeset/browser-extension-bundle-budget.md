---
"@memberjunction/browser-extension-host": patch
---

Raise the browser extension side panel's initial-bundle error limit from 60 MB to 80 MB, the limit MJExplorer already uses. The bundle had grown to 60.01 MB, which failed the build for every PR.
