---
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-inbox-workspace": patch
---

Replace the macOS menu-bar tray letter "M" icon with the official MemberJunction bowtie/infinity mark (`setTemplateImage(true)`), polish the Electron tray popover (eliminating the outer macOS rectangular window border, fixing icon-to-label gaps, suppressing initial focus ring, compacting media permissions into a single-line status strip, and adding notification relative timestamps and unread dots), and ensure clicking the Explorer top-bar notification bell always switches Inbox cleanly to the Notifications channel even when another channel was previously active.
