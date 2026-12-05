---
"@memberjunction/ai-agents": patch
---

Mark server-authored replies on `DefaultWorkActivityHomeThreadPoster` and `DefaultProactiveHomeThreadDelivery` so background observed-activity notes, proactive research briefs, and strategic divergence alerts satisfy the `MJ: Conversation Details` reply and provenance gate for all callers (including system and non-Owner users), add an optional `UserIDs` scope filter to `RunWorkActivityAttentionPass`, and add an on-demand multi-week Chief of Staff executive scenario suite under `tests/scenarios/chief-of-staff/`.
