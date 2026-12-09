---
"@memberjunction/ai": patch
"@memberjunction/actions-base": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/ai-openai": patch
"@memberjunction/ai-gemini": patch
"@memberjunction/ai-xai": patch
"@memberjunction/ai-realtime-client": patch
"@memberjunction/ai-agents": patch
"@memberjunction/realtime-runtime": patch
"@memberjunction/server": patch
---

Add Live Call Agent Phase 1 core realtime foundations:
- Listen-only output modality (`OutputMode: 'audio-and-text' | 'listen-only'`) across Core, OpenAI/xAI/Gemini providers (with native-audio WS 1007 guard), RealtimeClient drivers (GA & beta text frames, zero audio sink), model auto-ranking, and `ListenOnlyTurnCoordinator`.
- 60+ minute rolling call compaction (`SpeakerRole`/`SpeakerLabel` attribution, eviction watermark + `ConsumeOldestBatchForCompaction`, `RealtimeRollingCompactor` with pre-rollover hook and OpenAI `conversation.item.delete` pruning).
- Server and tool-broker enforced read-only `ToolPolicy` (`ActionSideEffectLevel` fail-closed classifier, monotonic sub-agent propagation, virtual `'ReadOnly'` `AgentUserPolicy` ceiling, and protected `toolPolicy`/`outputMode`/`hostNarrowing` session config keys).
- Authoritative monotonic `RealtimeHostNarrowing` across server mint/refresh and browser runtime.
- Shared `INotetakerAudioTap` external audio input seam in `RealtimeSessionRuntime`.
