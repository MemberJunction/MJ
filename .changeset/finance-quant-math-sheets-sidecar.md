---
"@memberjunction/artifacts-core": patch
"@memberjunction/financial-math": patch
"@memberjunction/core-entities": patch
"@memberjunction/predictive-studio-sidecar": patch
---

Add pure-TypeScript `@memberjunction/financial-math` (exact `Decimal.js` money/amortization primitives, Excel-compatible TVM & statistical functions, DCF valuation, and deterministic Cholesky-correlated Monte Carlo + tornado sensitivity), wire all 36 financial & statistical functions (plus 12 legacy Excel aliases) into `SpreadsheetEngine`, and expose SciPy-backed `POST /quant/optimize` (LP/MILP via HiGHS) and `POST /quant/sobol` (Sobol QMC) endpoints and typed client methods in `@memberjunction/predictive-studio-sidecar` with zero added Python dependencies.
