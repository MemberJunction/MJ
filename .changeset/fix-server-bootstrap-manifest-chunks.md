---
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Regenerate the two server class-registration manifests. The class list is unchanged: 16 entries in each file move to the chunk the generator puts them in, after a text merge left one chunk four entries too long. This clears the manifest freshness gate, which has failed every full build on `next` since #7331 merged.
