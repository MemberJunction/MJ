---
"@memberjunction/ai-anthropic": patch
"@memberjunction/cli": patch
---

The Anthropic provider can now use an API key that is not scoped to a workspace. Anthropic rejects such a key's requests unless they name a workspace, so the provider sends the `anthropic-workspace-id` header when `ANTHROPIC_WORKSPACE_ID` or the `workspaceId` setting is set. The agent builder template passes `ANTHROPIC_WORKSPACE_ID` from `.env` to the API.
