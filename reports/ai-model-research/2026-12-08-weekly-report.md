# AI Model & Vendor Weekly Intelligence Report

**Generated**: 2026-12-08
**Research Period**: 2026-12-01 → 2026-12-08
**Base Branch**: `next`
**Research Branch**: `claude/lucid-hamilton-s4job1`

> **Branch name.** The routine asks for `claude/ai-model-research-2026-12-08`. This session's harness
> assigned `claude/lucid-hamilton-s4job1` and allows pushes only to that branch, so this run used it.

> **⚠ The stored prompt is still out of date against the repo copy, for the sixth week.** The stored
> prompt lacks `ROUTINE_PROMPT.md` §0.6 (`SupportsNativeToolCalling`) and §0.7 (standing decisions).
> It still says **"Do NOT include `primaryKey`"**, which contradicts `metadata/CLAUDE.md` §1. It also
> names `@memberjunction/ai`, `aiengine` and `core-entities` in the changeset, where
> `.claude/rules/changesets.md` says a metadata-only branch names `@memberjunction/core`.
> As in previous weeks, this run followed the repo copy and the repo rules. Every new record carries a
> `primaryKey` (from `crypto.randomUUID()`), none carries a `sync` block, and the changeset names
> `@memberjunction/core` at `minor`.

---

## Executive Summary

**Three new models were added this week, all launched in the first days of December:**
- **GLM 5.4** (Z.AI). Its API opened on 2026-12-02.
- **MiniMax-M4.** Released 2026-12-03.
- **Amazon Ergo 1.0.** Amazon's first open-weight model, released 2026-12-01 at re:Invent and served
  on Bedrock. Adding it also required a new **Amazon** vendor row for Model Developer attribution.

**OpenAI shuts down `gpt-5`, `gpt-5-mini`, `gpt-5-nano` and `o3` on 2026-12-11, three days from
now.** This run took the first of two steps on three of them: the OpenAI routes for `gpt-5`,
`gpt-5-mini` and `o3` are now **`Deprecated`**, which is the pattern used for Sonnet 4.5 and Opus 4.5.
The cost rows will be expired after the shutdown date. **`gpt-5-nano` is left `Active`**: the
deterministic integration tier pins an `Active` GPT 5-nano/OpenAI row (prompt-eval-harness PE4 and
the IT agent-prompt fixtures). Deprecating it failed PE4 on this PR's first CI run. Those fixtures
must be retargeted before that route can be retired (Flagged item 2).

The Claude lineup, model IDs and list prices still match MJ, and Anthropic announced no new
deprecations. The Gemini 4 Argon and Carbon price step on 2026-12-01 was already in MJ, as was
Gemini 4 Live.

### Research access: unchanged

`platform.claude.com` is still the only vendor site this session can fetch directly. This week
`docs.z.ai`, `platform.minimax.io`, `www.alibabacloud.com` and `openrouter.ai` all failed with
`ENOTFOUND`. The remaining figures come from WebSearch restricted to each vendor's own domains,
which reads those pages on the server side. Each cost row's `Comments` field records how its
source was read.

---

## Current Inventory Snapshot

After this run: **253 model records** (**206** with `IsActive: true`), **734 vendor rows** and **360
cost rows**. Before this run there were 250 model records, 726 vendor rows and 357 cost rows. The
three new models account for the difference: they add 8 vendor rows (3 Model Developer, 5 Inference
Provider) and 3 cost rows. A separate `Amazon` row was also added to `.ai-vendors.json`.

| Vendor | Change this run | Last touched by this routine |
|---|---|---|
| Z.AI | +1 model (GLM 5.4) | **2026-12-08** |
| MiniMax | +1 model (MiniMax-M4) | **2026-12-08** |
| Amazon Bedrock | +1 route (Ergo 1.0) | **2026-12-08** |
| Amazon *(new vendor, attribution only)* | +1 vendor | **2026-12-08** |
| OpenRouter | +2 routes (GLM 5.4, MiniMax-M4), no cost rows (§0.7 decision 4) | **2026-12-08** |
| OpenAI | 3 routes → `Deprecated` (GPT 5-nano held back) | **2026-12-08** |
| Anthropic, Google, Vertex AI, Azure | verified, unchanged | 2026-12-01 |
| Others | not changed | see 2026-12-01 report |

---

## New Models Available

### GLM 5.4 — Z.AI — **[Applied]**

| | |
|---|---|
| API id | `glm-5.4` (Z.AI, `ZAILLM`); `z-ai/glm-5.4` (OpenRouter) |
| Released | Coding Plan 2026-11-23; **pay-as-you-go API 2026-12-02** |
| Pricing (Z.AI) | $1.40 in / $4.40 out / $0.26 cached input per 1M tokens, the same as GLM-5.3 |
| Context | 1M input, 128K output (Z.AI); 1,048,576 / 131,072 (OpenRouter) |
| Capabilities | Z.AI's first flagship with native vision; "looped" transformer; tool calling |
| Ranks | Power 24, Speed 6, Cost 5. One step above GLM 5.3 (23/6/5). |
| `PriorVersionID` | GLM 5.3 |

Z.AI's pricing page and docs both list these rates, read through search. OpenRouter lists
$1.20/$4.00 from third-party hosts. That price is not tracked (§0.7 decision 4).

### MiniMax-M4 — MiniMax — **[Applied]**

| | |
|---|---|
| API id | `MiniMax-M4` (MiniMax, `MiniMaxLLM`); `minimax/minimax-m4` (OpenRouter) |
| Released | 2026-12-03 |
| Pricing | $0.80 in / $3.10 out / $0.05 cached input per 1M tokens |
| Context | 1M input; **131,072 output** (see note) |
| Capabilities | 2.74T multimodal MoE; always-on thinking with effort levels; tool calling |
| Ranks | Power 24, Speed 7, Cost 3. Above MiniMax-M3 (21/9/3): a larger, slower model at a modestly higher price. |
| `PriorVersionID` | MiniMax-M3 |

**Max output is uncertain.** Third-party listings give 128K, 262K or 524K. The 131,072 figure comes
from MiniMax's own OpenCode configuration guide and matches the sibling M3 records. This is flagged
in case MiniMax publishes a higher API limit.

### Amazon Ergo 1.0 — Amazon (on Amazon Bedrock) — **[Applied]**

| | |
|---|---|
| API id | `global.amazon.ergo-1.0` (Bedrock global cross-Region inference profile). The base id `amazon.ergo-1.0` cannot be called directly, because in-Region inference is not supported. |
| Released | 2026-12-01 |
| Pricing | Global profile: $1.00 in / $3.00 out / $0.03 cache read / $1.25 cache write (30-minute TTL) per 1M tokens. The US profile is $1.10/$3.30, recorded in `Comments`. Standard, Flex and Batch tiers are priced the same. |
| Context | 1M input, 131,072 output |
| Capabilities | Always reasons (effort `none` returns 400; needs `max_tokens` ≥ 8,192); client-side tool use; open weights on Hugging Face |
| Ranks | Power 23, Speed 9, Cost 3. AWS reports 400+ output tokens per second. |
| Tool calling | Model-level `true` (the AWS model card lists tool use). The Bedrock route sets `false`, because `BedrockLLM` is in `DRIVERS_WITHOUT_TOOLS`. |

A new **`Amazon`** vendor row was added, with `CredentialTypeID` `AWS IAM` and the same
attribution-only shape as `Xiaomi`. It holds the Model Developer row. Bedrock remains the Inference
Provider. `SupportsEffortLevel` is `false` on the Bedrock route, matching the other BedrockLLM rows.

### Seen, not added

| Candidate | Reason |
|---|---|
| **Qwen4-35B-A3B** (Alibaba, open weights, 2026-12-04) | **The output price conflicts**: $0.36 per 1M on most sites, but $0.48 for Singapore in one report. Alibaba's official page is blocked here. Flagged item 3. |
| Amazon Ergo Turbo mode | Limited preview with no published price |
| DeepSeek V4.1 Flash 1017 "Ultra-fast" | Seen on a single tracker only; MJ already carries the V4.1 Flash `-1017` snapshot |
| "Abliterated" Kimi K3.1 Pro / DeepSeek variants | Community modifications, not vendor releases |
| Gemini 4 Live / Live Translate | Gemini 4 Live is already in MJ (added 2026-12-02) |

I found no new models from OpenAI, Anthropic, xAI, Mistral, Groq, Cerebras or Fireworks in the
window.

---

## Pricing Changes Detected

| Model | Vendor | Previous (In/Out) | Current (In/Out) | Change | Action |
|---|---|---|---|---|---|
| GLM 5.4 | Z.AI | *(new)* | $1.40 / $4.40 | new | Cost row added |
| MiniMax-M4 | MiniMax | *(new)* | $0.80 / $3.10 | new | Cost row added |
| Amazon Ergo 1.0 | Amazon Bedrock | *(new)* | $1.00 / $3.00 | new | Cost row added |
| Gemini 4 Argon / Carbon | Google, Vertex AI | $2 / $10 | $4 / $20 | +100% | **Already in MJ.** The introductory rate rows end on 2026-12-01 and the $4/$20 rows start that day. No change needed. |

Anthropic's list prices match MJ on every Claude model, checked directly against
`platform.claude.com` today.

---

## Model Updates & New Versions

None beyond the additions above.

---

## Deprecated / Sunset Models

### OpenAI `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `o3` — shutdown **2026-12-11**, step 1 applied

OpenAI's deprecations page and several secondary sources give **December 11, 2026** as the
shutdown date. The notice was sent on 2026-06-11. It covers the `-2025-08-07` GPT-5 snapshots,
`o3-2025-04-16`, and `gpt-5-pro` and `o3-pro`, which MJ does not carry. The sources disagree about
the replacement model; OpenAI's own page lists `gpt-5.6-sol`. These IDs stop being served after the
shutdown.

Applied now, three days before the cutoff:
- **The OpenAI Inference Provider route on GPT 5, GPT 5-mini and o3 is set to `Deprecated`.** Model
  selection only routes to `Active` rows, so MJ stops sending these requests to OpenAI before they
  start failing. This also protects deployments that pick up this metadata after 2026-12-11.
- Each model's description notes the change.
- **GPT 5-nano's OpenAI route stays `Active`.** The first version of this PR deprecated it too, and
  the PostgreSQL Integration Tier failed one new check:
  `prompt-eval-harness.PE4: No active 'GPT 5-nano' / 'OpenAI' inference row (with a driver class)`.
  PE4 (`packages/TestingFramework/integration-test-suite/src/checks/prompt-eval-harness.checks.ts`)
  pins that row, and the IT agent and handoff prompts in `metadata-optional/integration-test/ai-prompts/`
  bind GPT 5-nano. TestLLM stubs the call, so CI does not care that the real API is going away. The
  route was reverted to `Active`, and the model description records why.
- **The cost rows are not changed.** The three GPT-5 OpenAI cost rows already carry `EndedAt:
  2026-12-11` and stay `Active` until that date, which is the Sonnet 4.5 precedent. o3 has no OpenAI
  cost row.
- **Azure and OpenRouter routes are untouched**, and all four models stay `IsActive: true`.

**Step 2 is due on the 2026-12-15 run:** set the three deprecated routes to `Inactive` and the GPT 5 and GPT 5-mini cost
rows to `Expired` (Flagged item 1).

### Still pending (carried, with dates)

| Item | Date | Action due |
|---|---|---|
| OpenAI `gpt-5`, `gpt-5-mini`, `o3` (+ `gpt-5-nano`, blocked by the test fixtures) | **2026-12-11** | Step 2: routes → `Inactive`, GPT-5 cost rows → `Expired` |
| OpenAI `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts` | 2027-01-06 | §0.2 |
| OpenAI GPT-4o, 4o-mini, 4.1, 4.1-mini | 2027-01-14 | §0.2 |
| Claude Opus 4.5 (Anthropic) | 2027-01-22 | Route → `Inactive`, cost row → `Expired` (`EndedAt` already set). Reconfirmed on Anthropic's page today. |
| OpenAI `gpt-image-2` (secondary sources only) | 2027-02-10 | Confirm on OpenAI's page first |
| OpenAI `whisper-1` | 2027-02-26 | §0.2 |

---

## New Vendors Worth Considering

- **Amazon** — **[Applied]**, as an attribution-only vendor for Ergo (see above).

---

## Recommended Actions

### Applied this run: 3 models, 1 vendor, 8 vendor rows (5 routes), 3 cost rows, 3 routes → `Deprecated`, 0 deletions

1. **[Applied]** **GLM 5.4:** adds the model, a Z.AI route, an OpenRouter route and a Z.AI cost row.
2. **[Applied]** **MiniMax-M4:** adds the model, a MiniMax route, an OpenRouter route and a MiniMax
   cost row.
3. **[Applied]** **Amazon Ergo 1.0:** adds the model, a Bedrock route (tools `false` on the route)
   and a Bedrock cost row.
4. **[Applied]** **New `Amazon` vendor:** an attribution-only vendor row.
5. **[Applied]** **GPT 5, GPT 5-mini and o3:** the OpenAI routes are set to `Deprecated` (step 1 of
   2). GPT 5-nano is left `Active` (see Flagged item 2).
6. **[Verified, no change]** Anthropic's lineup, IDs, prices and deprecations; the Gemini 4 Argon and
   Carbon price step; Gemini 4 Live.

### Flagged, not applied

1. **[Flagged — deadline 2026-12-11, for the 2026-12-15 run]** **Finish the OpenAI retirement.** Set
   the GPT 5, GPT 5-mini and o3 OpenAI routes to `Inactive`, and set their cost rows (GPT 5 and
   GPT 5-mini) to `Expired`, keeping `EndedAt` at 2026-12-11.
2. **[Flagged — NEW, needs an engineer before 2026-12-11]** **The integration fixtures pin
   `gpt-5-nano` on OpenAI.** PE4's `PE4_MODEL_NAME = 'GPT 5-nano'` and the GPT 5-nano bindings in
   `.it-agent-prompts.json` and `.it-handoff-prompts.json` need retargeting to a model that is not
   being retired, for example GPT 5.4-nano. Until then, the GPT 5-nano OpenAI route cannot be retired
   without reddening the Integration Tier. The real API stops serving `gpt-5-nano` on 2026-12-11
   either way. A related item: the `OpenAI Codex (Cloud)` harness in
   `metadata/agent-harnesses/.agent-harnesses.json` has `DefaultModel: "o3"`, which OpenAI also
   retires on 2026-12-11.
3. **[Flagged — carried, meta, sixth week]** **The stored Routine prompt is out of date** against
   `ROUTINE_PROMPT.md` (see the banner). A human needs to copy the repo copy into the Routines UI.
4. **[Flagged — NEW]** **Qwen4-35B-A3B.** Before adding it, confirm the output price ($0.36 or $0.48)
   on Alibaba Model Studio's page for the region MJ uses. The probable shape is an
   Alibaba Cloud `QwenLLM` route (`qwen4-35b-a3b`), a 1,048,576-token context, and the price as
   confirmed.
5. **[Flagged — NEW]** **MiniMax-M4 max output.** It is set to 131,072. If MiniMax's API docs
   publish a higher limit, raise `MaxOutputTokens` on both routes.
6. **[Flagged — NEW, low]** **Three existing records use a raw UUID as `PriorVersionID`** instead of
   an `@lookup`: GLM 4.7, Claude Opus 4.6 and Claude Sonnet 4.6. They predate this run and
   presumably resolve, but they don't follow the `@lookup` convention.
7. **[Flagged — carried]** `metadata/actions/.generate-image.json` still names `'GPT 4.o Image 1.5'`
   in a parameter description. The text is cosmetic and the file is outside this routine's scope.
8. **[Flagged — carried]** **Gemini 2.5 Pro and Flash on Vertex AI.** One source gives a Vertex
   retirement date of 2026-10-20, still unconfirmed.
9. **[Flagged — carried]** **Routes with no cost row:** the GPT-6.2 Azure routes, the Claude Fable 5.2
   Bedrock route and the GPT-6.1 Terra Bedrock route.
10. **[Flagged — carried, environment]** **Vendor documentation sites are blocked.** Only
   `platform.claude.com` can be fetched directly.
11. **[Flagged — carried, code]** Anthropic API version `2026-10-21` removes `temperature`, `top_p`
    and `top_k`, which now return a 400 error. Reconfirmed on Anthropic's page today.
12. **[Flagged — carried, needs an engineer]** Several items need code work:
    - Six Groq routes are past their shutdown dates.
    - Several drivers are not registered: `MoonshotLLM`, `KimiLLM`, `QwenLLM`, `DeepSeekLLM` and
      `ZAILLM`. **GLM 5.4 uses `ZAILLM`, like GLM 5.2 and 5.3**, so it has the same exposure.
    - Gemini Omni 1.2 Flash and Nemotron 3.5 Transcribe need drivers.
13. **[Flagged — carried, still open]** Several earlier items are still unresolved:
    - The MiniMax-M3 price.
    - Cohere Command A+ pricing, and no cost rows on any Cohere reranker.
    - DeepSeek V4 Pro and V4 Flash have several concurrent `Active` cost rows.
    - Three Whisper cost rows have no `StartedAt`.
    - Vertex `gemini-2.0-flash-001` / `-lite-001`.
    - A `Decision` model type.
    - Mistral Large 3 / Medium 3.5 retire on 2027-04-30.
    - Kimi K2.6 / K2.7-Code have no shutdown date.
    - GPT-6 Cyber has no API ID.
    - Kimi K3.1 Pro on Bedrock.

### Settled by §0.7 — not raised again

The run followed decisions 1–7. It added no OpenRouter cost rows (decision 4), recorded
Ergo's US-profile and cache-write tiers in `Comments` (decision 6), changed no existing ranks
(decision 5), and pinned versioned IDs with no alias records (decision 2).

---

## Verification performed on this branch

- **§0.3 pre-flight check: run, printed `OK`.** The only vendor-status values written are
  `Deprecated` (3 routes) and `Active` (8 new rows), and the only cost-status value written is
  `Active` (3 new rows). **No cost row uses `Inactive`.**
- **`primaryKey` and `@lookup` checks: run, passed.** Every model, vendor row and cost row has a
  `primaryKey`, with no duplicates within an entity. Every `MJ: AI Vendors` lookup resolves against
  `.ai-vendors.json`, including the new `Amazon` row. The new `PriorVersionID` lookups resolve to
  GLM 5.3 and MiniMax-M3. No `sync` block was hand-written.
- **§0.6 `SupportsNativeToolCalling`: re-implemented and passed.** All LLMs state the flag, and no
  `Active` row on a driver in `DRIVERS_WITHOUT_TOOLS` resolves to `true`, including the new Ergo
  `BedrockLLM` row. The vitest test itself was not run, because this environment has no
  `node_modules`.
- **Diff shape:** `.ai-models.json` has about 300 insertions and 8 deletions; the deletions are the
  three changed `Status` values and four `Description` values. `.ai-vendors.json` has 10 insertions.
  The files were serialized with 2-space indentation, which was verified to round-trip byte-for-byte
  before editing.
- **`mj sync validate`: not run**, because it needs a database. The Integration Tier on the PR runs
  `mj sync push`.

---

## Research Sources

**First-party, read directly:**
- Anthropic model deprecations: <https://platform.claude.com/docs/en/about-claude/model-deprecations>
- Anthropic models overview: <https://platform.claude.com/docs/en/models/overview>

**First-party, read through domain-restricted search (sites blocked from this environment):**
- Z.AI: <https://docs.z.ai/guides/overview/pricing> ; <https://z.ai/pricing> ; <https://docs.z.ai/guides/llm/glm-5.4>
- MiniMax: <https://platform.minimax.io/docs/pricing/overview> ; <https://www.minimax.io/blog/m4> ; <https://platform.minimax.io/docs/m-plan/opencode>
- AWS: <https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html> ; <https://aws.amazon.com/products/ergo/pricing/> ; <https://aws.amazon.com/bedrock/pricing/> ; <https://aws.amazon.com/about-aws/whats-new/2026/12/agentcore-harness-amazon-ergo/>
- OpenAI deprecations: <https://developers.openai.com/api/docs/deprecations>
- Alibaba Model Studio: <https://www.alibabacloud.com/help/en/model-studio/qwen4-35b-a3b>

**Secondary sources:**
- GLM 5.4: <https://alphasignal.ai/news/z-ai-opens-glm-5-4-api-to-developers-at-no-extra-cost> ; <https://i10x.ai/news/glm-5-4-api-live-glm-5-3-prices-cheapest-hosts> ; <https://openrouter.ai/z-ai/glm-5.4>
- MiniMax-M4: <https://kissapi.ai/blog/minimax-m4-api-guide-2026.html> ; <https://blog.sandbase.ai/minimax-m4-official-launch/> ; <https://openrouter.ai/minimax/minimax-m4>
- Amazon Ergo: <https://www.datacamp.com/blog/amazon-ergo> ; <https://dev.to/damogallagher/amazon-ergo-on-bedrock-awss-first-open-weight-model-price-regions-licence-379b>
- Qwen4-35B-A3B: <https://www.datastudios.org/post/alibaba-qwen4-35b-a3b-open-weights-api-0-06-input-0-36-output> ; <https://kingy.ai/?p=940085> ; <https://letsdatascience.com/news/alibaba-qwen-releases-open-weight-qwen4-35b-a3b-under-apache-dfa38350>
- OpenAI Dec-11 shutdown: <https://community.openai.com/t/deprecation-notice-upcoming-model-shutdowns-in-2026/1379553> ; <https://privatedevops.com/news/openai-retires-gpt-5-o3-snapshots-december-2026> ; <https://pub.towardsai.net/openai-switched-off-agent-builder-on-november-30-gpt-5-and-o3-go-dark-on-december-11-3b695f90c9bf>
- Release trackers (used only to find candidates): <https://opper.ai/model-releases> ; <https://llmgateway.io/timeline> ; <https://www.nocode.mba/ai-release-tracker/2026/12> ; <https://slash-digital.io/en/insights/ai-models-2026/>

**Repo sources:** `reports/ai-model-research/ROUTINE_PROMPT.md` §0.2, §0.6, §0.7;
`metadata/CLAUDE.md` §1; `.claude/rules/changesets.md`;
`packages/AI/Core/src/__tests__/modelConfiguration.test.ts` (`DRIVERS_WITHOUT_TOOLS`).
