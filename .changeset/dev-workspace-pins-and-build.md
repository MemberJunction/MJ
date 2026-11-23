---
"@memberjunction/cli": patch
---

`mj dev workspace`: a lockfile-derived pin no longer breaks another member's packages, and the parent `build` no longer runs member roots' whole-repo builds.

- A pin is an override every consumer in its major receives, so it now never goes below an at-depth resolution a non-family package in any member's committed graph depends on (e.g. `parse5-sax-parser@8.0.1` → `parse5 8.1.1`). Above that floor it is the highest known version that satisfies every specifier the included importers declare; when none can (members exact-pin different versions, or a declared range sits below the floor) the highest version is pinned as before and the overridden specifiers are reported. A pin raised above every direct resolution is reported. Previously `parse5@^8: 8.0.1` (one member's direct dependency) broke Explorer's build.
- The generated root `build` script excludes every member root (`--filter=!<root name>`), so a member's own whole-repo `build` (MJ's turbo build) no longer runs inside the recursion, duplicating and racing the per-package builds. A nameless root with a `build` script is reported.
