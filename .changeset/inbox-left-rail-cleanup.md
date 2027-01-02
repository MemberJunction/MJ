---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/inbox-react": patch
---

Clean up the Unified Inbox left navigation rail: add monochrome Font Awesome icons to every view row, group secondary views under a collapsible More/Less toggle while removing the redundant Unread row, simplify the VIEWS header to a collapsible toggle and single collapse-rail button, make PROJECTS cleanly collapsible, pin CHANNELS to the bottom with an indented collapsible account-grouped channel tree (hover-only eye mute toggles and inline collapsible Outlook folder checkboxes), persist every left-rail hierarchy node's expanded state via `UserInfoEngine` (`MJ: User Settings`), and replace the stacked footer boxes with a single compact row containing `+ Connect` and an icon-only settings gear menu.
