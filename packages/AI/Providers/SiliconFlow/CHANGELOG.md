# @memberjunction/ai-siliconflow

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [0fc1764]
- Updated dependencies [ff750f8]
- Updated dependencies [84c62db]
  - @memberjunction/ai-openai@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/ai@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- Updated dependencies [d0ba4d4]
- Updated dependencies [7e0a44c]
- Updated dependencies [e778978]
- Updated dependencies [60cb5c3]
- Updated dependencies [077e75d]
- Updated dependencies [37c534b]
- Updated dependencies [40bc8ae]
- Updated dependencies [f185101]
- Updated dependencies [bdff0b8]
- Updated dependencies [4af179c]
- Updated dependencies [71607a5]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [5ff32e5]
- Updated dependencies [f860b76]
- Updated dependencies [fd45e9d]
- Updated dependencies [64b76a9]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [a9aeb09]
- Updated dependencies [0d53669]
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ai@6.3.0-edge.8
  - @memberjunction/ai-openai@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [1e799b1]
- Updated dependencies [19cfc3a]
- Updated dependencies [6866395]
- Updated dependencies [15b8d88]
- Updated dependencies [f122ec3]
  - @memberjunction/ai@6.3.0-edge.7
  - @memberjunction/ai-openai@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [e8f3172]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [57a3e8c]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [83a7e6a]
  - @memberjunction/ai@6.3.0-edge.6
  - @memberjunction/ai-openai@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [0d6674c]
- Updated dependencies [7bb2acf]
- Updated dependencies [30e7f45]
- Updated dependencies [7ef1ce4]
- Updated dependencies [7ba0ca6]
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/ai@6.3.0-edge.5
  - @memberjunction/ai-openai@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- Updated dependencies [23f0b1d]
- Updated dependencies [0a2afc0]
- Updated dependencies [a116cdc]
- Updated dependencies [8c7acb8]
- Updated dependencies [590017c]
  - @memberjunction/ai@6.3.0-edge.4
  - @memberjunction/ai-openai@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [1be3deb]
- Updated dependencies [09041a8]
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/ai@6.3.0-edge.3
  - @memberjunction/ai-openai@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- Updated dependencies [3c70bf7]
- Updated dependencies [d635ec5]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
  - @memberjunction/ai@6.3.0-edge.2
  - @memberjunction/ai-openai@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- Updated dependencies [2d938cf]
- Updated dependencies [a1c367b]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [1351528]
- Updated dependencies [09cdf29]
- Updated dependencies [c51c6f3]
- Updated dependencies [9d82caa]
- Updated dependencies [2b4969f]
- Updated dependencies [6ea73e6]
- Updated dependencies [ce32cbf]
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/ai@6.3.0-edge.1
  - @memberjunction/ai-openai@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- Updated dependencies [03bb8b6]
- Updated dependencies [31cc053]
- Updated dependencies [0693b9b]
- Updated dependencies [6fd9fb7]
- Updated dependencies [70b5e38]
- Updated dependencies [755b210]
- Updated dependencies [7eff627]
- Updated dependencies [b5df80e]
- Updated dependencies [28cec7d]
- Updated dependencies [b9fda3f]
- Updated dependencies [9c4f458]
- Updated dependencies [5c4fa7c]
- Updated dependencies [7ace3ee]
- Updated dependencies [07b7840]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/ai@6.3.0-edge.0
  - @memberjunction/ai-openai@6.3.0-edge.0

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

### Patch Changes

- Updated dependencies [0d81c53]
- Updated dependencies [54f6563]
- Updated dependencies [1419ba7]
- Updated dependencies [d17de94]
- Updated dependencies [7ada797]
- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [a50948e]
- Updated dependencies [2552b1e]
- Updated dependencies [25bb295]
- Updated dependencies [432cb73]
- Updated dependencies [3080e83]
- Updated dependencies [4c6a28b]
- Updated dependencies [c93c0f8]
- Updated dependencies [293c316]
- Updated dependencies [b518dfa]
- Updated dependencies [ecf36eb]
- Updated dependencies [709de1a]
- Updated dependencies [155aa45]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [15a4333]
- Updated dependencies [dfe40a4]
- Updated dependencies [1da00cb]
- Updated dependencies [b699a37]
- Updated dependencies [a4b23b7]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [961d529]
- Updated dependencies [10c2311]
- Updated dependencies [5da3ad2]
- Updated dependencies [8f370b3]
- Updated dependencies [81aea34]
- Updated dependencies [e1dd673]
- Updated dependencies [f3c6161]
- Updated dependencies [5148534]
- Updated dependencies [c261eb8]
- Updated dependencies [59e32e0]
- Updated dependencies [ce1a5c3]
- Updated dependencies [4283a82]
- Updated dependencies [914e6ff]
- Updated dependencies [4889fb2]
- Updated dependencies [b87e4ac]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [d665a6e]
- Updated dependencies [7316ac3]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [2274f42]
- Updated dependencies [4c0eaec]
- Updated dependencies [1d43161]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [95e5dd9]
- Updated dependencies [29b6ec3]
- Updated dependencies [0b406e8]
- Updated dependencies [1141164]
- Updated dependencies [230cdad]
- Updated dependencies [f34cbef]
- Updated dependencies [ecc5658]
- Updated dependencies [8bac4d6]
- Updated dependencies [575bfae]
- Updated dependencies [c018cb9]
- Updated dependencies [80905a1]
- Updated dependencies [4e4c82d]
- Updated dependencies [2cd8411]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [22c9074]
- Updated dependencies [6b0de38]
- Updated dependencies [aee2d53]
- Updated dependencies [279b93e]
- Updated dependencies [5dc3752]
- Updated dependencies [6c8798b]
- Updated dependencies [4ef13d6]
- Updated dependencies [5e21f50]
- Updated dependencies [72dd65c]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [35ed7b5]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [afe9eb4]
- Updated dependencies [4d647e6]
- Updated dependencies [bea2386]
- Updated dependencies [17a4137]
- Updated dependencies [36a3f9e]
- Updated dependencies [d2cb42e]
- Updated dependencies [cbddadb]
- Updated dependencies [c4645bc]
- Updated dependencies [72e082b]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [e962151]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [6b487b8]
- Updated dependencies [b0b2cc9]
- Updated dependencies [fc3da91]
  - @memberjunction/ai@6.2.0
  - @memberjunction/ai-openai@6.2.0
  - @memberjunction/global@6.2.0

## 6.2.0-edge.8

### Patch Changes

- Updated dependencies [59e32e0]
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/ai@6.2.0-edge.8
  - @memberjunction/ai-openai@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- Updated dependencies [54f6563]
- Updated dependencies [1419ba7]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [8f370b3]
- Updated dependencies [4283a82]
- Updated dependencies [4c0eaec]
- Updated dependencies [0b406e8]
- Updated dependencies [f34cbef]
- Updated dependencies [c018cb9]
- Updated dependencies [6b0de38]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [b0b2cc9]
  - @memberjunction/ai-openai@6.2.0-edge.7
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/ai@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- Updated dependencies [4c6a28b]
- Updated dependencies [709de1a]
- Updated dependencies [914e6ff]
- Updated dependencies [1141164]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [c4645bc]
- Updated dependencies [5b41d48]
  - @memberjunction/ai@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/ai-openai@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- Updated dependencies [0d81c53]
- Updated dependencies [3080e83]
- Updated dependencies [81aea34]
- Updated dependencies [2274f42]
- Updated dependencies [230cdad]
- Updated dependencies [4e4c82d]
- Updated dependencies [72dd65c]
- Updated dependencies [17a4137]
  - @memberjunction/ai@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/ai-openai@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- Updated dependencies [d17de94]
- Updated dependencies [7ada797]
- Updated dependencies [432cb73]
- Updated dependencies [293c316]
- Updated dependencies [155aa45]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [1da00cb]
- Updated dependencies [b699a37]
- Updated dependencies [a4b23b7]
- Updated dependencies [961d529]
- Updated dependencies [10c2311]
- Updated dependencies [4889fb2]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [7316ac3]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [95e5dd9]
- Updated dependencies [ecc5658]
- Updated dependencies [8bac4d6]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [22c9074]
- Updated dependencies [aee2d53]
- Updated dependencies [5dc3752]
- Updated dependencies [6c8798b]
- Updated dependencies [5e21f50]
- Updated dependencies [25f7b82]
- Updated dependencies [35ed7b5]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [afe9eb4]
- Updated dependencies [d2cb42e]
- Updated dependencies [cbddadb]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [6b487b8]
  - @memberjunction/ai@6.2.0-edge.4
  - @memberjunction/ai-openai@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [29b6ec3]
- Updated dependencies [279b93e]
- Updated dependencies [bea2386]
- Updated dependencies [72e082b]
  - @memberjunction/ai@6.2.0-edge.3
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/ai-openai@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [2552b1e]
- Updated dependencies [f3c6161]
- Updated dependencies [5148534]
- Updated dependencies [ce1a5c3]
- Updated dependencies [4d647e6]
  - @memberjunction/ai@6.2.0-edge.2
  - @memberjunction/ai-openai@6.2.0-edge.2
  - @memberjunction/global@6.2.0-edge.2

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

- Updated dependencies [a50948e]
- Updated dependencies [15a4333]
- Updated dependencies [5da3ad2]
- Updated dependencies [e1dd673]
- Updated dependencies [c261eb8]
- Updated dependencies [1d43161]
- Updated dependencies [80905a1]
  - @memberjunction/ai@6.2.0-edge.1
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/ai-openai@6.2.0-edge.1
