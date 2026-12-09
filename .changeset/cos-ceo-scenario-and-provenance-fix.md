---
"@memberjunction/ai-agents": patch
"@memberjunction/ng-explorer-core": patch
---

Mark server-authored replies on `DefaultWorkActivityHomeThreadPoster` and `DefaultProactiveHomeThreadDelivery` so background observed-activity notes, proactive research briefs, and strategic divergence alerts satisfy the `MJ: Conversation Details` reply and provenance gate for all callers (including system and non-Owner users), render clean executive Markdown without raw `<untrusted_external_data>` XML wrappers in human-facing Home Thread cards (`FormatResearchProposalMessage`, `FormatResearchBriefMessage`, `FormatStrategicDivergenceMessage`) while keeping LLM prompt-boundary framing via `OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID`, add an optional fail-closed `UserIDs` scope filter to `RunWorkActivityAttentionPass`, and add an on-demand multi-week Chief of Staff executive scenario suite under `tests/scenarios/chief-of-staff/`.
