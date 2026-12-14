---
"@memberjunction/ng-bootstrap": patch
---

Regenerate the Angular bootstrap class-registration manifest. The class list is unchanged: one entry (`TagEngineBase`) moves to the chunk the generator puts it in, after a text merge left one chunk an entry too long. This clears the manifest freshness gate, which has failed every full build on `next` since #7358 merged.
