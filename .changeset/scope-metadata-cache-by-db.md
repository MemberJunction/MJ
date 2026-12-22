---
"@memberjunction/core": patch
---

Scope `DatabaseProviderBase` metadata snapshot cache keys (`LocalStoragePrefix`) by a secret-free connection identifier (`GetSafeConnectionIdentifier()`) plus a 64-bit isomorphic fingerprint so servers connected to different databases sharing a Redis logical DB never overwrite each other's metadata snapshots and never expose credentials in cache keys.
