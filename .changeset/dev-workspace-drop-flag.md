---
"@memberjunction/cli": patch
---

`mj dev workspace --drop <member>=<path>[,<path>]` removes named packages from a member, so a distribution host's `--apps` shells (`apps/MJAPI`, `apps/MJExplorer`) can replace the MJ monorepo's same-named dev shells instead of the generator refusing the collision.
