---
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
---

Agents bound to a user's Personal Graph can read its approved concepts again. The visibility rules looked up graph canon flags as the system user while still inside the agent's context, so the Personal Graph binding guard refused the lookup and the rule failed. That internal lookup now runs outside the agent context; reads made for the user are still guarded.
