---
"@memberjunction/ai-agents": patch
---

Make string-to-boolean schema coercion in `CoerceValueToSchema` case-insensitive (`"True"` / `"FALSE"`) when a native tool schema requires `boolean` and disallows `string`, preventing Groq/Qwen tool-call argument validation failures (`IT129` `NTC3`).
