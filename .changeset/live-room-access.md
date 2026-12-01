---
"@memberjunction/server": patch
---

Security fix: live-room tokens, agent starts in a named room, and live-room invites now check that the caller belongs in the room (the owner of an agent session in it, or a user invited to it). Rooms with no live agent stay open.
