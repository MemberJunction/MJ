---
"@memberjunction/core": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/server": minor
---

Traverse IS-A entity hierarchy ancestors (`ParentChain`) and descendants (`ChildEntities`, fail-closed in both directions, excluding siblings/cousins) when building `relatedViewsDescription` for Smart Filter prompt generation, and update the Smart Filter Generation prompt template (`metadata/prompts/templates/views/smart-filter-generation.template.md`) to explain IS-A shared-`ID` annotations and disallow `UNION` in generated clauses.
