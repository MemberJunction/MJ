---
'@memberjunction/ng-base-forms': patch
'@memberjunction/ng-entity-relationship-diagram': patch
'@memberjunction/ng-dashboards': patch
---

Add `data-testid` hooks (and safe `aria-label` / `role` attributes where they do not alter existing replay targets or introduce non-keyboard `role="button"` / `tabindex="0"`) to form fields, ERD diagram nodes, the Query Browser drawer, and DevTools inspectors so browser replay can target those controls cleanly (zero visual changes).

**Pending live replay recording waiver (`F-7`):** No fabricated replay traces are included in this static PR. The following tests remain on the LLM tier pending live recording on the booted `:4095`/`:4295` regression stack:
- **7 missing replay scripts:** `T171`, `T175`, `T177`, `T178`, `T179`, `T180`, `T190`
- **8 `not-scriptable.json` entries:** `T013`, `T027`, `T037`, `T047`, `T078`, `T081`, `T181`, `T182`
- **31 new `REG-MJ` tests:** `REG-MJ-0194`–`0211` and `REG-MJ-0213`–`0225` (no `Configuration.ReplayScript` yet; run on the LLM tier until recorded live on the booted stack)
