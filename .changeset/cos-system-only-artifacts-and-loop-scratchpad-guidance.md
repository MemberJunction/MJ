---
"@memberjunction/ai-agents": minor
---

Change Chief of Staff `ArtifactCreationMode` from `Always` to `System Only` (matching Sage, Betty, Agent Manager, and Database Designer so incidental working payloads never surface as raw JSON chat artifacts while delegated specialist artifacts still promote automatically) and tighten `loop-agent-type-system-prompt.template.md` so both Envelope and NativeImplicit Loop agents store intermediate working state in `scratchpad.data` instead of `payloadChangeRequest`.
