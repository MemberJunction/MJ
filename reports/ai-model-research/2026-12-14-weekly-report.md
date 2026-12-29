# AI Model & Vendor Weekly Intelligence Report

**Generated**: 2026-12-14
**Research Period**: 2026-12-08 → 2026-12-14
**Base Branch**: `release/v6.3-edge5-prep` (pinned `next` cut `8e8b5e0f97`)

---

## Executive Summary

**Two new models were added for the `v6.3.0-edge.5` cut (0 duplicates against `8e8b5e0f97`):**
- **GPT-6.3 Astra** (OpenAI, released 2026-12-11): flagship successor to GPT-6.2 Astra with 1.05M context, 128K max output, native audio/video multimodal comprehension, and Persistent Mode. Routed via `OpenAILLM` (`Active`), `AzureLLM` (`Preview`, `SupportsNativeToolCalling: false`), and `OpenRouterLLM` (`Active`).
- **Qwen4-35B-A3B** (Alibaba Cloud, released December 2026): Apache 2.0 35B/3B-active MoE with 1M context. Added with `Alibaba Cloud` Model Developer attribution and `OpenRouterLLM` (`qwen/qwen4-35b-a3b`, `Active`); direct `QwenLLM` route omitted because no `QwenLLM` driver is registered in `packages/AI/Providers`.

**Completed OpenAI 2026-12-11 shutdowns (Step 2 of the §0.2 deprecation recipe):**
- `GPT 5`, `GPT 5-mini`, and `o3` OpenAI Inference Provider routes moved from `Deprecated` → `Inactive` (Model Developer, Azure, and OpenRouter routes left `Active`).
- `GPT 5` and `GPT 5-mini` OpenAI cost rows moved from `Active` → `Expired` with `EndedAt: "2026-12-11T00:00:00.000Z"` (`o3` has no OpenAI cost row).
- **`GPT 5-nano` left `Active`** because deterministic integration fixtures (PE4 / IT agent-prompt fixtures) still pin it.

**Flagged for follow-up (left `Active` to avoid breaking existing prompts):**
- **`Gemini 4 Argon`**: Google deprecates `gemini-4-argon` effective **2026-12-15** and automatically reroutes requests to `gemini-4-carbon`. Eleven prompts in `metadata/prompts/` (`.video-studio-prompts.json`, `.chief-of-staff-prompts.json`, `.research-report-writer-prompt.json`) still pin `Gemini 4 Argon`. Retarget those prompts to `Gemini 4 Carbon` before deprecating the route.

---

## Verification
- Verified 0 duplicate model names or APINames against `8e8b5e0f97` (`Kimi K3.1 Pro` was already present in `.ai-models.json` and not duplicated).
- Verified every new route uses a registered `DriverClass` in `packages/AI/Providers` (`OpenAILLM`, `AzureLLM`, `OpenRouterLLM`).
- Passed `ROUTINE_PROMPT.md` §0.3 JSON/status validation, `packages/AI/Core` `modelConfiguration.test.ts`, and `mj sync validate`.
