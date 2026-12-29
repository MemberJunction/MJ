---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/server-bootstrap": patch
---

Add generic Outlook-caliber Meeting Invite Scheduling Cards across Unified Inbox email providers (Microsoft Graph `eventMessageRequest` / `eventMessage` OData subtype casts, linear RFC 5545 `.ics` / `text/calendar` parsing with CLDR Windows timezone + `VTIMEZONE` fallback for Gmail and external invites, and `LocalJsonMultiSource` fixtures) with live 1-click RSVP (`Inbox.RespondToMeetingInvite`) on calendar-backed providers (Outlook Graph, Shared Mailboxes, and `LocalJsonMultiSource`), persisted in `MJ: Inbox Messages.MetadataJSON.meetingInvite` with zero schema changes.
