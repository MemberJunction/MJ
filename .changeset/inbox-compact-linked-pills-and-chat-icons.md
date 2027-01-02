---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/mobile-app": patch
---

Deduplicate linked entity records by `(EntityName, RecordID)` with server-verified display labels, replace overflowing mobile thread header pills with a compact 2-pill cap plus stacked participant summary (`Matt, Caitlin + 25`) and expandable Participants bottom sheet, and add fail-soft cached Microsoft Graph Teams Team/Group Chat custom icon resolution and rendering across Explorer and MobileApp.
