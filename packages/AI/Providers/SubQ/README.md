# @memberjunction/ai-subq

MemberJunction AI provider driver for [Subquadratic (SubQ)](https://subq.ai) OpenAI-compatible LLM inference (`https://api.subq.ai/v1`), including **SubQ Savant 1.5** (`subq-savant-1.5`, 4M-token context window).

## Usage

```typescript
import { SubQLLM } from '@memberjunction/ai-subq';

const llm = new SubQLLM(process.env.AI_VENDOR_API_KEY__SUBQLLM!);
const result = await llm.ChatCompletion({
    model: 'subq-savant-1.5',
    messages: [{ role: 'user', content: 'Hello!' }]
});
```

## Configuration

- **Driver class:** `SubQLLM` (registered under `BaseLLM`)
- **Default base URL:** `https://api.subq.ai/v1` (overridable via the optional second constructor argument)
- **Environment variable:** `AI_VENDOR_API_KEY__SUBQLLM` (or bind an `API Key` credential to the `Subquadratic` vendor in MemberJunction)
- **Capabilities:** Streaming (`stream_options.include_usage`), native tool calling (`tools` / `tool_choice`), structured JSON outputs, reasoning tokens & thinking extraction, and prefix prompt-cache accounting (`prompt_tokens_details.cached_tokens`).
