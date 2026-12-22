---
"@memberjunction/ng-core-entity-forms": patch
---

Load lightweight summary projections (`ResultType: 'simple'` with explicit `Fields`) for `MJ: AI Prompt Runs` in `AIAgentRunDataHelper` and `AIAgentRunAnalyticsComponent` instead of fetching full `Messages`, `Result`, and diagnostic JSON blobs when opening agent run summaries or expanding sub-agent runs (#6399).
