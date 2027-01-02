---
"@memberjunction/cli": patch
"@memberjunction/installer": patch
"@memberjunction/ai-cli-harnesses": patch
---

The Citizen Agent Builder can run agents on a Claude, ChatGPT or Antigravity subscription instead of an API key. Set `AI_CLI_SUBSCRIPTIONS` in the workspace's `.env` to `claude`, `codex` or `agy`: the container installs that CLI, keeps its login on the workspace volume and turns on MemberJunction's CLI model drivers. `mj agent init` starts the stack when a subscription is chosen, and `mj doctor` reports it instead of warning that no API key is set.
