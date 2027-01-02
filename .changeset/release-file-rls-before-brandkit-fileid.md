---
"@memberjunction/core-entities": minor
---

Fix the SQL Server upgrade to the unified notifications schema. On a database with native Row-Level Security applied, `mj migrate` stopped at `V202612312000` with error 4922, because the File read policy depends on `BrandKitAsset.FileID`. That migration now releases the policy first, and `mj migrate` compiles it again at the end.
