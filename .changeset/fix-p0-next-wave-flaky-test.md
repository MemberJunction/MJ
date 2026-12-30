---
"@memberjunction/core-entities": patch
---

Fix flaky P0-R6 `SerializeWorkbook` test in `P0NextWaveAdversarial.test.ts` by replacing the short `'r2'` substring check (which randomly collided with generated `WorkbookID` values) with distinctive sentinel secret values and explicit anchor/spill cell assertions.
