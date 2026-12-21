---
"@memberjunction/messaging-adapters": patch
---

Messaging adapters: a mention that matches only agents the sender cannot view is now handled as if it matched nothing. Before, an `@mention` of a hidden agent got a "couldn't find an agent named …" note that printed the agent's full name, even when the sender typed only its first word, and the "Other mentioned agents (…) were not invoked" note could list hidden agents. A name that does not exist gets no note, so the note showed that the hidden agent exists. Now the sender gets the same reply as for a name that does not exist.
