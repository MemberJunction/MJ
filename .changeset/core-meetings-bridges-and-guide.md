---
"@memberjunction/ng-bootstrap": patch
"@memberjunction/ng-bootstrap-lite": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/integration-test-suite": patch
---

Bridge MJ Core scheduling (`/book`), MJ Meet rooms, calendar event links, AI Memory follow-up task writers, and Explorer's Meet Home BizApps merge shim:

- Fix schema drift in `meet-home-bizapps-merge.ts` (`Name`, `StartsAt`, `EndsAt`, `TimeZone`, `OrganizerPersonID`, `'InProgress'`, metadata-gated `CoreMeetingID`, avoiding direct writes to server-managed `VideoMeetingID`).
- Bridge `/book` scheduling bookings to `MJ: Calendar Event Links` (canonical `ICalUID`), provision real `MJ: Meetings` LiveKit rooms via `MJMeetProvider` when `LocationMode === 'MJMeet'`, and dispatch strongly-typed post-booking lifecycle hooks (`BaseSchedulingBookingCreatedHandler` + `MJGlobal` events) with zero Core → BizApps compile coupling.
- Extract pluggable `@RegisterClassEx` `BaseMeetingFollowUpTaskWriter` / `IBaseMeetingFollowUpTaskWriter` strategy in `meet-ai-memory-operations.ts` (defaulting to Core `MJ: Tasks` at effective priority `0` so downstream apps can target `MJ_BizApps_Tasks: Tasks`).
- Add `guides/MEETINGS_ARCHITECTURE_GUIDE.md` documenting the 4-Tier Meetings Architecture, correlation keys, extension seams, IS-A subtype authoring, and testing patterns, indexed in `guides/README.md`.
