---
"@memberjunction/open-app-engine": patch
---

Pin host `@memberjunction/*` packages in package-manager overrides during Open App install and upgrade when the host pins an exact MemberJunction version. Prevents Open Apps that declare wider MemberJunction version ranges from installing a second copy of `@memberjunction/core`, `@memberjunction/global`, or other host MemberJunction packages alongside the host version.
