# `@memberjunction/ai-cli-harnesses`

Local CLI subscription LLM providers for MemberJunction, enabling developers to route supported AI models through locally authenticated CLI subscriptions before falling back to direct cloud API vendors.

## Architecture

- **`BaseHarnessLLM`** (`extends BaseLLM`):
  - Sets `RequiresAPIKey = false` and `RequiresExplicitVendorOptIn = true` so local CLI providers are never selected accidentally in production unless explicitly opted in.
  - Centralizes prompt formatting, oversized-prompt stdin handoff (`> 64 KiB`), per-slot environment isolation, conflicting cloud API key stripping, NDJSON streaming, `AbortSignal` cancellation, and structured failover error classification (`CliHarnessUnavailableError`, `CliHarnessQuotaError`).
  - Owns warm worker pool integration in one place so subclasses declare `SupportsWarmPooling` and never duplicate leasing or recycling logic.
- **`CliProcessPool`** (`extends BaseSingleton<CliProcessPool>`):
  - Enforces exclusive checkout/checkin leasing keyed by `(VendorKey, AccountSlotKey, Model, Effort)`.
  - Two concurrent turns never share a warm worker; distinct accounts, models, or effort tiers never share a bucket.
  - Supports `MaxTurnsPerWorker` recycling, `.unref()`'d `IdleTtlMs` eviction, crash eviction, and clean process shutdown disposal.
- **Concrete Drivers (`@RegisterClass(BaseLLM, ...)`):**
  1. **`AntigravityHarnessLLM`** (`Antigravity CLI`, binary `agy`, `SupportsWarmPooling = true`):
     - Warm pool runs `agy acp` (JSON-RPC 2.0) and opens a fresh `session/new` per turn for zero cross-call bleed, falling back automatically to one-shot `agy --mode plan --disable-slash-commands ... -p <prompt>`.
     - Supported models (effort-agnostic `APIName`, effort passed dynamically via `--effort`): `Gemini 4 Neon` (`gemini-4-neon`), `Gemini 4 Carbon` (`gemini-4-carbon`), `Gemini 4 Hydrogen` (`gemini-4-hydrogen`), `Claude Opus 5.5` (`claude-opus-5-5`), `Claude Sonnet 5.5` (`claude-sonnet-5-5`).
  2. **`ClaudeCodeHarnessLLM`** (`Claude Code CLI`, binary `claude`, `SupportsWarmPooling = false`):
     - Stateless one-shot `claude -p --tools "" --no-session-persistence --model ...` with prompt piped via stdin.
     - Supported model: `Claude Opus 5.5` (`claude-opus-5-5`).
  3. **`CodexHarnessLLM`** (`Codex CLI`, binary `codex`, `SupportsWarmPooling = false`):
     - Stateless one-shot `codex exec --json --sandbox read-only --skip-git-repo-check --model ... -` with prompt piped via stdin.
     - Supported model: `GPT-6.3 Astra` (`gpt-6.3-astra`).
  4. **`GrokHarnessLLM`** (`Grok Build CLI`, binary `grok`, `SupportsWarmPooling = false`):
     - Lightweight one-shot `grok` invocation riding the local `leader.sock` daemon with `--tools ""` and `--reasoning-effort xhigh` default for `grok-4.7`.
     - Supported model: `Grok 4.7` (`grok-4.7`).

## Per-Slot Account Isolation

Pass a JSON configuration string as the constructor key or via `SetAdditionalSettings`:

```json
{
  "AccountSlotKey": "work-subscription",
  "HomeDir": "/Users/dev/.mj-cli-slots/work",
  "XdgConfigHome": "/Users/dev/.mj-cli-slots/work/.config",
  "ClaudeConfigDir": "/Users/dev/.mj-cli-slots/work/.claude",
  "CodexHome": "/Users/dev/.mj-cli-slots/work/.codex",
  "StripConflictingApiKeys": true
}
```

When `StripConflictingApiKeys` is enabled (the default), vendor cloud API keys (`GEMINI_API_KEY`, `GOOGLE_API_KEY`, `ANTIGRAVITY_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `GROK_API_KEY`) are stripped from the child environment so each CLI authenticates strictly via its local subscription login.

## Opting In via AI Configuration (`VendorPreferenceOrder`)

Shipped declarative metadata (`metadata/ai-configurations/.cli-harness-configurations.json`) includes an opt-in inactive preset named **`Local Dev (CLI Subscriptions)`**:

- `VendorPreferenceOrder`: `["Antigravity CLI","Claude Code CLI","Codex CLI","Grok Build CLI","Google","Vertex AI","Anthropic","OpenAI","x.ai"]`
- `VendorPreferenceMode`: `"Prefer"` (falls back seamlessly to cloud API vendors when a CLI binary is missing, unauthenticated, or quota-exhausted)
- `OverridePinnedVendors`: `"true"`

## Testing Sage Locally with Antigravity CLI & Claude Code CLI

1. **Authenticate your local CLIs** in the same user profile that runs MJAPI:
   ```bash
   agy --version && agy status
   claude --version && claude auth status
   ```
2. **Sync the CLI harness metadata** (vendors, model-vendor links, and configuration preset) to your local dev database:
   ```bash
   pnpm mj sync push --dir=metadata --include="ai-vendors,ai-models,ai-configurations"
   ```
3. **Activate `Local Dev (CLI Subscriptions)`** in MJ Explorer (AI -> Configurations) or pass it as the active `ConfigurationID` when invoking **Sage**:
   - Models such as `Gemini 4 Neon`, `Gemini 4 Carbon`, `Gemini 4 Hydrogen`, and `Claude Opus 5.5` route first to `Antigravity CLI` (and `Claude Opus 5.5` cascades next to `Claude Code CLI`).
   - If a CLI hits quota (`cli_quota_exhausted`) or is not logged in (`cli_not_authenticated`), `BaseModelRunner` skips that CLI vendor immediately and fails over to the next ranked vendor (`Google` / `Vertex AI` / `Anthropic`).
4. **Optional environment opt-in** without switching configurations: set `MJ_ENABLE_CLI_HARNESS_LLMS=1` in `packages/MJAPI/.env` when testing explicit CLI vendor routing.

## Using a subscription with no API keys

`MJ_ENABLE_CLI_HARNESS_LLMS=1` is enough on its own when no cloud key is configured. A prompt whose rows pin cloud vendors (the Loop agent type's system prompt does) finds no credentials for them and falls back to the other active models closest in `PowerRank`, which now include the CLI vendors. Unless the prompt sets `RequireSpecificModels`, no configuration needs to be activated.

- A CLI that isn't installed or logged in is skipped as a whole vendor, without spending a failover attempt.
- When a pinned cloud vendor does have a key, it runs first. To put a subscription ahead of a key, use the `Local Dev (CLI Subscriptions)` configuration above.

**In a container**, the CLI must be installed and logged in inside it, by the user MJAPI runs as. Keep the login on a volume: set `CLAUDE_CONFIG_DIR` and `CODEX_HOME` to a persisted path. The [Citizen Agent Builder](../../../../citizen-builder/README.md#use-your-ai-subscription-instead-of-an-api-key) does this from one `.env` setting, `AI_CLI_SUBSCRIPTIONS`.
