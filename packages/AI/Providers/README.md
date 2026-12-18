# AI Providers

This directory contains all provider-specific implementations of the MemberJunction AI framework interfaces. Each provider package implements the abstract base classes defined in `@memberjunction/ai` to integrate with a specific AI service, translating MJ's common interfaces into provider-specific API calls.

## Packages

### Realtime event processors

These browser-safe packages interpret provider events for both the server and client drivers. Each depends only on `@memberjunction/ai`. Each driver owns its transport, credentials, and media devices.

| Package | npm | Speech boundaries |
| --- | --- | --- |
| [GeminiLiveProtocol](./GeminiLiveProtocol/README.md) | `@memberjunction/ai-gemini-live-protocol` | Independent transcript IDs and explicit stop events |
| [OpenAILiveProtocol](./OpenAILiveProtocol/README.md) | `@memberjunction/ai-openai-live-protocol` | Speaker changes, response completion and local playback drain |

### LLM Providers

Direct integrations with large language model APIs.

| Package | npm | Description |
|---------|-----|-------------|
| [Anthropic](./Anthropic/readme.md) | `@memberjunction/ai-anthropic` | Wrapper for Anthropic AI Models (Claude) |
| [Gemini](./Gemini/readme.md) | `@memberjunction/ai-gemini` | Wrapper for Google Gemini AI Models, including the Gemini Decisions API (`gemini-decision-1`, `gemini-decision-2`) |
| [Groq](./Groq/readme.md) | `@memberjunction/ai-groq` | Wrapper for Groq AI LPU inference engine |
| [Inception](./Inception/README.md) | `@memberjunction/ai-inception` | Inception Labs' Mercury diffusion models: the Mercury chat models, and the Mercury Decide decision model on Inception's Decisions API |
| [MiniMax](./MiniMax/) | `@memberjunction/ai-minimax` | Wrapper for MiniMax AI models |
| [Mistral](./Mistral/readme.md) | `@memberjunction/ai-mistral` | Wrapper for Mistral AI Models |
| [OpenAI](./OpenAI/readme.md) | `@memberjunction/ai-openai` | Wrapper for OpenAI AI Models (GPT-4, etc.) |
| [xAI](./xAI/README.md) | `@memberjunction/ai-xai` | Wrapper for xAI models (Grok) |
| [Zhipu](./Zhipu/) | `@memberjunction/ai-zhipu` | Wrapper for Z.AI (Zhipu AI) GLM models |

### Cloud Platform Providers

Managed AI services offered through major cloud platforms.

| Package | npm | Description |
|---------|-----|-------------|
| [Azure](./Azure/README.md) | `@memberjunction/ai-azure` | Azure AI Provider for MemberJunction |
| [Bedrock](./Bedrock/readme.md) | `@memberjunction/ai-bedrock` | Wrapper for Amazon Bedrock AI Models |
| [Cloudflare](./Cloudflare/README.md) | `@memberjunction/ai-cloudflare` | Cloudflare Workers AI decision models (Clef, Clef-flash) |
| [Vertex](./Vertex/README.md) | `@memberjunction/ai-vertex` | Wrapper for Google Vertex AI Models |

### Inference Routers and Aggregators

Services that provide access to multiple models through a single API.

| Package | npm | Description |
|---------|-----|-------------|
| [DeepInfra](./DeepInfra/) | `@memberjunction/ai-deepinfra` | Wrapper for DeepInfra serverless inference (OpenAI-compatible) |
| [Fireworks](./Fireworks/README.md) | `@memberjunction/ai-fireworks` | Wrapper for Fireworks.ai AI Models |
| [OpenRouter](./OpenRouter/README.md) | `@memberjunction/ai-openrouter` | Wrapper for OpenRouter AI inference services |
| [SiliconFlow](./SiliconFlow/) | `@memberjunction/ai-siliconflow` | Wrapper for SiliconFlow serverless inference (OpenAI-compatible) |
| [SystemOne](./SystemOne/README.md) | `@memberjunction/ai-systemone` | Decision models on any System One server (`/v1/systemone`): Kev on Modal, llama.cpp `llama-server`, TypeSafe; Perplexity's Decisions API (`pplx-decider-v1-27b`); and Subquadratic's SubQ Decisions API (SubQ Snap, `subq-snap-preview`, public preview) |

### Local Inference

Run models locally without external API calls.

| Package | npm | Description |
|---------|-----|-------------|
| [LlamaCpp](./LlamaCpp/README.md) | `@memberjunction/ai-llamacpp` | Wrapper for llama.cpp - Local Inference via `llama-server` |
| [LMStudio](./LMStudio/README.md) | `@memberjunction/ai-lmstudio` | Wrapper for LM Studio AI - Local Inference Engine |
| [Ollama](./Ollama/README.md) | `@memberjunction/ai-ollama` | Wrapper for Ollama - Local Inference |

### Specialized Providers

Providers focused on specific AI capabilities beyond general-purpose LLMs.

| Package | npm | Description |
|---------|-----|-------------|
| [AssemblyAI](./AssemblyAI/readme.md) | `@memberjunction/ai-assemblyai` | Wrapper for AssemblyAI - Voice Agent API realtime driver |
| [Betty](./Betty/readme.md) | `@memberjunction/ai-betty` | *(Deprecated — removal in MJ 7.x)* Provider for Betty; use the standalone Betty Local Open App (`https://github.com/BlueCypress/betty-open-app`) |
| [BettyBot](./BettyBot/README.md) | `@memberjunction/ai-betty-bot` | *(Deprecated — removal in MJ 7.x)* Legacy wrapper for Betty Bot; use the standalone Betty Local Open App (`https://github.com/BlueCypress/betty-open-app`) |
| [BlackForestLabs](./BlackForestLabs/README.md) | `@memberjunction/ai-blackforestlabs` | Wrapper for Black Forest Labs FLUX Image Generation Models |
| [Cerebras](./Cerebras/README.md) | `@memberjunction/ai-cerebras` | Wrapper for Cerebras AI inference engine |
| [Cohere](./Cohere/README.md) | `@memberjunction/ai-cohere` | Cohere AI Provider - Semantic reranking using Cohere's Rerank API |
| [ElevenLabs](./ElevenLabs/readme.md) | `@memberjunction/ai-elevenlabs` | Wrapper for ElevenLabs Audio Generation (TTS) |
| [HeyGen](./HeyGen/README.md) | `@memberjunction/ai-heygen` | Wrapper for HeyGen Video Generation |
| [HuggingFace](./HuggingFace/readme.md) | `@memberjunction/ai-huggingface` | Wrapper for HuggingFace speech-to-speech - self-hosted realtime (voice) driver (OpenAI-Realtime-compatible) |
| [Inworld](./Inworld/) | `@memberjunction/ai-inworld` | Wrapper for Inworld - Realtime API speech-to-speech voice driver |
| [LocalEmbeddings](./LocalEmbeddings/README.md) | `@memberjunction/ai-local-embeddings` | Local Embeddings Models via Xenova/Transformers |

### Vector Database Providers

| Package | npm | Description |
|---------|-----|-------------|
| [Vectors-Pinecone](../Vectors/Providers/Pinecone/README.md) | `@memberjunction/ai-vectors-pinecone` | Pinecone Implementation for AI Vectors |

### Recommendation Providers

| Package | npm | Description |
|---------|-----|-------------|
| [Recommendations-Rex](./Recommendations-Rex/README.md) | `@memberjunction/ai-recommendations-rex` | Recommendations Provider for rasa.io Rex engine |

### Meta / Utility

| Package | npm | Description |
|---------|-----|-------------|
| [Bundle](./Bundle/README.md) | `@memberjunction/ai-provider-bundle` | Loads all standard AI providers to prevent tree-shaking |
