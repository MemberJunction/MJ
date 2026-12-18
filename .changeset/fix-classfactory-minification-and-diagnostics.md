---
"@memberjunction/global": patch
"@memberjunction/ng-base-forms": patch
"@memberjunction/computer-use": patch
---

Isolate unstamped `ClassFactory` base classes by constructor identity under production minification, stamp `FKLookupStrategy` and guard strategy instantiation against constructor failures, and truncate oversized first browser diagnostic messages in `FormatDiagnosticsDigest` instead of emitting only an ellipsis.
