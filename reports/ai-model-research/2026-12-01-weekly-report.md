# AI Model & Vendor Weekly Intelligence Report

**Generated**: 2026-12-01
**Research Period**: 2026-11-24 → 2026-12-01
**Base Branch**: `next`
**Research Branch**: `claude/lucid-hamilton-a4o8x4`

> **Branch name.** The routine asks for `claude/ai-model-research-2026-12-01`. This session's harness
> assigned `claude/lucid-hamilton-a4o8x4` and allows pushes only to that branch, so this run used it.

> **⚠ The stored prompt is still out of date against the repo copy, for the fifth week.** It still
> lacks `ROUTINE_PROMPT.md` §0.6 (`SupportsNativeToolCalling`) and §0.7 (the standing decisions).
> It also still says **"Do NOT include `primaryKey`"**, which contradicts `metadata/CLAUDE.md` §1.
> As in previous weeks, this run followed the repo copy: both new vendor rows and both new cost rows
> carry a `primaryKey` (generated with `crypto.randomUUID()`), and none carries a `sync` block. Only
> a human can update the stored prompt, in the Routines UI (Flagged item 1).

---

## Executive Summary

**This week's work was retirements: three shutdowns came due between 2026-11-30 and today.**
- **Claude Sonnet 4.5** retired on the Claude API on 2026-11-30, confirmed on Anthropic's own page.
- **GPT Image 1.5** (`gpt-image-1.5`) shut down on the OpenAI API today.
- **Gemini 2.5 Pro and Gemini 2.5 Flash** shut down on the Gemini API today. Google now sends
  requests for them to newer models, billed at those models' rates.

All three were retired with the §0.2 recipe, on the affected vendor's route only.

The second change closes last week's Flagged item 2: **GPT-6.2 Astra and GPT-6.2 Sol now have
Amazon Bedrock routes**, priced from the AWS model cards.

**No new frontier model shipped in the research window.** Every model found was already in MJ,
having been added by #6854 or by other changes merged before this run. The Claude lineup and rate
card match MJ on every model again.

### Research access: unchanged

`platform.claude.com` is still the only vendor site this session can reach directly. This week
`developers.openai.com` and `ai.google.dev` both failed with `ENOTFOUND` through `WebFetch`. Every
other figure in this report came from WebSearch, which reads pages on the server side. Each changed
cost row's `Comments` field records how its source was read.

---

## Current Inventory Snapshot

After this run: **249 model records** (**201** with `IsActive: true`, one fewer because GPT Image
1.5 is now inactive), **725 vendor rows** and **355 cost rows**.

By model type: LLM 196, Realtime 18, Embeddings 12, Image Generator 12, TTS 5, Speech to Text 3,
Video 2, Reranker 1.

| Vendor | Inference routes (total / Active) | Last touched by this routine |
|---|---|---|
| OpenRouter | 136 / 125 | 2026-11-23 |
| OpenAI | 53 / 44 | **2026-12-01** (GPT Image 1.5 retired) |
| Google | 34 / 23 | **2026-12-01** (Gemini 2.5 Pro and Flash retired on the Gemini API) |
| Azure | 30 / 29 | 2026-11-23 |
| Anthropic | 28 / 13 | **2026-12-01** (Sonnet 4.5 retired) |
| Amazon Bedrock | 28 / 28 | **2026-12-01** (GPT-6.2 Astra and Sol added) |
| Vertex AI | 27 / 21 | 2026-11-16 |
| Groq | 18 / 9 | 2026-11-02 |
| x.ai / Fireworks.ai | 15 / 15 · 15 / 14 | 2026-10-26 / 2026-10-19 |
| Mistral AI | 14 / 11 | 2026-11-01 |
| Alibaba Cloud / Cerebras | 11 / 11 · 11 / 1 | 2026-11-23 / 2026-08-17 |
| LM Studio, Z.AI | 7 / 7 each | — / 2026-10-26 |
| LocalEmbeddings, Eleven Labs, Moonshot AI | 6 each | various |
| MiniMax, Black Forest Labs, Inception Labs, DeepSeek, Cohere, AssemblyAI, others | 1–5 each | various |

---

## New Models Available

**None added.** Every candidate found in the research window was already in MJ:

| Candidate | Status in MJ |
|---|---|
| GPT-6.2 Astra / GPT-6.2 Sol (2026-11-17) | Already in MJ (#6854); Bedrock routes added this run |
| Qwen4-Max (2026-11-16) | Already in MJ (#6854) |
| Gemini 4 Neon / Hydrogen / Carbon | Already in MJ |
| Claude Fable 5.2 / Mythos 5.2 (2026-11-09) | Already in MJ |
| Kimi K3.1 Pro ($2/$10) | Already in MJ |
| Grok 4.7 (`grok-4.7`) | Already in MJ; Grok 4.7 Fast is still available only in Cursor and Grok Build |
| Baidu ERNIE-Light-DT-1.0 | Seen in a single aggregator only, MJ has no Baidu driver, and it was not added |
| Gemini Decision 1 | Not a chat LLM, and MJ has no `Decision` model type (carried) |

Searches for releases dated 2026-11-24 to 2026-11-30 found nothing from OpenAI, Anthropic, Google,
xAI, Mistral, DeepSeek, Moonshot, Groq, Cerebras or Fireworks. The aggregators list nothing new
either.

---

## Pricing Changes Detected

| Model | Vendor | Previous (In/Out) | Current (In/Out) | Change | Action |
|---|---|---|---|---|---|
| GPT-6.2 Astra | Amazon Bedrock | *(no route)* | $8 / $40 | new route | **Added**: cost row with cache read $0.40 and cache write $10 |
| GPT-6.2 Sol | Amazon Bedrock | *(no route)* | $2 / $10 | new route | **Added**: cost row with cache read $0.10 and cache write $2.50 |
| Claude 4.5 Sonnet | Anthropic | $3 / $15 | retired | n/a | Row set to `Expired` (its `EndedAt` of 2026-11-30 was already set) |
| GPT 4.o Image 1.5 | OpenAI | $0.08 / image | retired | n/a | Row set to `Expired`, `EndedAt` 2026-12-01 |
| Gemini 2.5 Pro | Google | $1.25 / $10 | rerouted | n/a | Row set to `Expired`, `EndedAt` 2026-12-01 |
| Gemini 2.5 Flash | Google | $0.30 / $2.50 | rerouted | n/a | Row set to `Expired`, `EndedAt` 2026-12-01 |

The Anthropic list prices match MJ on every Claude model, checked against `platform.claude.com`
today. Nothing else changed price in a way this session could verify.

### Bedrock pricing details (AWS model cards, read through search)

Both rows record the **global cross-Region, Standard, ≤272K-input** rate, the same convention as the
existing GPT-6 Astra and GPT-6.1 Sol Bedrock rows.

- **Astra:** In-Region and US geographic cross-Region are 10% higher ($8.80/$44). Requests over 272K
  input tokens cost $16/$60 under global routing. The Ultrafast tier costs 3x Standard until
  2027-02-28 and 6x from 2027-03-01. These tiers are recorded in `Comments` (§0.7 decision 6).
- **Sol:** In-Region costs $2.20/$11; requests over 272K input tokens cost $4/$15 under global
  routing.

`APIName` is the bedrock-mantle ID (`openai.gpt-6.2-astra`, `openai.gpt-6.2-sol`), following the
sibling routes. The `us.` and `global.` inference profiles for bedrock-runtime are recorded in
`Comments`.

Both routes set `SupportsNativeToolCalling: false` on the vendor row, because `BedrockLLM` is in
`DRIVERS_WITHOUT_TOOLS`.

---

## Model Updates & New Versions

- **GPT-6.2 Astra / Sol:** Amazon Bedrock route added to each (see above). Context limits: 922K
  input and 128K output, the same as the OpenAI and Azure routes; the AWS card lists a 1,050,000
  context window and 128K maximum output.
- No other model changed.

---

## Deprecated / Sunset Models

### Claude Sonnet 4.5 (Anthropic) — **retired 2026-11-30, applied**

Anthropic's own deprecations page lists `claude-sonnet-4-5-20250929` as **Retired** with a retirement
date of **November 30, 2026**. It is "available as a deprecated model on Amazon Bedrock
(bedrock-runtime)".

This completes the second half of the two-step retirement (last week's Flagged item 1):
- Anthropic Inference Provider route: `Deprecated` → **`Inactive`**.
- Anthropic cost row: `Active` → **`Expired`**. Its `EndedAt` of 2026-11-30 was already set, and it
  comes after the row's `StartedAt`.
- The Bedrock and OpenRouter routes are unchanged, and the model stays `IsActive: true`.

### GPT Image 1.5 (OpenAI) — **shut down 2026-12-01, applied**

OpenAI's deprecations page, read through search and confirmed by several secondary sources, lists
`gpt-image-1.5` and the `gpt-image-1.5-2025-12-16` snapshot with a **December 1, 2026** shutdown.
The notice was dated June 2, 2026. The replacements are `gpt-image-2.6-sunburst` and
`gpt-image-2.6-flare`, both already in MJ.

- OpenAI route set to **`Inactive`**. The cost row is now **`Expired`**, with `EndedAt`
  **2026-12-01**.
- **OpenAI was this model's only inference provider, so the model is now `IsActive: false`.**
- `metadata/actions/.generate-image.json` still names `'GPT 4.o Image 1.5'` in the description of
  an optional parameter. That is descriptive text only: no prompt-model binding references the
  model, so nothing breaks. Flagged item 3 suggests a cleanup.

### Gemini 2.5 Pro / 2.5 Flash (Google Gemini API) — **shut down 2026-12-01, applied to the Google route only**

Last week this was flagged as conflicting (Oct 16, Dec 1, or "no date"). The conflict is now
resolved. Every source this week gives **December 1, 2026** for the Gemini API, and explains the
earlier October 16 date as withdrawn. After the shutdown, requests to `gemini-2.5-pro` go to
`gemini-3.8-flash`, and requests to `gemini-2.5-flash` go to `gemini-3.5-flash-lite`. **They are
billed at the replacement models' rates.**

This is not a hard stop: the old IDs still return a response. Even so, the Gemini 2.5 Pro and Flash
models are no longer what serves those requests, and MJ's price would be wrong. Applied:
- **Google** Inference Provider route set to **`Inactive`** on both models. The Google cost rows are
  **`Expired`**, with `EndedAt` **2026-12-01**.
- **Vertex AI and OpenRouter are unchanged.** One source mentions a separate Vertex retirement
  (2026-10-20), but it could not be confirmed (Flagged item 4). Both models therefore stay
  `IsActive: true`, served through Vertex.
- **Gemini 2.5 Flash-Lite is not affected.** It still has no shutdown date.

### Still pending (carried, with dates)

| Item | Date | Action due |
|---|---|---|
| OpenAI `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `o3` (also `gpt-5-pro`, `o3-pro`, which MJ does not carry) | **2026-12-11** | §0.2 on the OpenAI routes. `EndedAt` is already set on the three GPT-5 cost rows |
| OpenAI `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts` | 2027-01-06 | §0.2 |
| OpenAI GPT-4o, 4o-mini, 4.1, 4.1-mini | 2027-01-14 | §0.2 |
| Claude Opus 4.5 (Anthropic) | 2027-01-22 | Route → `Inactive`, cost row → `Expired` (`EndedAt` is already set) |
| OpenAI `gpt-image-2` (secondary sources only) | 2027-02-10 | Confirm on OpenAI's page first |
| OpenAI `whisper-1` | 2027-02-26 | §0.2 |

---

## New Vendors Worth Considering

None. Every vendor this run referenced (Anthropic, OpenAI, Google, Amazon Bedrock) already exists
in `.ai-vendors.json`, which was checked mechanically.

---

## Recommended Actions

### Applied this run: 2 vendor rows added, 2 cost rows added, 4 routes retired, 1 model deactivated, 0 deletions

1. **[Applied]** **Claude 4.5 Sonnet:** Anthropic route set to `Inactive`; cost row set to
   `Expired`. Source: Anthropic, read directly.
2. **[Applied]** **GPT 4.o Image 1.5:** OpenAI route set to `Inactive`; cost row set to `Expired`
   with `EndedAt` 2026-12-01; model set to `IsActive: false`.
3. **[Applied]** **Gemini 2.5 Pro and Gemini 2.5 Flash:** Google route set to `Inactive`; Google
   cost row set to `Expired` with `EndedAt` 2026-12-01. Vertex AI and OpenRouter untouched.
4. **[Applied]** **GPT-6.2 Astra and GPT-6.2 Sol on Amazon Bedrock:** a route and a cost row each,
   from the AWS model cards.
5. **[Verified, no change]** Anthropic's lineup, model IDs and list prices match MJ.

### Flagged, not applied

1. **[Flagged — carried, meta, fifth week]** **The stored Routine prompt is out of date** against
   `ROUTINE_PROMPT.md` (see the banner at the top). A human needs to copy the repo copy into the
   Routines UI.
2. **[Flagged — deadline 2026-12-11, for the 2026-12-15 run]** **Finish the OpenAI Dec-11 retirement
   wave.** Set the OpenAI routes for GPT 5, GPT 5-mini, GPT 5-nano and o3 to `Inactive`, and set the
   three GPT-5 OpenAI cost rows to `Expired`. Leave Azure and OpenRouter alone.
3. **[Flagged — NEW, cosmetic]** `metadata/actions/.generate-image.json` lists `'GPT 4.o Image 1.5'`
   (and the already-inactive `'GPT-4o Image 1.0'`) as model options in a parameter description.
   Update the text to name GPT Image 2.6 Sunburst and Flare. This is outside this routine's files.
4. **[Flagged — NEW]** **Gemini 2.5 Pro and Flash on Vertex AI.** One source says Vertex retired
   them on 2026-10-20. If Google's Vertex page confirms it, apply §0.2 to the Vertex routes. If that
   leaves no active route other than OpenRouter, the models still stay `IsActive: true`.
5. **[Flagged — NEW]** **Clean up Gemini 2.5 Pro / Flash references.** Several driver comments and
   tests mention Gemini 2.5 (`packages/AI/Providers/Gemini`, `Vertex`). These are correct as
   documentation of thinking-budget behaviour and need no change; this item only notes them.
6. **[Flagged — carried]** **The GPT-6.2 Azure routes have no cost row**, because the Foundry rate
   card is still unreachable. Azure has priced every earlier GPT-6 model the same as OpenAI direct.
7. **[Flagged — carried]** **The Claude Fable 5.2 Bedrock route has no cost row** (the AWS price
   list is unreachable), and neither does the GPT-6.1 Terra Bedrock route. Both may now be findable
   through a search restricted to `docs.aws.amazon.com`, the technique that worked this week.
8. **[Flagged — carried, environment]** **Vendor documentation sites are blocked** (OpenAI, Google,
   AWS, Alibaba, Microsoft Learn and the OpenRouter models API). Only `platform.claude.com` can be
   fetched directly.
9. **[Flagged — carried, code]** Anthropic API version `2026-10-21` removes `temperature`, `top_p`
   and `top_k`, which now return a 400 error. Confirmed again on Anthropic's page today.
10. **[Flagged — carried, needs an engineer]** Six Groq routes are past their shutdown dates. Unregistered drivers
    (`MoonshotLLM`, `KimiLLM`, `QwenLLM`, `DeepSeekLLM`, `ZAILLM`); Gemini Omni 1.2 Flash / Nemotron
    3.5 Transcribe need drivers.
11. **[Flagged — carried, still open]** Several earlier items are still unresolved:
    - The MiniMax-M3 price ($0.60/$2.40 in MJ vs a reported $0.30/$1.20).
    - Cohere Command A+ pricing, and no cost rows on any Cohere reranker.
    - DeepSeek V4 Pro and V4 Flash have several concurrent `Active` cost rows.
    - Three Whisper cost rows have no `StartedAt`.
    - Vertex `gemini-2.0-flash-001` / `-lite-001`.
    - A `Decision` model type (for Gemini Decision 1).
    - Mistral Large 3 / Medium 3.5 retire on 2027-04-30.
    - Kimi K2.6 / K2.7-Code have no shutdown date.
    - GPT-6 Cyber has no API ID.
    - Kimi K3.1 Pro on Bedrock.

### Settled by §0.7 — not raised again

Standing decisions 1–7 were applied as written. The new Bedrock rows record long-context and
Ultrafast tiers in `Comments` (decision 6), no OpenRouter cost rows were added or flagged
(decision 4), and no ranks changed (decision 5).

---

## Verification performed on this branch

- **§0.3 pre-flight check: run, printed `OK`.** The only vendor-status values written are
  `Inactive` (4 routes) and `Active` (2 new routes). The only cost-status values written are
  `Expired` (4 rows, each with an `EndedAt` after its `StartedAt`) and `Active` (2 new rows).
  **No cost row uses `Inactive`.**
- **`primaryKey` and `@lookup` checks: run, passed.** All 1,368 records in `.ai-models.json` have a
  `primaryKey`, with no duplicates within an entity. Every `MJ: AI Vendors` lookup resolves against
  `.ai-vendors.json`. No `sync` block was hand-written.
- **§0.6 `SupportsNativeToolCalling`: both assertions re-implemented and passed; the vitest test
  itself was not run** (`packages/AI/Core` has no `node_modules` in this environment). All 196 LLMs
  state the flag. No `Active` row on a driver in `DRIVERS_WITHOUT_TOOLS` resolves to `true`. That
  includes the two new `BedrockLLM` rows, which carry a vendor-level `false`.
- **Cost-row selection: checked against the predicate.** The predicate is `Status === 'Active'`,
  `StartedAt <= now`, and `!EndedAt || EndedAt > now`. Results:
  - Sonnet 4.5: Anthropic prices nothing; Bedrock still prices $3/$15.
  - Gemini 2.5 Pro and Flash: Google prices nothing; Vertex still prices $1.25/$10 (Pro) and
    $0.15/$0.60 (Flash).
  - GPT-6.2 Astra and Sol: Bedrock prices $8/$40 and $2/$10.
  - GPT 4.o Image 1.5: OpenAI prices nothing.
- **Diff shape:** 1 file under `metadata/`, about 109 insertions and 18 deletions. The deletions are
  only the changed `Status`, `Comments`, `Description` and `IsActive` values and the trailing
  commas they moved. The file keeps its original 2-space formatting with no incidental reformatting.
- **`mj sync validate`: not run**, because it needs a database.

---

## Research Sources

**First-party, read directly:**
- Anthropic model deprecations: <https://platform.claude.com/docs/en/about-claude/model-deprecations>
- Anthropic models overview: <https://platform.claude.com/docs/en/about-claude/models/overview>

**First-party, seen only through search results (the sites themselves are blocked):**
- OpenAI deprecations: <https://developers.openai.com/api/docs/deprecations>
- Gemini API deprecations and changelog: <https://ai.google.dev/gemini-api/docs/deprecations> ; <https://ai.google.dev/gemini-api/docs/changelog>
- AWS Bedrock model cards: <https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-2-astra.html> ; <https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-2-sol.html>
- xAI release notes: <https://docs.x.ai/release-notes>
- Google blog, Gemini 4 Neon and the Decisions API: <https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-neon/> ; <https://blog.google/innovation-and-ai/technology/developers-tools/gemini-decisions-api/>

**Secondary sources:**
- Gemini 2.5 shutdown: <https://dev.to/aideprecations/what-to-do-before-gemini-25-pro-and-25-flash-are-retired-on-december-1-2026-5gg9> ; <https://www.datastudios.org/post/gemini-api-reroutes-gemini-2-5-pro-2-5-flash-december-1-3-8-flash-3-5-flash-lite> ; <https://aipolix.com/en-us/news/google-deprecates-gemini-2-5-pro-flash-api-auto-route-3-8-flash-3-5-flash-lite-december-1> ; <https://theepa.studio/blog/gemini-2-5-api-shutdown-december-2026/> ; <https://neomanex.com/news/gemini-2-5-pro-flash-deprecated-auto-route-dec-1-avoid> ; <https://www.layer3labs.io/guides/gemini-model-deprecations>
- GPT Image 1.5 shutdown: <https://aiweekly.co/alerts/openai-deprecates-three-image-apis-by-december-2026> ; <https://flowith.io/ai-models/gpt-image-1.5/> ; <https://ecorpit.com/gpt-image-1-5-deprecation-december-2026-gpt-image-2-6-migration/> ; <https://dev.to/paullovelace/openais-deprecation-calendar-nov-dec-jan-shutdowns-what-to-check-before-each-4922>
- GPT-6.2 on Bedrock: <https://www.ventureatlas.org/news/2026-11-17-aws-bedrock-gpt-6-2> ; <https://dev.classmethod.jp/en/articles/openai-gpt-6-2-astra-sol-bedrock/> ; <https://clawaws.com/blog/openai-gpt-6-2-astra-sol-amazon-bedrock/> ; <https://github.com/pydantic/genai-prices/pull/995>
- Release trackers (used only to find candidates): <https://tecadmin.net/november-2026-ai-model-releases/> ; <https://capitalandcompute.net/blog/new-ai-models-november-2026/> ; <https://models.litellm.ai/providers/openrouter> ; <https://benchlm.ai/moonshot/api-pricing> ; <https://modelpricewatch.com/reports/state-of-llm-pricing-2026-11/>

**Repo sources:** `reports/ai-model-research/ROUTINE_PROMPT.md` §0.2, §0.6, §0.7;
`metadata/CLAUDE.md` §1; `.claude/rules/changesets.md`;
`packages/AI/Core/src/__tests__/modelConfiguration.test.ts` (`DRIVERS_WITHOUT_TOOLS`).
