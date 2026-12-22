---
"@memberjunction/core": minor
"@memberjunction/ai-openai": minor
"@memberjunction/ai-provider-bundle": minor
---

Add OpenAI's GPT-Live 1.2 realtime model (`gpt-live-1.2`, released December 18, 2026) and wire OpenAI Live's `session.speech_eagerness` turn-timing parameter.

- Adds `GPT-Live 1.2` (`PowerRank` 16, `SpeedRank` 10, `CostRank` 5, `PriorVersionID` referencing `GPT-Live 1.1`) to `metadata/ai-models/.ai-models.json` with OpenAI `Model Developer` and `Inference Provider` (`OpenAILiveRealtime`, `APIName: "gpt-live-1.2"`) bindings, explicit Audio In/Out, Text In/Out, and Video In modalities (`InheritTypeModalities: false`), and per-minute active audio pricing ($0.05/min active audio; documents $0.07/min active with video and $0.02/min standby).
- Links the 10 existing OpenAI voice personas (`Cedar`, `Marin`, `Alloy`, `Echo`, `Ash`, `Ballad`, `Coral`, `Sage`, `Shimmer`, `Verse`) to `GPT-Live 1.2` in `metadata/ai-model-personas/.ai-model-personas.json`.
- Wires `session.speech_eagerness` (`'low' | 'medium' | 'high'`) in `OpenAILiveRealtime` for both WebSocket `session.start` and WebRTC `CreateClientSession`, mapping MJ's normalized `turnDetection.Eagerness` (`'low'` -> `'low'`, `'auto'` -> `'medium'`, `'high'` -> `'high'`) or explicit `speechEagerness`/`speech_eagerness`. Declares `SupportedTurnSettings: { Eagerness: 'exact' }` in `OpenAILiveRealtime.DriverFacts` and removes `Eagerness` from `DescribeOpenAILiveTurnDetection`'s unapplied warning list.
