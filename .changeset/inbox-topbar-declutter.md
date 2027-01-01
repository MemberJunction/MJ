---
"@memberjunction/inbox-core": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/inbox-react": patch
---

Declutter the Unified Inbox top bar into a clean 2-zone header (`[Inbox | Calendar | Scheduling]` on the left; `[My Day]`, `[+ Compose]`/`[+ New Event]`, and `[⚙]` on the right). Remove the redundant top-bar search trigger in favor of a lightweight, unobtrusive inline filter toggle/input in the middle-column thread list toolbar, move `AI Triage Unread` (preserving `data-skip-auto-mark-read="true"`) into the thread list toolbar beside `Unread` / `Mark all read`, and tuck Keyboard Shortcuts (`?`) alongside Preferences inside the `[⚙]` Settings & help popover menu.
