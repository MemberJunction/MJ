---
"@memberjunction/content-pipeline": minor
---

The `Graph Concept Extraction` prompt now carries two worked examples: one section with a policy, a term, a process and a metric with verbatim evidence quotes, and one section with nothing to extract. They use a fictional cheese-making domain, so a copied example is easy to spot and cannot match a gold-set concept. A new test lints the examples against the production validator: every quote is verbatim, items are in order of appearance, nothing is rejected, and no name or text overlaps the gold set.
