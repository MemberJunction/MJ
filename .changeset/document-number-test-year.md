---
"@memberjunction/core": patch
"@memberjunction/server": patch
---

Fix two tests that failed from 1 January 2027 (UTC) because they relied on fixed dates: one for document numbering and one for access token expiry. Tests only; the product behaves as before.
