---
"@memberjunction/ai-agents": patch
---

Send agent request notifications after the caller's transaction commits. They were sent inside it, so on PostgreSQL a notification that couldn't be saved, such as one to a user who had just been deleted, rolled back the whole Canon proposal.
