# AI Model & Vendor Weekly Intelligence Report

**Generated**: 2026-12-15
**Research Period**: 2026-12-14 → 2026-12-15 (the 2026-12-14 report covered 2026-12-08 → 2026-12-14)
**Base Branch**: `next` (`90e22ed47`)
**Research Branch**: `claude/lucid-hamilton-3mjm76`

> **Branch name.** The routine asks for `claude/ai-model-research-2026-12-15`. This session's harness
> assigned `claude/lucid-hamilton-3mjm76` and allows pushes only to that branch, so this run used it.

> **The stored prompt is still out of date against the repo copy (seventh week).** The stored Routine
> prompt still lacks `ROUTINE_PROMPT.md` §0.6 (`SupportsNativeToolCalling`) and §0.7 (standing
> decisions). It also still says "Do NOT include `primaryKey`", which contradicts `metadata/CLAUDE.md`
> §1, and still names `@memberjunction/ai`, `aiengine` and `core-entities` in the changeset. As in
> earlier weeks, this run followed the repo copy and the repo rules, so the changeset names
> `@memberjunction/core` at `minor`. This run added no new records, so no `primaryKey` was needed.

---

## Executive Summary

The 2026-12-14 run landed on `next` yesterday and covered the week's main releases: GPT-6.3 Astra,
Qwen4-35B-A3B and the OpenAI 2026-12-11 retirements. So this run is mostly the Monday follow-up.

- **0 new models, 0 pricing changes.**
- **1 route moved to `Deprecated`.** Mistral retires **Codestral 25.08** (`codestral-2508` /
  `codestral-latest`) on **2026-12-31**.
- **1 description note.** DeepSeek swapped the model behind `deepseek-flash` for the
  **V4.1-Flash-1214** snapshot on 2026-12-14. DeepSeek says the API name and pricing are unchanged.

**Gemini 4 Argon's Gemini API route retired today (2026-12-15)**, but the route was left `Active`.
Google now automatically sends `gemini-4-argon` traffic to `gemini-4-carbon`, at the same price, so
callers keep working. Ten AI Prompt Model rows in `metadata/prompts/` still pin Argon on the Google
vendor (Flagged item 1). Vertex AI keeps Argon until at least 2027-10-13.

The two newest Google releases are already in MJ, or are being held back:
- **Nano Banana 3** (2026-12-08) is already in `metadata/ai-models/.gemini-image-models.json`.
- **Gemini Transcribe 1** (2026-12-10) is real, GA and priced, but is flagged rather than added
  because driver compatibility is unverified.

### Research access: unchanged

`api-docs.deepseek.com` and `docs.mistral.ai` both failed with `ENOTFOUND` from this session, as
vendor docs sites have in earlier weeks. The figures below come from WebSearch restricted to each
vendor's own domains. Only description text was changed on that basis.

---

## Current Inventory Snapshot

All files in `metadata/ai-models/` (`.ai-models.json` plus 14 satellite files) hold:

| | Count |
|---|---|
| Model records | **281** (`.ai-models.json`: 257) |
| Models with `IsActive: true` | **234** |
| Vendor rows | **779** |
| Cost rows | **377** |

This run made no record-count changes.

> **Note for future runs:** the inventory is spread across 15 model files, not just `.ai-models.json`
> and `.cohere-reranker-models.json`. The Nano Banana family, for example, lives in
> `.gemini-image-models.json`. Search all `metadata/ai-models/.*.json` files before deciding a model
> is missing. This run's §0.3 pre-flight ran over all 15 files.

| Vendor | Change this run | Last touched by this routine |
|---|---|---|
| Mistral AI | Codestral 2508 route → `Deprecated` | **2026-12-15** |
| DeepSeek | V4.1 Flash description (1214 snapshot) | **2026-12-15** |
| Google | Gemini 4 Argon checked; route left `Active` (Flagged item 1) | 2026-12-15 (no change) |
| OpenAI, Alibaba Cloud, OpenRouter, Azure | — | 2026-12-14 |
| Z.AI, MiniMax, Amazon Bedrock | — | 2026-12-08 |
| Anthropic, x.ai, Groq, Cerebras, Fireworks.ai | checked, no change | 2026-12-15 (no change) |

---

## New Models Available

### Gemini Transcribe 1 — Google — **[Flagged, not applied]**

| | |
|---|---|
| API id | `gemini-transcribe-1` (pre-recorded audio); `gemini-transcribe-live-1` (streaming) |
| Released | 2026-12-10, GA |
| Pricing | $1.25 per 1M audio input tokens, $7.50 per 1M text output tokens (about $0.0032 per audio minute by Google's estimate) |
| Capabilities | Up to 8 hours of audio, word-level timestamps, 8-speaker diarization, 1,000-term custom vocabulary; reachable via `generateContent` |

**Why not applied:**
- The natural route is `GeminiSpeechToText`, the driver behind `Gemini 3.8 Flash (Speech to Text)`.
  That driver asks a general Gemini model for structured-JSON transcripts and diarization.
- Nothing confirms that a transcription-specialized model accepts the same response-schema request.
- A forum report also describes partial transcripts with no error when diarization runs on audio
  over 15 minutes.

An engineer should run `GeminiSpeechToText` once against `gemini-transcribe-1` before the catalog
offers it. The likely record shape:
- `Speech to Text` type, Google Model Developer + Google `GeminiSpeechToText` route.
- A `Tokens` / `Per 1M Tokens` cost row: input 1.25, output 7.50 (§0.7 item 3).

### Already in MJ (verified, no change)

- **Nano Banana 3** (`gemini-nano-banana-3`, 2026-12-08) is in `.gemini-image-models.json`.
- **GPT-6.3 Astra**, **Qwen4-35B-A3B**, **GLM 5.4**, **MiniMax-M4**, **Amazon Ergo 1.0** and
  **Kimi K3.1 Pro** were added by the 2026-12-08 / 2026-12-14 runs.
- **Claude Fable 5.2 / Mythos 5.2**, **Claude Haiku 5.5**, **Grok 4.7** and **Mistral Large 4**
  are present, and their list prices match the vendor pages found this week:
  - Fable 5.2: $8 / $40.
  - Grok 4.7: $2 / $6.

### Seen, not added

- **Voxtral Transcribe 3** (Mistral, speech-to-text) and **Mistral Multimodal Embed** (open-weight
  embedding): no Mistral speech-to-text or multimodal-embedding driver exists in
  `packages/AI/Providers`.
- **Midjourney V9** and **MAI-Transcribe-2.5**: no vendor or driver in MJ.

---

## Pricing Changes Detected

None this run.

| Model | Vendor | Previous (In/Out) | Current (In/Out) | Change |
|---|---|---|---|---|
| DeepSeek V4.1 Flash | DeepSeek | $0.15 / $0.60 off-peak | unchanged per DeepSeek changelog | 0% |

OpenRouter currently lists a much lower DeepSeek V4.1 Flash 1214 price ($0.018 in). It is not
tracked, per §0.7 item 4.

---

## Model Updates & New Versions

### DeepSeek V4.1 Flash → V4.1-Flash-1214 snapshot — **[Applied, description only]**

- On 2026-12-14 DeepSeek updated the model served as `deepseek-flash` to
  **DeepSeek-V4.1-Flash-1214**, with substantially better long-horizon computer use.
- The changelog says the API calling method and pricing are unchanged.
- `APIName` (`deepseek-flash`) already names the right model and the cost rows are still correct, so
  only the description changed.
- OpenRouter also lists a dated slug, `deepseek/deepseek-v4.1-flash-1214`. The MJ OpenRouter route
  stays on `deepseek/deepseek-v4.1-flash`. A reviewer may prefer to pin the dated slug under §0.7
  item 2, but its availability could not be read directly this run.

---

## Deprecated / Sunset Models

### Codestral 2508 — Mistral AI — **[Applied: step 1 of 2]**

- **Dates:** Mistral deprecated Codestral 25.08 on **2026-11-30** and retires it on the Mistral API
  on **2026-12-31**. This covers both `codestral-2508` and `codestral-latest`, which is the
  `APIName` MJ uses.
- **Replacement:** none named. Mistral's "Alternative" column is blank; Devstral 2 is the closest
  coding model in this catalog.
- **Step 1, this run:** the Mistral Inference Provider route is now **`Deprecated`**, the same
  first step used for GPT 5 / GPT 5-mini / o3 on 2026-12-08. The description records the pending
  retirement.
- **Step 2, the 2027-01-04 run:** apply §0.2.
  - Route → `Inactive`.
  - Mistral cost row → `Expired` with `"EndedAt": "2026-12-31T00:00:00.000Z"`.
- The Model Developer row stays `Active`. So does the OpenRouter route (`mistralai/codestral-2508`)
  until OpenRouter drops it.
- No prompt in `metadata/` pins Codestral 2508.

### Gemini 4 Argon — Google — **[Flagged, not applied]** (see Flagged item 1)

- **Gemini API:** effective **2026-12-15**, `gemini-4-argon` is gone from AI Studio. API requests
  are automatically routed to `gemini-4-carbon` at Carbon's rates. Argon and Carbon have identical
  prices in MJ ($4 / $20 since 2026-12-01).
- **Vertex AI:** Argon retires no sooner than 2027-10-13.
- **What §0.2 would do:** set the Google route `Inactive` and expire its $4/$20 cost row with
  `EndedAt: 2026-12-15`. That is the treatment Gemini 2.5 Pro / Flash got after their 2026-12-01
  reroute.
- **Why not this run:** ten `MJ: AI Prompt Models` rows pin Argon on the **Google** vendor
  specifically:
  - `.video-studio-prompts.json` ×8
  - `.chief-of-staff-prompts.json` ×1, plus one more Argon row on Vertex AI
  - `.research-report-writer-prompt.json` ×1

  Retiring the route before retargeting those prompts would change which model they pick. Because
  Google reroutes server-side, the route still works today.

### Watch list (no MJ change)

- **Anthropic:**
  - **Claude Opus 4.5** retires **2027-01-22**. MJ's Anthropic route was already moved to
    `Deprecated` earlier.
  - The other 2027 dates on Anthropic's page are "not sooner than" dates and need no action yet.
- **Google `gemini-3.1-flash-tts-preview`** (MJ: *Gemini 3.1 Flash TTS*): a forum post says the
  deprecations page lists **2026-12-18** as the earliest shutdown. This was not confirmed on the
  official page this run. Re-check on 2026-12-21.
- **Groq, Cerebras:** no shutdowns dated December 2026 found. The latest are Groq's 2026-09-21
  Compound retirement and Cerebras's 2026-09-03 Gemma 4 31B removal, both handled earlier.

---

## New Vendors Worth Considering

None this run.

---

## Recommended Actions

### Applied this run: 0 models, 0 vendors, 0 cost rows; 1 route → `Deprecated`; 2 descriptions

1. **[Applied]** **Codestral 2508:** Mistral route `Active` → `Deprecated`, and the description
   records the 2026-12-31 retirement.
2. **[Applied]** **DeepSeek V4.1 Flash:** the description records the 1214 snapshot. API name and
   pricing are unchanged.
3. **[Verified, no change]** Anthropic lineup, IDs and deprecation schedule; Grok 4.7 pricing; Nano
   Banana 3 present; Groq and Cerebras deprecation pages.

### Flagged, not applied

1. **[Flagged — deadline passed today]** **Retarget the Gemini 4 Argon prompts.** Point the ten
   Google-vendor `Gemini 4 Argon` AI Prompt Model rows at `Gemini 4 Carbon`:
   - `metadata/prompts/.video-studio-prompts.json` ×8
   - `.chief-of-staff-prompts.json` ×1
   - `.research-report-writer-prompt.json` ×1

   Then apply §0.2 to the Argon Google route: `Inactive`, and cost row `Expired` with
   `EndedAt: 2026-12-15T00:00:00.000Z`. Google already serves Carbon behind the Argon id, so behavior
   does not change.
2. **[Flagged — carried, overdue since 2026-12-11]** **GPT 5-nano's OpenAI route is still `Active`**
   although OpenAI shut `gpt-5-nano` down on 2026-12-11.
   - Integration fixtures still pin it: ten `GPT 5-nano` rows in
     `metadata-optional/integration-test/ai-prompts/.it-agent-prompts.json` and
     `.it-handoff-prompts.json`, plus PE4's `PE4_MODEL_NAME`.
   - Retarget them (e.g. to GPT 5.4-nano), then apply §0.2: OpenAI route → `Inactive`, OpenAI cost
     row → `Expired` (it already carries `EndedAt: 2026-12-11`).
   - The `OpenAI Codex (Cloud)` harness (`metadata/agent-harnesses/.agent-harnesses.json`) still has
     `DefaultModel: "o3"`, which was also retired on 2026-12-11.
3. **[Flagged — NEW]** **Gemini Transcribe 1:** verify `GeminiSpeechToText` against
   `gemini-transcribe-1`, then add it (shape above).
4. **[Flagged — NEW, low]** **Gemini 3.1 Flash TTS:** confirm whether `gemini-3.1-flash-tts-preview`
   shuts down on 2026-12-18 on the official deprecations page. If it does, apply §0.2 to the Google
   route.
5. **[Flagged — scheduled]** **Codestral 2508 step 2** on the first run after 2026-12-31.
6. **[Flagged — carried, meta, seventh week]** **The stored Routine prompt is out of date** against
   `ROUTINE_PROMPT.md`. A human needs to paste the repo copy into the Routines UI. Also add a line to
   Step 1 saying the inventory spans every `metadata/ai-models/.*.json` file.
7. **[Flagged — carried]** These items from the 2026-12-08 report are still open:
   - The MiniMax-M4 max-output check.
   - Raw-UUID `PriorVersionID`s on GLM 4.7, Claude Opus 4.6 and Claude Sonnet 4.6.
   - `'GPT 4.o Image 1.5'` in `.generate-image.json`.

---

## Verification

- **§0.3 pre-flight:** passed (`OK`) over **all 15** `metadata/ai-models/.*.json` model files.
- **`@lookup` targets:** none introduced.
- **No `sync` blocks were authored.** No records were added, so no `primaryKey`s were needed.
- **`modelConfiguration.test.ts` was not run.** This container has no `node_modules`.
  - The run changed one vendor row from `Active` to `Deprecated`, which takes it out of the test's
    Active-route checks.
  - It also changed two descriptions. No `ModelConfiguration` was touched.
- **Integration Tier:** CI runs `mj sync push` on the PR. Check it there.

---

## Research Sources

- Gemini deprecations: https://ai.google.dev/gemini-api/docs/deprecations
- Gemini 4 Argon model page: https://ai.google.dev/gemini-api/docs/models/gemini-4-argon
- Vertex AI model lifecycle: https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/model-versions
- Gemini Transcribe 1:
  - Announcement: https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-transcribe-1/
  - Model page: https://docs.cloud.google.com/gemini/platform/models/gemini/transcribe-1
- Gemini API pricing: https://ai.google.dev/gemini-api/docs/pricing
- Gemini Transcribe forum report: https://discuss.ai.google.dev/t/gemini-transcribe-1-returns-partial-transcripts-with-no-error-diarization-over-15-min-long-audio/212423
- Nano Banana 3: https://cloud.google.com/blog/products/ai-machine-learning/announcing-nano-banana-3
- DeepSeek:
  - Changelog: https://api-docs.deepseek.com/updates/
  - OpenRouter listing: https://openrouter.ai/deepseek/deepseek-v4.1-flash-1214
  - Third-party coverage: https://www.testingcatalog.com/deepseek-releases-v4-1-flash-1214-with-better-computer-use/
- Mistral:
  - Codestral 25.08 page: https://docs.mistral.ai/models/codestral-25-08
  - Models overview: https://docs.mistral.ai/getting-started/models/models_overview/
  - News: https://mistral.ai/news/
- Anthropic:
  - Model deprecations: https://platform.claude.com/docs/en/about-claude/model-deprecations
  - Fable / Mythos 5.2 announcement: https://www.anthropic.com/claude-fable-and-mythos-5-2
- OpenAI:
  - Changelog: https://developers.openai.com/api/docs/changelog
  - Pricing: https://developers.openai.com/api/docs/pricing
- xAI models and pricing: https://docs.x.ai/developers/models
- Groq deprecations: https://console.groq.com/docs/deprecations
- Cerebras deprecations: https://inference-docs.cerebras.ai/support/deprecation
- Fireworks:
  - Blog: https://fireworks.ai/blog
  - Changelog: https://docs.fireworks.ai/updates/changelog
