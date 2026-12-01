---
"@memberjunction/generic-database-provider": patch
---

Security fix for user search: on entities with a field that uses UserSearchParamFormatAPI (the term is spliced into SQL unquoted), the search term must now be a single token, so whitespace is refused along with the other structural characters.
