---
"@memberjunction/ng-markdown": patch
---

Security: `katex` is raised from `^0.16.28` to `^0.19.1`, which fixes CVE-2026-103923. The range skips 0.18.11, which KaTeX deprecated because it was published with breaking changes by accident. The MathML that `RenderMath` produces is unchanged. KaTeX 0.18 renamed some classes in its HTML output (`base` is now `katex-base`, `strut` is now `katex-strut`), so an app that calls the hoisted `katex` itself and styles those classes must update its selectors.
