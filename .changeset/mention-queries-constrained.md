---
"@memberjunction/conversations-runtime": patch
---

Mention autocomplete offers no #query candidates, instead of logging an error, to a user whose QueryEngine is permission-constrained (no read on any one of the entities it loads, such as MJ: Queries or MJ: Query Categories).
