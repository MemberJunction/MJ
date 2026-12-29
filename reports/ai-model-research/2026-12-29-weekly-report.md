# AI Model & Vendor Weekly Intelligence Report

**Generated**: 2026-12-29
**Research Period**: 2026-12-22 → 2026-12-29
**Base Branch**: `next` (`1e8d8008d`)
**Research Branch**: `claude/lucid-hamilton-5ku25z`

> **Branch name.** The routine asks for `claude/ai-model-research-2026-12-29`. This session's harness
> assigned `claude/lucid-hamilton-5ku25z` and allows pushes only to that branch, so this run used it.

> **The stored prompt is still out of date against the repo copy (ninth week).** The stored Routine
> prompt still lacks `ROUTINE_PROMPT.md` §0.6 (`SupportsNativeToolCalling`) and §0.7 (standing
> decisions). It also still names `@memberjunction/ai` / `aiengine` / `core-entities` in the
> changeset. This run followed the repo copy and `.claude/rules/changesets.md`, so the changeset names
> `@memberjunction/core` at `minor`. No new records were authored, so the `primaryKey` disagreement
> did not come up.

---

## Executive Summary

A quiet holiday week. No new model from any major vendor cleared the bar for a JSON edit. Anthropic's
deprecations page (fetched directly) is unchanged since the Opus/Sonnet 5.6 launch. Google, x.ai,
Groq, Cerebras, Bedrock and Cohere posted no relevant API changes in the window.

- **0 new models.**
- **0 pricing changes.**
- **1 retired vendor route (§0.2 applied).** Last week scheduled **Codestral 2508** step 2 for the
  2027-01-04 run. It is applied now instead, because Mistral's model page fixes the retirement at
  **2026-12-31**. The Mistral AI route is now `Inactive`, and its cost row is `Expired` with
  `EndedAt: 2026-12-31`.
- **Kimi K2.6 / K2.7-Code step 2 stays on next week's run.** Moonshot still publishes only "by the
  end of December 2026", with no exact day.

Long-running items are unchanged:
- The Gemini 4 Argon prompt retarget is still not done: 11 rows.
- Three GPT 5-nano fixture pins remain.
- The `OpenAI Codex (Cloud)` harness still defaults to `o3`.

---

## Current Inventory Snapshot

`.ai-models.json` holds 262 model records: 209 `IsActive`, 806 vendor rows, 372 cost rows. There are
16 model files in `metadata/ai-models/` in all. The counts are unchanged by this run, apart from the
status changes on one vendor row and one cost row.

| Vendor | Change this run | Last touched by this routine |
|---|---|---|
| Mistral AI | Codestral 2508 Mistral route retired (§0.2) | **2026-12-29** |
| Anthropic | deprecations page re-read; no change | 2026-12-22 |
| MiniMax, Moonshot AI, Google | checked; no change | 2026-12-22 |
| OpenAI, Alibaba Cloud, OpenRouter, Azure, DeepSeek | checked; no change | 2026-12-14 / 12-15 |
| Z.AI, Amazon Bedrock | checked; no change | 2026-12-08 |
| x.ai, Groq, Cerebras, Fireworks.ai, Black Forest Labs, Cohere | checked; no change | (no change) |

---

## New Models Available

None added. Releases seen this week:

| Model | Vendor | Status / why not |
|---|---|---|
| **Grok 4.8** | x.ai | On 2026-12-24 Musk posted "beta shortly after Christmas". There is no API id or price yet, and trackers confirm no `grok-4.8` listing. Re-check next week. |
| **Mistral 5 Flash / Mistral 5 Nano** | Mistral AI | Still in Public Preview (2026-12-17) with no GA date. `docs.mistral.ai` still does not resolve from this session. Carried as Flagged item 4. |
| **MiniMax Internal Model (MIM)** | MiniMax | Limited testing for vetted applicants since 2026-12-11. No public id or price. |
| **GLM-5.5** | Z.AI | Expected in December, but Reuters reports a likely slip to Q1 2027 or later. Not on Z.AI's pricing page as of 2026-12-07. |
| **Qwen 4 Max, Inkling 2 Small / Mini, HY4 Flash on Fireworks** | Fireworks.ai | Only a third-party tracker reports these serverless additions, with inconsistent prices. |
| **FLUX 3.1 Image / Video** | Black Forest Labs | Launched 2026-12-03 and 2026-12-09. MJ carries FLUX 3 Image / Video. The prices come from secondary coverage only. Flagged item 7. |

Already in MJ, so no action: Qwen4-35B-A3B, Amazon Ergo 1.0, MiniMax-M4, GPT-6.3 Astra, Nano Banana
3, rerank-v5.0-pro / -fast.

---

## Pricing Changes Detected

None this run.

| Model | Vendor | Previous (In/Out) | Current (In/Out) | Change |
|---|---|---|---|---|
| — | — | — | — | — |

**Scheduled for 2027-01-01, already in MJ:** Gemini 3.8 Flash's intro rate ends, moving from
$0.75/$3.75 to $1.50/$7.50. MJ already carries both cost rows.

**Fireworks Flex / Spot tiers** became GA on 2026-12-22, at about 50% below Standard on most models.
These are alternative service tiers, not a list-price change. Under standing decision 6 they are
recorded here and not modelled.

---

## Model Updates & New Versions

None. DeepSeek V4.1 Flash 1214 (2026-12-14) is already served behind `deepseek-flash`, which is
MJ's APIName, and is priced the same.

---

## Deprecated / Sunset Models

### Codestral 2508 — Mistral AI — **[Applied, §0.2]**

- **Date:** Mistral's model page lists Codestral 25.08 as `Deprecated` on 2026-11-30, with
  **retirement on 2026-12-31**. The `codestral-latest` alias retires with it. No successor is named,
  and the "Alternative" column is empty.
- **Applied:**
  - Mistral AI Inference Provider route (`codestral-latest`, `MistralLLM`): `Deprecated` →
    **`Inactive`**.
  - Mistral AI cost row ($0.30 / $0.90): `Active` → **`Expired`**, with
    **`"EndedAt": "2026-12-31T00:00:00.000Z"`** and an EXPIRED note plus the source URL.
  - The description now records the retirement.
- **Applied two days early, on purpose.** The date is fixed and has been confirmed in three
  consecutive weeks. The PR cannot realistically merge before 2026-12-31. Applying now avoids
  leaving a dead route `Active` for another release cycle.
- **Left alone:**
  - The Model Developer row stays `Active`.
  - The OpenRouter route and its cost row stay `Active`, and the model stays `IsActive: true`. See
    Flagged item 3.
- **Bindings:** no prompt, agent or fixture in `metadata/` or `metadata-optional/` references
  Codestral 2508. The only other hit is an embedding test corpus
  (`packages/AI/Core/scripts/live-embedding-checks/retrieval-data/entity-search-corpus.json`), which
  is text data, not a binding.

### Kimi K2.6, Kimi K2.7-Code — Moonshot AI — **[Scheduled: step 2 on the 2027-01-04 run]**

- **What Moonshot says:** "retire all K2 series models by the end of December 2026". Closed to new
  users since 2026-10-31. Existing users are reportedly still served.
- **No exact day is published.** `platform.kimi.ai` still does not resolve from this session.
- **Next run:** apply §0.2 to the two Moonshot routes. Use `EndedAt` = the published day, or
  `2026-12-31T00:00:00.000Z` if Moonshot confirms only "end of December". The OpenRouter routes stay
  (open weights).

### Watch list (no MJ change this run)

| Item | Date | Source quality | MJ state |
|---|---|---|---|
| Claude Opus 4.5 (`claude-opus-4-5-20251101`) | retires **2027-01-22**; replacement `claude-opus-5-6` (or `claude-opus-5-5` where the 5.6 data-retention rule can't be met) | official, fetched 2026-12-29 | Anthropic route `Deprecated`; cost row already carries `EndedAt` 2027-01-22. Apply §0.2 on the 2027-01-25 run. |
| Claude Haiku 4.5 (`claude-haiku-4-5-20251001`) | Anthropic lists it as "Active, not sooner than October 15, 2026". That date has passed with no deprecation notice. | official, fetched | Active, no action |
| OpenAI `gpt-4o`, `gpt-4o-mini`, `gpt-4.1`, `gpt-4.1-mini` | shutdown **2027-01-14** | official page via snippet | Active. Check bindings on the 2027-01-11 run. |
| OpenAI `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts` | **2027-01-06** per a user-reported email | community only | Active |
| Gemini 3.1 Flash TTS preview | shutdown no earlier than **2027-01-30** | official via LiteLLM quote | Active |
| Azure `o1`, `o3`, `o3-mini`, `o4-mini` | sources disagree: 2026-07-15 / 10-16 (stale Learn cache), 10-21, or 11-19 (third-party) | conflicting | Azure routes `Active`. Flagged item 6. |
| Qwen `qwen3.5-plus`, `qwen3.5-397b-a17b` | offline **2027-01-19** | official via snippet | OpenRouter-only in MJ |
| Mistral Large 3, Mistral Medium 3.5 | retire **2027-04-30** | official | Active by design |

---

## New Vendors Worth Considering

None this run.

---

## Recommended Actions

### Applied this run: 1 vendor row → `Inactive`, 1 cost row → `Expired`, 1 description

1. **[Applied]** **Codestral 2508**, as above:
   - Mistral AI route → `Inactive`.
   - Mistral cost row → `Expired`, with `EndedAt: 2026-12-31`.
   - Description updated.
2. **[Verified, no change]** These were checked and need nothing:
   - Anthropic model status table and deprecation history.
   - DeepSeek V4.1 Flash 1214, served behind MJ's existing `deepseek-flash` APIName.
   - Qwen4-35B-A3B, Amazon Ergo 1.0, MiniMax-M4 and GPT-6.3 Astra, all already present.
   - Groq and Cerebras: no new shutdowns.

### Flagged, not applied

1. **[Flagged — carried, overdue since 2026-12-15]** **Retarget the Gemini 4 Argon prompts.** There
   are still **11** Google-vendor rows:
   - `metadata/prompts/.video-studio-prompts.json` ×8
   - `.chief-of-staff-prompts.json` ×2
   - `.research-report-writer-prompt.json` ×1

   Point them at `Gemini 4 Carbon`. Then apply §0.2 to the Argon Google route, with the $4/$20 cost
   row `Expired` and `EndedAt: 2026-12-15`. The Vertex route stays.
2. **[Flagged — carried, overdue since 2026-12-11]** **GPT 5-nano's OpenAI route is still
   `Active`.** The shutdown date is 2026-12-11, and the replacement is `gpt-6-luna`. Three pins
   remain:
   - `.it-handoff-prompts.json`
   - `.it-decisions-switch-prompts.json`
   - `PE4_MODEL_NAME` in `prompt-eval-harness.checks.ts`

   The `OpenAI Codex (Cloud)` harness (`metadata/agent-harnesses/.agent-harnesses.json`) still has
   `DefaultModel: "o3"`, which was also retired on 2026-12-11. Retarget these, then apply §0.2.
3. **[Flagged — NEW]** **Codestral 2508 on OpenRouter.**
   - OpenRouter's Spanish-locale model page is titled "Retirada el 31 de diciembre de 2026" ("Retired
     on 31 December 2026").
   - Codestral 25.08 is not open-weight, so Mistral was presumably the only upstream provider.
   - If someone confirms this on `openrouter.ai`, apply §0.2 to the OpenRouter route too. Its row
     would be `Expired` with `EndedAt: 2026-12-31`, which standing decision 4 allows for a retired
     route.
   - Then set Codestral 2508 to `IsActive: false`, because no route would remain.
   - Not applied this run: the only evidence is a page title.
4. **[Flagged — carried]** **Mistral 5 Flash / Mistral 5 Nano.** These are still preview models.
   The shape from last week's report still applies:
   - A `MistralLLM` route with `SupportsNativeToolCalling: false`.
   - An OpenRouter route.
   - Flash at $0.21 / $0.60 (cached $0.025). Nano at $0.105 / $0.30 (cached $0.0125).
5. **[Flagged — scheduled]** **Kimi K2 step 2** on the 2027-01-04 run; **Claude Opus 4.5 §0.2** on
   the 2027-01-25 run.
6. **[Flagged — carried, needs first-party read]** **Azure o-series retirements.** Sources this week
   disagree more than last week's single snippet did. Someone needs to read `learn.microsoft.com`
   directly. That host does not resolve from this session.
7. **[Flagged — NEW, low]** **FLUX 3.1 Image / Video (Black Forest Labs).**
   - FLUX 3.1 Image is reportedly $0.015 / $0.030 per image. FLUX 3.1 Video is billed per output
     second.
   - Add both once `bfl.ai` pricing can be read.
   - MJ's FLUX 3 records are the prior versions.
8. **[Flagged — carried]** Last week's unconfirmed leads are still unconfirmed:
   - Azure GPT-6.3 Astra GA.
   - `grok-build-0.1` EOL.
   - Fireworks `gpt-oss-120b` serverless decommission.
   - Vertex `gemini-2.5-*` retirements.
   - The missing Bedrock / Fireworks routes (GPT-6.3 Astra, GLM 5.4, MiniMax-M4, DeepSeek V4.1 Flash
     1214).
9. **[Flagged — carried]** Older items still open:
   - Groq dead routes (`qwen/qwen3.6-27b`, `llama-3.1-8b-instant`, `llama-3.3-70b-versatile`).
   - DeepSeek V4 Flash's legacy `deepseek-v4-flash` route.
   - The MiniMax-M4 max-output check.
   - Raw-UUID `PriorVersionID`s on GLM 4.7, Claude Opus 4.6 and Claude Sonnet 4.6.
   - `'GPT 4.o Image 1.5'` in `.generate-image.json`.
10. **[Flagged — carried, meta, ninth week]** **The stored Routine prompt is out of date** against
    `ROUTINE_PROMPT.md`. A human needs to paste the repo copy into the Routines UI.
11. **[Flagged — environment]** Allow these hosts in the session's network settings:
    - `docs.mistral.ai`, `platform.kimi.ai`, `developers.openai.com`, `learn.microsoft.com` and
      `openrouter.ai`. With them, most of the carried items above could be closed directly.
    - Only `platform.claude.com` resolves from this session today.

---

## Verification

- **§0.3 pre-flight:** passed (`OK`) over **all 16** `metadata/ai-models/.*.json` model files.
- **`@lookup` targets introduced:** none.
- **Records authored:** none. The edits are three in-place field changes on existing records:
  - Vendor row `B27050EF-…`.
  - Cost row `6BC32706-…`.
  - The model description.

  No `primaryKey` or `sync` block was touched.
- **Formatting:** the edits were exact-string replacements, so the rest of the file is byte-identical
  (`git diff` shows 5 insertions and 4 deletions).
- **§0.6 (`SupportsNativeToolCalling`):** not affected. The newly `Inactive` route already overrides
  to `false`.
- **Integration Tier:** CI runs `mj sync push` on the PR. Check it there.

---

## Research Sources

- Anthropic (fetched directly): https://platform.claude.com/docs/en/about-claude/model-deprecations
- Mistral:
  - https://docs.mistral.ai/models/codestral-25-08
  - https://docs.mistral.ai/models/overview
  - https://openrouter.ai/es/mistralai/codestral-2508
  - https://docs.mistral.ai/resources/release-notes/2026-12-17-mistral-5-nano-and-flash-public-preview
  - https://docs.mistral.ai/inference/pricing
- Moonshot / Kimi:
  - https://qcode.cc/en/kimi-k2-retirement-2026
  - https://www.usagepricing.com/blueprint/activity/moonshot-ai-2026-10-31-k2-series-retirement-notice
  - https://docs.apiyi.com/en/live/2026-12/kimi-k2-5-k2-6-k2-7-offline.md
- x.ai:
  - https://docs.x.ai/release-notes
  - https://help.apiyi.com/en/musk-grok-4-8-1-8t-looped-beta-after-christmas-en.html
- OpenAI / Azure:
  - https://developers.openai.com/api/docs/deprecations
  - https://developers.openai.com/api/docs/changelog
  - https://help.openai.com/en/articles/9624314-model-release-notes
  - https://learn.microsoft.com/en-us/azure/ai-foundry/concepts/model-lifecycle-retirement
  - https://www.developersdigest.tech/blog/azure-openai-foundry-retirements-november-2026
- Google: https://ai.google.dev/gemini-api/docs/changelog
- DeepSeek: https://api-docs.deepseek.com/updates
- Alibaba Cloud:
  - https://www.usagepricing.com/blueprint/activity/alibaba-cloud-model-studio-2026-12-04-qwen4-35b-a3b-launch
- Z.AI: https://docs.z.ai/release-notes/new-released
- MiniMax:
  - https://platform.minimax.io/docs/release-notes/models
  - https://cryptobriefing.com/minimax-m4-public-limited-tests-stronger-model/
- Amazon:
  - https://aws.amazon.com/bedrock/pricing/
  - https://www.technobezz.com/news/aws-launches-amazon-ergo-output-token-pricing
- Groq: https://console.groq.com/docs/deprecations
- Cerebras:
  - https://inference-docs.cerebras.ai/support/deprecation
  - https://inference-docs.cerebras.ai/support/change-log
- Fireworks:
  - https://docs.fireworks.ai/updates/changelog
  - https://www.usagepricing.com/blueprint/activity/fireworks-ai-2026-12-06-qwen-4-max-inkling-2
- Black Forest Labs:
  - https://unite.ai/black-forest-labs-releases-flux-3-1-image-with-4k-editing
  - https://cryptobriefing.com/black-forest-labs-flux-3-1-video-launch/
- Cohere: https://docs.cohere.com/v2/changelog

> **Access note.** Only `platform.claude.com` could be fetched directly. `docs.mistral.ai`,
> `platform.kimi.ai` and `developers.openai.com` failed DNS when tried. Everything else comes from
> WebSearch. The one JSON edit rests on Mistral's own model page, which has carried the 2026-12-31
> date in three consecutive weekly searches.
