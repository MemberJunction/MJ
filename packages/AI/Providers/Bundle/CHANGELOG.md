# @memberjunction/ai-provider-bundle

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [6eaf076]
- Updated dependencies [0fc1764]
  - @memberjunction/ai-anthropic@6.3.0-edge.9
  - @memberjunction/ai-gemini@6.3.0-edge.9
  - @memberjunction/ai-openai@6.3.0-edge.9
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.9
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.9
  - @memberjunction/ai-vertex@6.3.0-edge.9
  - @memberjunction/ai-assemblyai@6.3.0-edge.9
  - @memberjunction/ai-deepinfra@6.3.0-edge.9
  - @memberjunction/ai-elevenlabs@6.3.0-edge.9
  - @memberjunction/ai-fireworks@6.3.0-edge.9
  - @memberjunction/ai-inception@6.3.0-edge.9
  - @memberjunction/ai-llamacpp@6.3.0-edge.9
  - @memberjunction/ai-minimax@6.3.0-edge.9
  - @memberjunction/ai-openrouter@6.3.0-edge.9
  - @memberjunction/ai-siliconflow@6.3.0-edge.9
  - @memberjunction/ai-zhipu@6.3.0-edge.9
  - @memberjunction/ai-xai@6.3.0-edge.9
  - @memberjunction/ai-azure@6.3.0-edge.9
  - @memberjunction/ai-bedrock@6.3.0-edge.9
  - @memberjunction/ai-betty-bot@6.3.0-edge.9
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.9
  - @memberjunction/ai-cli-harnesses@6.3.0-edge.9
  - @memberjunction/ai-cerebras@6.3.0-edge.9
  - @memberjunction/ai-cloudflare@6.3.0-edge.9
  - @memberjunction/ai-cohere@6.3.0-edge.9
  - @memberjunction/ai-groq@6.3.0-edge.9
  - @memberjunction/ai-heygen@6.3.0-edge.9
  - @memberjunction/ai-inworld@6.3.0-edge.9
  - @memberjunction/ai-lmstudio@6.3.0-edge.9
  - @memberjunction/ai-local-embeddings@6.3.0-edge.9
  - @memberjunction/ai-mistral@6.3.0-edge.9
  - @memberjunction/ai-ollama@6.3.0-edge.9
  - @memberjunction/ai-systemone@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- Updated dependencies [d0ba4d4]
- Updated dependencies [93c0d06]
- Updated dependencies [86c367b]
- Updated dependencies [4af179c]
- Updated dependencies [5ff32e5]
- Updated dependencies [f860b76]
- Updated dependencies [0d53669]
  - @memberjunction/ai-gemini@6.3.0-edge.8
  - @memberjunction/ai-ollama@6.3.0-edge.8
  - @memberjunction/ai-anthropic@6.3.0-edge.8
  - @memberjunction/ai-bedrock@6.3.0-edge.8
  - @memberjunction/ai-azure@6.3.0-edge.8
  - @memberjunction/ai-mistral@6.3.0-edge.8
  - @memberjunction/ai-groq@6.3.0-edge.8
  - @memberjunction/ai-openai@6.3.0-edge.8
  - @memberjunction/ai-xai@6.3.0-edge.8
  - @memberjunction/ai-elevenlabs@6.3.0-edge.8
  - @memberjunction/ai-assemblyai@6.3.0-edge.8
  - @memberjunction/ai-fireworks@6.3.0-edge.8
  - @memberjunction/ai-vertex@6.3.0-edge.8
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.8
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.8
  - @memberjunction/ai-betty-bot@6.3.0-edge.8
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.8
  - @memberjunction/ai-cli-harnesses@6.3.0-edge.8
  - @memberjunction/ai-cerebras@6.3.0-edge.8
  - @memberjunction/ai-cloudflare@6.3.0-edge.8
  - @memberjunction/ai-cohere@6.3.0-edge.8
  - @memberjunction/ai-deepinfra@6.3.0-edge.8
  - @memberjunction/ai-heygen@6.3.0-edge.8
  - @memberjunction/ai-inception@6.3.0-edge.8
  - @memberjunction/ai-inworld@6.3.0-edge.8
  - @memberjunction/ai-lmstudio@6.3.0-edge.8
  - @memberjunction/ai-llamacpp@6.3.0-edge.8
  - @memberjunction/ai-local-embeddings@6.3.0-edge.8
  - @memberjunction/ai-minimax@6.3.0-edge.8
  - @memberjunction/ai-openrouter@6.3.0-edge.8
  - @memberjunction/ai-siliconflow@6.3.0-edge.8
  - @memberjunction/ai-systemone@6.3.0-edge.8
  - @memberjunction/ai-zhipu@6.3.0-edge.8

## 6.3.0-edge.7

### Minor Changes

- 26782a4: Add OpenAI's GPT-Live 1.2 realtime model (`gpt-live-1.2`, released December 18, 2026) and wire OpenAI Live's `session.speech_eagerness` turn-timing parameter.
  - Adds `GPT-Live 1.2` (`PowerRank` 16, `SpeedRank` 10, `CostRank` 5, `PriorVersionID` referencing `GPT-Live 1.1`) to `metadata/ai-models/.ai-models.json` with OpenAI `Model Developer` and `Inference Provider` (`OpenAILiveRealtime`, `APIName: "gpt-live-1.2"`) bindings, explicit Audio In/Out, Text In/Out, and Video In modalities (`InheritTypeModalities: false`), and per-minute active audio pricing ($0.05/min active audio; documents $0.07/min active with video and $0.02/min standby).
  - Links the 10 existing OpenAI voice personas (`Cedar`, `Marin`, `Alloy`, `Echo`, `Ash`, `Ballad`, `Coral`, `Sage`, `Shimmer`, `Verse`) to `GPT-Live 1.2` in `metadata/ai-model-personas/.ai-model-personas.json`.
  - Wires `session.speech_eagerness` (`'low' | 'medium' | 'high'`) in `OpenAILiveRealtime` for both WebSocket `session.start` and WebRTC `CreateClientSession`, mapping MJ's normalized `turnDetection.Eagerness` (`'low'` -> `'low'`, `'auto'` -> `'medium'`, `'high'` -> `'high'`) or explicit `speechEagerness`/`speech_eagerness`. Declares `SupportedTurnSettings: { Eagerness: 'exact' }` in `OpenAILiveRealtime.DriverFacts` and removes `Eagerness` from `DescribeOpenAILiveTurnDetection`'s unapplied warning list.

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [f598ef7]
- Updated dependencies [6866395]
- Updated dependencies [5fdec2c]
- Updated dependencies [15b8d88]
- Updated dependencies [d25b154]
- Updated dependencies [f122ec3]
  - @memberjunction/ai-gemini@6.3.0-edge.7
  - @memberjunction/ai-openai@6.3.0-edge.7
  - @memberjunction/ai-cloudflare@6.3.0-edge.7
  - @memberjunction/ai-inception@6.3.0-edge.7
  - @memberjunction/ai-openrouter@6.3.0-edge.7
  - @memberjunction/ai-systemone@6.3.0-edge.7
  - @memberjunction/ai-vertex@6.3.0-edge.7
  - @memberjunction/ai-azure@6.3.0-edge.7
  - @memberjunction/ai-groq@6.3.0-edge.7
  - @memberjunction/ai-cerebras@6.3.0-edge.7
  - @memberjunction/ai-anthropic@6.3.0-edge.7
  - @memberjunction/ai-bedrock@6.3.0-edge.7
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.7
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.7
  - @memberjunction/ai-assemblyai@6.3.0-edge.7
  - @memberjunction/ai-betty-bot@6.3.0-edge.7
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.7
  - @memberjunction/ai-cli-harnesses@6.3.0-edge.7
  - @memberjunction/ai-cohere@6.3.0-edge.7
  - @memberjunction/ai-deepinfra@6.3.0-edge.7
  - @memberjunction/ai-elevenlabs@6.3.0-edge.7
  - @memberjunction/ai-fireworks@6.3.0-edge.7
  - @memberjunction/ai-heygen@6.3.0-edge.7
  - @memberjunction/ai-inworld@6.3.0-edge.7
  - @memberjunction/ai-lmstudio@6.3.0-edge.7
  - @memberjunction/ai-llamacpp@6.3.0-edge.7
  - @memberjunction/ai-local-embeddings@6.3.0-edge.7
  - @memberjunction/ai-minimax@6.3.0-edge.7
  - @memberjunction/ai-mistral@6.3.0-edge.7
  - @memberjunction/ai-ollama@6.3.0-edge.7
  - @memberjunction/ai-siliconflow@6.3.0-edge.7
  - @memberjunction/ai-zhipu@6.3.0-edge.7
  - @memberjunction/ai-xai@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- e8f3172: Add AI Configuration ranked vendor preference (`VendorPreferenceOrder`, `VendorPreferenceMode`, and `OverridePinnedVendors` with `ParentID` inheritance), keyless/explicit-opt-in LLM driver capabilities (`RequiresAPIKey`, `RequiresExplicitVendorOptIn`), the `@memberjunction/ai-cli-harnesses` provider package for local CLI subscription harnesses (Antigravity CLI, Claude Code CLI, Codex CLI, Grok Build CLI) with immediate vendor-level failover to cloud APIs, corresponding declarative AI metadata, server bootstrap registrations, and deterministic integration test bundle `IT239` (`ai-config-vendor-ranking`).

### Patch Changes

- Updated dependencies [e8f3172]
- Updated dependencies [2e1e780]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [57a3e8c]
- Updated dependencies [77c7987]
  - @memberjunction/ai-cli-harnesses@6.3.0-edge.6
  - @memberjunction/ai-betty-bot@6.3.0-edge.6
  - @memberjunction/ai-gemini@6.3.0-edge.6
  - @memberjunction/ai-openai@6.3.0-edge.6
  - @memberjunction/ai-assemblyai@6.3.0-edge.6
  - @memberjunction/ai-inworld@6.3.0-edge.6
  - @memberjunction/ai-elevenlabs@6.3.0-edge.6
  - @memberjunction/ai-xai@6.3.0-edge.6
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.6
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.6
  - @memberjunction/ai-anthropic@6.3.0-edge.6
  - @memberjunction/ai-azure@6.3.0-edge.6
  - @memberjunction/ai-bedrock@6.3.0-edge.6
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.6
  - @memberjunction/ai-cerebras@6.3.0-edge.6
  - @memberjunction/ai-cloudflare@6.3.0-edge.6
  - @memberjunction/ai-cohere@6.3.0-edge.6
  - @memberjunction/ai-deepinfra@6.3.0-edge.6
  - @memberjunction/ai-fireworks@6.3.0-edge.6
  - @memberjunction/ai-groq@6.3.0-edge.6
  - @memberjunction/ai-heygen@6.3.0-edge.6
  - @memberjunction/ai-inception@6.3.0-edge.6
  - @memberjunction/ai-lmstudio@6.3.0-edge.6
  - @memberjunction/ai-llamacpp@6.3.0-edge.6
  - @memberjunction/ai-local-embeddings@6.3.0-edge.6
  - @memberjunction/ai-minimax@6.3.0-edge.6
  - @memberjunction/ai-mistral@6.3.0-edge.6
  - @memberjunction/ai-ollama@6.3.0-edge.6
  - @memberjunction/ai-openrouter@6.3.0-edge.6
  - @memberjunction/ai-siliconflow@6.3.0-edge.6
  - @memberjunction/ai-systemone@6.3.0-edge.6
  - @memberjunction/ai-vertex@6.3.0-edge.6
  - @memberjunction/ai-zhipu@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [7bb2acf]
- Updated dependencies [3efcd0c]
  - @memberjunction/ai-gemini@6.3.0-edge.5
  - @memberjunction/ai-assemblyai@6.3.0-edge.5
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.5
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.5
  - @memberjunction/ai-anthropic@6.3.0-edge.5
  - @memberjunction/ai-azure@6.3.0-edge.5
  - @memberjunction/ai-bedrock@6.3.0-edge.5
  - @memberjunction/ai-betty-bot@6.3.0-edge.5
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.5
  - @memberjunction/ai-cerebras@6.3.0-edge.5
  - @memberjunction/ai-cloudflare@6.3.0-edge.5
  - @memberjunction/ai-cohere@6.3.0-edge.5
  - @memberjunction/ai-deepinfra@6.3.0-edge.5
  - @memberjunction/ai-elevenlabs@6.3.0-edge.5
  - @memberjunction/ai-fireworks@6.3.0-edge.5
  - @memberjunction/ai-groq@6.3.0-edge.5
  - @memberjunction/ai-heygen@6.3.0-edge.5
  - @memberjunction/ai-inception@6.3.0-edge.5
  - @memberjunction/ai-inworld@6.3.0-edge.5
  - @memberjunction/ai-lmstudio@6.3.0-edge.5
  - @memberjunction/ai-llamacpp@6.3.0-edge.5
  - @memberjunction/ai-local-embeddings@6.3.0-edge.5
  - @memberjunction/ai-minimax@6.3.0-edge.5
  - @memberjunction/ai-mistral@6.3.0-edge.5
  - @memberjunction/ai-ollama@6.3.0-edge.5
  - @memberjunction/ai-openai@6.3.0-edge.5
  - @memberjunction/ai-openrouter@6.3.0-edge.5
  - @memberjunction/ai-siliconflow@6.3.0-edge.5
  - @memberjunction/ai-systemone@6.3.0-edge.5
  - @memberjunction/ai-vertex@6.3.0-edge.5
  - @memberjunction/ai-zhipu@6.3.0-edge.5
  - @memberjunction/ai-xai@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- Updated dependencies [23f0b1d]
- Updated dependencies [0a2afc0]
- Updated dependencies [191bae5]
- Updated dependencies [a116cdc]
- Updated dependencies [1bcdb52]
- Updated dependencies [68eebaa]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [de0e568]
- Updated dependencies [590017c]
- Updated dependencies [10e23d3]
  - @memberjunction/ai-llamacpp@6.3.0-edge.4
  - @memberjunction/ai-openai@6.3.0-edge.4
  - @memberjunction/ai-gemini@6.3.0-edge.4
  - @memberjunction/ai-groq@6.3.0-edge.4
  - @memberjunction/ai-openrouter@6.3.0-edge.4
  - @memberjunction/ai-lmstudio@6.3.0-edge.4
  - @memberjunction/ai-mistral@6.3.0-edge.4
  - @memberjunction/ai-vertex@6.3.0-edge.4
  - @memberjunction/ai-xai@6.3.0-edge.4
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.4
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.4
  - @memberjunction/ai-anthropic@6.3.0-edge.4
  - @memberjunction/ai-assemblyai@6.3.0-edge.4
  - @memberjunction/ai-azure@6.3.0-edge.4
  - @memberjunction/ai-bedrock@6.3.0-edge.4
  - @memberjunction/ai-betty-bot@6.3.0-edge.4
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.4
  - @memberjunction/ai-cerebras@6.3.0-edge.4
  - @memberjunction/ai-cloudflare@6.3.0-edge.4
  - @memberjunction/ai-cohere@6.3.0-edge.4
  - @memberjunction/ai-deepinfra@6.3.0-edge.4
  - @memberjunction/ai-elevenlabs@6.3.0-edge.4
  - @memberjunction/ai-fireworks@6.3.0-edge.4
  - @memberjunction/ai-heygen@6.3.0-edge.4
  - @memberjunction/ai-inception@6.3.0-edge.4
  - @memberjunction/ai-inworld@6.3.0-edge.4
  - @memberjunction/ai-local-embeddings@6.3.0-edge.4
  - @memberjunction/ai-minimax@6.3.0-edge.4
  - @memberjunction/ai-ollama@6.3.0-edge.4
  - @memberjunction/ai-siliconflow@6.3.0-edge.4
  - @memberjunction/ai-systemone@6.3.0-edge.4
  - @memberjunction/ai-zhipu@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [c0a0ef2]
- Updated dependencies [ee1eeae]
  - @memberjunction/ai-openai@6.3.0-edge.3
  - @memberjunction/ai-anthropic@6.3.0-edge.3
  - @memberjunction/ai-groq@6.3.0-edge.3
  - @memberjunction/ai-cerebras@6.3.0-edge.3
  - @memberjunction/ai-fireworks@6.3.0-edge.3
  - @memberjunction/ai-mistral@6.3.0-edge.3
  - @memberjunction/ai-ollama@6.3.0-edge.3
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.3
  - @memberjunction/ai-gemini@6.3.0-edge.3
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.3
  - @memberjunction/ai-assemblyai@6.3.0-edge.3
  - @memberjunction/ai-azure@6.3.0-edge.3
  - @memberjunction/ai-bedrock@6.3.0-edge.3
  - @memberjunction/ai-betty-bot@6.3.0-edge.3
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.3
  - @memberjunction/ai-cloudflare@6.3.0-edge.3
  - @memberjunction/ai-cohere@6.3.0-edge.3
  - @memberjunction/ai-deepinfra@6.3.0-edge.3
  - @memberjunction/ai-elevenlabs@6.3.0-edge.3
  - @memberjunction/ai-heygen@6.3.0-edge.3
  - @memberjunction/ai-inception@6.3.0-edge.3
  - @memberjunction/ai-inworld@6.3.0-edge.3
  - @memberjunction/ai-lmstudio@6.3.0-edge.3
  - @memberjunction/ai-llamacpp@6.3.0-edge.3
  - @memberjunction/ai-local-embeddings@6.3.0-edge.3
  - @memberjunction/ai-minimax@6.3.0-edge.3
  - @memberjunction/ai-openrouter@6.3.0-edge.3
  - @memberjunction/ai-siliconflow@6.3.0-edge.3
  - @memberjunction/ai-systemone@6.3.0-edge.3
  - @memberjunction/ai-vertex@6.3.0-edge.3
  - @memberjunction/ai-zhipu@6.3.0-edge.3
  - @memberjunction/ai-xai@6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- 3c70bf7: Add AssemblyAI's current voice stack as a realtime model. `AssemblyAIVoiceRealtime` runs STT 3.7 Realtime Agent, an LLM Gateway model and TTS-1 as one voice agent inside MJAPI, and replaces the Voice Agent API that AssemblyAI retires on February 1, 2027 (`AssemblyAIRealtime`, unchanged here). Set `AI_VENDOR_API_KEY__AssemblyAIVoiceRealtime` to use it. MJAPI's realtime proxy can now connect a browser to an upstream that runs inside the process (`RealtimeProxyIssueParams.OpenInProcess`), so such a driver needs no host of its own and the prompt, tools and key stay on the server.

### Patch Changes

- Updated dependencies [3c70bf7]
  - @memberjunction/ai-assemblyai@6.3.0-edge.2
  - @memberjunction/ai-openai@6.3.0-edge.2
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.2
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.2
  - @memberjunction/ai-anthropic@6.3.0-edge.2
  - @memberjunction/ai-azure@6.3.0-edge.2
  - @memberjunction/ai-bedrock@6.3.0-edge.2
  - @memberjunction/ai-betty-bot@6.3.0-edge.2
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.2
  - @memberjunction/ai-cerebras@6.3.0-edge.2
  - @memberjunction/ai-cloudflare@6.3.0-edge.2
  - @memberjunction/ai-cohere@6.3.0-edge.2
  - @memberjunction/ai-deepinfra@6.3.0-edge.2
  - @memberjunction/ai-elevenlabs@6.3.0-edge.2
  - @memberjunction/ai-fireworks@6.3.0-edge.2
  - @memberjunction/ai-gemini@6.3.0-edge.2
  - @memberjunction/ai-groq@6.3.0-edge.2
  - @memberjunction/ai-heygen@6.3.0-edge.2
  - @memberjunction/ai-inception@6.3.0-edge.2
  - @memberjunction/ai-inworld@6.3.0-edge.2
  - @memberjunction/ai-lmstudio@6.3.0-edge.2
  - @memberjunction/ai-llamacpp@6.3.0-edge.2
  - @memberjunction/ai-local-embeddings@6.3.0-edge.2
  - @memberjunction/ai-minimax@6.3.0-edge.2
  - @memberjunction/ai-mistral@6.3.0-edge.2
  - @memberjunction/ai-ollama@6.3.0-edge.2
  - @memberjunction/ai-openrouter@6.3.0-edge.2
  - @memberjunction/ai-siliconflow@6.3.0-edge.2
  - @memberjunction/ai-systemone@6.3.0-edge.2
  - @memberjunction/ai-vertex@6.3.0-edge.2
  - @memberjunction/ai-zhipu@6.3.0-edge.2
  - @memberjunction/ai-xai@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- Updated dependencies [a1c367b]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [1351528]
- Updated dependencies [09cdf29]
- Updated dependencies [5563937]
- Updated dependencies [c51c6f3]
- Updated dependencies [6f1109b]
- Updated dependencies [5c9a2f5]
- Updated dependencies [31c2439]
- Updated dependencies [9d82caa]
  - @memberjunction/ai-anthropic@6.3.0-edge.1
  - @memberjunction/ai-gemini@6.3.0-edge.1
  - @memberjunction/ai-mistral@6.3.0-edge.1
  - @memberjunction/ai-bedrock@6.3.0-edge.1
  - @memberjunction/ai-ollama@6.3.0-edge.1
  - @memberjunction/ai-lmstudio@6.3.0-edge.1
  - @memberjunction/ai-groq@6.3.0-edge.1
  - @memberjunction/ai-openai@6.3.0-edge.1
  - @memberjunction/ai-elevenlabs@6.3.0-edge.1
  - @memberjunction/ai-openrouter@6.3.0-edge.1
  - @memberjunction/ai-local-embeddings@6.3.0-edge.1
  - @memberjunction/ai-azure@6.3.0-edge.1
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.1
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.1
  - @memberjunction/ai-assemblyai@6.3.0-edge.1
  - @memberjunction/ai-betty-bot@6.3.0-edge.1
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.1
  - @memberjunction/ai-cerebras@6.3.0-edge.1
  - @memberjunction/ai-cloudflare@6.3.0-edge.1
  - @memberjunction/ai-cohere@6.3.0-edge.1
  - @memberjunction/ai-deepinfra@6.3.0-edge.1
  - @memberjunction/ai-fireworks@6.3.0-edge.1
  - @memberjunction/ai-heygen@6.3.0-edge.1
  - @memberjunction/ai-inception@6.3.0-edge.1
  - @memberjunction/ai-inworld@6.3.0-edge.1
  - @memberjunction/ai-llamacpp@6.3.0-edge.1
  - @memberjunction/ai-minimax@6.3.0-edge.1
  - @memberjunction/ai-siliconflow@6.3.0-edge.1
  - @memberjunction/ai-systemone@6.3.0-edge.1
  - @memberjunction/ai-vertex@6.3.0-edge.1
  - @memberjunction/ai-zhipu@6.3.0-edge.1
  - @memberjunction/ai-xai@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- Updated dependencies [70b5e38]
- Updated dependencies [755b210]
- Updated dependencies [b5df80e]
- Updated dependencies [28cec7d]
- Updated dependencies [b9fda3f]
- Updated dependencies [9c4f458]
  - @memberjunction/ai-openai@6.3.0-edge.0
  - @memberjunction/ai-xai@6.3.0-edge.0
  - @memberjunction/ai-assemblyai@6.3.0-edge.0
  - @memberjunction/ai-elevenlabs@6.3.0-edge.0
  - @memberjunction/ai-gemini@6.3.0-edge.0
  - @memberjunction/ai-inworld@6.3.0-edge.0
  - @memberjunction/ai-vertex@6.3.0-edge.0
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.0
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.0
  - @memberjunction/ai-anthropic@6.3.0-edge.0
  - @memberjunction/ai-azure@6.3.0-edge.0
  - @memberjunction/ai-bedrock@6.3.0-edge.0
  - @memberjunction/ai-betty-bot@6.3.0-edge.0
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.0
  - @memberjunction/ai-cerebras@6.3.0-edge.0
  - @memberjunction/ai-cloudflare@6.3.0-edge.0
  - @memberjunction/ai-cohere@6.3.0-edge.0
  - @memberjunction/ai-deepinfra@6.3.0-edge.0
  - @memberjunction/ai-fireworks@6.3.0-edge.0
  - @memberjunction/ai-groq@6.3.0-edge.0
  - @memberjunction/ai-heygen@6.3.0-edge.0
  - @memberjunction/ai-inception@6.3.0-edge.0
  - @memberjunction/ai-lmstudio@6.3.0-edge.0
  - @memberjunction/ai-llamacpp@6.3.0-edge.0
  - @memberjunction/ai-local-embeddings@6.3.0-edge.0
  - @memberjunction/ai-minimax@6.3.0-edge.0
  - @memberjunction/ai-mistral@6.3.0-edge.0
  - @memberjunction/ai-ollama@6.3.0-edge.0
  - @memberjunction/ai-openrouter@6.3.0-edge.0
  - @memberjunction/ai-siliconflow@6.3.0-edge.0
  - @memberjunction/ai-systemone@6.3.0-edge.0
  - @memberjunction/ai-zhipu@6.3.0-edge.0

## 6.2.0

### Minor Changes

- a50948e: AI model & vendor metadata refresh (weekly research run, 2026-09-28). The busiest launch week of the quarter: four frontier models shipped inside 36 hours.
  - Adds **Claude Opus 5.5** (`claude-opus-5-5`, released 2026-09-22) on Anthropic, Amazon Bedrock and OpenRouter, with cost rows at $4/$20 per 1M and a $0.20 cache read. Anthropic's new recommended default: 20% below the $5/$25 Opus tier, 1M context, 128K output, default effort `medium`. The 0.05x cache-read multiplier is new to this file — Anthropic now publishes three different ratios. No Bedrock cost row: sources conflict between $4/$20 parity and $2.20/$11.
  - Adds **Grok 4.7** (`grok-4.7`, released 2026-09-21) on x.ai and OpenRouter at $2/$6 per 1M with $0.50 cache read — unchanged from Grok 4.6. Built on a new, larger base model: AA Coding Agent Index 56 vs 47, Terminal-Bench 4.0 33% vs 18%, hallucination rate 29% vs 34%. Ends a five-week run of slipped release dates. `MaxOutputTokens` is deliberately held at 128,000: xAI publishes no cap and the 450,000 figure on third-party cards is unofficial.
  - Adds **GPT-6 Sol** (`gpt-6-sol`) and **GPT-6 Luna** (`gpt-6-luna`), both released 2026-09-22, on OpenAI, Azure, Amazon Bedrock and OpenRouter. Sol at $2/$10 and Luna at $0.10/$0.50 — each exactly half its GPT-5.6 predecessor. Sol's benchmarks are mixed rather than uniformly better (it regresses against GPT-5.6 Sol on DeepSWE and OSWorld 2.0), which its PowerRank of 25 reflects. Neither carries an Azure cost row; Microsoft's rate card for the tier could not be confirmed.
  - Adds the **Xiaomi** vendor plus **MiMo V2.6 Pro** and **MiMo V2.6 Flash** (released 2026-09-22, MIT-licensed, omnimodal), reached through OpenRouter at $0.435/$0.87 and $0.14/$0.28 per 1M. Model Developer attribution only — no Xiaomi driver class exists, so no first-party route is wired.
  - Records the **GLM-5.3-FlashX** OpenRouter rate at $0.37/$1.25 with a $0.09 cache read, closing the follow-up the 2026-09-21 run left open, and replaces the now-false comment on its Z.AI row.
  - Adds **GLM-5.3-Flash** on three more hosts: a Fireworks.ai cost row ($0.15/$0.50, $0.03 cache) for the route that previously had none, with its context corrected to 1,048,576; and two new inference vendors, **DeepInfra** ($0.075/$0.25, a 50% promo off its $0.15/$0.50 list rate) and **SiliconFlow** ($0.15/$0.50, $0.03 cache). Each vendor gets its own OpenAI-compatible driver (`DeepInfraLLM` in `@memberjunction/ai-deepinfra`, `SiliconFlowLLM` in `@memberjunction/ai-siliconflow`). Each driver also sends the output cap as `max_tokens`, the only cap parameter those two providers document.

  No cost row was expired and no vendor route was deprecated — every price movement this week arrived as a new model rather than a re-rate. Anthropic's relabelling of Opus 5 and the 4.x tier as "legacy (still available)" is explicitly **not** treated as a deprecation. `gpt-6-luna-pro` is deliberately not a separate record: it is `gpt-6-luna` with `reasoning.mode=pro`, the same request-parameter-vs-model-id problem as Claude fast mode.

- 10c2311: Add the Clef and Kev decision models and two drivers to reach them. `CloudflareDecision`, in the new `@memberjunction/ai-cloudflare` package, calls Cloudflare's Clef and Clef-flash on Workers AI (`@cf/cloudflare/clef`, `@cf/cloudflare/clef-flash`); its account ID comes from a `<accountId>:<apiToken>` key, a credential's `accountId`, or `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_WORKERS_AI_BASE_URL` or a credential's `endpoint` routes it through an AI Gateway. `SystemOneDecision`, in the new `@memberjunction/ai-systemone` package, calls any server with a `/v1/systemone` route (Kev's own server, llama.cpp's `llama-server`, TypeSafe), with the endpoint from an `API Key with Endpoint` credential or `SYSTEMONE_BASE_URL` and an optional bearer token. The System One wire mapping that Jev, Kev and Clef share moves out of `OpenRouterDecision` into a new `BaseSystemOneDecision` in `@memberjunction/ai`; `OpenRouterDecision` keeps its behaviour, statics and constructor, except that a key resolved from an AI Credential binding now sends the credential's `apiKey` as the bearer token instead of the credential's JSON, and a key that starts with `{` but is not valid JSON now fails before any request instead of being sent whole as the token. Metadata adds the `Cloudflare` and `System One Endpoint` vendors, the `Clef` and `Clef-flash` models, and `Kev-0.8B`, `Kev-4B`, `Kev-9B` and `Kev-27B` (Kev-4B also on OpenRouter, as `jaredpalmer/kev-4b-20260924`), with their limits and prices. The `Default Decision` prompt's bindings are unchanged. The one change in default behaviour: as active `Decision` models, the new models join the power-matched fallback candidates of any Decision prompt that does not require specific models, after its bound models, and only when their credentials resolve. `Default Decision` fails over across models (its `FailoverStrategy` is the column default, `SameModelDifferentVendor`, which `AIDecisionRunner` treats as the whole candidate list), so a call reaches one of them when every credentialed candidate ahead of it (Jev, when its key is set, and `LLM Decision`) has failed with an error that allows failover. Kev-4B on OpenRouter resolves with the OpenRouter key Jev already uses. A missing account ID, token or endpoint, or an API key that starts with `{` but is not valid JSON (a legacy `AI_VENDOR_API_KEY__*` value or runtime `apiKeys` entry; bound AI Credentials always arrive as valid JSON), fails a call before any request with a `NoCredentials` error that allows failover, so a misconfigured fallback does not stop the failover loop and a malformed key's text is never sent as a token.

  `BaseModelRunner` in `@memberjunction/ai-prompts` now finds a `ModelVendor` credential binding on any Active row of a model on a vendor, Inference Provider rows first, both when it checks whether a candidate has a credential and when it resolves one. It used to read only the first Active row, so for any model with both a Model Developer row and an Inference Provider row on one vendor (Clef and Clef-flash on Cloudflare, and many existing models, such as Claude 4.5 Opus on Anthropic, Grok 4 on x.ai, Gemini 3 Flash on Google and the OpenAI embedding models), a credential bound to the Inference Provider row was found only when that row happened to load first, which depends on the rows' keys. A binding on another model's row still does not apply. The fix applies to every runner built on `BaseModelRunner` (prompts and agents, embeddings, rerankers, image and media generation, and decisions), not only to decisions.

- 8b90b41: One `NormalizeTurnDetectionSettings` in `@memberjunction/ai` now validates turn-detection blocks for the cascade and every driver, so `Coverage` survives every config layer. Each realtime driver declares `SupportedTurnSettings` in its `DriverFacts` (mirrored on session `Capabilities`): the normalized fields it maps, each `exact` or `approximate`. Gemini (and Vertex Gemini Enterprise) map `SilenceDurationMs`, `Eagerness` (low/high → end-of-speech sensitivity; auto leaves Google's default) and `Threshold` onto `automaticActivityDetection`; `Threshold` is approximate (below 0.5 → high start sensitivity, 0.5 and above → low), and in meeting mode (`disabled: true`) none of them is sent, because Gemini Live refuses those fields next to `disabled` (close 1007). xAI maps `Eagerness` onto end-of-turn silence (1200/700/400 ms) unless any layer sets `SilenceDurationMs`; a request that sets any turn field without a `Mode` is now sent as `serverVad` with those values instead of xAI's default block, and xAI now waits for `session.created` before sending its start config (sent earlier, it was dropped on the still-connecting socket). On OpenAI and Eleven Realtime, `Eagerness` applies only with `Mode: 'semanticVad'`. ElevenLabs Agents still maps only `Eagerness`, and `ELEVENLABS_SUPPORTED_TURN_SETTINGS` is unchanged. The `AIConfiguration` JSON type's turn-detection field docs state these rules.

### Patch Changes

- 6b0de38: Every realtime driver now declares static `DriverFacts` (such as `ProviderMaxSessionSeconds`), readable before a session exists. A minted `ClientRealtimeSessionConfig` carries `MaxSessionSeconds`, the effective session cap: the smaller of the driver's provider cap and the host's cap, positive integers only. `PrepareClientSession` passes it through unchanged. The MJAPI relay uses the same cap rule (one shared implementation), so a fractional or invalid cap counts as unset. ElevenLabs Agents sends its native max duration only when the host set a cap, and reports `MaxSessionSeconds` only then (without a host cap the agent keeps its own setting, 600 s on a new agent, which the driver does not know); Eleven Realtime reports the same clamped value it puts on the wire. Gemini client-direct sessions now reach their 30-minute cap: Gemini ends a Live connection after about 10 minutes and counts the browser's resume as a new session, so the minted token now opens one connection per 10 minutes of the session cap plus 3 for resumes, until the cap plus 60 s (at most 6 connections and 30 minutes); it was single-use with a 10-minute window, so the first resume was refused and the call ended at about 10 minutes. A shorter host cap gives a shorter-lived token, so the browser's credential never outlasts the session's deadline.
- Updated dependencies [ddcd666]
- Updated dependencies [54f6563]
- Updated dependencies [79279f2]
- Updated dependencies [a50948e]
- Updated dependencies [293c316]
- Updated dependencies [35012c0]
- Updated dependencies [155aa45]
- Updated dependencies [4412e85]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1da00cb]
- Updated dependencies [0dbd455]
- Updated dependencies [961d529]
- Updated dependencies [10c2311]
- Updated dependencies [8f370b3]
- Updated dependencies [ed77dd7]
- Updated dependencies [1090caa]
- Updated dependencies [b5c11d3]
- Updated dependencies [c4645bc]
- Updated dependencies [ce1a5c3]
- Updated dependencies [1419678]
- Updated dependencies [af6f892]
- Updated dependencies [b87e4ac]
- Updated dependencies [69e19c5]
- Updated dependencies [d665a6e]
- Updated dependencies [55184f1]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [f5e317c]
- Updated dependencies [6055792]
- Updated dependencies [e5675dc]
- Updated dependencies [8ef5e86]
- Updated dependencies [a1eaf42]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [111a5f3]
- Updated dependencies [4c682c1]
- Updated dependencies [7e86ce0]
- Updated dependencies [0b7aed4]
- Updated dependencies [c6d1232]
- Updated dependencies [584fc44]
- Updated dependencies [4c0eaec]
- Updated dependencies [1d43161]
- Updated dependencies [08a4cfc]
- Updated dependencies [542795b]
- Updated dependencies [95e5dd9]
- Updated dependencies [29b6ec3]
- Updated dependencies [0b406e8]
- Updated dependencies [1141164]
- Updated dependencies [230cdad]
- Updated dependencies [f34cbef]
- Updated dependencies [ecc5658]
- Updated dependencies [8bac4d6]
- Updated dependencies [575bfae]
- Updated dependencies [d6fd68d]
- Updated dependencies [cc9fa3c]
- Updated dependencies [c018cb9]
- Updated dependencies [80905a1]
- Updated dependencies [7dc604e]
- Updated dependencies [6e43622]
- Updated dependencies [4e4c82d]
- Updated dependencies [ce758af]
- Updated dependencies [2cd8411]
- Updated dependencies [5a3de97]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [22c9074]
- Updated dependencies [6b0de38]
- Updated dependencies [279b93e]
- Updated dependencies [5dc3752]
- Updated dependencies [5e21f50]
- Updated dependencies [72dd65c]
- Updated dependencies [8b90b41]
- Updated dependencies [35ed7b5]
- Updated dependencies [e293b68]
- Updated dependencies [72e082b]
- Updated dependencies [ba00ac7]
- Updated dependencies [e962151]
- Updated dependencies [d2e89fe]
- Updated dependencies [8a9d203]
- Updated dependencies [b0b2cc9]
- Updated dependencies [fc3da91]
- Updated dependencies [04fec10]
  - @memberjunction/ai-elevenlabs@6.2.0
  - @memberjunction/ai-openai@6.2.0
  - @memberjunction/ai-anthropic@6.2.0
  - @memberjunction/ai-groq@6.2.0
  - @memberjunction/ai-heygen@6.2.0
  - @memberjunction/ai-deepinfra@6.2.0
  - @memberjunction/ai-siliconflow@6.2.0
  - @memberjunction/ai-gemini@6.2.0
  - @memberjunction/ai-vertex@6.2.0
  - @memberjunction/ai-openrouter@6.2.0
  - @memberjunction/ai-cloudflare@6.2.0
  - @memberjunction/ai-systemone@6.2.0
  - @memberjunction/ai-cohere@6.2.0
  - @memberjunction/ai-vectors-pinecone@6.2.0
  - @memberjunction/ai-local-embeddings@6.2.0
  - @memberjunction/ai-ollama@6.2.0
  - @memberjunction/ai-recommendations-rex@6.2.0
  - @memberjunction/ai-bedrock@6.2.0
  - @memberjunction/ai-cerebras@6.2.0
  - @memberjunction/ai-inception@6.2.0
  - @memberjunction/ai-xai@6.2.0
  - @memberjunction/ai-blackforestlabs@6.2.0
  - @memberjunction/ai-lmstudio@6.2.0
  - @memberjunction/ai-azure@6.2.0
  - @memberjunction/ai-betty-bot@6.2.0
  - @memberjunction/ai-fireworks@6.2.0
  - @memberjunction/ai-mistral@6.2.0
  - @memberjunction/ai-assemblyai@6.2.0
  - @memberjunction/ai-inworld@6.2.0
  - @memberjunction/ai-llamacpp@6.2.0
  - @memberjunction/ai-minimax@6.2.0
  - @memberjunction/ai-zhipu@6.2.0

## 6.2.0-edge.8

### Patch Changes

- @memberjunction/ai-recommendations-rex@6.2.0-edge.8
- @memberjunction/ai-vectors-pinecone@6.2.0-edge.8
- @memberjunction/ai-anthropic@6.2.0-edge.8
- @memberjunction/ai-assemblyai@6.2.0-edge.8
- @memberjunction/ai-azure@6.2.0-edge.8
- @memberjunction/ai-bedrock@6.2.0-edge.8
- @memberjunction/ai-betty-bot@6.2.0-edge.8
- @memberjunction/ai-blackforestlabs@6.2.0-edge.8
- @memberjunction/ai-cerebras@6.2.0-edge.8
- @memberjunction/ai-cloudflare@6.2.0-edge.8
- @memberjunction/ai-cohere@6.2.0-edge.8
- @memberjunction/ai-deepinfra@6.2.0-edge.8
- @memberjunction/ai-elevenlabs@6.2.0-edge.8
- @memberjunction/ai-fireworks@6.2.0-edge.8
- @memberjunction/ai-gemini@6.2.0-edge.8
- @memberjunction/ai-groq@6.2.0-edge.8
- @memberjunction/ai-heygen@6.2.0-edge.8
- @memberjunction/ai-inception@6.2.0-edge.8
- @memberjunction/ai-inworld@6.2.0-edge.8
- @memberjunction/ai-lmstudio@6.2.0-edge.8
- @memberjunction/ai-llamacpp@6.2.0-edge.8
- @memberjunction/ai-local-embeddings@6.2.0-edge.8
- @memberjunction/ai-minimax@6.2.0-edge.8
- @memberjunction/ai-mistral@6.2.0-edge.8
- @memberjunction/ai-ollama@6.2.0-edge.8
- @memberjunction/ai-openai@6.2.0-edge.8
- @memberjunction/ai-openrouter@6.2.0-edge.8
- @memberjunction/ai-siliconflow@6.2.0-edge.8
- @memberjunction/ai-systemone@6.2.0-edge.8
- @memberjunction/ai-vertex@6.2.0-edge.8
- @memberjunction/ai-zhipu@6.2.0-edge.8
- @memberjunction/ai-xai@6.2.0-edge.8

## 6.2.0-edge.7

### Minor Changes

- 8b90b41: One `NormalizeTurnDetectionSettings` in `@memberjunction/ai` now validates turn-detection blocks for the cascade and every driver, so `Coverage` survives every config layer. Each realtime driver declares `SupportedTurnSettings` in its `DriverFacts` (mirrored on session `Capabilities`): the normalized fields it maps, each `exact` or `approximate`. Gemini (and Vertex Gemini Enterprise) map `SilenceDurationMs`, `Eagerness` (low/high → end-of-speech sensitivity; auto leaves Google's default) and `Threshold` onto `automaticActivityDetection`; `Threshold` is approximate (below 0.5 → high start sensitivity, 0.5 and above → low), and in meeting mode (`disabled: true`) none of them is sent, because Gemini Live refuses those fields next to `disabled` (close 1007). xAI maps `Eagerness` onto end-of-turn silence (1200/700/400 ms) unless any layer sets `SilenceDurationMs`; a request that sets any turn field without a `Mode` is now sent as `serverVad` with those values instead of xAI's default block, and xAI now waits for `session.created` before sending its start config (sent earlier, it was dropped on the still-connecting socket). On OpenAI and Eleven Realtime, `Eagerness` applies only with `Mode: 'semanticVad'`. ElevenLabs Agents still maps only `Eagerness`, and `ELEVENLABS_SUPPORTED_TURN_SETTINGS` is unchanged. The `AIConfiguration` JSON type's turn-detection field docs state these rules.

### Patch Changes

- 6b0de38: Every realtime driver now declares static `DriverFacts` (such as `ProviderMaxSessionSeconds`), readable before a session exists. A minted `ClientRealtimeSessionConfig` carries `MaxSessionSeconds`, the effective session cap: the smaller of the driver's provider cap and the host's cap, positive integers only. `PrepareClientSession` passes it through unchanged. The MJAPI relay uses the same cap rule (one shared implementation), so a fractional or invalid cap counts as unset. ElevenLabs Agents sends its native max duration only when the host set a cap, and reports `MaxSessionSeconds` only then (without a host cap the agent keeps its own setting, 600 s on a new agent, which the driver does not know); Eleven Realtime reports the same clamped value it puts on the wire. Gemini client-direct sessions now reach their 30-minute cap: Gemini ends a Live connection after about 10 minutes and counts the browser's resume as a new session, so the minted token now opens one connection per 10 minutes of the session cap plus 3 for resumes, until the cap plus 60 s (at most 6 connections and 30 minutes); it was single-use with a 10-minute window, so the first resume was refused and the call ended at about 10 minutes. A shorter host cap gives a shorter-lived token, so the browser's credential never outlasts the session's deadline.
- Updated dependencies [54f6563]
- Updated dependencies [8f370b3]
- Updated dependencies [0b7aed4]
- Updated dependencies [4c0eaec]
- Updated dependencies [0b406e8]
- Updated dependencies [f34cbef]
- Updated dependencies [c018cb9]
- Updated dependencies [6e43622]
- Updated dependencies [6b0de38]
- Updated dependencies [8b90b41]
- Updated dependencies [ba00ac7]
- Updated dependencies [d2e89fe]
- Updated dependencies [b0b2cc9]
  - @memberjunction/ai-openai@6.2.0-edge.7
  - @memberjunction/ai-anthropic@6.2.0-edge.7
  - @memberjunction/ai-cohere@6.2.0-edge.7
  - @memberjunction/ai-gemini@6.2.0-edge.7
  - @memberjunction/ai-local-embeddings@6.2.0-edge.7
  - @memberjunction/ai-bedrock@6.2.0-edge.7
  - @memberjunction/ai-xai@6.2.0-edge.7
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.7
  - @memberjunction/ai-vertex@6.2.0-edge.7
  - @memberjunction/ai-elevenlabs@6.2.0-edge.7
  - @memberjunction/ai-assemblyai@6.2.0-edge.7
  - @memberjunction/ai-inworld@6.2.0-edge.7
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.7
  - @memberjunction/ai-deepinfra@6.2.0-edge.7
  - @memberjunction/ai-inception@6.2.0-edge.7
  - @memberjunction/ai-llamacpp@6.2.0-edge.7
  - @memberjunction/ai-minimax@6.2.0-edge.7
  - @memberjunction/ai-openrouter@6.2.0-edge.7
  - @memberjunction/ai-siliconflow@6.2.0-edge.7
  - @memberjunction/ai-zhipu@6.2.0-edge.7
  - @memberjunction/ai-azure@6.2.0-edge.7
  - @memberjunction/ai-betty-bot@6.2.0-edge.7
  - @memberjunction/ai-cerebras@6.2.0-edge.7
  - @memberjunction/ai-cloudflare@6.2.0-edge.7
  - @memberjunction/ai-fireworks@6.2.0-edge.7
  - @memberjunction/ai-groq@6.2.0-edge.7
  - @memberjunction/ai-heygen@6.2.0-edge.7
  - @memberjunction/ai-lmstudio@6.2.0-edge.7
  - @memberjunction/ai-mistral@6.2.0-edge.7
  - @memberjunction/ai-ollama@6.2.0-edge.7
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.7
  - @memberjunction/ai-systemone@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- Updated dependencies [35012c0]
- Updated dependencies [1090caa]
- Updated dependencies [b5c11d3]
- Updated dependencies [c4645bc]
- Updated dependencies [1141164]
- Updated dependencies [cc9fa3c]
  - @memberjunction/ai-anthropic@6.2.0-edge.6
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.6
  - @memberjunction/ai-elevenlabs@6.2.0-edge.6
  - @memberjunction/ai-gemini@6.2.0-edge.6
  - @memberjunction/ai-openai@6.2.0-edge.6
  - @memberjunction/ai-groq@6.2.0-edge.6
  - @memberjunction/ai-cerebras@6.2.0-edge.6
  - @memberjunction/ai-openrouter@6.2.0-edge.6
  - @memberjunction/ai-assemblyai@6.2.0-edge.6
  - @memberjunction/ai-azure@6.2.0-edge.6
  - @memberjunction/ai-bedrock@6.2.0-edge.6
  - @memberjunction/ai-betty-bot@6.2.0-edge.6
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.6
  - @memberjunction/ai-cloudflare@6.2.0-edge.6
  - @memberjunction/ai-cohere@6.2.0-edge.6
  - @memberjunction/ai-deepinfra@6.2.0-edge.6
  - @memberjunction/ai-fireworks@6.2.0-edge.6
  - @memberjunction/ai-heygen@6.2.0-edge.6
  - @memberjunction/ai-inception@6.2.0-edge.6
  - @memberjunction/ai-inworld@6.2.0-edge.6
  - @memberjunction/ai-lmstudio@6.2.0-edge.6
  - @memberjunction/ai-llamacpp@6.2.0-edge.6
  - @memberjunction/ai-local-embeddings@6.2.0-edge.6
  - @memberjunction/ai-minimax@6.2.0-edge.6
  - @memberjunction/ai-mistral@6.2.0-edge.6
  - @memberjunction/ai-ollama@6.2.0-edge.6
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.6
  - @memberjunction/ai-siliconflow@6.2.0-edge.6
  - @memberjunction/ai-systemone@6.2.0-edge.6
  - @memberjunction/ai-vertex@6.2.0-edge.6
  - @memberjunction/ai-zhipu@6.2.0-edge.6
  - @memberjunction/ai-xai@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- Updated dependencies [1419678]
- Updated dependencies [55184f1]
- Updated dependencies [e5675dc]
- Updated dependencies [c6d1232]
- Updated dependencies [542795b]
- Updated dependencies [230cdad]
- Updated dependencies [4e4c82d]
- Updated dependencies [ce758af]
- Updated dependencies [72dd65c]
- Updated dependencies [04fec10]
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.5
  - @memberjunction/ai-gemini@6.2.0-edge.5
  - @memberjunction/ai-vertex@6.2.0-edge.5
  - @memberjunction/ai-ollama@6.2.0-edge.5
  - @memberjunction/ai-systemone@6.2.0-edge.5
  - @memberjunction/ai-inception@6.2.0-edge.5
  - @memberjunction/ai-cloudflare@6.2.0-edge.5
  - @memberjunction/ai-anthropic@6.2.0-edge.5
  - @memberjunction/ai-azure@6.2.0-edge.5
  - @memberjunction/ai-bedrock@6.2.0-edge.5
  - @memberjunction/ai-betty-bot@6.2.0-edge.5
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.5
  - @memberjunction/ai-cerebras@6.2.0-edge.5
  - @memberjunction/ai-cohere@6.2.0-edge.5
  - @memberjunction/ai-elevenlabs@6.2.0-edge.5
  - @memberjunction/ai-fireworks@6.2.0-edge.5
  - @memberjunction/ai-groq@6.2.0-edge.5
  - @memberjunction/ai-heygen@6.2.0-edge.5
  - @memberjunction/ai-lmstudio@6.2.0-edge.5
  - @memberjunction/ai-local-embeddings@6.2.0-edge.5
  - @memberjunction/ai-mistral@6.2.0-edge.5
  - @memberjunction/ai-openai@6.2.0-edge.5
  - @memberjunction/ai-xai@6.2.0-edge.5
  - @memberjunction/ai-assemblyai@6.2.0-edge.5
  - @memberjunction/ai-deepinfra@6.2.0-edge.5
  - @memberjunction/ai-inworld@6.2.0-edge.5
  - @memberjunction/ai-llamacpp@6.2.0-edge.5
  - @memberjunction/ai-minimax@6.2.0-edge.5
  - @memberjunction/ai-openrouter@6.2.0-edge.5
  - @memberjunction/ai-siliconflow@6.2.0-edge.5
  - @memberjunction/ai-zhipu@6.2.0-edge.5
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.5

## 6.2.0-edge.4

### Minor Changes

- 10c2311: Add the Clef and Kev decision models and two drivers to reach them. `CloudflareDecision`, in the new `@memberjunction/ai-cloudflare` package, calls Cloudflare's Clef and Clef-flash on Workers AI (`@cf/cloudflare/clef`, `@cf/cloudflare/clef-flash`); its account ID comes from a `<accountId>:<apiToken>` key, a credential's `accountId`, or `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_WORKERS_AI_BASE_URL` or a credential's `endpoint` routes it through an AI Gateway. `SystemOneDecision`, in the new `@memberjunction/ai-systemone` package, calls any server with a `/v1/systemone` route (Kev's own server, llama.cpp's `llama-server`, TypeSafe), with the endpoint from an `API Key with Endpoint` credential or `SYSTEMONE_BASE_URL` and an optional bearer token. The System One wire mapping that Jev, Kev and Clef share moves out of `OpenRouterDecision` into a new `BaseSystemOneDecision` in `@memberjunction/ai`; `OpenRouterDecision` keeps its behaviour, statics and constructor, except that a key resolved from an AI Credential binding now sends the credential's `apiKey` as the bearer token instead of the credential's JSON, and a key that starts with `{` but is not valid JSON now fails before any request instead of being sent whole as the token. Metadata adds the `Cloudflare` and `System One Endpoint` vendors, the `Clef` and `Clef-flash` models, and `Kev-0.8B`, `Kev-4B`, `Kev-9B` and `Kev-27B` (Kev-4B also on OpenRouter, as `jaredpalmer/kev-4b-20260924`), with their limits and prices. The `Default Decision` prompt's bindings are unchanged. The one change in default behaviour: as active `Decision` models, the new models join the power-matched fallback candidates of any Decision prompt that does not require specific models, after its bound models, and only when their credentials resolve. `Default Decision` fails over across models (its `FailoverStrategy` is the column default, `SameModelDifferentVendor`, which `AIDecisionRunner` treats as the whole candidate list), so a call reaches one of them when every credentialed candidate ahead of it (Jev, when its key is set, and `LLM Decision`) has failed with an error that allows failover. Kev-4B on OpenRouter resolves with the OpenRouter key Jev already uses. A missing account ID, token or endpoint, or an API key that starts with `{` but is not valid JSON (a legacy `AI_VENDOR_API_KEY__*` value or runtime `apiKeys` entry; bound AI Credentials always arrive as valid JSON), fails a call before any request with a `NoCredentials` error that allows failover, so a misconfigured fallback does not stop the failover loop and a malformed key's text is never sent as a token.

  `BaseModelRunner` in `@memberjunction/ai-prompts` now finds a `ModelVendor` credential binding on any Active row of a model on a vendor, Inference Provider rows first, both when it checks whether a candidate has a credential and when it resolves one. It used to read only the first Active row, so for any model with both a Model Developer row and an Inference Provider row on one vendor (Clef and Clef-flash on Cloudflare, and many existing models, such as Claude 4.5 Opus on Anthropic, Grok 4 on x.ai, Gemini 3 Flash on Google and the OpenAI embedding models), a credential bound to the Inference Provider row was found only when that row happened to load first, which depends on the rows' keys. A binding on another model's row still does not apply. The fix applies to every runner built on `BaseModelRunner` (prompts and agents, embeddings, rerankers, image and media generation, and decisions), not only to decisions.

### Patch Changes

- Updated dependencies [293c316]
- Updated dependencies [155aa45]
- Updated dependencies [4412e85]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1da00cb]
- Updated dependencies [0dbd455]
- Updated dependencies [961d529]
- Updated dependencies [10c2311]
- Updated dependencies [af6f892]
- Updated dependencies [69e19c5]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [f5e317c]
- Updated dependencies [6055792]
- Updated dependencies [8ef5e86]
- Updated dependencies [a1eaf42]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [111a5f3]
- Updated dependencies [4c682c1]
- Updated dependencies [7e86ce0]
- Updated dependencies [584fc44]
- Updated dependencies [08a4cfc]
- Updated dependencies [95e5dd9]
- Updated dependencies [ecc5658]
- Updated dependencies [8bac4d6]
- Updated dependencies [7dc604e]
- Updated dependencies [5a3de97]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [22c9074]
- Updated dependencies [5dc3752]
- Updated dependencies [5e21f50]
- Updated dependencies [35ed7b5]
- Updated dependencies [e293b68]
- Updated dependencies [8a9d203]
  - @memberjunction/ai-gemini@6.2.0-edge.4
  - @memberjunction/ai-vertex@6.2.0-edge.4
  - @memberjunction/ai-openrouter@6.2.0-edge.4
  - @memberjunction/ai-cloudflare@6.2.0-edge.4
  - @memberjunction/ai-systemone@6.2.0-edge.4
  - @memberjunction/ai-openai@6.2.0-edge.4
  - @memberjunction/ai-assemblyai@6.2.0-edge.4
  - @memberjunction/ai-elevenlabs@6.2.0-edge.4
  - @memberjunction/ai-inworld@6.2.0-edge.4
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.4
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.4
  - @memberjunction/ai-anthropic@6.2.0-edge.4
  - @memberjunction/ai-azure@6.2.0-edge.4
  - @memberjunction/ai-bedrock@6.2.0-edge.4
  - @memberjunction/ai-betty-bot@6.2.0-edge.4
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.4
  - @memberjunction/ai-cerebras@6.2.0-edge.4
  - @memberjunction/ai-cohere@6.2.0-edge.4
  - @memberjunction/ai-deepinfra@6.2.0-edge.4
  - @memberjunction/ai-fireworks@6.2.0-edge.4
  - @memberjunction/ai-groq@6.2.0-edge.4
  - @memberjunction/ai-heygen@6.2.0-edge.4
  - @memberjunction/ai-inception@6.2.0-edge.4
  - @memberjunction/ai-lmstudio@6.2.0-edge.4
  - @memberjunction/ai-llamacpp@6.2.0-edge.4
  - @memberjunction/ai-local-embeddings@6.2.0-edge.4
  - @memberjunction/ai-minimax@6.2.0-edge.4
  - @memberjunction/ai-mistral@6.2.0-edge.4
  - @memberjunction/ai-ollama@6.2.0-edge.4
  - @memberjunction/ai-siliconflow@6.2.0-edge.4
  - @memberjunction/ai-zhipu@6.2.0-edge.4
  - @memberjunction/ai-xai@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [29b6ec3]
- Updated dependencies [279b93e]
- Updated dependencies [72e082b]
  - @memberjunction/ai-gemini@6.2.0-edge.3
  - @memberjunction/ai-vertex@6.2.0-edge.3
  - @memberjunction/ai-anthropic@6.2.0-edge.3
  - @memberjunction/ai-openai@6.2.0-edge.3
  - @memberjunction/ai-assemblyai@6.2.0-edge.3
  - @memberjunction/ai-azure@6.2.0-edge.3
  - @memberjunction/ai-bedrock@6.2.0-edge.3
  - @memberjunction/ai-betty-bot@6.2.0-edge.3
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.3
  - @memberjunction/ai-cerebras@6.2.0-edge.3
  - @memberjunction/ai-cohere@6.2.0-edge.3
  - @memberjunction/ai-deepinfra@6.2.0-edge.3
  - @memberjunction/ai-elevenlabs@6.2.0-edge.3
  - @memberjunction/ai-fireworks@6.2.0-edge.3
  - @memberjunction/ai-groq@6.2.0-edge.3
  - @memberjunction/ai-heygen@6.2.0-edge.3
  - @memberjunction/ai-inception@6.2.0-edge.3
  - @memberjunction/ai-inworld@6.2.0-edge.3
  - @memberjunction/ai-lmstudio@6.2.0-edge.3
  - @memberjunction/ai-llamacpp@6.2.0-edge.3
  - @memberjunction/ai-local-embeddings@6.2.0-edge.3
  - @memberjunction/ai-minimax@6.2.0-edge.3
  - @memberjunction/ai-mistral@6.2.0-edge.3
  - @memberjunction/ai-ollama@6.2.0-edge.3
  - @memberjunction/ai-openrouter@6.2.0-edge.3
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.3
  - @memberjunction/ai-siliconflow@6.2.0-edge.3
  - @memberjunction/ai-zhipu@6.2.0-edge.3
  - @memberjunction/ai-xai@6.2.0-edge.3
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [79279f2]
- Updated dependencies [ed77dd7]
- Updated dependencies [ce1a5c3]
- Updated dependencies [d6fd68d]
  - @memberjunction/ai-openai@6.2.0-edge.2
  - @memberjunction/ai-elevenlabs@6.2.0-edge.2
  - @memberjunction/ai-groq@6.2.0-edge.2
  - @memberjunction/ai-heygen@6.2.0-edge.2
  - @memberjunction/ai-cohere@6.2.0-edge.2
  - @memberjunction/ai-local-embeddings@6.2.0-edge.2
  - @memberjunction/ai-ollama@6.2.0-edge.2
  - @memberjunction/ai-openrouter@6.2.0-edge.2
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.2
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.2
  - @memberjunction/ai-anthropic@6.2.0-edge.2
  - @memberjunction/ai-assemblyai@6.2.0-edge.2
  - @memberjunction/ai-azure@6.2.0-edge.2
  - @memberjunction/ai-bedrock@6.2.0-edge.2
  - @memberjunction/ai-betty-bot@6.2.0-edge.2
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.2
  - @memberjunction/ai-cerebras@6.2.0-edge.2
  - @memberjunction/ai-deepinfra@6.2.0-edge.2
  - @memberjunction/ai-fireworks@6.2.0-edge.2
  - @memberjunction/ai-gemini@6.2.0-edge.2
  - @memberjunction/ai-inception@6.2.0-edge.2
  - @memberjunction/ai-inworld@6.2.0-edge.2
  - @memberjunction/ai-lmstudio@6.2.0-edge.2
  - @memberjunction/ai-llamacpp@6.2.0-edge.2
  - @memberjunction/ai-minimax@6.2.0-edge.2
  - @memberjunction/ai-mistral@6.2.0-edge.2
  - @memberjunction/ai-siliconflow@6.2.0-edge.2
  - @memberjunction/ai-vertex@6.2.0-edge.2
  - @memberjunction/ai-zhipu@6.2.0-edge.2
  - @memberjunction/ai-xai@6.2.0-edge.2

## 6.2.0-edge.1

### Minor Changes

- a50948e: AI model & vendor metadata refresh (weekly research run, 2026-09-28). The busiest launch week of the quarter: four frontier models shipped inside 36 hours.
  - Adds **Claude Opus 5.5** (`claude-opus-5-5`, released 2026-09-22) on Anthropic, Amazon Bedrock and OpenRouter, with cost rows at $4/$20 per 1M and a $0.20 cache read. Anthropic's new recommended default: 20% below the $5/$25 Opus tier, 1M context, 128K output, default effort `medium`. The 0.05x cache-read multiplier is new to this file — Anthropic now publishes three different ratios. No Bedrock cost row: sources conflict between $4/$20 parity and $2.20/$11.
  - Adds **Grok 4.7** (`grok-4.7`, released 2026-09-21) on x.ai and OpenRouter at $2/$6 per 1M with $0.50 cache read — unchanged from Grok 4.6. Built on a new, larger base model: AA Coding Agent Index 56 vs 47, Terminal-Bench 4.0 33% vs 18%, hallucination rate 29% vs 34%. Ends a five-week run of slipped release dates. `MaxOutputTokens` is deliberately held at 128,000: xAI publishes no cap and the 450,000 figure on third-party cards is unofficial.
  - Adds **GPT-6 Sol** (`gpt-6-sol`) and **GPT-6 Luna** (`gpt-6-luna`), both released 2026-09-22, on OpenAI, Azure, Amazon Bedrock and OpenRouter. Sol at $2/$10 and Luna at $0.10/$0.50 — each exactly half its GPT-5.6 predecessor. Sol's benchmarks are mixed rather than uniformly better (it regresses against GPT-5.6 Sol on DeepSWE and OSWorld 2.0), which its PowerRank of 25 reflects. Neither carries an Azure cost row; Microsoft's rate card for the tier could not be confirmed.
  - Adds the **Xiaomi** vendor plus **MiMo V2.6 Pro** and **MiMo V2.6 Flash** (released 2026-09-22, MIT-licensed, omnimodal), reached through OpenRouter at $0.435/$0.87 and $0.14/$0.28 per 1M. Model Developer attribution only — no Xiaomi driver class exists, so no first-party route is wired.
  - Records the **GLM-5.3-FlashX** OpenRouter rate at $0.37/$1.25 with a $0.09 cache read, closing the follow-up the 2026-09-21 run left open, and replaces the now-false comment on its Z.AI row.
  - Adds **GLM-5.3-Flash** on three more hosts: a Fireworks.ai cost row ($0.15/$0.50, $0.03 cache) for the route that previously had none, with its context corrected to 1,048,576; and two new inference vendors, **DeepInfra** ($0.075/$0.25, a 50% promo off its $0.15/$0.50 list rate) and **SiliconFlow** ($0.15/$0.50, $0.03 cache). Each vendor gets its own OpenAI-compatible driver (`DeepInfraLLM` in `@memberjunction/ai-deepinfra`, `SiliconFlowLLM` in `@memberjunction/ai-siliconflow`). Each driver also sends the output cap as `max_tokens`, the only cap parameter those two providers document.

  No cost row was expired and no vendor route was deprecated — every price movement this week arrived as a new model rather than a re-rate. Anthropic's relabelling of Opus 5 and the 4.x tier as "legacy (still available)" is explicitly **not** treated as a deprecation. `gpt-6-luna-pro` is deliberately not a separate record: it is `gpt-6-luna` with `reasoning.mode=pro`, the same request-parameter-vs-model-id problem as Claude fast mode.

### Patch Changes

- Updated dependencies [ddcd666]
- Updated dependencies [a50948e]
- Updated dependencies [1d43161]
- Updated dependencies [80905a1]
  - @memberjunction/ai-elevenlabs@6.2.0-edge.1
  - @memberjunction/ai-deepinfra@6.2.0-edge.1
  - @memberjunction/ai-siliconflow@6.2.0-edge.1
  - @memberjunction/ai-anthropic@6.2.0-edge.1
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.1
  - @memberjunction/ai-cerebras@6.2.0-edge.1
  - @memberjunction/ai-cohere@6.2.0-edge.1
  - @memberjunction/ai-groq@6.2.0-edge.1
  - @memberjunction/ai-lmstudio@6.2.0-edge.1
  - @memberjunction/ai-local-embeddings@6.2.0-edge.1
  - @memberjunction/ai-ollama@6.2.0-edge.1
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.1
  - @memberjunction/ai-assemblyai@6.2.0-edge.1
  - @memberjunction/ai-azure@6.2.0-edge.1
  - @memberjunction/ai-bedrock@6.2.0-edge.1
  - @memberjunction/ai-betty-bot@6.2.0-edge.1
  - @memberjunction/ai-fireworks@6.2.0-edge.1
  - @memberjunction/ai-gemini@6.2.0-edge.1
  - @memberjunction/ai-heygen@6.2.0-edge.1
  - @memberjunction/ai-inception@6.2.0-edge.1
  - @memberjunction/ai-inworld@6.2.0-edge.1
  - @memberjunction/ai-llamacpp@6.2.0-edge.1
  - @memberjunction/ai-minimax@6.2.0-edge.1
  - @memberjunction/ai-mistral@6.2.0-edge.1
  - @memberjunction/ai-openai@6.2.0-edge.1
  - @memberjunction/ai-openrouter@6.2.0-edge.1
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.1
  - @memberjunction/ai-vertex@6.2.0-edge.1
  - @memberjunction/ai-zhipu@6.2.0-edge.1
  - @memberjunction/ai-xai@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- Updated dependencies [b87e4ac]
- Updated dependencies [d665a6e]
- Updated dependencies [575bfae]
- Updated dependencies [2cd8411]
- Updated dependencies [e962151]
- Updated dependencies [fc3da91]
  - @memberjunction/ai-gemini@6.2.0-edge.0
  - @memberjunction/ai-openai@6.2.0-edge.0
  - @memberjunction/ai-anthropic@6.2.0-edge.0
  - @memberjunction/ai-assemblyai@6.2.0-edge.0
  - @memberjunction/ai-azure@6.2.0-edge.0
  - @memberjunction/ai-bedrock@6.2.0-edge.0
  - @memberjunction/ai-betty-bot@6.2.0-edge.0
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.0
  - @memberjunction/ai-cerebras@6.2.0-edge.0
  - @memberjunction/ai-cohere@6.2.0-edge.0
  - @memberjunction/ai-elevenlabs@6.2.0-edge.0
  - @memberjunction/ai-fireworks@6.2.0-edge.0
  - @memberjunction/ai-groq@6.2.0-edge.0
  - @memberjunction/ai-heygen@6.2.0-edge.0
  - @memberjunction/ai-inception@6.2.0-edge.0
  - @memberjunction/ai-inworld@6.2.0-edge.0
  - @memberjunction/ai-lmstudio@6.2.0-edge.0
  - @memberjunction/ai-llamacpp@6.2.0-edge.0
  - @memberjunction/ai-local-embeddings@6.2.0-edge.0
  - @memberjunction/ai-minimax@6.2.0-edge.0
  - @memberjunction/ai-mistral@6.2.0-edge.0
  - @memberjunction/ai-ollama@6.2.0-edge.0
  - @memberjunction/ai-openrouter@6.2.0-edge.0
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.0
  - @memberjunction/ai-vertex@6.2.0-edge.0
  - @memberjunction/ai-zhipu@6.2.0-edge.0
  - @memberjunction/ai-xai@6.2.0-edge.0
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.0

## 6.1.0

### Patch Changes

- Updated dependencies [2a14c26]
- Updated dependencies [f5ec13b]
- Updated dependencies [1a2ce13]
- Updated dependencies [24b22c9]
- Updated dependencies [5ecfdb4]
- Updated dependencies [eac9819]
- Updated dependencies [102a692]
- Updated dependencies [11de1a3]
- Updated dependencies [394d276]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [7857d8e]
- Updated dependencies [80fcb61]
- Updated dependencies [97cbf5f]
- Updated dependencies [394d276]
  - @memberjunction/ai-cerebras@6.1.0
  - @memberjunction/ai-azure@6.1.0
  - @memberjunction/ai-groq@6.1.0
  - @memberjunction/ai-minimax@6.1.0
  - @memberjunction/ai-mistral@6.1.0
  - @memberjunction/ai-ollama@6.1.0
  - @memberjunction/ai-openrouter@6.1.0
  - @memberjunction/ai-zhipu@6.1.0
  - @memberjunction/ai-openai@6.1.0
  - @memberjunction/ai-elevenlabs@6.1.0
  - @memberjunction/ai-assemblyai@6.1.0
  - @memberjunction/ai-gemini@6.1.0
  - @memberjunction/ai-inworld@6.1.0
  - @memberjunction/ai-xai@6.1.0
  - @memberjunction/ai-anthropic@6.1.0
  - @memberjunction/ai-lmstudio@6.1.0
  - @memberjunction/ai-inception@6.1.0
  - @memberjunction/ai-betty-bot@6.1.0
  - @memberjunction/ai-heygen@6.1.0
  - @memberjunction/ai-recommendations-rex@6.1.0
  - @memberjunction/ai-blackforestlabs@6.1.0
  - @memberjunction/ai-vectors-pinecone@6.1.0
  - @memberjunction/ai-bedrock@6.1.0
  - @memberjunction/ai-cohere@6.1.0
  - @memberjunction/ai-fireworks@6.1.0
  - @memberjunction/ai-llamacpp@6.1.0
  - @memberjunction/ai-local-embeddings@6.1.0
  - @memberjunction/ai-vertex@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [076fa5d]
  - @memberjunction/ai-anthropic@6.1.0-edge.7
  - @memberjunction/ai-openai@6.1.0-edge.7
  - @memberjunction/ai-gemini@6.1.0-edge.7
  - @memberjunction/ai-cerebras@6.1.0-edge.7
  - @memberjunction/ai-groq@6.1.0-edge.7
  - @memberjunction/ai-lmstudio@6.1.0-edge.7
  - @memberjunction/ai-inception@6.1.0-edge.7
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.7
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.7
  - @memberjunction/ai-assemblyai@6.1.0-edge.7
  - @memberjunction/ai-azure@6.1.0-edge.7
  - @memberjunction/ai-bedrock@6.1.0-edge.7
  - @memberjunction/ai-betty-bot@6.1.0-edge.7
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.7
  - @memberjunction/ai-cohere@6.1.0-edge.7
  - @memberjunction/ai-elevenlabs@6.1.0-edge.7
  - @memberjunction/ai-fireworks@6.1.0-edge.7
  - @memberjunction/ai-heygen@6.1.0-edge.7
  - @memberjunction/ai-inworld@6.1.0-edge.7
  - @memberjunction/ai-llamacpp@6.1.0-edge.7
  - @memberjunction/ai-local-embeddings@6.1.0-edge.7
  - @memberjunction/ai-minimax@6.1.0-edge.7
  - @memberjunction/ai-mistral@6.1.0-edge.7
  - @memberjunction/ai-ollama@6.1.0-edge.7
  - @memberjunction/ai-openrouter@6.1.0-edge.7
  - @memberjunction/ai-vertex@6.1.0-edge.7
  - @memberjunction/ai-zhipu@6.1.0-edge.7
  - @memberjunction/ai-xai@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- Updated dependencies [2a14c26]
- Updated dependencies [80fcb61]
  - @memberjunction/ai-cerebras@6.1.0-edge.6
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.6
  - @memberjunction/ai-anthropic@6.1.0-edge.6
  - @memberjunction/ai-assemblyai@6.1.0-edge.6
  - @memberjunction/ai-azure@6.1.0-edge.6
  - @memberjunction/ai-bedrock@6.1.0-edge.6
  - @memberjunction/ai-betty-bot@6.1.0-edge.6
  - @memberjunction/ai-cohere@6.1.0-edge.6
  - @memberjunction/ai-elevenlabs@6.1.0-edge.6
  - @memberjunction/ai-fireworks@6.1.0-edge.6
  - @memberjunction/ai-gemini@6.1.0-edge.6
  - @memberjunction/ai-groq@6.1.0-edge.6
  - @memberjunction/ai-heygen@6.1.0-edge.6
  - @memberjunction/ai-inception@6.1.0-edge.6
  - @memberjunction/ai-inworld@6.1.0-edge.6
  - @memberjunction/ai-lmstudio@6.1.0-edge.6
  - @memberjunction/ai-llamacpp@6.1.0-edge.6
  - @memberjunction/ai-local-embeddings@6.1.0-edge.6
  - @memberjunction/ai-minimax@6.1.0-edge.6
  - @memberjunction/ai-mistral@6.1.0-edge.6
  - @memberjunction/ai-ollama@6.1.0-edge.6
  - @memberjunction/ai-openai@6.1.0-edge.6
  - @memberjunction/ai-openrouter@6.1.0-edge.6
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.6
  - @memberjunction/ai-vertex@6.1.0-edge.6
  - @memberjunction/ai-zhipu@6.1.0-edge.6
  - @memberjunction/ai-xai@6.1.0-edge.6
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- Updated dependencies [1a2ce13]
- Updated dependencies [eac9819]
  - @memberjunction/ai-groq@6.1.0-edge.5
  - @memberjunction/ai-openai@6.1.0-edge.5
  - @memberjunction/ai-elevenlabs@6.1.0-edge.5
  - @memberjunction/ai-anthropic@6.1.0-edge.5
  - @memberjunction/ai-assemblyai@6.1.0-edge.5
  - @memberjunction/ai-azure@6.1.0-edge.5
  - @memberjunction/ai-bedrock@6.1.0-edge.5
  - @memberjunction/ai-betty-bot@6.1.0-edge.5
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.5
  - @memberjunction/ai-cerebras@6.1.0-edge.5
  - @memberjunction/ai-cohere@6.1.0-edge.5
  - @memberjunction/ai-fireworks@6.1.0-edge.5
  - @memberjunction/ai-gemini@6.1.0-edge.5
  - @memberjunction/ai-heygen@6.1.0-edge.5
  - @memberjunction/ai-inception@6.1.0-edge.5
  - @memberjunction/ai-inworld@6.1.0-edge.5
  - @memberjunction/ai-lmstudio@6.1.0-edge.5
  - @memberjunction/ai-llamacpp@6.1.0-edge.5
  - @memberjunction/ai-local-embeddings@6.1.0-edge.5
  - @memberjunction/ai-minimax@6.1.0-edge.5
  - @memberjunction/ai-mistral@6.1.0-edge.5
  - @memberjunction/ai-ollama@6.1.0-edge.5
  - @memberjunction/ai-openrouter@6.1.0-edge.5
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.5
  - @memberjunction/ai-vertex@6.1.0-edge.5
  - @memberjunction/ai-zhipu@6.1.0-edge.5
  - @memberjunction/ai-xai@6.1.0-edge.5
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [7857d8e]
  - @memberjunction/ai-betty-bot@6.1.0-edge.4
  - @memberjunction/ai-heygen@6.1.0-edge.4
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.4
  - @memberjunction/ai-anthropic@6.1.0-edge.4
  - @memberjunction/ai-assemblyai@6.1.0-edge.4
  - @memberjunction/ai-azure@6.1.0-edge.4
  - @memberjunction/ai-bedrock@6.1.0-edge.4
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.4
  - @memberjunction/ai-cerebras@6.1.0-edge.4
  - @memberjunction/ai-cohere@6.1.0-edge.4
  - @memberjunction/ai-elevenlabs@6.1.0-edge.4
  - @memberjunction/ai-fireworks@6.1.0-edge.4
  - @memberjunction/ai-gemini@6.1.0-edge.4
  - @memberjunction/ai-groq@6.1.0-edge.4
  - @memberjunction/ai-inception@6.1.0-edge.4
  - @memberjunction/ai-inworld@6.1.0-edge.4
  - @memberjunction/ai-lmstudio@6.1.0-edge.4
  - @memberjunction/ai-llamacpp@6.1.0-edge.4
  - @memberjunction/ai-local-embeddings@6.1.0-edge.4
  - @memberjunction/ai-minimax@6.1.0-edge.4
  - @memberjunction/ai-mistral@6.1.0-edge.4
  - @memberjunction/ai-ollama@6.1.0-edge.4
  - @memberjunction/ai-openai@6.1.0-edge.4
  - @memberjunction/ai-openrouter@6.1.0-edge.4
  - @memberjunction/ai-vertex@6.1.0-edge.4
  - @memberjunction/ai-zhipu@6.1.0-edge.4
  - @memberjunction/ai-xai@6.1.0-edge.4
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- Updated dependencies [f5ec13b]
  - @memberjunction/ai-azure@6.1.0-edge.3
  - @memberjunction/ai-cerebras@6.1.0-edge.3
  - @memberjunction/ai-groq@6.1.0-edge.3
  - @memberjunction/ai-minimax@6.1.0-edge.3
  - @memberjunction/ai-mistral@6.1.0-edge.3
  - @memberjunction/ai-ollama@6.1.0-edge.3
  - @memberjunction/ai-openrouter@6.1.0-edge.3
  - @memberjunction/ai-zhipu@6.1.0-edge.3
  - @memberjunction/ai-anthropic@6.1.0-edge.3
  - @memberjunction/ai-assemblyai@6.1.0-edge.3
  - @memberjunction/ai-bedrock@6.1.0-edge.3
  - @memberjunction/ai-betty-bot@6.1.0-edge.3
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.3
  - @memberjunction/ai-cohere@6.1.0-edge.3
  - @memberjunction/ai-elevenlabs@6.1.0-edge.3
  - @memberjunction/ai-fireworks@6.1.0-edge.3
  - @memberjunction/ai-gemini@6.1.0-edge.3
  - @memberjunction/ai-heygen@6.1.0-edge.3
  - @memberjunction/ai-inception@6.1.0-edge.3
  - @memberjunction/ai-inworld@6.1.0-edge.3
  - @memberjunction/ai-lmstudio@6.1.0-edge.3
  - @memberjunction/ai-llamacpp@6.1.0-edge.3
  - @memberjunction/ai-local-embeddings@6.1.0-edge.3
  - @memberjunction/ai-openai@6.1.0-edge.3
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.3
  - @memberjunction/ai-vertex@6.1.0-edge.3
  - @memberjunction/ai-xai@6.1.0-edge.3
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [5ecfdb4]
- Updated dependencies [102a692]
- Updated dependencies [11de1a3]
- Updated dependencies [48ff99f]
- Updated dependencies [97cbf5f]
  - @memberjunction/ai-elevenlabs@6.1.0-edge.2
  - @memberjunction/ai-assemblyai@6.1.0-edge.2
  - @memberjunction/ai-openai@6.1.0-edge.2
  - @memberjunction/ai-gemini@6.1.0-edge.2
  - @memberjunction/ai-inworld@6.1.0-edge.2
  - @memberjunction/ai-groq@6.1.0-edge.2
  - @memberjunction/ai-xai@6.1.0-edge.2
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.2
  - @memberjunction/ai-anthropic@6.1.0-edge.2
  - @memberjunction/ai-azure@6.1.0-edge.2
  - @memberjunction/ai-bedrock@6.1.0-edge.2
  - @memberjunction/ai-betty-bot@6.1.0-edge.2
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.2
  - @memberjunction/ai-cerebras@6.1.0-edge.2
  - @memberjunction/ai-cohere@6.1.0-edge.2
  - @memberjunction/ai-fireworks@6.1.0-edge.2
  - @memberjunction/ai-heygen@6.1.0-edge.2
  - @memberjunction/ai-inception@6.1.0-edge.2
  - @memberjunction/ai-lmstudio@6.1.0-edge.2
  - @memberjunction/ai-llamacpp@6.1.0-edge.2
  - @memberjunction/ai-local-embeddings@6.1.0-edge.2
  - @memberjunction/ai-minimax@6.1.0-edge.2
  - @memberjunction/ai-mistral@6.1.0-edge.2
  - @memberjunction/ai-ollama@6.1.0-edge.2
  - @memberjunction/ai-openrouter@6.1.0-edge.2
  - @memberjunction/ai-vertex@6.1.0-edge.2
  - @memberjunction/ai-zhipu@6.1.0-edge.2
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/ai-mistral@6.1.0-edge.1
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.1
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.1
  - @memberjunction/ai-anthropic@6.1.0-edge.1
  - @memberjunction/ai-assemblyai@6.1.0-edge.1
  - @memberjunction/ai-azure@6.1.0-edge.1
  - @memberjunction/ai-bedrock@6.1.0-edge.1
  - @memberjunction/ai-betty-bot@6.1.0-edge.1
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.1
  - @memberjunction/ai-cerebras@6.1.0-edge.1
  - @memberjunction/ai-cohere@6.1.0-edge.1
  - @memberjunction/ai-elevenlabs@6.1.0-edge.1
  - @memberjunction/ai-fireworks@6.1.0-edge.1
  - @memberjunction/ai-gemini@6.1.0-edge.1
  - @memberjunction/ai-groq@6.1.0-edge.1
  - @memberjunction/ai-heygen@6.1.0-edge.1
  - @memberjunction/ai-inception@6.1.0-edge.1
  - @memberjunction/ai-inworld@6.1.0-edge.1
  - @memberjunction/ai-lmstudio@6.1.0-edge.1
  - @memberjunction/ai-llamacpp@6.1.0-edge.1
  - @memberjunction/ai-local-embeddings@6.1.0-edge.1
  - @memberjunction/ai-minimax@6.1.0-edge.1
  - @memberjunction/ai-ollama@6.1.0-edge.1
  - @memberjunction/ai-openai@6.1.0-edge.1
  - @memberjunction/ai-openrouter@6.1.0-edge.1
  - @memberjunction/ai-vertex@6.1.0-edge.1
  - @memberjunction/ai-zhipu@6.1.0-edge.1
  - @memberjunction/ai-xai@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- Updated dependencies [24b22c9]
  - @memberjunction/ai-elevenlabs@6.1.0-edge.0
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.0
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.0
  - @memberjunction/ai-anthropic@6.1.0-edge.0
  - @memberjunction/ai-assemblyai@6.1.0-edge.0
  - @memberjunction/ai-azure@6.1.0-edge.0
  - @memberjunction/ai-bedrock@6.1.0-edge.0
  - @memberjunction/ai-betty-bot@6.1.0-edge.0
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.0
  - @memberjunction/ai-cerebras@6.1.0-edge.0
  - @memberjunction/ai-cohere@6.1.0-edge.0
  - @memberjunction/ai-fireworks@6.1.0-edge.0
  - @memberjunction/ai-gemini@6.1.0-edge.0
  - @memberjunction/ai-groq@6.1.0-edge.0
  - @memberjunction/ai-heygen@6.1.0-edge.0
  - @memberjunction/ai-inception@6.1.0-edge.0
  - @memberjunction/ai-inworld@6.1.0-edge.0
  - @memberjunction/ai-lmstudio@6.1.0-edge.0
  - @memberjunction/ai-llamacpp@6.1.0-edge.0
  - @memberjunction/ai-local-embeddings@6.1.0-edge.0
  - @memberjunction/ai-minimax@6.1.0-edge.0
  - @memberjunction/ai-mistral@6.1.0-edge.0
  - @memberjunction/ai-ollama@6.1.0-edge.0
  - @memberjunction/ai-openai@6.1.0-edge.0
  - @memberjunction/ai-openrouter@6.1.0-edge.0
  - @memberjunction/ai-vertex@6.1.0-edge.0
  - @memberjunction/ai-zhipu@6.1.0-edge.0
  - @memberjunction/ai-xai@6.1.0-edge.0

## 6.0.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@6.0.0
- @memberjunction/ai-vectors-pinecone@6.0.0
- @memberjunction/ai-anthropic@6.0.0
- @memberjunction/ai-assemblyai@6.0.0
- @memberjunction/ai-azure@6.0.0
- @memberjunction/ai-bedrock@6.0.0
- @memberjunction/ai-betty-bot@6.0.0
- @memberjunction/ai-blackforestlabs@6.0.0
- @memberjunction/ai-cerebras@6.0.0
- @memberjunction/ai-cohere@6.0.0
- @memberjunction/ai-elevenlabs@6.0.0
- @memberjunction/ai-fireworks@6.0.0
- @memberjunction/ai-gemini@6.0.0
- @memberjunction/ai-groq@6.0.0
- @memberjunction/ai-heygen@6.0.0
- @memberjunction/ai-inception@6.0.0
- @memberjunction/ai-inworld@6.0.0
- @memberjunction/ai-lmstudio@6.0.0
- @memberjunction/ai-llamacpp@6.0.0
- @memberjunction/ai-local-embeddings@6.0.0
- @memberjunction/ai-minimax@6.0.0
- @memberjunction/ai-mistral@6.0.0
- @memberjunction/ai-ollama@6.0.0
- @memberjunction/ai-openai@6.0.0
- @memberjunction/ai-openrouter@6.0.0
- @memberjunction/ai-vertex@6.0.0
- @memberjunction/ai-zhipu@6.0.0
- @memberjunction/ai-xai@6.0.0

## 5.51.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.51.0
- @memberjunction/ai-vectors-pinecone@5.51.0
- @memberjunction/ai-anthropic@5.51.0
- @memberjunction/ai-assemblyai@5.51.0
- @memberjunction/ai-azure@5.51.0
- @memberjunction/ai-bedrock@5.51.0
- @memberjunction/ai-betty-bot@5.51.0
- @memberjunction/ai-blackforestlabs@5.51.0
- @memberjunction/ai-cerebras@5.51.0
- @memberjunction/ai-cohere@5.51.0
- @memberjunction/ai-elevenlabs@5.51.0
- @memberjunction/ai-fireworks@5.51.0
- @memberjunction/ai-gemini@5.51.0
- @memberjunction/ai-groq@5.51.0
- @memberjunction/ai-heygen@5.51.0
- @memberjunction/ai-inception@5.51.0
- @memberjunction/ai-inworld@5.51.0
- @memberjunction/ai-lmstudio@5.51.0
- @memberjunction/ai-llamacpp@5.51.0
- @memberjunction/ai-local-embeddings@5.51.0
- @memberjunction/ai-minimax@5.51.0
- @memberjunction/ai-mistral@5.51.0
- @memberjunction/ai-ollama@5.51.0
- @memberjunction/ai-openai@5.51.0
- @memberjunction/ai-openrouter@5.51.0
- @memberjunction/ai-vertex@5.51.0
- @memberjunction/ai-zhipu@5.51.0
- @memberjunction/ai-xai@5.51.0

## 5.50.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.50.0
- @memberjunction/ai-vectors-pinecone@5.50.0
- @memberjunction/ai-anthropic@5.50.0
- @memberjunction/ai-assemblyai@5.50.0
- @memberjunction/ai-azure@5.50.0
- @memberjunction/ai-bedrock@5.50.0
- @memberjunction/ai-betty-bot@5.50.0
- @memberjunction/ai-blackforestlabs@5.50.0
- @memberjunction/ai-cerebras@5.50.0
- @memberjunction/ai-cohere@5.50.0
- @memberjunction/ai-elevenlabs@5.50.0
- @memberjunction/ai-fireworks@5.50.0
- @memberjunction/ai-gemini@5.50.0
- @memberjunction/ai-groq@5.50.0
- @memberjunction/ai-heygen@5.50.0
- @memberjunction/ai-inception@5.50.0
- @memberjunction/ai-inworld@5.50.0
- @memberjunction/ai-lmstudio@5.50.0
- @memberjunction/ai-llamacpp@5.50.0
- @memberjunction/ai-local-embeddings@5.50.0
- @memberjunction/ai-minimax@5.50.0
- @memberjunction/ai-mistral@5.50.0
- @memberjunction/ai-ollama@5.50.0
- @memberjunction/ai-openai@5.50.0
- @memberjunction/ai-openrouter@5.50.0
- @memberjunction/ai-vertex@5.50.0
- @memberjunction/ai-zhipu@5.50.0
- @memberjunction/ai-xai@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [ea945da]
- Updated dependencies [b52ffa8]
- Updated dependencies [9fb3fda]
- Updated dependencies [9e2278c]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [15e3017]
  - @memberjunction/ai-cohere@5.49.0
  - @memberjunction/ai-gemini@5.49.0
  - @memberjunction/ai-mistral@5.49.0
  - @memberjunction/ai-azure@5.49.0
  - @memberjunction/ai-bedrock@5.49.0
  - @memberjunction/ai-anthropic@5.49.0
  - @memberjunction/ai-betty-bot@5.49.0
  - @memberjunction/ai-cerebras@5.49.0
  - @memberjunction/ai-fireworks@5.49.0
  - @memberjunction/ai-groq@5.49.0
  - @memberjunction/ai-inception@5.49.0
  - @memberjunction/ai-lmstudio@5.49.0
  - @memberjunction/ai-ollama@5.49.0
  - @memberjunction/ai-openai@5.49.0
  - @memberjunction/ai-xai@5.49.0
  - @memberjunction/ai-vectors-pinecone@5.49.0
  - @memberjunction/ai-recommendations-rex@5.49.0
  - @memberjunction/ai-assemblyai@5.49.0
  - @memberjunction/ai-blackforestlabs@5.49.0
  - @memberjunction/ai-elevenlabs@5.49.0
  - @memberjunction/ai-heygen@5.49.0
  - @memberjunction/ai-inworld@5.49.0
  - @memberjunction/ai-llamacpp@5.49.0
  - @memberjunction/ai-local-embeddings@5.49.0
  - @memberjunction/ai-minimax@5.49.0
  - @memberjunction/ai-openrouter@5.49.0
  - @memberjunction/ai-vertex@5.49.0
  - @memberjunction/ai-zhipu@5.49.0

## 5.48.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.48.0
- @memberjunction/ai-vectors-pinecone@5.48.0
- @memberjunction/ai-anthropic@5.48.0
- @memberjunction/ai-assemblyai@5.48.0
- @memberjunction/ai-azure@5.48.0
- @memberjunction/ai-bedrock@5.48.0
- @memberjunction/ai-betty-bot@5.48.0
- @memberjunction/ai-blackforestlabs@5.48.0
- @memberjunction/ai-cerebras@5.48.0
- @memberjunction/ai-cohere@5.48.0
- @memberjunction/ai-elevenlabs@5.48.0
- @memberjunction/ai-fireworks@5.48.0
- @memberjunction/ai-gemini@5.48.0
- @memberjunction/ai-groq@5.48.0
- @memberjunction/ai-heygen@5.48.0
- @memberjunction/ai-inception@5.48.0
- @memberjunction/ai-inworld@5.48.0
- @memberjunction/ai-lmstudio@5.48.0
- @memberjunction/ai-llamacpp@5.48.0
- @memberjunction/ai-local-embeddings@5.48.0
- @memberjunction/ai-minimax@5.48.0
- @memberjunction/ai-mistral@5.48.0
- @memberjunction/ai-ollama@5.48.0
- @memberjunction/ai-openai@5.48.0
- @memberjunction/ai-openrouter@5.48.0
- @memberjunction/ai-vertex@5.48.0
- @memberjunction/ai-zhipu@5.48.0
- @memberjunction/ai-xai@5.48.0

## 5.47.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.47.0
- @memberjunction/ai-vectors-pinecone@5.47.0
- @memberjunction/ai-anthropic@5.47.0
- @memberjunction/ai-assemblyai@5.47.0
- @memberjunction/ai-azure@5.47.0
- @memberjunction/ai-bedrock@5.47.0
- @memberjunction/ai-betty-bot@5.47.0
- @memberjunction/ai-blackforestlabs@5.47.0
- @memberjunction/ai-cerebras@5.47.0
- @memberjunction/ai-cohere@5.47.0
- @memberjunction/ai-elevenlabs@5.47.0
- @memberjunction/ai-fireworks@5.47.0
- @memberjunction/ai-gemini@5.47.0
- @memberjunction/ai-groq@5.47.0
- @memberjunction/ai-heygen@5.47.0
- @memberjunction/ai-inception@5.47.0
- @memberjunction/ai-inworld@5.47.0
- @memberjunction/ai-lmstudio@5.47.0
- @memberjunction/ai-llamacpp@5.47.0
- @memberjunction/ai-local-embeddings@5.47.0
- @memberjunction/ai-minimax@5.47.0
- @memberjunction/ai-mistral@5.47.0
- @memberjunction/ai-ollama@5.47.0
- @memberjunction/ai-openai@5.47.0
- @memberjunction/ai-openrouter@5.47.0
- @memberjunction/ai-vertex@5.47.0
- @memberjunction/ai-zhipu@5.47.0
- @memberjunction/ai-xai@5.47.0

## 5.46.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.46.0
- @memberjunction/ai-vectors-pinecone@5.46.0
- @memberjunction/ai-anthropic@5.46.0
- @memberjunction/ai-assemblyai@5.46.0
- @memberjunction/ai-azure@5.46.0
- @memberjunction/ai-bedrock@5.46.0
- @memberjunction/ai-betty-bot@5.46.0
- @memberjunction/ai-blackforestlabs@5.46.0
- @memberjunction/ai-cerebras@5.46.0
- @memberjunction/ai-cohere@5.46.0
- @memberjunction/ai-elevenlabs@5.46.0
- @memberjunction/ai-fireworks@5.46.0
- @memberjunction/ai-gemini@5.46.0
- @memberjunction/ai-groq@5.46.0
- @memberjunction/ai-heygen@5.46.0
- @memberjunction/ai-inception@5.46.0
- @memberjunction/ai-inworld@5.46.0
- @memberjunction/ai-lmstudio@5.46.0
- @memberjunction/ai-llamacpp@5.46.0
- @memberjunction/ai-local-embeddings@5.46.0
- @memberjunction/ai-minimax@5.46.0
- @memberjunction/ai-mistral@5.46.0
- @memberjunction/ai-ollama@5.46.0
- @memberjunction/ai-openai@5.46.0
- @memberjunction/ai-openrouter@5.46.0
- @memberjunction/ai-vertex@5.46.0
- @memberjunction/ai-zhipu@5.46.0
- @memberjunction/ai-xai@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/ai-vectors-pinecone@5.45.1
- @memberjunction/ai-anthropic@5.45.1
- @memberjunction/ai-assemblyai@5.45.1
- @memberjunction/ai-azure@5.45.1
- @memberjunction/ai-bedrock@5.45.1
- @memberjunction/ai-betty-bot@5.45.1
- @memberjunction/ai-blackforestlabs@5.45.1
- @memberjunction/ai-cerebras@5.45.1
- @memberjunction/ai-cohere@5.45.1
- @memberjunction/ai-elevenlabs@5.45.1
- @memberjunction/ai-fireworks@5.45.1
- @memberjunction/ai-gemini@5.45.1
- @memberjunction/ai-groq@5.45.1
- @memberjunction/ai-heygen@5.45.1
- @memberjunction/ai-inception@5.45.1
- @memberjunction/ai-inworld@5.45.1
- @memberjunction/ai-lmstudio@5.45.1
- @memberjunction/ai-llamacpp@5.45.1
- @memberjunction/ai-local-embeddings@5.45.1
- @memberjunction/ai-minimax@5.45.1
- @memberjunction/ai-mistral@5.45.1
- @memberjunction/ai-ollama@5.45.1
- @memberjunction/ai-openai@5.45.1
- @memberjunction/ai-openrouter@5.45.1
- @memberjunction/ai-recommendations-rex@5.45.1
- @memberjunction/ai-vertex@5.45.1
- @memberjunction/ai-zhipu@5.45.1
- @memberjunction/ai-xai@5.45.1

## 5.45.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.45.0
- @memberjunction/ai-vectors-pinecone@5.45.0
- @memberjunction/ai-anthropic@5.45.0
- @memberjunction/ai-assemblyai@5.45.0
- @memberjunction/ai-azure@5.45.0
- @memberjunction/ai-bedrock@5.45.0
- @memberjunction/ai-betty-bot@5.45.0
- @memberjunction/ai-blackforestlabs@5.45.0
- @memberjunction/ai-cerebras@5.45.0
- @memberjunction/ai-cohere@5.45.0
- @memberjunction/ai-elevenlabs@5.45.0
- @memberjunction/ai-fireworks@5.45.0
- @memberjunction/ai-gemini@5.45.0
- @memberjunction/ai-groq@5.45.0
- @memberjunction/ai-heygen@5.45.0
- @memberjunction/ai-inception@5.45.0
- @memberjunction/ai-inworld@5.45.0
- @memberjunction/ai-lmstudio@5.45.0
- @memberjunction/ai-llamacpp@5.45.0
- @memberjunction/ai-local-embeddings@5.45.0
- @memberjunction/ai-minimax@5.45.0
- @memberjunction/ai-mistral@5.45.0
- @memberjunction/ai-ollama@5.45.0
- @memberjunction/ai-openai@5.45.0
- @memberjunction/ai-openrouter@5.45.0
- @memberjunction/ai-vertex@5.45.0
- @memberjunction/ai-zhipu@5.45.0
- @memberjunction/ai-xai@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [89ea055]
- Updated dependencies [a7c1f2f]
  - @memberjunction/ai-openai@5.44.0
  - @memberjunction/ai-azure@5.44.0
  - @memberjunction/ai-cohere@5.44.0
  - @memberjunction/ai-mistral@5.44.0
  - @memberjunction/ai-gemini@5.44.0
  - @memberjunction/ai-vectors-pinecone@5.44.0
  - @memberjunction/ai-recommendations-rex@5.44.0
  - @memberjunction/ai-anthropic@5.44.0
  - @memberjunction/ai-assemblyai@5.44.0
  - @memberjunction/ai-bedrock@5.44.0
  - @memberjunction/ai-betty-bot@5.44.0
  - @memberjunction/ai-blackforestlabs@5.44.0
  - @memberjunction/ai-cerebras@5.44.0
  - @memberjunction/ai-elevenlabs@5.44.0
  - @memberjunction/ai-fireworks@5.44.0
  - @memberjunction/ai-groq@5.44.0
  - @memberjunction/ai-heygen@5.44.0
  - @memberjunction/ai-inception@5.44.0
  - @memberjunction/ai-inworld@5.44.0
  - @memberjunction/ai-lmstudio@5.44.0
  - @memberjunction/ai-llamacpp@5.44.0
  - @memberjunction/ai-local-embeddings@5.44.0
  - @memberjunction/ai-minimax@5.44.0
  - @memberjunction/ai-ollama@5.44.0
  - @memberjunction/ai-openrouter@5.44.0
  - @memberjunction/ai-vertex@5.44.0
  - @memberjunction/ai-zhipu@5.44.0
  - @memberjunction/ai-xai@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [9f6aa87]
  - @memberjunction/ai-gemini@5.43.0
  - @memberjunction/ai-openai@5.43.0
  - @memberjunction/ai-recommendations-rex@5.43.0
  - @memberjunction/ai-vectors-pinecone@5.43.0
  - @memberjunction/ai-anthropic@5.43.0
  - @memberjunction/ai-assemblyai@5.43.0
  - @memberjunction/ai-azure@5.43.0
  - @memberjunction/ai-bedrock@5.43.0
  - @memberjunction/ai-betty-bot@5.43.0
  - @memberjunction/ai-blackforestlabs@5.43.0
  - @memberjunction/ai-cerebras@5.43.0
  - @memberjunction/ai-cohere@5.43.0
  - @memberjunction/ai-elevenlabs@5.43.0
  - @memberjunction/ai-fireworks@5.43.0
  - @memberjunction/ai-groq@5.43.0
  - @memberjunction/ai-heygen@5.43.0
  - @memberjunction/ai-inception@5.43.0
  - @memberjunction/ai-inworld@5.43.0
  - @memberjunction/ai-lmstudio@5.43.0
  - @memberjunction/ai-llamacpp@5.43.0
  - @memberjunction/ai-local-embeddings@5.43.0
  - @memberjunction/ai-minimax@5.43.0
  - @memberjunction/ai-mistral@5.43.0
  - @memberjunction/ai-ollama@5.43.0
  - @memberjunction/ai-openrouter@5.43.0
  - @memberjunction/ai-vertex@5.43.0
  - @memberjunction/ai-zhipu@5.43.0
  - @memberjunction/ai-xai@5.43.0

## 5.42.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.42.0
- @memberjunction/ai-vectors-pinecone@5.42.0
- @memberjunction/ai-anthropic@5.42.0
- @memberjunction/ai-assemblyai@5.42.0
- @memberjunction/ai-azure@5.42.0
- @memberjunction/ai-bedrock@5.42.0
- @memberjunction/ai-betty-bot@5.42.0
- @memberjunction/ai-blackforestlabs@5.42.0
- @memberjunction/ai-cerebras@5.42.0
- @memberjunction/ai-cohere@5.42.0
- @memberjunction/ai-elevenlabs@5.42.0
- @memberjunction/ai-fireworks@5.42.0
- @memberjunction/ai-gemini@5.42.0
- @memberjunction/ai-groq@5.42.0
- @memberjunction/ai-heygen@5.42.0
- @memberjunction/ai-inception@5.42.0
- @memberjunction/ai-inworld@5.42.0
- @memberjunction/ai-lmstudio@5.42.0
- @memberjunction/ai-llamacpp@5.42.0
- @memberjunction/ai-local-embeddings@5.42.0
- @memberjunction/ai-minimax@5.42.0
- @memberjunction/ai-mistral@5.42.0
- @memberjunction/ai-ollama@5.42.0
- @memberjunction/ai-openai@5.42.0
- @memberjunction/ai-openrouter@5.42.0
- @memberjunction/ai-vertex@5.42.0
- @memberjunction/ai-zhipu@5.42.0
- @memberjunction/ai-xai@5.42.0

## 5.41.0

### Minor Changes

- a5f5472: Remote Browser channel + new realtime voice providers + computer-use enrichment.
  - **Remote Browser channel** (`@memberjunction/remote-browser-*`): an in-house realtime channel where an agent drives a live, CDP-connected browser while it talks (sales demos, support walkthroughs, trainer agents). New `AIRemoteBrowserProvider` registry (migration V202606161000) with JSONType capability gating; a universal `remote-browser-base` (driver family + `RemoteBrowserEngineBase`), a shared `remote-browser-cdp` kit (one lossless action mapper + `CdpRemoteBrowserSession`), a `remote-browser-server` engine + `RemoteBrowserChannel` (control arbiter, control modes AgentOnly/ViewOnly/Collaborative vs strategies ComputerUse/NativeAI), and five thin backends (Self-Hosted Chrome, Browserbase, Steel, Browserless, Hyperbrowser).
  - **computer-use** enriched additively into a complete browser-I/O + perception engine: CSS-selector-aware actions, CDP screencast, MouseMove, accessibility-snapshot/QueryElement/GetVisibleText/GetTitle/WaitForLoadState — every consumer benefits, existing vision/coordinate path unchanged.
  - **New realtime model providers**: xAI Grok Voice (`@memberjunction/ai-xai`, OpenAI-Realtime-compatible) and Inworld (`@memberjunction/ai-inworld`), with vendor/model seeds.
  - **Console logging improvements** across `@memberjunction/ai-core-plus`, `ai-engine-base`, `ai-prompts`, `aiengine`, `cli`, `generic-database-provider`, `metadata-sync`, and the bootstrap/forms packages.

### Patch Changes

- Updated dependencies [6f227ab]
- Updated dependencies [84089ae]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
  - @memberjunction/ai-xai@5.41.0
  - @memberjunction/ai-gemini@5.41.0
  - @memberjunction/ai-cohere@5.41.0
  - @memberjunction/ai-vertex@5.41.0
  - @memberjunction/ai-elevenlabs@5.41.0
  - @memberjunction/ai-openai@5.41.0
  - @memberjunction/ai-assemblyai@5.41.0
  - @memberjunction/ai-inworld@5.41.0
  - @memberjunction/ai-recommendations-rex@5.41.0
  - @memberjunction/ai-vectors-pinecone@5.41.0
  - @memberjunction/ai-anthropic@5.41.0
  - @memberjunction/ai-azure@5.41.0
  - @memberjunction/ai-bedrock@5.41.0
  - @memberjunction/ai-betty-bot@5.41.0
  - @memberjunction/ai-blackforestlabs@5.41.0
  - @memberjunction/ai-cerebras@5.41.0
  - @memberjunction/ai-fireworks@5.41.0
  - @memberjunction/ai-groq@5.41.0
  - @memberjunction/ai-heygen@5.41.0
  - @memberjunction/ai-inception@5.41.0
  - @memberjunction/ai-lmstudio@5.41.0
  - @memberjunction/ai-llamacpp@5.41.0
  - @memberjunction/ai-local-embeddings@5.41.0
  - @memberjunction/ai-minimax@5.41.0
  - @memberjunction/ai-mistral@5.41.0
  - @memberjunction/ai-ollama@5.41.0
  - @memberjunction/ai-openrouter@5.41.0
  - @memberjunction/ai-zhipu@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/ai-anthropic@5.40.2
- @memberjunction/ai-azure@5.40.2
- @memberjunction/ai-bedrock@5.40.2
- @memberjunction/ai-betty-bot@5.40.2
- @memberjunction/ai-blackforestlabs@5.40.2
- @memberjunction/ai-cerebras@5.40.2
- @memberjunction/ai-cohere@5.40.2
- @memberjunction/ai-elevenlabs@5.40.2
- @memberjunction/ai-fireworks@5.40.2
- @memberjunction/ai-gemini@5.40.2
- @memberjunction/ai-groq@5.40.2
- @memberjunction/ai-heygen@5.40.2
- @memberjunction/ai-inception@5.40.2
- @memberjunction/ai-lmstudio@5.40.2
- @memberjunction/ai-llamacpp@5.40.2
- @memberjunction/ai-local-embeddings@5.40.2
- @memberjunction/ai-minimax@5.40.2
- @memberjunction/ai-mistral@5.40.2
- @memberjunction/ai-ollama@5.40.2
- @memberjunction/ai-openai@5.40.2
- @memberjunction/ai-openrouter@5.40.2
- @memberjunction/ai-recommendations-rex@5.40.2
- @memberjunction/ai-vertex@5.40.2
- @memberjunction/ai-zhipu@5.40.2
- @memberjunction/ai-xai@5.40.2
- @memberjunction/ai-vectors-pinecone@5.40.2

## 5.40.1

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.40.1
- @memberjunction/ai-vectors-pinecone@5.40.1
- @memberjunction/ai-anthropic@5.40.1
- @memberjunction/ai-azure@5.40.1
- @memberjunction/ai-bedrock@5.40.1
- @memberjunction/ai-betty-bot@5.40.1
- @memberjunction/ai-blackforestlabs@5.40.1
- @memberjunction/ai-cerebras@5.40.1
- @memberjunction/ai-cohere@5.40.1
- @memberjunction/ai-elevenlabs@5.40.1
- @memberjunction/ai-fireworks@5.40.1
- @memberjunction/ai-gemini@5.40.1
- @memberjunction/ai-groq@5.40.1
- @memberjunction/ai-heygen@5.40.1
- @memberjunction/ai-inception@5.40.1
- @memberjunction/ai-lmstudio@5.40.1
- @memberjunction/ai-llamacpp@5.40.1
- @memberjunction/ai-local-embeddings@5.40.1
- @memberjunction/ai-minimax@5.40.1
- @memberjunction/ai-mistral@5.40.1
- @memberjunction/ai-ollama@5.40.1
- @memberjunction/ai-openai@5.40.1
- @memberjunction/ai-openrouter@5.40.1
- @memberjunction/ai-vertex@5.40.1
- @memberjunction/ai-zhipu@5.40.1
- @memberjunction/ai-xai@5.40.1

## 5.40.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.40.0
- @memberjunction/ai-vectors-pinecone@5.40.0
- @memberjunction/ai-anthropic@5.40.0
- @memberjunction/ai-azure@5.40.0
- @memberjunction/ai-bedrock@5.40.0
- @memberjunction/ai-betty-bot@5.40.0
- @memberjunction/ai-blackforestlabs@5.40.0
- @memberjunction/ai-cerebras@5.40.0
- @memberjunction/ai-cohere@5.40.0
- @memberjunction/ai-elevenlabs@5.40.0
- @memberjunction/ai-fireworks@5.40.0
- @memberjunction/ai-gemini@5.40.0
- @memberjunction/ai-groq@5.40.0
- @memberjunction/ai-heygen@5.40.0
- @memberjunction/ai-inception@5.40.0
- @memberjunction/ai-lmstudio@5.40.0
- @memberjunction/ai-llamacpp@5.40.0
- @memberjunction/ai-local-embeddings@5.40.0
- @memberjunction/ai-minimax@5.40.0
- @memberjunction/ai-mistral@5.40.0
- @memberjunction/ai-ollama@5.40.0
- @memberjunction/ai-openai@5.40.0
- @memberjunction/ai-openrouter@5.40.0
- @memberjunction/ai-vertex@5.40.0
- @memberjunction/ai-zhipu@5.40.0
- @memberjunction/ai-xai@5.40.0

## 5.39.0

### Patch Changes

- Updated dependencies [8c39dd9]
- Updated dependencies [1b0f355]
- Updated dependencies [34fe6d1]
  - @memberjunction/ai-gemini@5.39.0
  - @memberjunction/ai-anthropic@5.39.0
  - @memberjunction/ai-azure@5.39.0
  - @memberjunction/ai-bedrock@5.39.0
  - @memberjunction/ai-cerebras@5.39.0
  - @memberjunction/ai-fireworks@5.39.0
  - @memberjunction/ai-groq@5.39.0
  - @memberjunction/ai-openai@5.39.0
  - @memberjunction/ai-openrouter@5.39.0
  - @memberjunction/ai-recommendations-rex@5.39.0
  - @memberjunction/ai-vectors-pinecone@5.39.0
  - @memberjunction/ai-vertex@5.39.0
  - @memberjunction/ai-betty-bot@5.39.0
  - @memberjunction/ai-blackforestlabs@5.39.0
  - @memberjunction/ai-cohere@5.39.0
  - @memberjunction/ai-elevenlabs@5.39.0
  - @memberjunction/ai-heygen@5.39.0
  - @memberjunction/ai-inception@5.39.0
  - @memberjunction/ai-lmstudio@5.39.0
  - @memberjunction/ai-llamacpp@5.39.0
  - @memberjunction/ai-local-embeddings@5.39.0
  - @memberjunction/ai-minimax@5.39.0
  - @memberjunction/ai-mistral@5.39.0
  - @memberjunction/ai-ollama@5.39.0
  - @memberjunction/ai-zhipu@5.39.0
  - @memberjunction/ai-xai@5.39.0

## 5.38.0

### Patch Changes

- @memberjunction/ai-vectors-pinecone@5.38.0
- @memberjunction/ai-recommendations-rex@5.38.0
- @memberjunction/ai-anthropic@5.38.0
- @memberjunction/ai-azure@5.38.0
- @memberjunction/ai-bedrock@5.38.0
- @memberjunction/ai-betty-bot@5.38.0
- @memberjunction/ai-blackforestlabs@5.38.0
- @memberjunction/ai-cerebras@5.38.0
- @memberjunction/ai-cohere@5.38.0
- @memberjunction/ai-elevenlabs@5.38.0
- @memberjunction/ai-fireworks@5.38.0
- @memberjunction/ai-gemini@5.38.0
- @memberjunction/ai-groq@5.38.0
- @memberjunction/ai-heygen@5.38.0
- @memberjunction/ai-inception@5.38.0
- @memberjunction/ai-lmstudio@5.38.0
- @memberjunction/ai-llamacpp@5.38.0
- @memberjunction/ai-local-embeddings@5.38.0
- @memberjunction/ai-minimax@5.38.0
- @memberjunction/ai-mistral@5.38.0
- @memberjunction/ai-ollama@5.38.0
- @memberjunction/ai-openai@5.38.0
- @memberjunction/ai-openrouter@5.38.0
- @memberjunction/ai-vertex@5.38.0
- @memberjunction/ai-zhipu@5.38.0
- @memberjunction/ai-xai@5.38.0

## 5.37.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.37.0
- @memberjunction/ai-vectors-pinecone@5.37.0
- @memberjunction/ai-anthropic@5.37.0
- @memberjunction/ai-azure@5.37.0
- @memberjunction/ai-bedrock@5.37.0
- @memberjunction/ai-betty-bot@5.37.0
- @memberjunction/ai-blackforestlabs@5.37.0
- @memberjunction/ai-cerebras@5.37.0
- @memberjunction/ai-cohere@5.37.0
- @memberjunction/ai-elevenlabs@5.37.0
- @memberjunction/ai-fireworks@5.37.0
- @memberjunction/ai-gemini@5.37.0
- @memberjunction/ai-groq@5.37.0
- @memberjunction/ai-heygen@5.37.0
- @memberjunction/ai-inception@5.37.0
- @memberjunction/ai-lmstudio@5.37.0
- @memberjunction/ai-llamacpp@5.37.0
- @memberjunction/ai-local-embeddings@5.37.0
- @memberjunction/ai-minimax@5.37.0
- @memberjunction/ai-mistral@5.37.0
- @memberjunction/ai-ollama@5.37.0
- @memberjunction/ai-openai@5.37.0
- @memberjunction/ai-openrouter@5.37.0
- @memberjunction/ai-vertex@5.37.0
- @memberjunction/ai-zhipu@5.37.0
- @memberjunction/ai-xai@5.37.0

## 5.36.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.36.0
- @memberjunction/ai-vectors-pinecone@5.36.0
- @memberjunction/ai-anthropic@5.36.0
- @memberjunction/ai-azure@5.36.0
- @memberjunction/ai-bedrock@5.36.0
- @memberjunction/ai-betty-bot@5.36.0
- @memberjunction/ai-blackforestlabs@5.36.0
- @memberjunction/ai-cerebras@5.36.0
- @memberjunction/ai-cohere@5.36.0
- @memberjunction/ai-elevenlabs@5.36.0
- @memberjunction/ai-fireworks@5.36.0
- @memberjunction/ai-gemini@5.36.0
- @memberjunction/ai-groq@5.36.0
- @memberjunction/ai-heygen@5.36.0
- @memberjunction/ai-inception@5.36.0
- @memberjunction/ai-lmstudio@5.36.0
- @memberjunction/ai-llamacpp@5.36.0
- @memberjunction/ai-local-embeddings@5.36.0
- @memberjunction/ai-minimax@5.36.0
- @memberjunction/ai-mistral@5.36.0
- @memberjunction/ai-ollama@5.36.0
- @memberjunction/ai-openai@5.36.0
- @memberjunction/ai-openrouter@5.36.0
- @memberjunction/ai-vertex@5.36.0
- @memberjunction/ai-zhipu@5.36.0
- @memberjunction/ai-xai@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [c3f4154]
  - @memberjunction/ai-gemini@5.35.0
  - @memberjunction/ai-recommendations-rex@5.35.0
  - @memberjunction/ai-vectors-pinecone@5.35.0
  - @memberjunction/ai-vertex@5.35.0
  - @memberjunction/ai-anthropic@5.35.0
  - @memberjunction/ai-azure@5.35.0
  - @memberjunction/ai-bedrock@5.35.0
  - @memberjunction/ai-betty-bot@5.35.0
  - @memberjunction/ai-blackforestlabs@5.35.0
  - @memberjunction/ai-cerebras@5.35.0
  - @memberjunction/ai-cohere@5.35.0
  - @memberjunction/ai-elevenlabs@5.35.0
  - @memberjunction/ai-fireworks@5.35.0
  - @memberjunction/ai-groq@5.35.0
  - @memberjunction/ai-heygen@5.35.0
  - @memberjunction/ai-inception@5.35.0
  - @memberjunction/ai-lmstudio@5.35.0
  - @memberjunction/ai-llamacpp@5.35.0
  - @memberjunction/ai-local-embeddings@5.35.0
  - @memberjunction/ai-minimax@5.35.0
  - @memberjunction/ai-mistral@5.35.0
  - @memberjunction/ai-ollama@5.35.0
  - @memberjunction/ai-openai@5.35.0
  - @memberjunction/ai-openrouter@5.35.0
  - @memberjunction/ai-zhipu@5.35.0
  - @memberjunction/ai-xai@5.35.0

## 5.34.1

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.34.1
- @memberjunction/ai-vectors-pinecone@5.34.1
- @memberjunction/ai-anthropic@5.34.1
- @memberjunction/ai-azure@5.34.1
- @memberjunction/ai-bedrock@5.34.1
- @memberjunction/ai-betty-bot@5.34.1
- @memberjunction/ai-blackforestlabs@5.34.1
- @memberjunction/ai-cerebras@5.34.1
- @memberjunction/ai-cohere@5.34.1
- @memberjunction/ai-elevenlabs@5.34.1
- @memberjunction/ai-fireworks@5.34.1
- @memberjunction/ai-gemini@5.34.1
- @memberjunction/ai-groq@5.34.1
- @memberjunction/ai-heygen@5.34.1
- @memberjunction/ai-inception@5.34.1
- @memberjunction/ai-lmstudio@5.34.1
- @memberjunction/ai-llamacpp@5.34.1
- @memberjunction/ai-local-embeddings@5.34.1
- @memberjunction/ai-minimax@5.34.1
- @memberjunction/ai-mistral@5.34.1
- @memberjunction/ai-ollama@5.34.1
- @memberjunction/ai-openai@5.34.1
- @memberjunction/ai-openrouter@5.34.1
- @memberjunction/ai-vertex@5.34.1
- @memberjunction/ai-zhipu@5.34.1
- @memberjunction/ai-xai@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [7d8a0f9]
- Updated dependencies [ae5cfbd]
  - @memberjunction/ai-azure@5.34.0
  - @memberjunction/ai-bedrock@5.34.0
  - @memberjunction/ai-betty-bot@5.34.0
  - @memberjunction/ai-blackforestlabs@5.34.0
  - @memberjunction/ai-cerebras@5.34.0
  - @memberjunction/ai-cohere@5.34.0
  - @memberjunction/ai-elevenlabs@5.34.0
  - @memberjunction/ai-fireworks@5.34.0
  - @memberjunction/ai-groq@5.34.0
  - @memberjunction/ai-heygen@5.34.0
  - @memberjunction/ai-inception@5.34.0
  - @memberjunction/ai-lmstudio@5.34.0
  - @memberjunction/ai-llamacpp@5.34.0
  - @memberjunction/ai-local-embeddings@5.34.0
  - @memberjunction/ai-minimax@5.34.0
  - @memberjunction/ai-ollama@5.34.0
  - @memberjunction/ai-openrouter@5.34.0
  - @memberjunction/ai-recommendations-rex@5.34.0
  - @memberjunction/ai-vertex@5.34.0
  - @memberjunction/ai-zhipu@5.34.0
  - @memberjunction/ai-xai@5.34.0
  - @memberjunction/ai-vectors-pinecone@5.34.0
  - @memberjunction/ai-anthropic@5.34.0
  - @memberjunction/ai-gemini@5.34.0
  - @memberjunction/ai-mistral@5.34.0
  - @memberjunction/ai-openai@5.34.0

## 5.33.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.33.0
- @memberjunction/ai-vectors-pinecone@5.33.0
- @memberjunction/ai-anthropic@5.33.0
- @memberjunction/ai-azure@5.33.0
- @memberjunction/ai-bedrock@5.33.0
- @memberjunction/ai-betty-bot@5.33.0
- @memberjunction/ai-blackforestlabs@5.33.0
- @memberjunction/ai-cerebras@5.33.0
- @memberjunction/ai-cohere@5.33.0
- @memberjunction/ai-elevenlabs@5.33.0
- @memberjunction/ai-fireworks@5.33.0
- @memberjunction/ai-gemini@5.33.0
- @memberjunction/ai-groq@5.33.0
- @memberjunction/ai-heygen@5.33.0
- @memberjunction/ai-inception@5.33.0
- @memberjunction/ai-lmstudio@5.33.0
- @memberjunction/ai-llamacpp@5.33.0
- @memberjunction/ai-local-embeddings@5.33.0
- @memberjunction/ai-minimax@5.33.0
- @memberjunction/ai-mistral@5.33.0
- @memberjunction/ai-ollama@5.33.0
- @memberjunction/ai-openai@5.33.0
- @memberjunction/ai-openrouter@5.33.0
- @memberjunction/ai-vertex@5.33.0
- @memberjunction/ai-zhipu@5.33.0
- @memberjunction/ai-xai@5.33.0

## 5.32.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.32.0
- @memberjunction/ai-vectors-pinecone@5.32.0
- @memberjunction/ai-anthropic@5.32.0
- @memberjunction/ai-azure@5.32.0
- @memberjunction/ai-bedrock@5.32.0
- @memberjunction/ai-betty-bot@5.32.0
- @memberjunction/ai-blackforestlabs@5.32.0
- @memberjunction/ai-cerebras@5.32.0
- @memberjunction/ai-cohere@5.32.0
- @memberjunction/ai-elevenlabs@5.32.0
- @memberjunction/ai-fireworks@5.32.0
- @memberjunction/ai-gemini@5.32.0
- @memberjunction/ai-groq@5.32.0
- @memberjunction/ai-heygen@5.32.0
- @memberjunction/ai-inception@5.32.0
- @memberjunction/ai-lmstudio@5.32.0
- @memberjunction/ai-llamacpp@5.32.0
- @memberjunction/ai-local-embeddings@5.32.0
- @memberjunction/ai-minimax@5.32.0
- @memberjunction/ai-mistral@5.32.0
- @memberjunction/ai-ollama@5.32.0
- @memberjunction/ai-openai@5.32.0
- @memberjunction/ai-openrouter@5.32.0
- @memberjunction/ai-vertex@5.32.0
- @memberjunction/ai-zhipu@5.32.0
- @memberjunction/ai-xai@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [7ed7a4b]
  - @memberjunction/ai-anthropic@5.31.0
  - @memberjunction/ai-azure@5.31.0
  - @memberjunction/ai-bedrock@5.31.0
  - @memberjunction/ai-betty-bot@5.31.0
  - @memberjunction/ai-blackforestlabs@5.31.0
  - @memberjunction/ai-cerebras@5.31.0
  - @memberjunction/ai-cohere@5.31.0
  - @memberjunction/ai-elevenlabs@5.31.0
  - @memberjunction/ai-fireworks@5.31.0
  - @memberjunction/ai-gemini@5.31.0
  - @memberjunction/ai-groq@5.31.0
  - @memberjunction/ai-heygen@5.31.0
  - @memberjunction/ai-inception@5.31.0
  - @memberjunction/ai-lmstudio@5.31.0
  - @memberjunction/ai-llamacpp@5.31.0
  - @memberjunction/ai-local-embeddings@5.31.0
  - @memberjunction/ai-minimax@5.31.0
  - @memberjunction/ai-mistral@5.31.0
  - @memberjunction/ai-ollama@5.31.0
  - @memberjunction/ai-openai@5.31.0
  - @memberjunction/ai-openrouter@5.31.0
  - @memberjunction/ai-recommendations-rex@5.31.0
  - @memberjunction/ai-vertex@5.31.0
  - @memberjunction/ai-zhipu@5.31.0
  - @memberjunction/ai-xai@5.31.0
  - @memberjunction/ai-vectors-pinecone@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-anthropic@5.30.1
- @memberjunction/ai-azure@5.30.1
- @memberjunction/ai-bedrock@5.30.1
- @memberjunction/ai-betty-bot@5.30.1
- @memberjunction/ai-blackforestlabs@5.30.1
- @memberjunction/ai-cerebras@5.30.1
- @memberjunction/ai-cohere@5.30.1
- @memberjunction/ai-elevenlabs@5.30.1
- @memberjunction/ai-fireworks@5.30.1
- @memberjunction/ai-gemini@5.30.1
- @memberjunction/ai-groq@5.30.1
- @memberjunction/ai-heygen@5.30.1
- @memberjunction/ai-inception@5.30.1
- @memberjunction/ai-lmstudio@5.30.1
- @memberjunction/ai-llamacpp@5.30.1
- @memberjunction/ai-local-embeddings@5.30.1
- @memberjunction/ai-minimax@5.30.1
- @memberjunction/ai-mistral@5.30.1
- @memberjunction/ai-ollama@5.30.1
- @memberjunction/ai-openai@5.30.1
- @memberjunction/ai-openrouter@5.30.1
- @memberjunction/ai-recommendations-rex@5.30.1
- @memberjunction/ai-vertex@5.30.1
- @memberjunction/ai-zhipu@5.30.1
- @memberjunction/ai-xai@5.30.1
- @memberjunction/ai-vectors-pinecone@5.30.1

## 5.30.0

### Patch Changes

- 70c054d: Add `@memberjunction/ai-llamacpp` — a new AI provider that targets a local `llama-server` (llama.cpp) process via its OpenAI-compatible `/v1/chat/completions` endpoint. Implemented as a thin subclass of `OpenAILLM` following the same pattern as `xAILLM` and `OpenRouterLLM`. Defaults the base URL to `http://localhost:8080/v1` and supplies a placeholder API key since `llama-server` runs unauthenticated by default (callers can still pass a real key if `llama-server --api-key` is configured). Added to the provider bundle.
- 4e2da93: Add new Inception AI provider package with InceptionLLM driver and Mercury Coder model support, included in the AI providers bundle.
- Updated dependencies [70c054d]
- Updated dependencies [4e2da93]
  - @memberjunction/ai-llamacpp@5.30.0
  - @memberjunction/ai-inception@5.30.0
  - @memberjunction/ai-vectors-pinecone@5.30.0
  - @memberjunction/ai-recommendations-rex@5.30.0
  - @memberjunction/ai-anthropic@5.30.0
  - @memberjunction/ai-azure@5.30.0
  - @memberjunction/ai-bedrock@5.30.0
  - @memberjunction/ai-betty-bot@5.30.0
  - @memberjunction/ai-blackforestlabs@5.30.0
  - @memberjunction/ai-cerebras@5.30.0
  - @memberjunction/ai-cohere@5.30.0
  - @memberjunction/ai-elevenlabs@5.30.0
  - @memberjunction/ai-fireworks@5.30.0
  - @memberjunction/ai-gemini@5.30.0
  - @memberjunction/ai-groq@5.30.0
  - @memberjunction/ai-heygen@5.30.0
  - @memberjunction/ai-lmstudio@5.30.0
  - @memberjunction/ai-local-embeddings@5.30.0
  - @memberjunction/ai-minimax@5.30.0
  - @memberjunction/ai-mistral@5.30.0
  - @memberjunction/ai-ollama@5.30.0
  - @memberjunction/ai-openai@5.30.0
  - @memberjunction/ai-openrouter@5.30.0
  - @memberjunction/ai-vertex@5.30.0
  - @memberjunction/ai-zhipu@5.30.0
  - @memberjunction/ai-xai@5.30.0

## 5.29.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.29.0
- @memberjunction/ai-vectors-pinecone@5.29.0
- @memberjunction/ai-anthropic@5.29.0
- @memberjunction/ai-azure@5.29.0
- @memberjunction/ai-bedrock@5.29.0
- @memberjunction/ai-betty-bot@5.29.0
- @memberjunction/ai-blackforestlabs@5.29.0
- @memberjunction/ai-cerebras@5.29.0
- @memberjunction/ai-cohere@5.29.0
- @memberjunction/ai-elevenlabs@5.29.0
- @memberjunction/ai-fireworks@5.29.0
- @memberjunction/ai-gemini@5.29.0
- @memberjunction/ai-groq@5.29.0
- @memberjunction/ai-heygen@5.29.0
- @memberjunction/ai-lmstudio@5.29.0
- @memberjunction/ai-local-embeddings@5.29.0
- @memberjunction/ai-minimax@5.29.0
- @memberjunction/ai-mistral@5.29.0
- @memberjunction/ai-ollama@5.29.0
- @memberjunction/ai-openai@5.29.0
- @memberjunction/ai-openrouter@5.29.0
- @memberjunction/ai-vertex@5.29.0
- @memberjunction/ai-zhipu@5.29.0
- @memberjunction/ai-xai@5.29.0

## 5.28.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.28.0
- @memberjunction/ai-vectors-pinecone@5.28.0
- @memberjunction/ai-anthropic@5.28.0
- @memberjunction/ai-azure@5.28.0
- @memberjunction/ai-bedrock@5.28.0
- @memberjunction/ai-betty-bot@5.28.0
- @memberjunction/ai-blackforestlabs@5.28.0
- @memberjunction/ai-cerebras@5.28.0
- @memberjunction/ai-cohere@5.28.0
- @memberjunction/ai-elevenlabs@5.28.0
- @memberjunction/ai-fireworks@5.28.0
- @memberjunction/ai-gemini@5.28.0
- @memberjunction/ai-groq@5.28.0
- @memberjunction/ai-heygen@5.28.0
- @memberjunction/ai-lmstudio@5.28.0
- @memberjunction/ai-local-embeddings@5.28.0
- @memberjunction/ai-minimax@5.28.0
- @memberjunction/ai-mistral@5.28.0
- @memberjunction/ai-ollama@5.28.0
- @memberjunction/ai-openai@5.28.0
- @memberjunction/ai-openrouter@5.28.0
- @memberjunction/ai-vertex@5.28.0
- @memberjunction/ai-zhipu@5.28.0
- @memberjunction/ai-xai@5.28.0

## 5.27.1

### Patch Changes

- @memberjunction/ai-anthropic@5.27.1
- @memberjunction/ai-azure@5.27.1
- @memberjunction/ai-bedrock@5.27.1
- @memberjunction/ai-betty-bot@5.27.1
- @memberjunction/ai-blackforestlabs@5.27.1
- @memberjunction/ai-cerebras@5.27.1
- @memberjunction/ai-cohere@5.27.1
- @memberjunction/ai-elevenlabs@5.27.1
- @memberjunction/ai-fireworks@5.27.1
- @memberjunction/ai-gemini@5.27.1
- @memberjunction/ai-groq@5.27.1
- @memberjunction/ai-heygen@5.27.1
- @memberjunction/ai-lmstudio@5.27.1
- @memberjunction/ai-local-embeddings@5.27.1
- @memberjunction/ai-minimax@5.27.1
- @memberjunction/ai-mistral@5.27.1
- @memberjunction/ai-ollama@5.27.1
- @memberjunction/ai-openai@5.27.1
- @memberjunction/ai-openrouter@5.27.1
- @memberjunction/ai-recommendations-rex@5.27.1
- @memberjunction/ai-vertex@5.27.1
- @memberjunction/ai-zhipu@5.27.1
- @memberjunction/ai-xai@5.27.1
- @memberjunction/ai-vectors-pinecone@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/ai-anthropic@5.27.0
- @memberjunction/ai-azure@5.27.0
- @memberjunction/ai-bedrock@5.27.0
- @memberjunction/ai-betty-bot@5.27.0
- @memberjunction/ai-blackforestlabs@5.27.0
- @memberjunction/ai-cerebras@5.27.0
- @memberjunction/ai-cohere@5.27.0
- @memberjunction/ai-elevenlabs@5.27.0
- @memberjunction/ai-fireworks@5.27.0
- @memberjunction/ai-gemini@5.27.0
- @memberjunction/ai-groq@5.27.0
- @memberjunction/ai-heygen@5.27.0
- @memberjunction/ai-lmstudio@5.27.0
- @memberjunction/ai-local-embeddings@5.27.0
- @memberjunction/ai-minimax@5.27.0
- @memberjunction/ai-mistral@5.27.0
- @memberjunction/ai-ollama@5.27.0
- @memberjunction/ai-openai@5.27.0
- @memberjunction/ai-openrouter@5.27.0
- @memberjunction/ai-recommendations-rex@5.27.0
- @memberjunction/ai-vertex@5.27.0
- @memberjunction/ai-zhipu@5.27.0
- @memberjunction/ai-xai@5.27.0
- @memberjunction/ai-vectors-pinecone@5.27.0

## 5.26.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.26.0
- @memberjunction/ai-vectors-pinecone@5.26.0
- @memberjunction/ai-anthropic@5.26.0
- @memberjunction/ai-azure@5.26.0
- @memberjunction/ai-bedrock@5.26.0
- @memberjunction/ai-betty-bot@5.26.0
- @memberjunction/ai-blackforestlabs@5.26.0
- @memberjunction/ai-cerebras@5.26.0
- @memberjunction/ai-cohere@5.26.0
- @memberjunction/ai-elevenlabs@5.26.0
- @memberjunction/ai-fireworks@5.26.0
- @memberjunction/ai-gemini@5.26.0
- @memberjunction/ai-groq@5.26.0
- @memberjunction/ai-heygen@5.26.0
- @memberjunction/ai-lmstudio@5.26.0
- @memberjunction/ai-local-embeddings@5.26.0
- @memberjunction/ai-minimax@5.26.0
- @memberjunction/ai-mistral@5.26.0
- @memberjunction/ai-ollama@5.26.0
- @memberjunction/ai-openai@5.26.0
- @memberjunction/ai-openrouter@5.26.0
- @memberjunction/ai-vertex@5.26.0
- @memberjunction/ai-zhipu@5.26.0
- @memberjunction/ai-xai@5.26.0

## 5.25.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.25.0
- @memberjunction/ai-vectors-pinecone@5.25.0
- @memberjunction/ai-anthropic@5.25.0
- @memberjunction/ai-azure@5.25.0
- @memberjunction/ai-bedrock@5.25.0
- @memberjunction/ai-betty-bot@5.25.0
- @memberjunction/ai-blackforestlabs@5.25.0
- @memberjunction/ai-cerebras@5.25.0
- @memberjunction/ai-cohere@5.25.0
- @memberjunction/ai-elevenlabs@5.25.0
- @memberjunction/ai-fireworks@5.25.0
- @memberjunction/ai-gemini@5.25.0
- @memberjunction/ai-groq@5.25.0
- @memberjunction/ai-heygen@5.25.0
- @memberjunction/ai-lmstudio@5.25.0
- @memberjunction/ai-local-embeddings@5.25.0
- @memberjunction/ai-minimax@5.25.0
- @memberjunction/ai-mistral@5.25.0
- @memberjunction/ai-ollama@5.25.0
- @memberjunction/ai-openai@5.25.0
- @memberjunction/ai-openrouter@5.25.0
- @memberjunction/ai-vertex@5.25.0
- @memberjunction/ai-zhipu@5.25.0
- @memberjunction/ai-xai@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
  - @memberjunction/ai-vectors-pinecone@5.24.0
  - @memberjunction/ai-recommendations-rex@5.24.0
  - @memberjunction/ai-anthropic@5.24.0
  - @memberjunction/ai-azure@5.24.0
  - @memberjunction/ai-bedrock@5.24.0
  - @memberjunction/ai-betty-bot@5.24.0
  - @memberjunction/ai-blackforestlabs@5.24.0
  - @memberjunction/ai-cerebras@5.24.0
  - @memberjunction/ai-cohere@5.24.0
  - @memberjunction/ai-elevenlabs@5.24.0
  - @memberjunction/ai-fireworks@5.24.0
  - @memberjunction/ai-gemini@5.24.0
  - @memberjunction/ai-groq@5.24.0
  - @memberjunction/ai-heygen@5.24.0
  - @memberjunction/ai-lmstudio@5.24.0
  - @memberjunction/ai-local-embeddings@5.24.0
  - @memberjunction/ai-minimax@5.24.0
  - @memberjunction/ai-mistral@5.24.0
  - @memberjunction/ai-ollama@5.24.0
  - @memberjunction/ai-openai@5.24.0
  - @memberjunction/ai-openrouter@5.24.0
  - @memberjunction/ai-vertex@5.24.0
  - @memberjunction/ai-zhipu@5.24.0
  - @memberjunction/ai-xai@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [513b20c]
  - @memberjunction/ai-vectors-pinecone@5.23.0
  - @memberjunction/ai-recommendations-rex@5.23.0
  - @memberjunction/ai-anthropic@5.23.0
  - @memberjunction/ai-azure@5.23.0
  - @memberjunction/ai-bedrock@5.23.0
  - @memberjunction/ai-betty-bot@5.23.0
  - @memberjunction/ai-blackforestlabs@5.23.0
  - @memberjunction/ai-cerebras@5.23.0
  - @memberjunction/ai-cohere@5.23.0
  - @memberjunction/ai-elevenlabs@5.23.0
  - @memberjunction/ai-fireworks@5.23.0
  - @memberjunction/ai-gemini@5.23.0
  - @memberjunction/ai-groq@5.23.0
  - @memberjunction/ai-heygen@5.23.0
  - @memberjunction/ai-lmstudio@5.23.0
  - @memberjunction/ai-local-embeddings@5.23.0
  - @memberjunction/ai-minimax@5.23.0
  - @memberjunction/ai-mistral@5.23.0
  - @memberjunction/ai-ollama@5.23.0
  - @memberjunction/ai-openai@5.23.0
  - @memberjunction/ai-openrouter@5.23.0
  - @memberjunction/ai-vertex@5.23.0
  - @memberjunction/ai-zhipu@5.23.0
  - @memberjunction/ai-xai@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [a42aba6]
  - @memberjunction/ai-vectors-pinecone@5.22.0
  - @memberjunction/ai-recommendations-rex@5.22.0
  - @memberjunction/ai-anthropic@5.22.0
  - @memberjunction/ai-azure@5.22.0
  - @memberjunction/ai-bedrock@5.22.0
  - @memberjunction/ai-betty-bot@5.22.0
  - @memberjunction/ai-blackforestlabs@5.22.0
  - @memberjunction/ai-cerebras@5.22.0
  - @memberjunction/ai-cohere@5.22.0
  - @memberjunction/ai-elevenlabs@5.22.0
  - @memberjunction/ai-fireworks@5.22.0
  - @memberjunction/ai-gemini@5.22.0
  - @memberjunction/ai-groq@5.22.0
  - @memberjunction/ai-heygen@5.22.0
  - @memberjunction/ai-lmstudio@5.22.0
  - @memberjunction/ai-local-embeddings@5.22.0
  - @memberjunction/ai-minimax@5.22.0
  - @memberjunction/ai-mistral@5.22.0
  - @memberjunction/ai-ollama@5.22.0
  - @memberjunction/ai-openai@5.22.0
  - @memberjunction/ai-openrouter@5.22.0
  - @memberjunction/ai-vertex@5.22.0
  - @memberjunction/ai-zhipu@5.22.0
  - @memberjunction/ai-xai@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
  - @memberjunction/ai-vectors-pinecone@5.21.0
  - @memberjunction/ai-recommendations-rex@5.21.0
  - @memberjunction/ai-anthropic@5.21.0
  - @memberjunction/ai-azure@5.21.0
  - @memberjunction/ai-bedrock@5.21.0
  - @memberjunction/ai-betty-bot@5.21.0
  - @memberjunction/ai-blackforestlabs@5.21.0
  - @memberjunction/ai-cerebras@5.21.0
  - @memberjunction/ai-cohere@5.21.0
  - @memberjunction/ai-elevenlabs@5.21.0
  - @memberjunction/ai-fireworks@5.21.0
  - @memberjunction/ai-gemini@5.21.0
  - @memberjunction/ai-groq@5.21.0
  - @memberjunction/ai-heygen@5.21.0
  - @memberjunction/ai-lmstudio@5.21.0
  - @memberjunction/ai-local-embeddings@5.21.0
  - @memberjunction/ai-minimax@5.21.0
  - @memberjunction/ai-mistral@5.21.0
  - @memberjunction/ai-ollama@5.21.0
  - @memberjunction/ai-openai@5.21.0
  - @memberjunction/ai-openrouter@5.21.0
  - @memberjunction/ai-vertex@5.21.0
  - @memberjunction/ai-zhipu@5.21.0
  - @memberjunction/ai-xai@5.21.0

## 5.20.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.20.0
- @memberjunction/ai-vectors-pinecone@5.20.0
- @memberjunction/ai-anthropic@5.20.0
- @memberjunction/ai-azure@5.20.0
- @memberjunction/ai-bedrock@5.20.0
- @memberjunction/ai-betty-bot@5.20.0
- @memberjunction/ai-blackforestlabs@5.20.0
- @memberjunction/ai-cerebras@5.20.0
- @memberjunction/ai-cohere@5.20.0
- @memberjunction/ai-elevenlabs@5.20.0
- @memberjunction/ai-fireworks@5.20.0
- @memberjunction/ai-gemini@5.20.0
- @memberjunction/ai-groq@5.20.0
- @memberjunction/ai-heygen@5.20.0
- @memberjunction/ai-lmstudio@5.20.0
- @memberjunction/ai-local-embeddings@5.20.0
- @memberjunction/ai-minimax@5.20.0
- @memberjunction/ai-mistral@5.20.0
- @memberjunction/ai-ollama@5.20.0
- @memberjunction/ai-openai@5.20.0
- @memberjunction/ai-openrouter@5.20.0
- @memberjunction/ai-vertex@5.20.0
- @memberjunction/ai-zhipu@5.20.0
- @memberjunction/ai-xai@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/ai-anthropic@5.19.0
- @memberjunction/ai-azure@5.19.0
- @memberjunction/ai-bedrock@5.19.0
- @memberjunction/ai-betty-bot@5.19.0
- @memberjunction/ai-blackforestlabs@5.19.0
- @memberjunction/ai-cerebras@5.19.0
- @memberjunction/ai-cohere@5.19.0
- @memberjunction/ai-elevenlabs@5.19.0
- @memberjunction/ai-fireworks@5.19.0
- @memberjunction/ai-gemini@5.19.0
- @memberjunction/ai-groq@5.19.0
- @memberjunction/ai-heygen@5.19.0
- @memberjunction/ai-lmstudio@5.19.0
- @memberjunction/ai-local-embeddings@5.19.0
- @memberjunction/ai-minimax@5.19.0
- @memberjunction/ai-mistral@5.19.0
- @memberjunction/ai-ollama@5.19.0
- @memberjunction/ai-openai@5.19.0
- @memberjunction/ai-openrouter@5.19.0
- @memberjunction/ai-recommendations-rex@5.19.0
- @memberjunction/ai-vectors-pinecone@5.19.0
- @memberjunction/ai-vertex@5.19.0
- @memberjunction/ai-zhipu@5.19.0
- @memberjunction/ai-xai@5.19.0

## 5.18.0

### Patch Changes

- @memberjunction/ai-vectors-pinecone@5.18.0
- @memberjunction/ai-anthropic@5.18.0
- @memberjunction/ai-azure@5.18.0
- @memberjunction/ai-bedrock@5.18.0
- @memberjunction/ai-betty-bot@5.18.0
- @memberjunction/ai-blackforestlabs@5.18.0
- @memberjunction/ai-cerebras@5.18.0
- @memberjunction/ai-cohere@5.18.0
- @memberjunction/ai-elevenlabs@5.18.0
- @memberjunction/ai-fireworks@5.18.0
- @memberjunction/ai-gemini@5.18.0
- @memberjunction/ai-groq@5.18.0
- @memberjunction/ai-heygen@5.18.0
- @memberjunction/ai-lmstudio@5.18.0
- @memberjunction/ai-local-embeddings@5.18.0
- @memberjunction/ai-minimax@5.18.0
- @memberjunction/ai-mistral@5.18.0
- @memberjunction/ai-ollama@5.18.0
- @memberjunction/ai-openai@5.18.0
- @memberjunction/ai-openrouter@5.18.0
- @memberjunction/ai-recommendations-rex@5.18.0
- @memberjunction/ai-vertex@5.18.0
- @memberjunction/ai-zhipu@5.18.0
- @memberjunction/ai-xai@5.18.0

## 5.17.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.17.0
- @memberjunction/ai-vectors-pinecone@5.17.0
- @memberjunction/ai-anthropic@5.17.0
- @memberjunction/ai-azure@5.17.0
- @memberjunction/ai-bedrock@5.17.0
- @memberjunction/ai-betty-bot@5.17.0
- @memberjunction/ai-blackforestlabs@5.17.0
- @memberjunction/ai-cerebras@5.17.0
- @memberjunction/ai-cohere@5.17.0
- @memberjunction/ai-elevenlabs@5.17.0
- @memberjunction/ai-fireworks@5.17.0
- @memberjunction/ai-gemini@5.17.0
- @memberjunction/ai-groq@5.17.0
- @memberjunction/ai-heygen@5.17.0
- @memberjunction/ai-lmstudio@5.17.0
- @memberjunction/ai-local-embeddings@5.17.0
- @memberjunction/ai-minimax@5.17.0
- @memberjunction/ai-mistral@5.17.0
- @memberjunction/ai-ollama@5.17.0
- @memberjunction/ai-openai@5.17.0
- @memberjunction/ai-openrouter@5.17.0
- @memberjunction/ai-vertex@5.17.0
- @memberjunction/ai-zhipu@5.17.0
- @memberjunction/ai-xai@5.17.0

## 5.16.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.16.0
- @memberjunction/ai-vectors-pinecone@5.16.0
- @memberjunction/ai-anthropic@5.16.0
- @memberjunction/ai-azure@5.16.0
- @memberjunction/ai-bedrock@5.16.0
- @memberjunction/ai-betty-bot@5.16.0
- @memberjunction/ai-blackforestlabs@5.16.0
- @memberjunction/ai-cerebras@5.16.0
- @memberjunction/ai-cohere@5.16.0
- @memberjunction/ai-elevenlabs@5.16.0
- @memberjunction/ai-fireworks@5.16.0
- @memberjunction/ai-gemini@5.16.0
- @memberjunction/ai-groq@5.16.0
- @memberjunction/ai-heygen@5.16.0
- @memberjunction/ai-lmstudio@5.16.0
- @memberjunction/ai-local-embeddings@5.16.0
- @memberjunction/ai-minimax@5.16.0
- @memberjunction/ai-mistral@5.16.0
- @memberjunction/ai-ollama@5.16.0
- @memberjunction/ai-openai@5.16.0
- @memberjunction/ai-openrouter@5.16.0
- @memberjunction/ai-vertex@5.16.0
- @memberjunction/ai-zhipu@5.16.0
- @memberjunction/ai-xai@5.16.0

## 5.15.0

### Minor Changes

- c3e8b94: metadata updates and migration

### Patch Changes

- Updated dependencies [c3e8b94]
  - @memberjunction/ai-anthropic@5.15.0
  - @memberjunction/ai-azure@5.15.0
  - @memberjunction/ai-bedrock@5.15.0
  - @memberjunction/ai-betty-bot@5.15.0
  - @memberjunction/ai-blackforestlabs@5.15.0
  - @memberjunction/ai-cerebras@5.15.0
  - @memberjunction/ai-cohere@5.15.0
  - @memberjunction/ai-elevenlabs@5.15.0
  - @memberjunction/ai-fireworks@5.15.0
  - @memberjunction/ai-gemini@5.15.0
  - @memberjunction/ai-groq@5.15.0
  - @memberjunction/ai-heygen@5.15.0
  - @memberjunction/ai-lmstudio@5.15.0
  - @memberjunction/ai-local-embeddings@5.15.0
  - @memberjunction/ai-minimax@5.15.0
  - @memberjunction/ai-mistral@5.15.0
  - @memberjunction/ai-ollama@5.15.0
  - @memberjunction/ai-openai@5.15.0
  - @memberjunction/ai-openrouter@5.15.0
  - @memberjunction/ai-vectors-pinecone@5.15.0
  - @memberjunction/ai-vertex@5.15.0
  - @memberjunction/ai-zhipu@5.15.0
  - @memberjunction/ai-xai@5.15.0
  - @memberjunction/ai-recommendations-rex@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [140fc6d]
  - @memberjunction/ai-openai@5.14.0
  - @memberjunction/ai-recommendations-rex@5.14.0
  - @memberjunction/ai-vectors-pinecone@5.14.0
  - @memberjunction/ai-minimax@5.14.0
  - @memberjunction/ai-openrouter@5.14.0
  - @memberjunction/ai-zhipu@5.14.0
  - @memberjunction/ai-xai@5.14.0
  - @memberjunction/ai-anthropic@5.14.0
  - @memberjunction/ai-azure@5.14.0
  - @memberjunction/ai-bedrock@5.14.0
  - @memberjunction/ai-betty-bot@5.14.0
  - @memberjunction/ai-blackforestlabs@5.14.0
  - @memberjunction/ai-cerebras@5.14.0
  - @memberjunction/ai-cohere@5.14.0
  - @memberjunction/ai-elevenlabs@5.14.0
  - @memberjunction/ai-fireworks@5.14.0
  - @memberjunction/ai-gemini@5.14.0
  - @memberjunction/ai-groq@5.14.0
  - @memberjunction/ai-heygen@5.14.0
  - @memberjunction/ai-lmstudio@5.14.0
  - @memberjunction/ai-local-embeddings@5.14.0
  - @memberjunction/ai-mistral@5.14.0
  - @memberjunction/ai-ollama@5.14.0
  - @memberjunction/ai-vertex@5.14.0

## 5.13.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.13.0
- @memberjunction/ai-vectors-pinecone@5.13.0
- @memberjunction/ai-anthropic@5.13.0
- @memberjunction/ai-azure@5.13.0
- @memberjunction/ai-bedrock@5.13.0
- @memberjunction/ai-betty-bot@5.13.0
- @memberjunction/ai-blackforestlabs@5.13.0
- @memberjunction/ai-cerebras@5.13.0
- @memberjunction/ai-cohere@5.13.0
- @memberjunction/ai-elevenlabs@5.13.0
- @memberjunction/ai-fireworks@5.13.0
- @memberjunction/ai-gemini@5.13.0
- @memberjunction/ai-groq@5.13.0
- @memberjunction/ai-heygen@5.13.0
- @memberjunction/ai-lmstudio@5.13.0
- @memberjunction/ai-local-embeddings@5.13.0
- @memberjunction/ai-minimax@5.13.0
- @memberjunction/ai-mistral@5.13.0
- @memberjunction/ai-ollama@5.13.0
- @memberjunction/ai-openai@5.13.0
- @memberjunction/ai-openrouter@5.13.0
- @memberjunction/ai-vertex@5.13.0
- @memberjunction/ai-zhipu@5.13.0
- @memberjunction/ai-xai@5.13.0

## 5.12.0

### Patch Changes

- Updated dependencies [c21c28c]
  - @memberjunction/ai-azure@5.12.0
  - @memberjunction/ai-bedrock@5.12.0
  - @memberjunction/ai-recommendations-rex@5.12.0
  - @memberjunction/ai-vectors-pinecone@5.12.0
  - @memberjunction/ai-anthropic@5.12.0
  - @memberjunction/ai-betty-bot@5.12.0
  - @memberjunction/ai-blackforestlabs@5.12.0
  - @memberjunction/ai-cerebras@5.12.0
  - @memberjunction/ai-cohere@5.12.0
  - @memberjunction/ai-elevenlabs@5.12.0
  - @memberjunction/ai-fireworks@5.12.0
  - @memberjunction/ai-gemini@5.12.0
  - @memberjunction/ai-groq@5.12.0
  - @memberjunction/ai-heygen@5.12.0
  - @memberjunction/ai-lmstudio@5.12.0
  - @memberjunction/ai-local-embeddings@5.12.0
  - @memberjunction/ai-minimax@5.12.0
  - @memberjunction/ai-mistral@5.12.0
  - @memberjunction/ai-ollama@5.12.0
  - @memberjunction/ai-openai@5.12.0
  - @memberjunction/ai-openrouter@5.12.0
  - @memberjunction/ai-vertex@5.12.0
  - @memberjunction/ai-zhipu@5.12.0
  - @memberjunction/ai-xai@5.12.0

## 5.11.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.11.0
- @memberjunction/ai-vectors-pinecone@5.11.0
- @memberjunction/ai-anthropic@5.11.0
- @memberjunction/ai-azure@5.11.0
- @memberjunction/ai-bedrock@5.11.0
- @memberjunction/ai-betty-bot@5.11.0
- @memberjunction/ai-blackforestlabs@5.11.0
- @memberjunction/ai-cerebras@5.11.0
- @memberjunction/ai-cohere@5.11.0
- @memberjunction/ai-elevenlabs@5.11.0
- @memberjunction/ai-fireworks@5.11.0
- @memberjunction/ai-gemini@5.11.0
- @memberjunction/ai-groq@5.11.0
- @memberjunction/ai-heygen@5.11.0
- @memberjunction/ai-lmstudio@5.11.0
- @memberjunction/ai-local-embeddings@5.11.0
- @memberjunction/ai-minimax@5.11.0
- @memberjunction/ai-mistral@5.11.0
- @memberjunction/ai-ollama@5.11.0
- @memberjunction/ai-openai@5.11.0
- @memberjunction/ai-openrouter@5.11.0
- @memberjunction/ai-vertex@5.11.0
- @memberjunction/ai-zhipu@5.11.0
- @memberjunction/ai-xai@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ai-anthropic@5.10.1
- @memberjunction/ai-azure@5.10.1
- @memberjunction/ai-bedrock@5.10.1
- @memberjunction/ai-betty-bot@5.10.1
- @memberjunction/ai-blackforestlabs@5.10.1
- @memberjunction/ai-cerebras@5.10.1
- @memberjunction/ai-cohere@5.10.1
- @memberjunction/ai-elevenlabs@5.10.1
- @memberjunction/ai-fireworks@5.10.1
- @memberjunction/ai-gemini@5.10.1
- @memberjunction/ai-groq@5.10.1
- @memberjunction/ai-heygen@5.10.1
- @memberjunction/ai-lmstudio@5.10.1
- @memberjunction/ai-local-embeddings@5.10.1
- @memberjunction/ai-minimax@5.10.1
- @memberjunction/ai-mistral@5.10.1
- @memberjunction/ai-ollama@5.10.1
- @memberjunction/ai-openai@5.10.1
- @memberjunction/ai-openrouter@5.10.1
- @memberjunction/ai-recommendations-rex@5.10.1
- @memberjunction/ai-vectors-pinecone@5.10.1
- @memberjunction/ai-vertex@5.10.1
- @memberjunction/ai-zhipu@5.10.1
- @memberjunction/ai-xai@5.10.1

## 5.10.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.10.0
- @memberjunction/ai-vectors-pinecone@5.10.0
- @memberjunction/ai-anthropic@5.10.0
- @memberjunction/ai-azure@5.10.0
- @memberjunction/ai-bedrock@5.10.0
- @memberjunction/ai-betty-bot@5.10.0
- @memberjunction/ai-blackforestlabs@5.10.0
- @memberjunction/ai-cerebras@5.10.0
- @memberjunction/ai-cohere@5.10.0
- @memberjunction/ai-elevenlabs@5.10.0
- @memberjunction/ai-fireworks@5.10.0
- @memberjunction/ai-gemini@5.10.0
- @memberjunction/ai-groq@5.10.0
- @memberjunction/ai-heygen@5.10.0
- @memberjunction/ai-lmstudio@5.10.0
- @memberjunction/ai-local-embeddings@5.10.0
- @memberjunction/ai-minimax@5.10.0
- @memberjunction/ai-mistral@5.10.0
- @memberjunction/ai-ollama@5.10.0
- @memberjunction/ai-openai@5.10.0
- @memberjunction/ai-openrouter@5.10.0
- @memberjunction/ai-vertex@5.10.0
- @memberjunction/ai-zhipu@5.10.0
- @memberjunction/ai-xai@5.10.0

## 5.9.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.9.0
- @memberjunction/ai-anthropic@5.9.0
- @memberjunction/ai-azure@5.9.0
- @memberjunction/ai-bedrock@5.9.0
- @memberjunction/ai-betty-bot@5.9.0
- @memberjunction/ai-blackforestlabs@5.9.0
- @memberjunction/ai-cerebras@5.9.0
- @memberjunction/ai-cohere@5.9.0
- @memberjunction/ai-elevenlabs@5.9.0
- @memberjunction/ai-fireworks@5.9.0
- @memberjunction/ai-gemini@5.9.0
- @memberjunction/ai-groq@5.9.0
- @memberjunction/ai-heygen@5.9.0
- @memberjunction/ai-lmstudio@5.9.0
- @memberjunction/ai-local-embeddings@5.9.0
- @memberjunction/ai-minimax@5.9.0
- @memberjunction/ai-mistral@5.9.0
- @memberjunction/ai-ollama@5.9.0
- @memberjunction/ai-openai@5.9.0
- @memberjunction/ai-openrouter@5.9.0
- @memberjunction/ai-vectors-pinecone@5.9.0
- @memberjunction/ai-vertex@5.9.0
- @memberjunction/ai-zhipu@5.9.0
- @memberjunction/ai-xai@5.9.0

## 5.8.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.8.0
- @memberjunction/ai-vectors-pinecone@5.8.0
- @memberjunction/ai-anthropic@5.8.0
- @memberjunction/ai-azure@5.8.0
- @memberjunction/ai-bedrock@5.8.0
- @memberjunction/ai-betty-bot@5.8.0
- @memberjunction/ai-blackforestlabs@5.8.0
- @memberjunction/ai-cerebras@5.8.0
- @memberjunction/ai-cohere@5.8.0
- @memberjunction/ai-elevenlabs@5.8.0
- @memberjunction/ai-fireworks@5.8.0
- @memberjunction/ai-gemini@5.8.0
- @memberjunction/ai-groq@5.8.0
- @memberjunction/ai-heygen@5.8.0
- @memberjunction/ai-lmstudio@5.8.0
- @memberjunction/ai-local-embeddings@5.8.0
- @memberjunction/ai-minimax@5.8.0
- @memberjunction/ai-mistral@5.8.0
- @memberjunction/ai-ollama@5.8.0
- @memberjunction/ai-openai@5.8.0
- @memberjunction/ai-openrouter@5.8.0
- @memberjunction/ai-vertex@5.8.0
- @memberjunction/ai-zhipu@5.8.0
- @memberjunction/ai-xai@5.8.0

## 5.7.0

### Patch Changes

- @memberjunction/ai-anthropic@5.7.0
- @memberjunction/ai-azure@5.7.0
- @memberjunction/ai-bedrock@5.7.0
- @memberjunction/ai-betty-bot@5.7.0
- @memberjunction/ai-blackforestlabs@5.7.0
- @memberjunction/ai-cerebras@5.7.0
- @memberjunction/ai-cohere@5.7.0
- @memberjunction/ai-elevenlabs@5.7.0
- @memberjunction/ai-fireworks@5.7.0
- @memberjunction/ai-gemini@5.7.0
- @memberjunction/ai-groq@5.7.0
- @memberjunction/ai-heygen@5.7.0
- @memberjunction/ai-lmstudio@5.7.0
- @memberjunction/ai-local-embeddings@5.7.0
- @memberjunction/ai-minimax@5.7.0
- @memberjunction/ai-mistral@5.7.0
- @memberjunction/ai-ollama@5.7.0
- @memberjunction/ai-openai@5.7.0
- @memberjunction/ai-openrouter@5.7.0
- @memberjunction/ai-recommendations-rex@5.7.0
- @memberjunction/ai-vertex@5.7.0
- @memberjunction/ai-zhipu@5.7.0
- @memberjunction/ai-xai@5.7.0
- @memberjunction/ai-vectors-pinecone@5.7.0

## 5.6.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.6.0
- @memberjunction/ai-vectors-pinecone@5.6.0
- @memberjunction/ai-anthropic@5.6.0
- @memberjunction/ai-azure@5.6.0
- @memberjunction/ai-bedrock@5.6.0
- @memberjunction/ai-betty-bot@5.6.0
- @memberjunction/ai-blackforestlabs@5.6.0
- @memberjunction/ai-cerebras@5.6.0
- @memberjunction/ai-cohere@5.6.0
- @memberjunction/ai-elevenlabs@5.6.0
- @memberjunction/ai-fireworks@5.6.0
- @memberjunction/ai-gemini@5.6.0
- @memberjunction/ai-groq@5.6.0
- @memberjunction/ai-heygen@5.6.0
- @memberjunction/ai-lmstudio@5.6.0
- @memberjunction/ai-local-embeddings@5.6.0
- @memberjunction/ai-minimax@5.6.0
- @memberjunction/ai-mistral@5.6.0
- @memberjunction/ai-ollama@5.6.0
- @memberjunction/ai-openai@5.6.0
- @memberjunction/ai-openrouter@5.6.0
- @memberjunction/ai-vertex@5.6.0
- @memberjunction/ai-zhipu@5.6.0
- @memberjunction/ai-xai@5.6.0

## 5.5.0

### Patch Changes

- a1648c5: Add MiniMax AI provider package, add MiniMax and Gemini 3.1 Pro models to AI model catalog, fix ng-conversations to prevent client from overwriting server-completed conversation details, and align metadata files with SQL logger output to prevent phantom mj-sync updates
- df2457c: no migration, just small code changes
- Updated dependencies [a1648c5]
- Updated dependencies [df2457c]
  - @memberjunction/ai-minimax@5.5.0
  - @memberjunction/ai-anthropic@5.5.0
  - @memberjunction/ai-azure@5.5.0
  - @memberjunction/ai-bedrock@5.5.0
  - @memberjunction/ai-betty-bot@5.5.0
  - @memberjunction/ai-blackforestlabs@5.5.0
  - @memberjunction/ai-cerebras@5.5.0
  - @memberjunction/ai-cohere@5.5.0
  - @memberjunction/ai-elevenlabs@5.5.0
  - @memberjunction/ai-fireworks@5.5.0
  - @memberjunction/ai-gemini@5.5.0
  - @memberjunction/ai-groq@5.5.0
  - @memberjunction/ai-heygen@5.5.0
  - @memberjunction/ai-lmstudio@5.5.0
  - @memberjunction/ai-local-embeddings@5.5.0
  - @memberjunction/ai-mistral@5.5.0
  - @memberjunction/ai-ollama@5.5.0
  - @memberjunction/ai-openai@5.5.0
  - @memberjunction/ai-openrouter@5.5.0
  - @memberjunction/ai-recommendations-rex@5.5.0
  - @memberjunction/ai-vectors-pinecone@5.5.0
  - @memberjunction/ai-vertex@5.5.0
  - @memberjunction/ai-zhipu@5.5.0
  - @memberjunction/ai-xai@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai-anthropic@5.4.1
- @memberjunction/ai-azure@5.4.1
- @memberjunction/ai-bedrock@5.4.1
- @memberjunction/ai-betty-bot@5.4.1
- @memberjunction/ai-blackforestlabs@5.4.1
- @memberjunction/ai-cerebras@5.4.1
- @memberjunction/ai-cohere@5.4.1
- @memberjunction/ai-elevenlabs@5.4.1
- @memberjunction/ai-fireworks@5.4.1
- @memberjunction/ai-gemini@5.4.1
- @memberjunction/ai-groq@5.4.1
- @memberjunction/ai-heygen@5.4.1
- @memberjunction/ai-lmstudio@5.4.1
- @memberjunction/ai-local-embeddings@5.4.1
- @memberjunction/ai-mistral@5.4.1
- @memberjunction/ai-ollama@5.4.1
- @memberjunction/ai-openai@5.4.1
- @memberjunction/ai-openrouter@5.4.1
- @memberjunction/ai-recommendations-rex@5.4.1
- @memberjunction/ai-vectors-pinecone@5.4.1
- @memberjunction/ai-vertex@5.4.1
- @memberjunction/ai-zhipu@5.4.1
- @memberjunction/ai-xai@5.4.1

## 5.4.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.4.0
- @memberjunction/ai-vectors-pinecone@5.4.0
- @memberjunction/ai-anthropic@5.4.0
- @memberjunction/ai-azure@5.4.0
- @memberjunction/ai-bedrock@5.4.0
- @memberjunction/ai-betty-bot@5.4.0
- @memberjunction/ai-blackforestlabs@5.4.0
- @memberjunction/ai-cerebras@5.4.0
- @memberjunction/ai-cohere@5.4.0
- @memberjunction/ai-elevenlabs@5.4.0
- @memberjunction/ai-fireworks@5.4.0
- @memberjunction/ai-gemini@5.4.0
- @memberjunction/ai-groq@5.4.0
- @memberjunction/ai-heygen@5.4.0
- @memberjunction/ai-lmstudio@5.4.0
- @memberjunction/ai-local-embeddings@5.4.0
- @memberjunction/ai-mistral@5.4.0
- @memberjunction/ai-ollama@5.4.0
- @memberjunction/ai-openai@5.4.0
- @memberjunction/ai-openrouter@5.4.0
- @memberjunction/ai-vertex@5.4.0
- @memberjunction/ai-zhipu@5.4.0
- @memberjunction/ai-xai@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ai-anthropic@5.3.1
- @memberjunction/ai-azure@5.3.1
- @memberjunction/ai-bedrock@5.3.1
- @memberjunction/ai-betty-bot@5.3.1
- @memberjunction/ai-blackforestlabs@5.3.1
- @memberjunction/ai-cerebras@5.3.1
- @memberjunction/ai-cohere@5.3.1
- @memberjunction/ai-elevenlabs@5.3.1
- @memberjunction/ai-fireworks@5.3.1
- @memberjunction/ai-gemini@5.3.1
- @memberjunction/ai-groq@5.3.1
- @memberjunction/ai-heygen@5.3.1
- @memberjunction/ai-lmstudio@5.3.1
- @memberjunction/ai-local-embeddings@5.3.1
- @memberjunction/ai-mistral@5.3.1
- @memberjunction/ai-ollama@5.3.1
- @memberjunction/ai-openai@5.3.1
- @memberjunction/ai-openrouter@5.3.1
- @memberjunction/ai-recommendations-rex@5.3.1
- @memberjunction/ai-vectors-pinecone@5.3.1
- @memberjunction/ai-vertex@5.3.1
- @memberjunction/ai-zhipu@5.3.1
- @memberjunction/ai-xai@5.3.1

## 5.3.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.3.0
- @memberjunction/ai-vectors-pinecone@5.3.0
- @memberjunction/ai-anthropic@5.3.0
- @memberjunction/ai-azure@5.3.0
- @memberjunction/ai-bedrock@5.3.0
- @memberjunction/ai-betty-bot@5.3.0
- @memberjunction/ai-blackforestlabs@5.3.0
- @memberjunction/ai-cerebras@5.3.0
- @memberjunction/ai-cohere@5.3.0
- @memberjunction/ai-elevenlabs@5.3.0
- @memberjunction/ai-fireworks@5.3.0
- @memberjunction/ai-gemini@5.3.0
- @memberjunction/ai-groq@5.3.0
- @memberjunction/ai-heygen@5.3.0
- @memberjunction/ai-lmstudio@5.3.0
- @memberjunction/ai-local-embeddings@5.3.0
- @memberjunction/ai-mistral@5.3.0
- @memberjunction/ai-ollama@5.3.0
- @memberjunction/ai-openai@5.3.0
- @memberjunction/ai-openrouter@5.3.0
- @memberjunction/ai-vertex@5.3.0
- @memberjunction/ai-zhipu@5.3.0
- @memberjunction/ai-xai@5.3.0

## 5.2.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@5.2.0
- @memberjunction/ai-vectors-pinecone@5.2.0
- @memberjunction/ai-anthropic@5.2.0
- @memberjunction/ai-azure@5.2.0
- @memberjunction/ai-bedrock@5.2.0
- @memberjunction/ai-betty-bot@5.2.0
- @memberjunction/ai-blackforestlabs@5.2.0
- @memberjunction/ai-cerebras@5.2.0
- @memberjunction/ai-cohere@5.2.0
- @memberjunction/ai-elevenlabs@5.2.0
- @memberjunction/ai-fireworks@5.2.0
- @memberjunction/ai-gemini@5.2.0
- @memberjunction/ai-groq@5.2.0
- @memberjunction/ai-heygen@5.2.0
- @memberjunction/ai-lmstudio@5.2.0
- @memberjunction/ai-local-embeddings@5.2.0
- @memberjunction/ai-mistral@5.2.0
- @memberjunction/ai-ollama@5.2.0
- @memberjunction/ai-openai@5.2.0
- @memberjunction/ai-openrouter@5.2.0
- @memberjunction/ai-vertex@5.2.0
- @memberjunction/ai-zhipu@5.2.0
- @memberjunction/ai-xai@5.2.0

## 5.1.0

### Patch Changes

- @memberjunction/ai-anthropic@5.1.0
- @memberjunction/ai-azure@5.1.0
- @memberjunction/ai-bedrock@5.1.0
- @memberjunction/ai-betty-bot@5.1.0
- @memberjunction/ai-blackforestlabs@5.1.0
- @memberjunction/ai-cerebras@5.1.0
- @memberjunction/ai-cohere@5.1.0
- @memberjunction/ai-elevenlabs@5.1.0
- @memberjunction/ai-fireworks@5.1.0
- @memberjunction/ai-gemini@5.1.0
- @memberjunction/ai-groq@5.1.0
- @memberjunction/ai-heygen@5.1.0
- @memberjunction/ai-lmstudio@5.1.0
- @memberjunction/ai-local-embeddings@5.1.0
- @memberjunction/ai-mistral@5.1.0
- @memberjunction/ai-ollama@5.1.0
- @memberjunction/ai-openai@5.1.0
- @memberjunction/ai-openrouter@5.1.0
- @memberjunction/ai-recommendations-rex@5.1.0
- @memberjunction/ai-vectors-pinecone@5.1.0
- @memberjunction/ai-vertex@5.1.0
- @memberjunction/ai-zhipu@5.1.0
- @memberjunction/ai-xai@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [4aa1b54]
  - @memberjunction/ai-anthropic@5.0.0
  - @memberjunction/ai-azure@5.0.0
  - @memberjunction/ai-bedrock@5.0.0
  - @memberjunction/ai-betty-bot@5.0.0
  - @memberjunction/ai-blackforestlabs@5.0.0
  - @memberjunction/ai-cerebras@5.0.0
  - @memberjunction/ai-cohere@5.0.0
  - @memberjunction/ai-elevenlabs@5.0.0
  - @memberjunction/ai-fireworks@5.0.0
  - @memberjunction/ai-gemini@5.0.0
  - @memberjunction/ai-groq@5.0.0
  - @memberjunction/ai-heygen@5.0.0
  - @memberjunction/ai-lmstudio@5.0.0
  - @memberjunction/ai-local-embeddings@5.0.0
  - @memberjunction/ai-mistral@5.0.0
  - @memberjunction/ai-ollama@5.0.0
  - @memberjunction/ai-openai@5.0.0
  - @memberjunction/ai-openrouter@5.0.0
  - @memberjunction/ai-recommendations-rex@5.0.0
  - @memberjunction/ai-vectors-pinecone@5.0.0
  - @memberjunction/ai-vertex@5.0.0
  - @memberjunction/ai-zhipu@5.0.0
  - @memberjunction/ai-xai@5.0.0

## 4.4.0

### Patch Changes

- 3bab2cd: Add @memberjunction/ai-zhipu package for Z.AI GLM models including GLM 5 support
- Updated dependencies [3bab2cd]
  - @memberjunction/ai-zhipu@4.4.0
  - @memberjunction/ai-recommendations-rex@4.4.0
  - @memberjunction/ai-vectors-pinecone@4.4.0
  - @memberjunction/ai-anthropic@4.4.0
  - @memberjunction/ai-azure@4.4.0
  - @memberjunction/ai-bedrock@4.4.0
  - @memberjunction/ai-betty-bot@4.4.0
  - @memberjunction/ai-blackforestlabs@4.4.0
  - @memberjunction/ai-cerebras@4.4.0
  - @memberjunction/ai-cohere@4.4.0
  - @memberjunction/ai-elevenlabs@4.4.0
  - @memberjunction/ai-fireworks@4.4.0
  - @memberjunction/ai-gemini@4.4.0
  - @memberjunction/ai-groq@4.4.0
  - @memberjunction/ai-heygen@4.4.0
  - @memberjunction/ai-lmstudio@4.4.0
  - @memberjunction/ai-local-embeddings@4.4.0
  - @memberjunction/ai-mistral@4.4.0
  - @memberjunction/ai-ollama@4.4.0
  - @memberjunction/ai-openai@4.4.0
  - @memberjunction/ai-openrouter@4.4.0
  - @memberjunction/ai-vertex@4.4.0
  - @memberjunction/ai-xai@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ai-anthropic@4.3.1
- @memberjunction/ai-azure@4.3.1
- @memberjunction/ai-bedrock@4.3.1
- @memberjunction/ai-betty-bot@4.3.1
- @memberjunction/ai-blackforestlabs@4.3.1
- @memberjunction/ai-cerebras@4.3.1
- @memberjunction/ai-cohere@4.3.1
- @memberjunction/ai-elevenlabs@4.3.1
- @memberjunction/ai-fireworks@4.3.1
- @memberjunction/ai-gemini@4.3.1
- @memberjunction/ai-groq@4.3.1
- @memberjunction/ai-heygen@4.3.1
- @memberjunction/ai-lmstudio@4.3.1
- @memberjunction/ai-local-embeddings@4.3.1
- @memberjunction/ai-mistral@4.3.1
- @memberjunction/ai-ollama@4.3.1
- @memberjunction/ai-openai@4.3.1
- @memberjunction/ai-openrouter@4.3.1
- @memberjunction/ai-recommendations-rex@4.3.1
- @memberjunction/ai-vectors-pinecone@4.3.1
- @memberjunction/ai-vertex@4.3.1
- @memberjunction/ai-xai@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [7b39671]
  - @memberjunction/ai-local-embeddings@4.3.0
  - @memberjunction/ai-recommendations-rex@4.3.0
  - @memberjunction/ai-vectors-pinecone@4.3.0
  - @memberjunction/ai-anthropic@4.3.0
  - @memberjunction/ai-azure@4.3.0
  - @memberjunction/ai-bedrock@4.3.0
  - @memberjunction/ai-betty-bot@4.3.0
  - @memberjunction/ai-blackforestlabs@4.3.0
  - @memberjunction/ai-cerebras@4.3.0
  - @memberjunction/ai-cohere@4.3.0
  - @memberjunction/ai-elevenlabs@4.3.0
  - @memberjunction/ai-fireworks@4.3.0
  - @memberjunction/ai-gemini@4.3.0
  - @memberjunction/ai-groq@4.3.0
  - @memberjunction/ai-heygen@4.3.0
  - @memberjunction/ai-lmstudio@4.3.0
  - @memberjunction/ai-mistral@4.3.0
  - @memberjunction/ai-ollama@4.3.0
  - @memberjunction/ai-openai@4.3.0
  - @memberjunction/ai-openrouter@4.3.0
  - @memberjunction/ai-vertex@4.3.0
  - @memberjunction/ai-xai@4.3.0

## 4.2.0

### Patch Changes

- @memberjunction/ai-anthropic@4.2.0
- @memberjunction/ai-azure@4.2.0
- @memberjunction/ai-bedrock@4.2.0
- @memberjunction/ai-betty-bot@4.2.0
- @memberjunction/ai-blackforestlabs@4.2.0
- @memberjunction/ai-cerebras@4.2.0
- @memberjunction/ai-cohere@4.2.0
- @memberjunction/ai-elevenlabs@4.2.0
- @memberjunction/ai-fireworks@4.2.0
- @memberjunction/ai-gemini@4.2.0
- @memberjunction/ai-groq@4.2.0
- @memberjunction/ai-heygen@4.2.0
- @memberjunction/ai-lmstudio@4.2.0
- @memberjunction/ai-local-embeddings@4.2.0
- @memberjunction/ai-mistral@4.2.0
- @memberjunction/ai-ollama@4.2.0
- @memberjunction/ai-openai@4.2.0
- @memberjunction/ai-openrouter@4.2.0
- @memberjunction/ai-recommendations-rex@4.2.0
- @memberjunction/ai-vectors-pinecone@4.2.0
- @memberjunction/ai-vertex@4.2.0
- @memberjunction/ai-xai@4.2.0

## 4.1.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@4.1.0
- @memberjunction/ai-vectors-pinecone@4.1.0
- @memberjunction/ai-anthropic@4.1.0
- @memberjunction/ai-azure@4.1.0
- @memberjunction/ai-bedrock@4.1.0
- @memberjunction/ai-betty-bot@4.1.0
- @memberjunction/ai-blackforestlabs@4.1.0
- @memberjunction/ai-cerebras@4.1.0
- @memberjunction/ai-cohere@4.1.0
- @memberjunction/ai-elevenlabs@4.1.0
- @memberjunction/ai-fireworks@4.1.0
- @memberjunction/ai-gemini@4.1.0
- @memberjunction/ai-groq@4.1.0
- @memberjunction/ai-heygen@4.1.0
- @memberjunction/ai-lmstudio@4.1.0
- @memberjunction/ai-local-embeddings@4.1.0
- @memberjunction/ai-mistral@4.1.0
- @memberjunction/ai-ollama@4.1.0
- @memberjunction/ai-openai@4.1.0
- @memberjunction/ai-openrouter@4.1.0
- @memberjunction/ai-vertex@4.1.0
- @memberjunction/ai-xai@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [8366d44]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/ai-anthropic@4.0.0
  - @memberjunction/ai-azure@4.0.0
  - @memberjunction/ai-bedrock@4.0.0
  - @memberjunction/ai-betty-bot@4.0.0
  - @memberjunction/ai-blackforestlabs@4.0.0
  - @memberjunction/ai-cerebras@4.0.0
  - @memberjunction/ai-cohere@4.0.0
  - @memberjunction/ai-elevenlabs@4.0.0
  - @memberjunction/ai-fireworks@4.0.0
  - @memberjunction/ai-gemini@4.0.0
  - @memberjunction/ai-groq@4.0.0
  - @memberjunction/ai-heygen@4.0.0
  - @memberjunction/ai-lmstudio@4.0.0
  - @memberjunction/ai-local-embeddings@4.0.0
  - @memberjunction/ai-mistral@4.0.0
  - @memberjunction/ai-ollama@4.0.0
  - @memberjunction/ai-openai@4.0.0
  - @memberjunction/ai-openrouter@4.0.0
  - @memberjunction/ai-recommendations-rex@4.0.0
  - @memberjunction/ai-vectors-pinecone@4.0.0
  - @memberjunction/ai-vertex@4.0.0
  - @memberjunction/ai-xai@4.0.0

## 3.4.0

### Patch Changes

- d596467: Add Fireworks.ai LLM provider package with Kimi K2.5 model support, fix AI prompts failover bug, and add Jest testing infrastructure
- Updated dependencies [d596467]
  - @memberjunction/ai-fireworks@3.4.0
  - @memberjunction/ai-recommendations-rex@3.4.0
  - @memberjunction/ai-vectors-pinecone@3.4.0
  - @memberjunction/ai-anthropic@3.4.0
  - @memberjunction/ai-azure@3.4.0
  - @memberjunction/ai-bedrock@3.4.0
  - @memberjunction/ai-betty-bot@3.4.0
  - @memberjunction/ai-blackforestlabs@3.4.0
  - @memberjunction/ai-cerebras@3.4.0
  - @memberjunction/ai-cohere@3.4.0
  - @memberjunction/ai-elevenlabs@3.4.0
  - @memberjunction/ai-gemini@3.4.0
  - @memberjunction/ai-groq@3.4.0
  - @memberjunction/ai-heygen@3.4.0
  - @memberjunction/ai-lmstudio@3.4.0
  - @memberjunction/ai-local-embeddings@3.4.0
  - @memberjunction/ai-mistral@3.4.0
  - @memberjunction/ai-ollama@3.4.0
  - @memberjunction/ai-openai@3.4.0
  - @memberjunction/ai-openrouter@3.4.0
  - @memberjunction/ai-vertex@3.4.0
  - @memberjunction/ai-xai@3.4.0

## 3.3.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@3.3.0
- @memberjunction/ai-vectors-pinecone@3.3.0
- @memberjunction/ai-anthropic@3.3.0
- @memberjunction/ai-azure@3.3.0
- @memberjunction/ai-bedrock@3.3.0
- @memberjunction/ai-betty-bot@3.3.0
- @memberjunction/ai-blackforestlabs@3.3.0
- @memberjunction/ai-cerebras@3.3.0
- @memberjunction/ai-cohere@3.3.0
- @memberjunction/ai-elevenlabs@3.3.0
- @memberjunction/ai-gemini@3.3.0
- @memberjunction/ai-groq@3.3.0
- @memberjunction/ai-heygen@3.3.0
- @memberjunction/ai-lmstudio@3.3.0
- @memberjunction/ai-local-embeddings@3.3.0
- @memberjunction/ai-mistral@3.3.0
- @memberjunction/ai-ollama@3.3.0
- @memberjunction/ai-openai@3.3.0
- @memberjunction/ai-openrouter@3.3.0
- @memberjunction/ai-vertex@3.3.0
- @memberjunction/ai-xai@3.3.0

## 3.2.0

### Patch Changes

- Updated dependencies [cbd2714]
  - @memberjunction/ai-gemini@3.2.0
  - @memberjunction/ai-recommendations-rex@3.2.0
  - @memberjunction/ai-vertex@3.2.0
  - @memberjunction/ai-vectors-pinecone@3.2.0
  - @memberjunction/ai-anthropic@3.2.0
  - @memberjunction/ai-azure@3.2.0
  - @memberjunction/ai-bedrock@3.2.0
  - @memberjunction/ai-betty-bot@3.2.0
  - @memberjunction/ai-blackforestlabs@3.2.0
  - @memberjunction/ai-cerebras@3.2.0
  - @memberjunction/ai-elevenlabs@3.2.0
  - @memberjunction/ai-groq@3.2.0
  - @memberjunction/ai-heygen@3.2.0
  - @memberjunction/ai-lmstudio@3.2.0
  - @memberjunction/ai-local-embeddings@3.2.0
  - @memberjunction/ai-mistral@3.2.0
  - @memberjunction/ai-ollama@3.2.0
  - @memberjunction/ai-openai@3.2.0
  - @memberjunction/ai-openrouter@3.2.0
  - @memberjunction/ai-xai@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ai-anthropic@3.1.1
- @memberjunction/ai-azure@3.1.1
- @memberjunction/ai-bedrock@3.1.1
- @memberjunction/ai-betty-bot@3.1.1
- @memberjunction/ai-blackforestlabs@3.1.1
- @memberjunction/ai-cerebras@3.1.1
- @memberjunction/ai-elevenlabs@3.1.1
- @memberjunction/ai-gemini@3.1.1
- @memberjunction/ai-groq@3.1.1
- @memberjunction/ai-heygen@3.1.1
- @memberjunction/ai-lmstudio@3.1.1
- @memberjunction/ai-local-embeddings@3.1.1
- @memberjunction/ai-mistral@3.1.1
- @memberjunction/ai-ollama@3.1.1
- @memberjunction/ai-openai@3.1.1
- @memberjunction/ai-openrouter@3.1.1
- @memberjunction/ai-recommendations-rex@3.1.1
- @memberjunction/ai-vectors-pinecone@3.1.1
- @memberjunction/ai-vertex@3.1.1
- @memberjunction/ai-xai@3.1.1

## 3.0.0

### Patch Changes

- @memberjunction/ai-anthropic@3.0.0
- @memberjunction/ai-azure@3.0.0
- @memberjunction/ai-bedrock@3.0.0
- @memberjunction/ai-betty-bot@3.0.0
- @memberjunction/ai-cerebras@3.0.0
- @memberjunction/ai-elevenlabs@3.0.0
- @memberjunction/ai-gemini@3.0.0
- @memberjunction/ai-groq@3.0.0
- @memberjunction/ai-heygen@3.0.0
- @memberjunction/ai-lmstudio@3.0.0
- @memberjunction/ai-local-embeddings@3.0.0
- @memberjunction/ai-mistral@3.0.0
- @memberjunction/ai-ollama@3.0.0
- @memberjunction/ai-openai@3.0.0
- @memberjunction/ai-openrouter@3.0.0
- @memberjunction/ai-recommendations-rex@3.0.0
- @memberjunction/ai-vectors-pinecone@3.0.0
- @memberjunction/ai-vertex@3.0.0
- @memberjunction/ai-xai@3.0.0

## 2.133.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@2.133.0
- @memberjunction/ai-vectors-pinecone@2.133.0
- @memberjunction/ai-anthropic@2.133.0
- @memberjunction/ai-azure@2.133.0
- @memberjunction/ai-bedrock@2.133.0
- @memberjunction/ai-betty-bot@2.133.0
- @memberjunction/ai-cerebras@2.133.0
- @memberjunction/ai-elevenlabs@2.133.0
- @memberjunction/ai-gemini@2.133.0
- @memberjunction/ai-groq@2.133.0
- @memberjunction/ai-heygen@2.133.0
- @memberjunction/ai-lmstudio@2.133.0
- @memberjunction/ai-local-embeddings@2.133.0
- @memberjunction/ai-mistral@2.133.0
- @memberjunction/ai-ollama@2.133.0
- @memberjunction/ai-openai@2.133.0
- @memberjunction/ai-openrouter@2.133.0
- @memberjunction/ai-vertex@2.133.0
- @memberjunction/ai-xai@2.133.0

## 2.132.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@2.132.0
- @memberjunction/ai-vectors-pinecone@2.132.0
- @memberjunction/ai-anthropic@2.132.0
- @memberjunction/ai-azure@2.132.0
- @memberjunction/ai-bedrock@2.132.0
- @memberjunction/ai-betty-bot@2.132.0
- @memberjunction/ai-cerebras@2.132.0
- @memberjunction/ai-elevenlabs@2.132.0
- @memberjunction/ai-gemini@2.132.0
- @memberjunction/ai-groq@2.132.0
- @memberjunction/ai-heygen@2.132.0
- @memberjunction/ai-lmstudio@2.132.0
- @memberjunction/ai-local-embeddings@2.132.0
- @memberjunction/ai-mistral@2.132.0
- @memberjunction/ai-ollama@2.132.0
- @memberjunction/ai-openai@2.132.0
- @memberjunction/ai-openrouter@2.132.0
- @memberjunction/ai-vertex@2.132.0
- @memberjunction/ai-xai@2.132.0

## 2.131.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@2.131.0
- @memberjunction/ai-vectors-pinecone@2.131.0
- @memberjunction/ai-anthropic@2.131.0
- @memberjunction/ai-azure@2.131.0
- @memberjunction/ai-bedrock@2.131.0
- @memberjunction/ai-betty-bot@2.131.0
- @memberjunction/ai-cerebras@2.131.0
- @memberjunction/ai-elevenlabs@2.131.0
- @memberjunction/ai-gemini@2.131.0
- @memberjunction/ai-groq@2.131.0
- @memberjunction/ai-heygen@2.131.0
- @memberjunction/ai-lmstudio@2.131.0
- @memberjunction/ai-local-embeddings@2.131.0
- @memberjunction/ai-mistral@2.131.0
- @memberjunction/ai-ollama@2.131.0
- @memberjunction/ai-openai@2.131.0
- @memberjunction/ai-openrouter@2.131.0
- @memberjunction/ai-vertex@2.131.0
- @memberjunction/ai-xai@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ai-anthropic@2.130.1
- @memberjunction/ai-azure@2.130.1
- @memberjunction/ai-bedrock@2.130.1
- @memberjunction/ai-betty-bot@2.130.1
- @memberjunction/ai-cerebras@2.130.1
- @memberjunction/ai-elevenlabs@2.130.1
- @memberjunction/ai-gemini@2.130.1
- @memberjunction/ai-groq@2.130.1
- @memberjunction/ai-heygen@2.130.1
- @memberjunction/ai-lmstudio@2.130.1
- @memberjunction/ai-local-embeddings@2.130.1
- @memberjunction/ai-mistral@2.130.1
- @memberjunction/ai-ollama@2.130.1
- @memberjunction/ai-openai@2.130.1
- @memberjunction/ai-openrouter@2.130.1
- @memberjunction/ai-recommendations-rex@2.130.1
- @memberjunction/ai-vectors-pinecone@2.130.1
- @memberjunction/ai-vertex@2.130.1
- @memberjunction/ai-xai@2.130.1

## 2.130.0

### Minor Changes

- 83ae347: migrations

### Patch Changes

- Updated dependencies [83ae347]
  - @memberjunction/ai-anthropic@2.130.0
  - @memberjunction/ai-azure@2.130.0
  - @memberjunction/ai-bedrock@2.130.0
  - @memberjunction/ai-betty-bot@2.130.0
  - @memberjunction/ai-cerebras@2.130.0
  - @memberjunction/ai-elevenlabs@2.130.0
  - @memberjunction/ai-gemini@2.130.0
  - @memberjunction/ai-groq@2.130.0
  - @memberjunction/ai-heygen@2.130.0
  - @memberjunction/ai-lmstudio@2.130.0
  - @memberjunction/ai-local-embeddings@2.130.0
  - @memberjunction/ai-mistral@2.130.0
  - @memberjunction/ai-ollama@2.130.0
  - @memberjunction/ai-openai@2.130.0
  - @memberjunction/ai-openrouter@2.130.0
  - @memberjunction/ai-recommendations-rex@2.130.0
  - @memberjunction/ai-vertex@2.130.0
  - @memberjunction/ai-xai@2.130.0
  - @memberjunction/ai-vectors-pinecone@2.130.0

## 2.129.0

### Minor Changes

- c7e38aa: migration

### Patch Changes

- 7a39231: Add Vertex AI provider with Google GenAI SDK integration, resolve database connection timeout, and improve conversation UI
- Updated dependencies [c7e38aa]
- Updated dependencies [7a39231]
  - @memberjunction/ai-anthropic@2.129.0
  - @memberjunction/ai-azure@2.129.0
  - @memberjunction/ai-bedrock@2.129.0
  - @memberjunction/ai-betty-bot@2.129.0
  - @memberjunction/ai-openai@2.129.0
  - @memberjunction/ai-vectors-pinecone@2.129.0
  - @memberjunction/ai-vertex@2.129.0
  - @memberjunction/ai-recommendations-rex@2.129.0
  - @memberjunction/ai-cerebras@2.129.0
  - @memberjunction/ai-elevenlabs@2.129.0
  - @memberjunction/ai-gemini@2.129.0
  - @memberjunction/ai-groq@2.129.0
  - @memberjunction/ai-heygen@2.129.0
  - @memberjunction/ai-lmstudio@2.129.0
  - @memberjunction/ai-local-embeddings@2.129.0
  - @memberjunction/ai-mistral@2.129.0
  - @memberjunction/ai-ollama@2.129.0
  - @memberjunction/ai-openrouter@2.129.0
  - @memberjunction/ai-xai@2.129.0

## 2.128.0

### Minor Changes

- 5f70858: migration

### Patch Changes

- Updated dependencies [0863f85]
  - @memberjunction/ai-gemini@2.128.0
  - @memberjunction/ai-recommendations-rex@2.128.0
  - @memberjunction/ai-vectors-pinecone@2.128.0
  - @memberjunction/ai-anthropic@2.128.0
  - @memberjunction/ai-azure@2.128.0
  - @memberjunction/ai-bedrock@2.128.0
  - @memberjunction/ai-betty-bot@2.128.0
  - @memberjunction/ai-cerebras@2.128.0
  - @memberjunction/ai-elevenlabs@2.128.0
  - @memberjunction/ai-groq@2.128.0
  - @memberjunction/ai-heygen@2.128.0
  - @memberjunction/ai-lmstudio@2.128.0
  - @memberjunction/ai-local-embeddings@2.128.0
  - @memberjunction/ai-mistral@2.128.0
  - @memberjunction/ai-ollama@2.128.0
  - @memberjunction/ai-openai@2.128.0
  - @memberjunction/ai-openrouter@2.128.0
  - @memberjunction/ai-vertex@2.128.0
  - @memberjunction/ai-xai@2.128.0

## 2.127.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@2.127.0
- @memberjunction/ai-vectors-pinecone@2.127.0
- @memberjunction/ai-anthropic@2.127.0
- @memberjunction/ai-azure@2.127.0
- @memberjunction/ai-bedrock@2.127.0
- @memberjunction/ai-betty-bot@2.127.0
- @memberjunction/ai-cerebras@2.127.0
- @memberjunction/ai-elevenlabs@2.127.0
- @memberjunction/ai-gemini@2.127.0
- @memberjunction/ai-groq@2.127.0
- @memberjunction/ai-heygen@2.127.0
- @memberjunction/ai-lmstudio@2.127.0
- @memberjunction/ai-local-embeddings@2.127.0
- @memberjunction/ai-mistral@2.127.0
- @memberjunction/ai-ollama@2.127.0
- @memberjunction/ai-openai@2.127.0
- @memberjunction/ai-openrouter@2.127.0
- @memberjunction/ai-vertex@2.127.0
- @memberjunction/ai-xai@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ai-anthropic@2.126.1
- @memberjunction/ai-azure@2.126.1
- @memberjunction/ai-bedrock@2.126.1
- @memberjunction/ai-betty-bot@2.126.1
- @memberjunction/ai-cerebras@2.126.1
- @memberjunction/ai-elevenlabs@2.126.1
- @memberjunction/ai-gemini@2.126.1
- @memberjunction/ai-groq@2.126.1
- @memberjunction/ai-heygen@2.126.1
- @memberjunction/ai-lmstudio@2.126.1
- @memberjunction/ai-local-embeddings@2.126.1
- @memberjunction/ai-mistral@2.126.1
- @memberjunction/ai-ollama@2.126.1
- @memberjunction/ai-openai@2.126.1
- @memberjunction/ai-openrouter@2.126.1
- @memberjunction/ai-recommendations-rex@2.126.1
- @memberjunction/ai-vectors-pinecone@2.126.1
- @memberjunction/ai-vertex@2.126.1
- @memberjunction/ai-xai@2.126.1

## 2.126.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@2.126.0
- @memberjunction/ai-vectors-pinecone@2.126.0
- @memberjunction/ai-anthropic@2.126.0
- @memberjunction/ai-azure@2.126.0
- @memberjunction/ai-bedrock@2.126.0
- @memberjunction/ai-betty-bot@2.126.0
- @memberjunction/ai-cerebras@2.126.0
- @memberjunction/ai-elevenlabs@2.126.0
- @memberjunction/ai-gemini@2.126.0
- @memberjunction/ai-groq@2.126.0
- @memberjunction/ai-heygen@2.126.0
- @memberjunction/ai-lmstudio@2.126.0
- @memberjunction/ai-local-embeddings@2.126.0
- @memberjunction/ai-mistral@2.126.0
- @memberjunction/ai-ollama@2.126.0
- @memberjunction/ai-openai@2.126.0
- @memberjunction/ai-openrouter@2.126.0
- @memberjunction/ai-vertex@2.126.0
- @memberjunction/ai-xai@2.126.0

## 2.125.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@2.125.0
- @memberjunction/ai-vectors-pinecone@2.125.0
- @memberjunction/ai-anthropic@2.125.0
- @memberjunction/ai-azure@2.125.0
- @memberjunction/ai-bedrock@2.125.0
- @memberjunction/ai-betty-bot@2.125.0
- @memberjunction/ai-cerebras@2.125.0
- @memberjunction/ai-elevenlabs@2.125.0
- @memberjunction/ai-gemini@2.125.0
- @memberjunction/ai-groq@2.125.0
- @memberjunction/ai-heygen@2.125.0
- @memberjunction/ai-lmstudio@2.125.0
- @memberjunction/ai-local-embeddings@2.125.0
- @memberjunction/ai-mistral@2.125.0
- @memberjunction/ai-ollama@2.125.0
- @memberjunction/ai-openai@2.125.0
- @memberjunction/ai-openrouter@2.125.0
- @memberjunction/ai-vertex@2.125.0
- @memberjunction/ai-xai@2.125.0

## 2.124.0

### Patch Changes

- @memberjunction/ai-recommendations-rex@2.124.0
- @memberjunction/ai-vectors-pinecone@2.124.0
- @memberjunction/ai-anthropic@2.124.0
- @memberjunction/ai-azure@2.124.0
- @memberjunction/ai-bedrock@2.124.0
- @memberjunction/ai-betty-bot@2.124.0
- @memberjunction/ai-cerebras@2.124.0
- @memberjunction/ai-elevenlabs@2.124.0
- @memberjunction/ai-gemini@2.124.0
- @memberjunction/ai-groq@2.124.0
- @memberjunction/ai-heygen@2.124.0
- @memberjunction/ai-lmstudio@2.124.0
- @memberjunction/ai-local-embeddings@2.124.0
- @memberjunction/ai-mistral@2.124.0
- @memberjunction/ai-ollama@2.124.0
- @memberjunction/ai-openai@2.124.0
- @memberjunction/ai-openrouter@2.124.0
- @memberjunction/ai-vertex@2.124.0
- @memberjunction/ai-xai@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ai-anthropic@2.123.1
- @memberjunction/ai-azure@2.123.1
- @memberjunction/ai-bedrock@2.123.1
- @memberjunction/ai-betty-bot@2.123.1
- @memberjunction/ai-cerebras@2.123.1
- @memberjunction/ai-elevenlabs@2.123.1
- @memberjunction/ai-gemini@2.123.1
- @memberjunction/ai-groq@2.123.1
- @memberjunction/ai-heygen@2.123.1
- @memberjunction/ai-lmstudio@2.123.1
- @memberjunction/ai-local-embeddings@2.123.1
- @memberjunction/ai-mistral@2.123.1
- @memberjunction/ai-ollama@2.123.1
- @memberjunction/ai-openai@2.123.1
- @memberjunction/ai-openrouter@2.123.1
- @memberjunction/ai-recommendations-rex@2.123.1
- @memberjunction/ai-vectors-pinecone@2.123.1
- @memberjunction/ai-vertex@2.123.1
- @memberjunction/ai-xai@2.123.1

## 2.123.0

### Patch Changes

- @memberjunction/ai-vectors-pinecone@2.123.0
- @memberjunction/ai-anthropic@2.123.0
- @memberjunction/ai-azure@2.123.0
- @memberjunction/ai-bedrock@2.123.0
- @memberjunction/ai-betty-bot@2.123.0
- @memberjunction/ai-cerebras@2.123.0
- @memberjunction/ai-elevenlabs@2.123.0
- @memberjunction/ai-gemini@2.123.0
- @memberjunction/ai-groq@2.123.0
- @memberjunction/ai-heygen@2.123.0
- @memberjunction/ai-lmstudio@2.123.0
- @memberjunction/ai-local-embeddings@2.123.0
- @memberjunction/ai-mistral@2.123.0
- @memberjunction/ai-ollama@2.123.0
- @memberjunction/ai-openai@2.123.0
- @memberjunction/ai-openrouter@2.123.0
- @memberjunction/ai-recommendations-rex@2.123.0
- @memberjunction/ai-vertex@2.123.0
- @memberjunction/ai-xai@2.123.0

## 2.122.2

### Patch Changes

- Updated dependencies [81f0c44]
  - @memberjunction/ai-heygen@2.122.2
  - @memberjunction/ai-recommendations-rex@2.122.2
  - @memberjunction/ai-vectors-pinecone@2.122.2
  - @memberjunction/ai-anthropic@2.122.2
  - @memberjunction/ai-azure@2.122.2
  - @memberjunction/ai-bedrock@2.122.2
  - @memberjunction/ai-betty-bot@2.122.2
  - @memberjunction/ai-cerebras@2.122.2
  - @memberjunction/ai-elevenlabs@2.122.2
  - @memberjunction/ai-gemini@2.122.2
  - @memberjunction/ai-groq@2.122.2
  - @memberjunction/ai-lmstudio@2.122.2
  - @memberjunction/ai-local-embeddings@2.122.2
  - @memberjunction/ai-mistral@2.122.2
  - @memberjunction/ai-ollama@2.122.2
  - @memberjunction/ai-openai@2.122.2
  - @memberjunction/ai-openrouter@2.122.2
  - @memberjunction/ai-vertex@2.122.2
  - @memberjunction/ai-xai@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ai-anthropic@2.122.1
- @memberjunction/ai-cerebras@2.122.1
- @memberjunction/ai-groq@2.122.1
- @memberjunction/ai-lmstudio@2.122.1
- @memberjunction/ai-local-embeddings@2.122.1
- @memberjunction/ai-mistral@2.122.1
- @memberjunction/ai-ollama@2.122.1
- @memberjunction/ai-openai@2.122.1
- @memberjunction/ai-openrouter@2.122.1
- @memberjunction/ai-xai@2.122.1

## 2.122.0

### Patch Changes

- Updated dependencies [6e65496]
  - @memberjunction/ai-anthropic@2.122.0
  - @memberjunction/ai-openai@2.122.0
  - @memberjunction/ai-openrouter@2.122.0
  - @memberjunction/ai-xai@2.122.0
  - @memberjunction/ai-cerebras@2.122.0
  - @memberjunction/ai-groq@2.122.0
  - @memberjunction/ai-lmstudio@2.122.0
  - @memberjunction/ai-local-embeddings@2.122.0
  - @memberjunction/ai-mistral@2.122.0
  - @memberjunction/ai-ollama@2.122.0

## 2.121.0

### Patch Changes

- @memberjunction/ai-anthropic@2.121.0
- @memberjunction/ai-cerebras@2.121.0
- @memberjunction/ai-groq@2.121.0
- @memberjunction/ai-lmstudio@2.121.0
- @memberjunction/ai-local-embeddings@2.121.0
- @memberjunction/ai-mistral@2.121.0
- @memberjunction/ai-ollama@2.121.0
- @memberjunction/ai-openai@2.121.0
- @memberjunction/ai-openrouter@2.121.0
- @memberjunction/ai-xai@2.121.0

## 2.120.0

### Patch Changes

- @memberjunction/ai-anthropic@2.120.0
- @memberjunction/ai-cerebras@2.120.0
- @memberjunction/ai-groq@2.120.0
- @memberjunction/ai-lmstudio@2.120.0
- @memberjunction/ai-local-embeddings@2.120.0
- @memberjunction/ai-mistral@2.120.0
- @memberjunction/ai-ollama@2.120.0
- @memberjunction/ai-openai@2.120.0
- @memberjunction/ai-openrouter@2.120.0
- @memberjunction/ai-xai@2.120.0

## 2.119.0

### Patch Changes

- @memberjunction/ai-anthropic@2.119.0
- @memberjunction/ai-cerebras@2.119.0
- @memberjunction/ai-groq@2.119.0
- @memberjunction/ai-lmstudio@2.119.0
- @memberjunction/ai-local-embeddings@2.119.0
- @memberjunction/ai-mistral@2.119.0
- @memberjunction/ai-ollama@2.119.0
- @memberjunction/ai-openai@2.119.0
- @memberjunction/ai-openrouter@2.119.0
- @memberjunction/ai-xai@2.119.0

## 2.118.0

### Patch Changes

- @memberjunction/ai-anthropic@2.118.0
- @memberjunction/ai-cerebras@2.118.0
- @memberjunction/ai-groq@2.118.0
- @memberjunction/ai-lmstudio@2.118.0
- @memberjunction/ai-local-embeddings@2.118.0
- @memberjunction/ai-mistral@2.118.0
- @memberjunction/ai-ollama@2.118.0
- @memberjunction/ai-openai@2.118.0
- @memberjunction/ai-openrouter@2.118.0
- @memberjunction/ai-xai@2.118.0

## 2.117.0

### Patch Changes

- @memberjunction/ai-anthropic@2.117.0
- @memberjunction/ai-cerebras@2.117.0
- @memberjunction/ai-groq@2.117.0
- @memberjunction/ai-lmstudio@2.117.0
- @memberjunction/ai-local-embeddings@2.117.0
- @memberjunction/ai-mistral@2.117.0
- @memberjunction/ai-ollama@2.117.0
- @memberjunction/ai-openai@2.117.0
- @memberjunction/ai-openrouter@2.117.0
- @memberjunction/ai-xai@2.117.0

## 2.116.0

### Patch Changes

- @memberjunction/ai-anthropic@2.116.0
- @memberjunction/ai-cerebras@2.116.0
- @memberjunction/ai-groq@2.116.0
- @memberjunction/ai-lmstudio@2.116.0
- @memberjunction/ai-local-embeddings@2.116.0
- @memberjunction/ai-mistral@2.116.0
- @memberjunction/ai-ollama@2.116.0
- @memberjunction/ai-openai@2.116.0
- @memberjunction/ai-openrouter@2.116.0
- @memberjunction/ai-xai@2.116.0

## 2.115.0

### Patch Changes

- @memberjunction/ai-anthropic@2.115.0
- @memberjunction/ai-cerebras@2.115.0
- @memberjunction/ai-groq@2.115.0
- @memberjunction/ai-lmstudio@2.115.0
- @memberjunction/ai-local-embeddings@2.115.0
- @memberjunction/ai-mistral@2.115.0
- @memberjunction/ai-ollama@2.115.0
- @memberjunction/ai-openai@2.115.0
- @memberjunction/ai-openrouter@2.115.0
- @memberjunction/ai-xai@2.115.0

## 2.114.0

### Patch Changes

- @memberjunction/ai-anthropic@2.114.0
- @memberjunction/ai-cerebras@2.114.0
- @memberjunction/ai-groq@2.114.0
- @memberjunction/ai-lmstudio@2.114.0
- @memberjunction/ai-local-embeddings@2.114.0
- @memberjunction/ai-mistral@2.114.0
- @memberjunction/ai-ollama@2.114.0
- @memberjunction/ai-openai@2.114.0
- @memberjunction/ai-openrouter@2.114.0
- @memberjunction/ai-xai@2.114.0

## 2.113.2

### Patch Changes

- @memberjunction/ai-anthropic@2.113.2
- @memberjunction/ai-cerebras@2.113.2
- @memberjunction/ai-groq@2.113.2
- @memberjunction/ai-lmstudio@2.113.2
- @memberjunction/ai-local-embeddings@2.113.2
- @memberjunction/ai-mistral@2.113.2
- @memberjunction/ai-ollama@2.113.2
- @memberjunction/ai-openai@2.113.2
- @memberjunction/ai-openrouter@2.113.2
- @memberjunction/ai-xai@2.113.2

## 2.112.0

### Patch Changes

- @memberjunction/ai-anthropic@2.112.0
- @memberjunction/ai-cerebras@2.112.0
- @memberjunction/ai-groq@2.112.0
- @memberjunction/ai-lmstudio@2.112.0
- @memberjunction/ai-local-embeddings@2.112.0
- @memberjunction/ai-mistral@2.112.0
- @memberjunction/ai-ollama@2.112.0
- @memberjunction/ai-openai@2.112.0
- @memberjunction/ai-openrouter@2.112.0
- @memberjunction/ai-xai@2.112.0

## 2.110.1

### Patch Changes

- @memberjunction/ai-anthropic@2.110.1
- @memberjunction/ai-cerebras@2.110.1
- @memberjunction/ai-groq@2.110.1
- @memberjunction/ai-lmstudio@2.110.1
- @memberjunction/ai-local-embeddings@2.110.1
- @memberjunction/ai-mistral@2.110.1
- @memberjunction/ai-ollama@2.110.1
- @memberjunction/ai-openai@2.110.1
- @memberjunction/ai-openrouter@2.110.1
- @memberjunction/ai-xai@2.110.1

## 2.110.0

### Patch Changes

- @memberjunction/ai-anthropic@2.110.0
- @memberjunction/ai-cerebras@2.110.0
- @memberjunction/ai-groq@2.110.0
- @memberjunction/ai-lmstudio@2.110.0
- @memberjunction/ai-local-embeddings@2.110.0
- @memberjunction/ai-mistral@2.110.0
- @memberjunction/ai-ollama@2.110.0
- @memberjunction/ai-openai@2.110.0
- @memberjunction/ai-openrouter@2.110.0
- @memberjunction/ai-xai@2.110.0

## 2.109.0

### Patch Changes

- @memberjunction/ai-anthropic@2.109.0
- @memberjunction/ai-cerebras@2.109.0
- @memberjunction/ai-groq@2.109.0
- @memberjunction/ai-lmstudio@2.109.0
- @memberjunction/ai-local-embeddings@2.109.0
- @memberjunction/ai-mistral@2.109.0
- @memberjunction/ai-ollama@2.109.0
- @memberjunction/ai-openai@2.109.0
- @memberjunction/ai-openrouter@2.109.0
- @memberjunction/ai-xai@2.109.0

## 2.108.0

### Patch Changes

- @memberjunction/ai-anthropic@2.108.0
- @memberjunction/ai-cerebras@2.108.0
- @memberjunction/ai-groq@2.108.0
- @memberjunction/ai-lmstudio@2.108.0
- @memberjunction/ai-local-embeddings@2.108.0
- @memberjunction/ai-mistral@2.108.0
- @memberjunction/ai-ollama@2.108.0
- @memberjunction/ai-openai@2.108.0
- @memberjunction/ai-openrouter@2.108.0
- @memberjunction/ai-xai@2.108.0

## 2.107.0

### Patch Changes

- @memberjunction/ai-anthropic@2.107.0
- @memberjunction/ai-cerebras@2.107.0
- @memberjunction/ai-groq@2.107.0
- @memberjunction/ai-lmstudio@2.107.0
- @memberjunction/ai-local-embeddings@2.107.0
- @memberjunction/ai-mistral@2.107.0
- @memberjunction/ai-ollama@2.107.0
- @memberjunction/ai-openai@2.107.0
- @memberjunction/ai-openrouter@2.107.0
- @memberjunction/ai-xai@2.107.0

## 2.106.0

### Patch Changes

- @memberjunction/ai-anthropic@2.106.0
- @memberjunction/ai-cerebras@2.106.0
- @memberjunction/ai-groq@2.106.0
- @memberjunction/ai-lmstudio@2.106.0
- @memberjunction/ai-local-embeddings@2.106.0
- @memberjunction/ai-mistral@2.106.0
- @memberjunction/ai-ollama@2.106.0
- @memberjunction/ai-openai@2.106.0
- @memberjunction/ai-openrouter@2.106.0
- @memberjunction/ai-xai@2.106.0

## 2.105.0

### Patch Changes

- 9b67e0c: This release addresses critical stability issues across build processes, runtime execution, and AI model management in the MemberJunction platform. The changes focus on three main areas: production build reliability, database migration consistency, and intelligent AI error handling.

  Resolved critical issues where Angular production builds with optimization enabled would remove essential classes through aggressive tree-shaking. Moved `TemplateEntityExtended` to `@memberjunction/core-entities` and created new `@memberjunction/ai-provider-bundle` package to centralize AI provider loading while maintaining clean separation between core infrastructure and provider implementations. Added `LoadEntityCommunicationsEngineClient()` calls to prevent removal of inherited singleton methods. These changes prevent runtime errors in production deployments where previously registered classes would become inaccessible, while improving architectural separation of concerns.

  Enhanced CodeGen SQL generation to use `IF OBJECT_ID()` patterns instead of `DROP ... IF EXISTS` syntax, fixing silent failures with Flyway placeholder substitution. Improved validator generation to properly handle nullable fields and correctly set `result.Success` status. Centralized GraphQL type name generation using schema-aware naming (`{schema}_{basetable}_`) to eliminate type collisions between entities with identical base table names across different schemas. These changes ensure reliable database migrations and prevent recurring cascade delete regressions.

  Implemented sophisticated error classification with new `NoCredit` error type for billing failures, message-first error detection, and permissive failover for 403 errors. Added hierarchical configuration-aware failover that respects configuration boundaries (Production vs Development models) while maintaining candidate list caching for performance. Enhanced error analysis to properly classify credit/quota issues and enable appropriate failover behavior.

  Improved model selection caching by checking all candidates for valid API keys instead of stopping at first match, ensuring retry logic has access to complete list of viable model/vendor combinations. Added `extractValidCandidates()` method to `AIModelSelectionInfo` class and `buildCandidatesFromSelectionInfo()` helper to properly reconstruct candidate lists from selection metadata during hierarchical template execution.

  Enhanced error-based retry and failover with intelligent handling for authentication and rate limit errors. Authentication errors now trigger vendor-level filtering (excluding all models from vendors with invalid API keys) and immediate failover to different vendors. Rate limit errors now retry the same model/vendor using configurable `MaxRetries` (default: 3) with backoff delay based on `RetryStrategy` (Fixed/Linear/Exponential) before failing over. Improved log messages with human-readable formatting showing model/vendor names, time in seconds, and clear status indicators. Fixed MJCLI sync commands to properly propagate exit codes for CI/CD integration.
  - @memberjunction/ai-anthropic@2.105.0
  - @memberjunction/ai-cerebras@2.105.0
  - @memberjunction/ai-groq@2.105.0
  - @memberjunction/ai-lmstudio@2.105.0
  - @memberjunction/ai-local-embeddings@2.105.0
  - @memberjunction/ai-mistral@2.105.0
  - @memberjunction/ai-ollama@2.105.0
  - @memberjunction/ai-openai@2.105.0
  - @memberjunction/ai-openrouter@2.105.0
  - @memberjunction/ai-xai@2.105.0
