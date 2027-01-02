---
"@memberjunction/desktop-app": patch
"@memberjunction/ng-auth-services": patch
"@memberjunction/ng-explorer-core": patch
---

Upgrade the Electron Tray Popover to render Unified Inbox notification richness (type/category icons with semantic accent colors, priority/source/channel pills, clean truncated previews, unread indicators, and mark-as-read) and route notification clicks to focus the main window and deep-link directly to the exact target resource (Conversation + Message, Entity Record, Agent Request/Approval, Dashboard, View/Artifact/Query, Routine, Meeting, or Inbox Thread), falling back to Unified Inbox only when no specific resource target exists.
