# AI Model & Vendor Weekly Intelligence Report

**Generated**: 2026-12-22
**Research Period**: 2026-12-15 → 2026-12-22
**Base Branch**: `next` (`22728e442`)
**Research Branch**: `claude/lucid-hamilton-cv9uzo`

> **Branch name.** The routine asks for `claude/ai-model-research-2026-12-22`. This session's harness
> assigned `claude/lucid-hamilton-cv9uzo` and allows pushes only to that branch, so this run used it.

> **The stored prompt is still out of date against the repo copy (eighth week).** The stored Routine
> prompt still lacks `ROUTINE_PROMPT.md` §0.6 (`SupportsNativeToolCalling`) and §0.7 (standing
> decisions). It still says "Do NOT include `primaryKey`", which contradicts `metadata/CLAUDE.md` §1.
> It still names `@memberjunction/ai`, `aiengine` and `core-entities` in the changeset, where
> `.claude/rules/changesets.md` says `@memberjunction/core` for a metadata-only branch. As in earlier
> weeks, this run followed the repo copy and the repo rules: every new record has a `primaryKey`,
> no `sync` blocks, and the changeset names `@memberjunction/core` at `minor`.

---

## Executive Summary

Anthropic released **Claude Opus 5.6** and **Claude Sonnet 5.6** on 2026-12-21. Both are GA on the
Claude API. Both are added, with Anthropic, Amazon Bedrock and Claude Code CLI routes. Pricing is
unchanged from the 5.5 generation ($4/$20 and $2/$10).

- **2 new models.** Claude Opus 5.6 and Claude Sonnet 5.6, verified on Anthropic's model pages,
  which this session could fetch directly.
- **0 pricing changes.**
- **3 retired vendor routes (§0.2 applied).** MiniMax retired **MiniMax-M2.5, MiniMax-M2.5-highspeed
  and MiniMax-M2.7** on its pay-as-you-go API on **2026-11-18**. The MiniMax routes are now
  `Inactive` and their cost rows `Expired` with `EndedAt: 2026-11-18`. MiniMax-M2.5-highspeed had
  no other provider, so the model is now `IsActive: false`.
- **2 routes → `Deprecated`.** Moonshot retires all **Kimi K2** models by the end of December 2026,
  so the Moonshot routes for **Kimi K2.6** and **Kimi K2.7-Code** are now `Deprecated`.
- **1 description note.** Google moved the shutdown of `gemini-3.1-flash-tts-preview` from the
  rumoured 2026-12-18 to **no earlier than 2027-01-30**.

The longer-running items are unchanged:
- The Gemini 4 Argon prompt retarget is not done. There are now 11 rows; last week counted 10.
- GPT 5-nano integration fixtures are still pinned.
- The Codestral 2508 step 2 is due on the next run.

---

## Current Inventory Snapshot

All files in `metadata/ai-models/` (`.ai-models.json` plus 15 satellite files) hold:

| | Before this run | After this run |
|---|---|---|
| Model records | 287 (`.ai-models.json`: 260) | **289** (`.ai-models.json`: 262) |
| Models with `IsActive: true` | 235 | **236** (+2 new, −1 MiniMax-M2.5-highspeed) |
| Vendor rows | 837 | **845** |
| Cost rows | 386 | **390** |

> The model count grew by 6 between last week's report (281) and this run's starting point (287).
> Feature PRs added those 6 outside this routine: Gemini Helium, GPT-Live 1.2, SubQ Savant 1.5,
> SubQ Snap, and the realtime-voice work. A 16th file, `.subq-snap-models.json`, now exists.

Active models by Model Developer: OpenAI 50, Google 28, Anthropic 21, Alibaba Cloud 21, Mistral AI 10,
Z.AI 10, Moonshot AI 7, x.ai 7, Meta 6, MiniMax 5, plus 17 smaller vendors.

| Vendor | Change this run | Last touched by this routine |
|---|---|---|
| Anthropic | +Claude Opus 5.6, +Claude Sonnet 5.6 | **2026-12-22** |
| MiniMax | M2.5 / M2.5-highspeed / M2.7 MiniMax routes retired | **2026-12-22** |
| Moonshot AI | Kimi K2.6 / K2.7-Code routes → `Deprecated` | **2026-12-22** |
| Google | Gemini 3.1 Flash TTS description (shutdown date) | **2026-12-22** |
| Mistral AI, DeepSeek | checked; Codestral step 2 scheduled | 2026-12-15 |
| OpenAI, Alibaba Cloud, OpenRouter, Azure | checked, no change | 2026-12-14 |
| Z.AI, Amazon Bedrock | checked, no change | 2026-12-08 |
| x.ai, Groq, Cerebras, Fireworks.ai | checked, no change | (no change) |

---

## New Models Available

### Claude Opus 5.6 — Anthropic — **[Applied]**

| | |
|---|---|
| API id | `claude-opus-5-6` (Claude API, Google Cloud, Foundry, Claude Platform on AWS); Bedrock `global.anthropic.claude-opus-5-6` |
| Released | 2026-12-21, GA ("Active (latest)"); retirement not sooner than 2027-12-21 |
| Pricing | $4 / $20 per 1M; cache read $0.20; 5-min cache write $5; 1-h cache write $8; Batch 50% off |
| Limits | 1M context, 128K max output |
| Capabilities | Adaptive thinking always on, default effort `medium`; text + image in, text out; knowledge cutoff Oct 2026 |
| Restrictions | Forced tool use, prefill and sampling params can return 400; requires 30-day data retention unless ZDR-eligible |
| Ranks | PowerRank 28, SpeedRank 8, CostRank 9. One PowerRank step above Opus 5.5 (27), level with Fable 5.2 (28); speed and cost match Opus 5.5 |

**Routes modelled:**
- **Anthropic** (`AnthropicLLM`): `Active`, Priority 1.
- **Amazon Bedrock** (`BedrockLLM`, `global.anthropic.claude-opus-5-6`): **`Preview`** under
  standing decision 1. AWS's model card says Opus 5.6 is for eligible customers only, billed through
  AWS Marketplace. The route sets `SupportsNativeToolCalling: false`, as every other Bedrock row does.
- **Claude Code CLI** (`ClaudeCodeHarnessLLM`): `Active`, matching every other current Claude model.

`PriorVersionID` points to Claude Opus 5.5. The Image and PDF input modality rows are copied from
Opus 5.5 / Sonnet 5.5.

### Claude Sonnet 5.6 — Anthropic — **[Applied]**

| | |
|---|---|
| API id | `claude-sonnet-5-6`; Bedrock `global.anthropic.claude-sonnet-5-6` |
| Released | 2026-12-21, GA; retirement not sooner than 2027-12-21 |
| Pricing | $2 / $10 per 1M; cache read $0.10; 5-min cache write $2.50; 1-h cache write $4; Batch 50% off |
| Limits | 1M context, 128K max output |
| Capabilities | Adaptive thinking always on, default effort `medium`; text + image in, text out; knowledge cutoff Oct 2026 |
| Ranks | PowerRank 24, SpeedRank 7, CostRank 5. One PowerRank step above Sonnet 5.5 (23); speed and cost match it |

Routes: Anthropic (`Active`), Amazon Bedrock (`Active`; Sonnet 5.6 is GA on Bedrock per the AWS
model card), Claude Code CLI (`Active`). `PriorVersionID` points to Claude Sonnet 5.5.

**Not modelled for either model:**
- **OpenRouter:** the slug is unverified, and standing decision 4 means no cost row anyway.
- **Antigravity CLI:** there is no source saying it exposes 5.6.
- **Opus 5.6 fast mode:** Google Cloud only, "premium pricing", no published rate.

### Seen, not added

| Model | Vendor | Why not |
|---|---|---|
| **Mistral 5 Flash** (`mistral-5-flash`, $0.21/$0.60, 1M ctx, 256K out) and **Mistral 5 Nano** (`mistral-5-nano`, $0.105/$0.30) | Mistral AI | Released 2026-12-17 as **Public Preview**. Prices come from search snippets of `docs.mistral.ai`, which did not resolve from this session. One source said the pricing page did not list them on Dec 18. Flagged item 4. |
| **Voxtral 3.1** audio family | Mistral AI | Public Preview 2026-12-21. Only the release-note title is known: no ids, no prices. No Mistral speech driver in MJ. |
| **GPT-6.2 Cyber**, **GPT-Ada** | OpenAI | Gated: Daybreak Red / Voyager partner programs. Not self-serve. |
| **Gemini Transcribe 1** | Google | Carried from last week (Flagged item 5). Google calls it a drop-in for `gemini-3.5-transcribe`. Two open forum reports say it silently truncates output. |
| **Meta Muse Glimmer 1.5**, **Prime Intellect INTELLECT-4**, **Qwen3.8 Flash Next**, **Inworld TTS-2** | various | OpenRouter listings only; no first-party API or price verified. |
| **NVIDIA Nemotron 3.5 Decision 8B** | NVIDIA | A classification/decision model, not a chat LLM. No first-party price. |
| **Cohere Parse 5.1** | Cohere | A document parser ($1 per 1,000 pages), not an LLM or reranker. |
| **MiniMax-M4-Highspeed**, **kimi-k3.1-pro-highspeed** | MiniMax, Moonshot | Listed in vendor docs; no price found. |
| **Inkling 2 Small on Cerebras** (`inkling-2-small`, $0.19/$1.50) | Cerebras | Limited preview through 2027-01-13. Search snippet only. |
| **Grok 4.8** | x.ai | Announced to "ship next week" on 2026-12-17. No API id or price yet. |

---

## Pricing Changes Detected

None this run.

| Model | Vendor | Previous (In/Out) | Current (In/Out) | Change |
|---|---|---|---|---|
| Claude Opus 5.6 vs 5.5 | Anthropic | $4 / $20 | $4 / $20 | 0% (new model) |
| Claude Sonnet 5.6 vs 5.5 | Anthropic | $2 / $10 | $2 / $10 | 0% (new model) |

**Scheduled for 2027-01-01, already in MJ:** Gemini 3.8 Flash's intro rate ends, moving from
$0.75/$3.75 to $1.50/$7.50. MJ already carries both cost rows.

**Peak pricing on `deepseek-flash`:** DeepSeek's pricing page now shows peak-hour rates of
$0.30/$1.20 alongside the off-peak $0.15/$0.60 that MJ carries. This is a time-of-day tier, which
standing decision 6 says to record and not re-flag. The search tool inferred which column belongs to
which model, so the mapping should be confirmed before any row is added.

---

## Model Updates & New Versions

- **Gemini 3.1 Flash TTS** — **[Applied, description only]**. Google moved the Gemini API shutdown
  of `gemini-3.1-flash-tts-preview` to **no earlier than 2027-01-30**. Last week's report recorded
  2026-12-18 from a forum post, and that shutdown did not happen. The same move applies to
  `gemini-2.5-flash-preview-tts` and `gemini-2.5-pro-preview-tts`. Replacements:
  `gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts`.
  - Evidence: LiteLLM PR #59591 (merged 2026-12-18), which quotes the official deprecations page on
    that day, plus Cloud Changelog.
  - Routes stay `Active`. Apply §0.2 after the shutdown actually happens.

---

## Deprecated / Sunset Models

### MiniMax-M2.5, MiniMax-M2.5-highspeed, MiniMax-M2.7 — MiniMax — **[Applied, §0.2]**

- **Dates:** MiniMax's model list says the M2.5 and M2.7 families were closed to new users on
  2026-10-19 and **retired on 2026-11-18**. Its retired-models table lists MiniMax-M2.7,
  M2.7-highspeed, M2.5 and M2.5-highspeed.
  - Pay-as-you-go API requests no longer work.
  - Token Plan / M Plan subscribers are auto-routed to M3.1 Flash.
- **Replacement:** MiniMax-M3 / M3.1 Flash.
- **Applied:**
  - MiniMax Inference Provider route → `Inactive` on all three models.
  - MiniMax cost row → `Expired` with `"EndedAt": "2026-11-18T00:00:00.000Z"` and an EXPIRED note
    plus the source URL.
- **Left alone:**
  - Model Developer rows stay `Active`.
  - **OpenRouter and Fireworks.ai routes stay `Active`.** The weights are open, and those hosts still
    serve them.
  - Their cost rows are unchanged.
- **MiniMax-M2.5-highspeed → `IsActive: false`.** MiniMax was its only Inference Provider.
- **Caveat:** two older MiniMax guide pages (the text-generation guide and the Token Plan pricing
  page) still describe M2.7 as available. The retired-models table is the specific statement, and
  the Plan auto-routing explains why those pages still read as live.
- **Bindings:** no prompt, agent or fixture in `metadata/` or `metadata-optional/` references these
  three models.

### Kimi K2.6, Kimi K2.7-Code — Moonshot AI — **[Applied: step 1 of 2]**

- **Dates:** Moonshot's model list marks `kimi-k2.6`, `kimi-k2.7-code` and the highspeed variant as
  deprecated, with deprecation "expected in late December 2026". Its pricing page says Moonshot will
  "retire all K2 series models by the end of December 2026". They have been closed to new users since
  2026-10-31 / 11-01.
  - **No exact day is published.**
  - A third-party gateway claims 2026-12-18; this is not confirmed by Moonshot.
- **Replacement:** Kimi K3 / K3.1 Pro. Both are already in MJ.
- **Step 1, this run:** both Moonshot Inference Provider routes → **`Deprecated`**, and the
  descriptions record the plan. This is the same first step used for Codestral 2508 last week.
- **Step 2, the 2027-01-04 run:** if Moonshot has published the retirement, apply §0.2. Use
  `EndedAt` = the published day, or `2026-12-31T00:00:00.000Z` if Moonshot only confirms "end of
  December".
- **Left alone:** OpenRouter routes stay `Active` (open weights).
- **Bindings:** no prompt pins these models.

### Codestral 2508 — Mistral AI — **[Scheduled: step 2 on 2027-01-04]**

- Retirement on **2026-12-31** re-confirmed on Mistral's model page. The route was already moved to
  `Deprecated` last week.
- Next run: route → `Inactive`; Mistral cost row → `Expired`, `"EndedAt": "2026-12-31T00:00:00.000Z"`.

### Watch list (no MJ change this run)

| Item | Date | Source quality | MJ state |
|---|---|---|---|
| Claude Opus 4.5 (`claude-opus-4-5-20251101`) | retires **2027-01-22** (verified on Anthropic deprecations page; recommended replacement now `claude-opus-5-6`) | official, fetched | Anthropic route already `Deprecated` |
| OpenAI `gpt-4o`, `gpt-4o-mini`, `gpt-4.1`, `gpt-4.1-mini` | shutdown **2027-01-14** | official page via search snippet | Active. Check the GPT 4.1 / 4o bindings before the 2027-01-11 run. |
| OpenAI `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts` | **2027-01-06** per a user-reported email | community thread only | Active |
| OpenAI `gpt-realtime` / `gpt-4o-realtime` family | 2027-01-20 | low confidence | Active |
| Azure `o1`, `o3`, `o3-mini`, `o4-mini` | retired **2026-11-19** per the Foundry retirement table | search snippet of learn.microsoft.com | Azure routes `Active`. Flagged item 6. |
| Qwen `qwen3.5-plus`, `qwen3.5-397b-a17b` | offline **2027-01-19** ("subject to change") | official via snippet | MJ has Qwen 3.5 Plus via OpenRouter only. No first-party row. |
| Mistral Large 3, Mistral Medium 3.5 | retire **2027-04-30** | official | Carried from 2026-11-01. Still `Active` by design. |
| Amazon Bedrock Claude Opus 4.1 | EOL 2027-01-08 | official via snippet | Not in MJ |

---

## New Vendors Worth Considering

None this run. Prime Intellect (INTELLECT-4) and Inworld (TTS-2) are reachable only via OpenRouter
for now.

---

## Recommended Actions

### Applied this run: 2 models, 0 vendors, 4 new cost rows; 3 routes → `Inactive`, 3 cost rows → `Expired`, 2 routes → `Deprecated`, 1 model → `IsActive: false`, 6 descriptions

1. **[Applied]** **Claude Opus 5.6** added, with these routes:
   - Anthropic `Active`.
   - Bedrock `Preview`.
   - Claude Code CLI `Active`.

   Two cost rows were added: Anthropic and Bedrock.
2. **[Applied]** **Claude Sonnet 5.6** added, with these routes:
   - Anthropic `Active`.
   - Bedrock `Active`.
   - Claude Code CLI `Active`.

   Two cost rows were added: Anthropic and Bedrock.
3. **[Applied]** **MiniMax-M2.5 / M2.5-highspeed / M2.7**: §0.2 on the MiniMax routes,
   `EndedAt: 2026-11-18`. M2.5-highspeed is now `IsActive: false`.
4. **[Applied]** **Kimi K2.6 / K2.7-Code**: Moonshot routes → `Deprecated`.
5. **[Applied]** **Gemini 3.1 Flash TTS**: description records the 2027-01-30 earliest shutdown.
6. **[Verified, no change]** Anthropic lineup and deprecations; Grok 4.7 pricing; Codestral 2508
   date; Gemini Helium, Gemini Live 1 and GPT-Live 1.2 already present; no Groq or Cerebras shutdowns
   in the window.

### Flagged, not applied

1. **[Flagged — carried, overdue since 2026-12-15]** **Retarget the Gemini 4 Argon prompts.** There
   are now **11** Google-vendor `Gemini 4 Argon` AI Prompt Model rows:
   - `metadata/prompts/.video-studio-prompts.json` ×8
   - `.chief-of-staff-prompts.json` ×2
   - `.research-report-writer-prompt.json` ×1

   Point them at `Gemini 4 Carbon`, then apply §0.2 to the Argon Google route:
   - Route → `Inactive`.
   - The $4/$20 cost row → `Expired`, `EndedAt: 2026-12-15T00:00:00.000Z`.

   Google confirms that API calls to `gemini-4-argon` auto-route to `gemini-4-carbon` at Carbon rates
   and that new projects cannot call Argon. The Vertex route stays: Vertex keeps Argon until at least
   2027-10-13. The earlier $2/$10 intro-rate rows already carry `EndedAt: 2026-12-01`, so only the
   $4/$20 Google row needs the §0.2 treatment.
2. **[Flagged — carried, overdue since 2026-12-11]** **GPT 5-nano's OpenAI route is still
   `Active`.** OpenAI confirms the `gpt-5-nano` shutdown on 2026-12-11; its named replacement is
   `gpt-6-luna`. Fixture pins have shrunk since last week, but these remain:
   - `metadata-optional/integration-test/ai-prompts/.it-handoff-prompts.json` ×1
   - `.it-decisions-switch-prompts.json` ×1
   - `PE4_MODEL_NAME` in `packages/TestingFramework/integration-test-suite/src/checks/prompt-eval-harness.checks.ts`

   Retarget those, then apply §0.2. Also, the `OpenAI Codex (Cloud)` harness in
   `metadata/agent-harnesses/.agent-harnesses.json` still has `DefaultModel: "o3"`, which was retired
   on 2026-12-11.
3. **[Flagged — scheduled]** **Codestral 2508 step 2** and **Kimi K2 step 2** on the 2027-01-04
   run.
4. **[Flagged — NEW]** **Mistral 5 Flash / Mistral 5 Nano.** These are open-weight, 1M-context,
   tool-calling models in public preview since 2026-12-17. Add them once `docs.mistral.ai/models`
   can be read directly to confirm the ids and the pricing table, or when they reach GA. The likely
   shape:
   - Mistral AI Model Developer row.
   - `MistralLLM` route. Mistral is in `DRIVERS_WITHOUT_TOOLS`, so the vendor row needs
     `SupportsNativeToolCalling: false`.
   - OpenRouter route.
   - Cost rows: Flash $0.21 / $0.60 (cached $0.025); Nano $0.105 / $0.30 (cached $0.0125).
5. **[Flagged — carried]** **Gemini Transcribe 1.** Verify `GeminiSpeechToText` against
   `gemini-transcribe-1` before adding. There are two open forum reports of silent truncation:
   - Diarization over 15 minutes.
   - A 60-second silence gap.
6. **[Flagged — NEW, needs first-party read]** **Azure o-series retirements.** A search snippet of
   Microsoft's Foundry retirement table dates the retirement of `o1`, `o3`, `o3-mini` and `o4-mini`
   (and others) to **2026-11-19**. MJ's Azure routes for all four are `Active`, and
   `learn.microsoft.com` did not resolve from this session. Confirm the dates, then apply §0.2 to the
   Azure routes only. The same source lists Azure classic managed-compute `mercury-2` retiring
   2026-12-01; that may be a different deployment type from MJ's `Azure:mercury-2` route.
7. **[Flagged — NEW, needs first-party read]** **Other leads found this week:**
   - **Azure GPT-6.3 Astra:** a Microsoft blog snippet says the model is now GA in Foundry at $8/$40,
     but MJ's route is `Preview` with no Azure cost row.
   - **`grok-build-0.1`:** third-party sources say it reached end of life on 2026-11-19. MJ's x.ai,
     OpenRouter and Grok Build CLI routes are all `Active`.
   - **Fireworks.ai `gpt-oss-120b`:** serverless decommission is variously dated 2026-11-07 or
     2026-11-20. The model page shows serverless as "Not supported".
   - **Vertex AI `gemini-2.5-pro` / `gemini-2.5-flash`:** possibly retired 2026-10-20.

   None of these could be confirmed on a vendor page this run.
8. **[Flagged — NEW, low]** **Missing Bedrock / Fireworks routes for models MJ already carries.**
   These were found this week, but the prices come from search snippets only:
   - GPT-6.3 Astra on Bedrock: `global.openai.gpt-6.3-astra`, $8/$40.
   - GLM 5.4 on Bedrock: `global.zai.glm-5.4`, $1.40/$4.40, eligible customers only.
   - MiniMax-M4 on Fireworks: `accounts/fireworks/models/minimax-m4`, $0.80/$3.10.
   - DeepSeek V4.1 Flash 1214 on Fireworks: `accounts/fireworks/models/deepseek-v4p1-flash-1214`,
     $0.15/$0.60.
9. **[Flagged — carried, meta, eighth week]** **The stored Routine prompt is out of date** against
   `ROUTINE_PROMPT.md`. A human needs to paste the repo copy into the Routines UI. Step 1 should also
   say the inventory spans every `metadata/ai-models/.*.json` file; there are 16 now.
10. **[Flagged — carried]** These items from earlier reports are still open:
    - Groq dead routes: `qwen/qwen3.6-27b` (2026-09-14), `llama-3.1-8b-instant` and
      `llama-3.3-70b-versatile` (2026-08-16).
    - DeepSeek V4 Flash's `deepseek-v4-flash` route (legacy name, now served by `deepseek-flash`).
    - The MiniMax-M4 max-output check.
    - Raw-UUID `PriorVersionID`s on GLM 4.7, Claude Opus 4.6 and Claude Sonnet 4.6.
    - `'GPT 4.o Image 1.5'` in `.generate-image.json`.

---

## Verification

- **§0.3 pre-flight:** passed (`OK`) over **all 16** `metadata/ai-models/.*.json` model files.
- **`@lookup` targets introduced:** all already exist.
  - Vendors: `Anthropic` and `Amazon Bedrock` (`.ai-vendors.json`), `Claude Code CLI`
    (`.cli-harness-vendors.json`).
  - Models: `Claude Opus 5.5` and `Claude Sonnet 5.5` as `PriorVersionID`.
  - Modalities: `Image` and `File`.
- **Primary keys:** all 18 new records have a hardcoded uppercase UUID, each checked to appear
  nowhere else in `metadata/` or `metadata-optional/`. `uuidgen` is not installed in this container,
  so they came from the kernel generator (`/proc/sys/kernel/random/uuid`). No `sync` blocks were
  authored.
- **§0.6 (`SupportsNativeToolCalling`):**
  - Both new LLMs set `true` at model level.
  - Both Bedrock rows override to `false`, because `BedrockLLM` is in `DRIVERS_WITHOUT_TOOLS`.
  - The other routes use `AnthropicLLM` and `ClaudeCodeHarnessLLM`, which are not on that list.
  - `modelConfiguration.test.ts` itself was not run: this container has no `node_modules`.
- **Formatting:** edits were made as targeted text replacements keyed on `primaryKey` IDs, so
  existing `\u` escapes and line layout are untouched.
- **Integration Tier:** CI runs `mj sync push` on the PR. Check it there.

---

## Research Sources

- Anthropic (fetched directly):
  - https://platform.claude.com/docs/en/models/opus-5-6/overview
  - https://platform.claude.com/docs/en/models/sonnet-5-6/overview
  - https://platform.claude.com/docs/en/release-notes/overview
  - https://platform.claude.com/docs/en/about-claude/model-deprecations
  - https://www.anthropic.com/claude-opus-5-6-and-sonnet-5-6
- AWS Bedrock:
  - https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-opus-5-6.html
  - https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-sonnet-5-6.html
  - https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-3-astra.html
  - https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-zai-glm-5-4.html
  - https://docs.aws.amazon.com/bedrock/latest/userguide/model-lifecycle-legacy.html
- MiniMax:
  - https://platform.minimax.io/docs/faq/models
  - https://platform.minimax.io/docs/release-notes/models
  - https://platform.minimax.io/docs/api-reference/api-overview
- Moonshot / Kimi:
  - https://platform.kimi.ai/docs/models
  - https://platform.kimi.ai/docs/pricing/chat
  - https://platform.kimi.ai/docs/platform-changelog
- Mistral:
  - https://docs.mistral.ai/resources/release-notes/2026-12-17-mistral-5-nano-and-flash-public-preview
  - https://docs.mistral.ai/models/mistral-5-flash
  - https://docs.mistral.ai/models/mistral-5-nano
  - https://docs.mistral.ai/inference/pricing
  - https://docs.mistral.ai/models/codestral-25-08
  - https://docs.mistral.ai/models
- Google:
  - https://ai.google.dev/gemini-api/docs/deprecations
  - https://ai.google.dev/gemini-api/docs/changelog
  - https://ai.google.dev/gemini-api/docs/pricing
  - https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-argon
  - https://discuss.ai.google.dev/t/gemini-transcribe-1-omits-a-speech-segment-across-a-60s-silence-gap-unless-timestamp-granularities-word-is-set/212511
  - https://discuss.ai.google.dev/t/gemini-transcribe-1-returns-partial-transcripts-with-no-error-diarization-over-15-min-long-audio/212423
- OpenAI / Azure:
  - https://developers.openai.com/api/docs/deprecations
  - https://developers.openai.com/api/docs/models/gpt-6.2-cyber
  - https://openai.com/index/introducing-gpt-live-1-2/
  - https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/gpt-6-3-astra-is-broadly-available-in-microsoft-foundry/4582566
- DeepSeek:
  - https://api-docs.deepseek.com/updates/
  - https://api-docs.deepseek.com/quick_start/pricing/
- Alibaba Cloud: https://www.alibabacloud.com/help/en/model-studio/model-depreciation
- Fireworks:
  - https://fireworks.ai/blog/minimax-m4-fireworks
  - https://fireworks.ai/models/deepseek-ai/deepseek-v4p1-flash-1214
  - https://docs.fireworks.ai/updates/changelog
- Cerebras:
  - https://cerebras.ai/blog/inkling-2
  - https://inference-docs.cerebras.ai/support/deprecation
- Groq: https://console.groq.com/docs/deprecations
- NVIDIA: https://build.nvidia.com/nvidia/nemotron-3.5-decision-8b/modelcard
- Meta: https://research.meta.ai/blog/muse-glimmer-1-5
- Cohere: https://docs.cohere.com/changelog/parse-v5-1

> **Access note.** Only `platform.claude.com` (and github.com) could be fetched directly from this
> session. Every other vendor host failed DNS, as in earlier weeks. Everything else above comes from
> WebSearch limited to the vendor's own domain. JSON edits were made only where the vendor's own
> page states the fact (Anthropic by direct fetch; MiniMax and Moonshot via their own docs' search
> snippets).
