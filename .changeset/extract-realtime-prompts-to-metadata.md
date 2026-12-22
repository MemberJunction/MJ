---
"@memberjunction/core": minor
"@memberjunction/ai-agents": minor
"@memberjunction/server": minor
"@memberjunction/realtime-runtime": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/integration-test-suite": minor
---

Extract hardcoded realtime co-agent framing, interactive-surface/app-control/desktop-control guidance, desktop-control session note, and desktop-control vision planner system prompts into declarative `MJ: AI Prompts` metadata and Nunjucks templates under `metadata/prompts/templates/realtime/`. Thread `DesktopControlNoteTemplate` from server session prep to `RealtimeSessionRuntime` and `RealtimeDesktopControlService`, add `effortLevel` and `modelName` support to `RunAIPromptResolver.RunAIPrompt`, and migrate `RunDesktopControlGoal` from inline `ExecuteSimplePrompt` to the metadata-backed `Desktop Control - Vision Planner` prompt (`Gemini Helium` -> `Gemini 3.5 Flash-Lite` -> `Gemini 4 Hydrogen`).
