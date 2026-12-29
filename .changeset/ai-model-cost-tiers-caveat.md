---
"@memberjunction/ai": patch
"@memberjunction/ng-dashboards": patch
---

Surface the single-tier pricing and tokenizer-density caveats for cross-model cost comparisons (#5947) without making breaking schema changes to `MJ: AI Model Costs`.

- **`@memberjunction/ai`**: Add pure, dependency-free `modelCostTiers` types, caveat constants (`MODEL_COST_COMPARISON_CAVEATS`, `MODEL_COST_COMPARISON_CAVEAT_SUMMARY`), and tier evaluation helpers (`SelectModelCostTier`, `CalculateTieredTokenCost`) supporting `whole-request` vs `marginal` billing, `ProcessingType`, and `Region` fallback. Full database persistence for tiered cost rows, regional pricing, automatic batch detection, and per-model tokens-per-character normalization still requires a schema migration (SQL Server + PostgreSQL) and product design decisions.
- **`@memberjunction/ng-dashboards`**: Add a semantic-token-styled caveat note beneath the Cost by Model table and Model Performance Leaderboard noting that costs reflect base-tier rates from `MJ: AI Model Costs` and that token counts / `$/1K` token comparisons are not normalized across tokenizer generations (e.g. Claude 4.7+ uses ~30% more tokens for the same text than 4.6 and earlier).
