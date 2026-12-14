---
"@memberjunction/cli": patch
---

fix(cli): `mj dev workspace` re-roots a member's relative `file:` or `link:` override onto the parent workspace, as it already does for patch paths. MJ's root now overrides `xlsx` to a tarball in `vendor/`, which would otherwise resolve against the parent folder and fail the install.
