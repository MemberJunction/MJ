---
"@memberjunction/calendar-core": patch
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/mobile-app": patch
---

Fix Meeting Response cards in Unified Inbox so acceptance/tentative/decline responses never run calendar conflict checks, never show conflict banners or "Propose New Time", render crisp response badges (`Accepted` / `Tentative` / `Declined` by responder), and never misattribute the responder (`from`) as the meeting's `Organizer` (preserving the true organizer from Graph/ICS or showing `Response from <Responder>`). Also deduplicate self-conflicts on real `meetingRequest` / `Update` invites across `iCalUId` (including rescheduled non-recurring updates), `eventId`/`externalEventId`, and identical normalized subject + start/end timestamp.
