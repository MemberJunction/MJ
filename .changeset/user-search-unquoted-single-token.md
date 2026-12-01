---
"@memberjunction/generic-database-provider": patch
---

Security fix for user search: on entities with a field that uses UserSearchParamFormatAPI with the term spliced into SQL unquoted, the search term must now be a plain number. Quoted formats and the built-in search are unchanged.
