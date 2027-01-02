---
'@memberjunction/ai-openai': patch
---

OpenAI driver: models that accept only their default temperature (the gpt-5 family and other reasoning models) no longer fail when a prompt sends a different temperature, 0 included. On OpenAI's "Only the default (1) value is supported" rejection the driver resends once without `temperature` and remembers the model at that reasoning effort (some models accept a temperature only at effort `none`), on the Chat Completions (streaming and non-streaming) and `/v1/responses` paths. The existing `gpt-5` guard now treats a temperature of 0 as a value.
