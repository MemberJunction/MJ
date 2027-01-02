---
"@memberjunction/predictive-studio-core": minor
"@memberjunction/predictive-studio": minor
"@memberjunction/core-entities": minor
"@memberjunction/core": minor
---

Fix the Predictive Studio defects found while rebuilding the MoreCheese models.

- **Related-entity features:** plans may use features one N:1 hop from the target, and every layer (Data Scout, plan validation, pipeline build) applies that rule. When the target holds several foreign keys to the same entity, a feature names its key with `KeyField`, and the pipeline gets one keyed select per key.
- **All-empty columns:** an all-empty target column is excluded from the plan and refused at training (`empty-feature-column`). The refusal names the columns emptied because their records were created after the decision day, and offers the snapshot repair.
- **Algorithm resolution:** sklearn-style algorithm names (`RandomForestRegressor`, `XGBRegressor`) resolve, and the problem type is checked.
- **Search winner:** the winner's algorithm and hyperparameters are written to the pipeline row and to the trainer run.
- **Retraining:** a retrain follows automatic decision-date advances past a re-pushed unit pin.
- **First auto-train run:** it scores through the binding it just created.
- **Drafts:**
  - A decision-date column holding one day dates nothing.
  - A windowed unit dated on such a column is drafted on that fixed day.
  - A draft whose rows all fall out, or whose records were all created after its decision dates, is refused before approval. The refusal names the exclusions, or the snapshot repair worded as values a merging payload update can set.
  - A unit on an entity that does not track Record Changes, decided in the past, is refused before approval and names the snapshot repair.
- **Training:** an assembly that leaves every row uncovered by change history is refused as `decision-date-before-change-history`, naming the snapshot repair, rather than failing later at the split.
- **Profile step:** it excludes a plan feature that is the unit's label. It also excludes, with a note, a feature training cannot read: an `llm-derived` or `decision-derived` feature that no Feature Pipeline persists, or an `embedding`. The plan the person approves is now the plan that is built.
- **Prompts:** the Data Scout and Experiment Designer prompts are updated to match.
