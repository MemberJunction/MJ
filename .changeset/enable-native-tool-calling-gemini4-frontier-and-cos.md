---
"@memberjunction/ai-prompts": minor
---

Enable `ModelConfiguration.LLM.DefaultToNativeToolCalling: true` on all 22 active frontier native-tool-capable LLMs (Gemini 4 Argon/Carbon/Neon/Hydrogen, Gemini 3.8/3.5 Flash, GPT-6.2/6.1/6, Claude 5.2/5.1/5.5/5) and set `PromptConfiguration.LLM.UseNativeToolCalling: true` on `Chief of Staff - System Prompt` so Loop agents use the unified Native Tool Control Plane (`#7438`) by default on capable models/vendors while preserving vendor-level capability hard-gates.
