---
"@memberjunction/global": patch
"@memberjunction/ng-base-forms": patch
"@memberjunction/computer-use": patch
---

Isolate unstamped `ClassFactory` base classes by constructor identity when class names are mangled by a production minifier (duplicated physical copies of an unstamped base class no longer share registrations in minified builds unless stamped with `StampClassName`), stamp `FKLookupStrategy` and guard strategy instantiation against constructor failures or mismatched instances, and truncate oversized first browser diagnostic messages in `FormatDiagnosticsDigest` without splitting UTF-16 surrogate pairs.
