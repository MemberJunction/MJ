---
"@memberjunction/core": minor
"@memberjunction/server": minor
---

Extract the hardcoded feedback-classification prompt from `FeedbackResolver` into declarative metadata (`metadata/prompts/.feedback-classifier-prompt.json` and `metadata/prompts/templates/system/feedback-classifier.template.md`) executed via `AIPromptRunner`. This gives feedback classification prompt-run observability, versioned templates, and model-swap flexibility (preferring Groq then OpenAI, with power-matched fallback) without code changes.
