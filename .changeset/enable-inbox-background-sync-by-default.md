---
"@memberjunction/scheduling-engine": minor
"@memberjunction/inbox-server": minor
---

Enable the `Unified Inbox Background Sync` scheduled job (`metadata/scheduled-jobs/.inbox-background-sync-job.json`) by default (`Status: "Active"` instead of `"Disabled"`) so active inbound-capable Unified Inbox accounts synchronize automatically out of the box, with administrators able to disable the job as the single org-wide switch. Updated Unified Inbox guides and the live dual-DB background sync integration check to match the active-by-default configuration.
