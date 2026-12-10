---
"@memberjunction/core": minor
"@memberjunction/ai-gemini": minor
---

Add Google's Nano Banana 3 (`gemini-nano-banana-3`) image generation and editing model to the AI model catalog, make it the default image generation model in the `Default Image Generation` prompt (priority 60, with `Nano Banana 2.1` and `Nano Banana Pro` directly behind for failover), update `GeminiImageGenerator` to default to `gemini-nano-banana-3` with 8K (`imageConfig.imageSize`) support, and refresh `Generate Image` action descriptions.
