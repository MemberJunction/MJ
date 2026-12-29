---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/server-bootstrap": patch
---

Add generic Outlook-caliber Meeting Invite Scheduling Cards and live RSVP (`Inbox.RespondToMeetingInvite`) across Unified Inbox providers (Outlook Graph `eventMessage` OData subtype cast + `/accept`/`/tentativelyAccept`/`/decline`, linear RFC 5545 `.ics` / `text/calendar` parsing for Gmail and external invites, and `LocalJsonMultiSource` calendar fixtures), persisted in `MJ: Inbox Messages.MetadataJSON.meetingInvite` with zero schema changes.
