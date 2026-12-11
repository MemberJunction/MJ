---
"@memberjunction/cli": patch
---

`mj sync push` now runs its Row-Level Security login preflight against the login the push writes with (`DB_USERNAME`) instead of the CodeGen login, and counts active policies with the CodeGen login so an application login that cannot read the policy catalog is not waved through. Before, a database where only the CodeGen login was exempt passed the preflight and then failed part-way through the push on the first RLS-protected table. `mj migrate` is unchanged.
