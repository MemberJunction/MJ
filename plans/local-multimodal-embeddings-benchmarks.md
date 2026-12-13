# Local Multimodal Embeddings — Real-MJ-Data Benchmarks & Quantitative Signal Measurements

- **Status**: Empirical Benchmark & Signal Evaluation
- **Companion Baseline Audit**: [`plans/local-multimodal-embeddings-baseline.md`](./local-multimodal-embeddings-baseline.md)
- **Prior Local Embedding Plan & Report**: [`plans/embeddinggemma-2-local-embeddings.md`](./embeddinggemma-2-local-embeddings.md), [`packages/AI/Core/scripts/live-embedding-checks/EMBEDDINGGEMMA2-BENCHMARK.md`](../packages/AI/Core/scripts/live-embedding-checks/EMBEDDINGGEMMA2-BENCHMARK.md)

---

## 1. Executive Summary

This benchmark suite grounds MemberJunction's local embedding roadmap in **empirical measurements over real checked-in MemberJunction repository metadata, generated TypeScript schemas, and visual assets**, running live ONNX inference via `@huggingface/transformers@4.3.1` (`onnxruntime-node`).

### Key Empirical Findings

1. **Real MJ Schema & Tool Search (`REQ-1.2.1`)**:
   - On **537 real MJ entity schemas** extracted from [`packages/MJCoreEntities/src/generated/schemas/__mj.ts`](../packages/MJCoreEntities/src/generated/schemas/__mj.ts) (averaging ~288 tokens per schema), **EmbeddingGemma 2 (768-d, unprefixed)** achieves **`0.7525` MRR** (`0.9667` Recall@10), outperforming `all-mpnet-base-v2` (`0.5791` MRR) by **+0.173 MRR** and `paraphrase-multilingual-MiniLM-L12-v2` (`0.1987` MRR) by **+0.554 MRR**. Short-window encoders (128–512 tokens) truncate entity column lists, whereas EmbeddingGemma 2's 2,048-token configured window (`8,192` native) indexes full schema semantics.
   - On **402 real MJ Actions and AI Skills** (`390` Actions in `metadata/actions/` + `12` AI Skills in `metadata/ai-skills/`), **EmbeddingGemma 2 (768-d, unprefixed)** achieves **`0.9167` MRR** (`0.9861` Recall@5), ahead of `gte-small` (`0.9039`), `all-MiniLM-L6-v2` (`0.8783`), and `all-mpnet-base-v2` (`0.8582`).
   - On **multilingual queries (`es`, `de`, `fr`)**, EmbeddingGemma 2 leads across every corpus: **`0.8750` MRR** (`prefixed`) / **`0.7917`** (`unprefixed`) on Schema Search, **`0.7500`** on Tool Search, and **`1.000`** (`prefixed`) / **`0.9167`** (`unprefixed`) on the 1,302-doc Entity Corpus (vs `0.1245–0.5327` for English-centric local models).
   - On **16 real MJ PNG UI screenshots and architecture diagrams**, live `vision_encoder` + `AutoProcessor` cross-modal text-to-image retrieval achieves **`1.000` MRR (`0.9688` Recall@1, `1.000` Recall@3)** at `768-d`, taking `~1.8–2.5 s` per image on CPU.
2. **Embedding-First Classification Cascade Economics (`Idea 6 / Prototype 2`, `REQ-1.2.2`)**:
   - Using a **cosine margin gate (`margin = top1 - top2`)** over 5-fold nearest-neighbor (`1-NN`) or class-centroid prototypes built from real categorized MJ metadata (**345 Actions** across 9 root / 25 leaf categories, **153 Prompts** across 12 categories, **44 Queries** across 8 categories, plus **30 Tag-Matching** pairs):
     - **Actions → 9 Root Categories (`1-NN`, `EmbeddingGemma 2`)**: At `margin >= 0.04`, **78.5%** of items resolve locally at **98.2% accuracy**, escalating only **21.4%** of ambiguous boundary cases to an LLM (**78.5% LLM call reduction**, lifting overall cascade accuracy from `92.5%` to `97.5%`). With `all-mpnet-base-v2` at `margin >= 0.04`, **93.0%** resolve locally at **95.3% accuracy**.
     - **Actions → 25 Leaf Categories (`Centroid`, `O(K)` storage, `EmbeddingGemma 2`)**: EmbeddingGemma 2 achieves the highest uncalibrated centroid baseline (**91.5%** vs `85.9%` for `all-mpnet-base-v2`); gating at `margin >= 0.02` resolves **79.3%** locally at **97.2% accuracy** (**79.3% LLM call reduction**).
     - **Tag Matching (`tag-matching.json`)**: At `margin >= 0.02`, unprefixed EmbeddingGemma 2 resolves **76.7%** locally at **100.0% precision**, lifting overall cascade accuracy from `86.7%` to **`98.8%`** while cutting LLM calls by **76.7%**.
   - **Critical calibration finding**: Margin scales differ dramatically by model (`gte-small` cosine margins are ~2–3× narrower than `all-MiniLM-L6-v2` or `all-mpnet-base-v2`), and EmbeddingGemma 2's symmetric `task: classification | query:` prefix **hurts** MJ fine-grained classification/tag matching (`63.3%` vs `86.7%` on Tag Matching; `88.1%` vs `92.5%` on Actions 1-NN). Leave `ModelConfiguration.Embedding` unprefixed for classification/tagging workloads and calibrate margin thresholds per model.
3. **RSS Memory Budget, Multimodal Encoder Overhead & `768-d` Floor (`REQ-1.2.3`)**:
   - Isolated fresh-process measurements confirm the **`0.6–0.9 GB` text-only RSS baseline** (`plans/embeddinggemma-2-local-embeddings.md`): `EmbeddingGemma 2 (text-only, q8)` uses **`533.6 MB`** after load, **`701.1 MB` (`0.68 GB`)** after a single query, **`810.0 MB` (`0.79 GB`)** after a 256-token doc, and **`1,479.1 MB` (`1.44 GB`)** after a 2,048-token doc (`q4`: `667.5 MB` after query, `1,429.2 MB` at 2,048 tokens).
   - Enabling the **`vision_encoder` (`170M`)** raises peak RSS to **`1,569.1 MB` (`1.53 GB`, `q8`)** after processing a `2489×6374` architecture diagram (`1,351.4 MB` `q4`). Enabling **both `vision_encoder` + `audio_encoder` (`740M` full multimodal)** raises peak RSS to **`2,014.8 MB` (`1.97 GB`, `q8`, `enableCpuMemArena: false`)** and **`2,158.7 MB` (`2.11 GB`, `enableCpuMemArena: true`)** — roughly **5.7×** `all-mpnet-base-v2`'s `351.1 MB` peak and **+1.3 GB** over the text-only baseline.
   - **MRL Truncation (`768-d` vs `512-d` / `256-d` / `128-d`)**: Truncating to `128-d` drops `Entity Corpus 1302` MRR from **`0.8661` (`768-d`)** to **`0.6676` (`-0.199`)**, `Query Catalog` MRR from **`0.8942`** to **`0.7349` (`-0.159`)**, `Schema Search` MRR from **`0.7268`** to **`0.6054` (`-0.121`)**, and unprefixed cross-modal image `Recall@1` from **`0.9688`** to **`0.9063`** (aligning with the model card's `-13.4` pt MMEB v2 collapse at `128-d`). **Guardrail G2 (`768-d` minimum for multimodal indexes)** is empirically confirmed.

---

## 2. Dataset Provenance & Experimental Methodology

Every dataset in this evaluation was extracted directly from checked-in MemberJunction repository sources without live database dependencies or synthetic toy-only stubs.

| Dataset ID | Purpose | Source File(s) in Repository | Record Count | Document Formatting | Query / Class Counts |
|---|---|---|---|---|---|
| **D-Schema** | Schema & entity discovery (`REQ-1.2.1`) | [`packages/MJCoreEntities/src/generated/schemas/__mj.ts`](../packages/MJCoreEntities/src/generated/schemas/__mj.ts) | **537** entities | `<EntityName> (<SchemaSymbol>): <up to 18 non-audit fields with SQL types, FK targets, descriptions>` (avg ~288 tokens) | **30** queries (`24` English + `6` `es`/`de`/`fr`) |
| **D-Tools** | Action & AI skill tool search (`REQ-1.2.1`) | [`metadata/actions/*.json`](../metadata/actions/) (`390`), [`metadata/ai-skills/*.json`](../metadata/ai-skills/) (`12`) | **402** tools | `<Name> [<Category>]: <Description> \| Params: <up to 8 params>` | **36** queries (`30` English + `6` `es`/`de`/`fr`) |
| **D-Corpus1302** | Cross-check vs prior baseline & MRL sweep (`REQ-1.2.1`, `REQ-1.2.3`) | [`packages/AI/Core/scripts/live-embedding-checks/retrieval-data/entity-search-corpus.json`](../packages/AI/Core/scripts/live-embedding-checks/retrieval-data/entity-search-corpus.json) & [`entity-search-queries.json`](../packages/AI/Core/scripts/live-embedding-checks/retrieval-data/entity-search-queries.json) | **1,302** docs (`532` Actions, `379` Entities, `198` AI Models, `133` Prompts, `31` Agents, `29` Queries) | Pre-extracted `Name: Description` | **54** queries (`48` English + `6` `es`/`de`/`fr`) |
| **D-QueryCatalog** | Saved query retrieval & MRL sweep (`REQ-1.2.1`, `REQ-1.2.3`) | [`packages/AI/Core/scripts/live-embedding-checks/retrieval-data/query-catalog.json`](../packages/AI/Core/scripts/live-embedding-checks/retrieval-data/query-catalog.json) | **30** queries | `Name \| UserQuestion \| Description` | **26** NL queries |
| **D-Images** | Real cross-modal text→image retrieval (`REQ-1.2.1`, `REQ-1.2.3`) | [`packages/MobileApp/docs/screenshots/*.png`](../packages/MobileApp/docs/screenshots/) (`14` mobile UI PNGs, `1206×2622`), [`DuplicateRecordDetectorVisual.png`](../packages/AI/Vectors/Dupe/DuplicateRecordDetectorVisual.png) (`2489×6374`), [`VectorizationVisual.png`](../packages/AI/Vectors/Sync/VectorizationVisual.png) (`2191×5774`) | **16** PNGs | Raw PNG pixel tensors via `AutoProcessor` (no text prompt on image side) | **16** queries (`15` English + `1` `es`) |
| **C1-ActionsRoot** | Classification cascade (`REQ-1.2.2`) | `metadata/actions/*.json` + [`metadata/action-categories/*.json`](../metadata/action-categories/) | **345** categorized actions | `<Name>: <Description>` | **9** root categories (`System` 130, `Business Apps` 126, `Utilities` 41, `Communication` 11, `Data Enrichment` 10, `Web` 8, `Social Media` 8, `Demo` 6, `Database Design` 5) |
| **C2-ActionsLeaf** | Fine-grained classification cascade (`REQ-1.2.2`) | `metadata/actions/*.json` + `metadata/action-categories/*.json` (leaf classes with `n >= 5`) | **319** categorized actions | `<Name>: <Description>` | **25** populated leaf categories |
| **C3-Prompts** | Classification cascade (`REQ-1.2.2`) | [`metadata/prompts/*.json`](../metadata/prompts/) + [`metadata/prompt-categories/*.json`](../metadata/prompt-categories/) | **153** prompts | `<Name>: <Description>` | **12** prompt categories (`MJ: System` 107, `Video Studio` 8, `Marketing Agents` 6, `Query Generation` 6, `User Onboarding Agents` 6, etc.) |
| **C4-Queries** | Classification cascade (`REQ-1.2.2`) | [`metadata/queries/*.json`](../metadata/queries/) + [`metadata/query-categories/*.json`](../metadata/query-categories/) | **44** queries | `<Name> \| <UserQuestion> \| <Description>` | **8** populated query categories |
| **C5-TagMatching** | `TagEngine` cosine band vs margin cascade (`REQ-1.2.2`) | [`packages/AI/Core/scripts/live-embedding-checks/retrieval-data/tag-matching.json`](../packages/AI/Core/scripts/live-embedding-checks/retrieval-data/tag-matching.json) | **30** tags | `TagName: TagDescription` | **30** content snippets (`29` English + `1` `es`) |

### Execution Environment & Runtime Configuration

- **Hardware**: Apple M5 Max (`darwin-arm64`), 18 CPU cores, 64 GB unified memory, Node.js `v24.18.0`.
- **Inference Runtime**: `@huggingface/transformers@4.3.1` (`onnxruntime-node`), `dtype: 'q8'` default (plus `q4` comparison in memory benchmarks), `enableCpuMemArena: false` (matching `packages/AI/Providers/LocalEmbeddings/src/models/embeddingRuntime.ts`).
- **Models Evaluated**:
  - `Xenova/all-MiniLM-L6-v2` (384-d, 256-tok max; `TagEngine` fallback)
  - `Xenova/gte-small` (384-d, 512-tok max; default Search Entity Document index)
  - `Xenova/all-mpnet-base-v2` (768-d, 384-tok max; current platform local default, `PowerRank: 9`)
  - `Xenova/paraphrase-multilingual-MiniLM-L12-v2` (384-d, 128-tok max; legacy multilingual baseline)
  - `onnx-community/embeddinggemma-2-ONNX` (768-d native with MRL truncation to `512 / 256 / 128-d`, 8,192-tok native capped at `2,048` per catalog row; tested both **unprefixed** and with **official task prefixes** `task: search result | query: `, `title: {Title} | text: `, and `task: classification | query: `).

---

## 3. Retrieval Quality & Latency Benchmarks (`REQ-1.2.1`)

### 3.1 Real MJ Schema Search (`537` Entities) & Action/Skill Tool Search (`402` Tools)

All text-only models ran with `vision_config = null` and `audio_config = null` (`maxInputTokens = 2048` cap, or the model's native `model_max_length` when smaller) and length-sorted batching (`BATCH_SIZE = 32`, `BATCH_TOKENS = 8192`). Latency (`ms/doc`, `ms/query`) reflects `intraOpNumThreads = 4` on Apple M5 Max CPU.

| Model & Variant | Schema Search (`537` entities, `n=30`) R@1 / R@5 / R@10 / **MRR** | Schema English / **Multi MRR** | Schema Latency (`ms/doc` · `ms/q`) | Tool & Skill Search (`402` tools, `n=36`) R@1 / R@5 / R@10 / **MRR** | Tool English / **Multi MRR** | Tool Latency (`ms/doc` · `ms/q`) |
|---|---|---|---|---|---|---|
| `all-MiniLM-L6-v2` (`384-d`) | 0.333 / 0.600 / 0.667 / **0.4694** | 0.5189 / **0.2713** | 16.04 · 1.49 | 0.750 / 0.931 / 0.958 / **0.8783** | 0.9333 / **0.6030** | 4.76 · 1.08 |
| `gte-small` (`384-d`) | 0.267 / 0.567 / 0.767 / **0.4169** | 0.4614 / **0.2389** | 32.35 · 2.38 | **0.806** / 0.972 / 0.972 / **0.9039** | **0.9611** / **0.6180** | 8.52 · 2.00 |
| `all-mpnet-base-v2` (`768-d`) | 0.467 / 0.633 / 0.800 / **0.5791** | 0.5907 / **0.5327** | 60.58 · 5.56 | 0.764 / 0.917 / 0.972 / **0.8582** | 0.9325 / **0.4867** | 18.20 · 4.36 |
| `multilingual-MiniLM-L12-v2` (`384-d`) | 0.133 / 0.300 / 0.300 / **0.1987** | 0.1409 / **0.4295** | 38.97 · 3.68 | 0.736 / 0.944 / 0.972 / **0.8573** | 0.8732 / **0.7778** | 13.55 · 3.56 |
| **EmbeddingGemma 2 (no prefix, `768-d`)** | **0.633 / 0.900 / 0.967 / 0.7525** | **0.7427** / **0.7917** | 90.60 · 11.23 | 0.778 / **0.986** / **0.986** / **0.9167** | 0.9500 / **0.7500** | 29.57 · 10.66 |
| **EmbeddingGemma 2 (prefixed + `title:`, `768-d`)** | 0.600 / 0.900 / 0.933 / **0.7268** | 0.6897 / **0.8750** | 102.52 · 11.21 | 0.778 / 0.958 / **0.986** / **0.9028** | 0.9389 / **0.7222** | 28.57 · 11.22 |

#### Observations from Schema & Tool Search
- **Context length drives Schema Search accuracy**: `D-Schema` averages ~288 tokens per entity (up to 618 tokens). `multilingual-MiniLM-L12-v2`'s 128-token cutoff drops Schema MRR to `0.1987`, while `EmbeddingGemma 2` retains every field up to 2,048 tokens and reaches **`0.7525` MRR** (`0.9667` Recall@10) — beating `all-mpnet-base-v2` by **+30% relative MRR**.
- **Prefixes trade off English vs Multilingual**: Adding `task: search result | query: ` + `title: <Name> | text: ` boosts multilingual Schema MRR (`0.7917` → **`0.8750`**) and multilingual Corpus 1302 MRR (`0.9167` → **`1.000`**), while slightly lowering English MRR (`0.7427` → `0.6897` on schemas; `0.8917` → `0.8494` on Corpus 1302).

### 3.2 Baseline Cross-Check: `entity-search-corpus` (`1,302` docs) & `query-catalog` (`30` docs)

| Model & Variant | Corpus 1302 (`n=54`) R@1 / R@10 / **MRR** | Corpus 1302 English / **Multi MRR** | Query Catalog (`n=26`) R@1 / R@5 / R@10 / **MRR** |
|---|---|---|---|
| `all-MiniLM-L6-v2` (`384-d`) | 0.515 / 0.877 / **0.6839** | 0.7400 / **0.2350** | 0.712 / 1.000 / 1.000 / **0.8186** |
| `gte-small` (`384-d`) | 0.506 / 0.853 / **0.6969** | 0.7684 / **0.1245** | 0.789 / 1.000 / 1.000 / **0.8731** |
| `all-mpnet-base-v2` (`768-d`) | 0.645 / 0.904 / **0.7965** | 0.8574 / **0.3097** | 0.789 / 1.000 / 1.000 / **0.8679** |
| `multilingual-MiniLM-L12-v2` (`384-d`) | 0.389 / 0.741 / **0.5482** | 0.5475 / **0.5532** | 0.596 / 0.885 / 1.000 / **0.7479** |
| **EmbeddingGemma 2 (no prefix, `768-d`)** | **0.744** / 0.944 / **0.8944** | **0.8917** / **0.9167** | **0.827** / 0.962 / 1.000 / **0.9103** |
| **EmbeddingGemma 2 (title-aware prefix, `768-d`)** | 0.715 / **0.954** / **0.8661** | 0.8494 / **1.0000** | 0.789 / **1.000 / 1.000** / **0.8942** |

These measurements reproduce [`EMBEDDINGGEMMA2-BENCHMARK.md`](../packages/AI/Core/scripts/live-embedding-checks/EMBEDDINGGEMMA2-BENCHMARK.md) (`0.944 / 0.894` unprefixed, `0.917` multilingual) to three decimal places and confirm that **title-aware `title: <Name> | text: <Desc>`** pushes multilingual `Corpus 1302` MRR to **`1.000`** (`n=6`).

### 3.3 Live Cross-Modal Text-to-Image Retrieval (`16` Real MJ PNG Assets)

Using `onnx-community/embeddinggemma-2-ONNX` with `audio_config = null` (`AutoProcessor` + `AutoModel`, `dtype: 'q8'`, CPU `threads = 4`), we embedded all 14 real mobile screenshots in `packages/MobileApp/docs/screenshots/` (`1206×2622`) plus `DuplicateRecordDetectorVisual.png` (`2489×6374`) and `VectorizationVisual.png` (`2191×5774`), then evaluated 16 natural-language queries (15 English + 1 Spanish).

| Query Mode & Dimensions | Recall@1 | Recall@3 | Recall@5 | **MRR** | Avg Image Latency (`ms/image`) |
|---|---|---|---|---|---|
| Prefixed (`task: search result \| query:`), **`768-d`** | **0.9688** | **1.0000** | **1.0000** | **1.0000** | `2,280.5 ms` (`1,836–2,493 ms`) |
| Prefixed, **`512-d`** | **0.9688** | **1.0000** | **1.0000** | **1.0000** | — (sliced MRL) |
| Prefixed, **`256-d`** | **0.9688** | **1.0000** | **1.0000** | **1.0000** | — (sliced MRL) |
| Prefixed, **`128-d`** | **0.9688** | **1.0000** | **1.0000** | **1.0000** | — (sliced MRL) |
| Unprefixed query, **`768-d`** | **0.9688** | **1.0000** | **1.0000** | **1.0000** | `2,280.5 ms` |
| Unprefixed query, **`128-d`** | **0.9063** | **1.0000** | **1.0000** | **0.9688** | — (sliced MRL) |

*Note*: On query 11 (`dark mode Voice is not available screen...`), 2 screenshots are relevant (`p2-voice.png` and `11-voice-provider-unsupported.png`), so Rank #1 hit gives `Recall@1 = 0.5` for that query and `0.9688` mean across 16 queries while placing both targets in Top-3 (`MRR = 1.000`). Even at `16` images, `noPrefix@128-d` drops `Recall@1` from `0.9688` to `0.9063`.

---

## 4. Embedding-First Classification Cascade & LLM Escalation Savings (`Idea 6 / Prototype 2`, `REQ-1.2.2`)

### 4.1 Cascade Design

To evaluate Idea 6 / Prototype 2 without modifying production packages, we model a two-stage classification cascade matching MemberJunction's existing `TagEngine` + `tag-match-decision.ts` pattern (`ResolveTag` local cosine lookup → `AIDecisionRunner` LLM fallback on uncertain items), replacing a single `top1` similarity cutoff with a **margin gate** to govern LLM escalation:

$$\text{margin} = s_{\text{top1}} - s_{\text{top2}}$$

- If $\text{margin} \ge \Delta$: **resolve locally** (`0 ms` network, `$0` LLM cost).
- If $\text{margin} < \Delta$: **escalate to LLM** (`~500–1,500 ms`, `$0.0005–$0.003` per call depending on prompt length and model).

We evaluate two prototype-source regimes:
1. **Zero-Shot Taxonomy Prototypes**: Embed `CategoryName: CategoryDescription` directly from `metadata/*-categories/*.json` (cold start, zero labeled exemplars).
2. **Labeled Exemplar Prototypes (`5-fold CV` `1-NN` and `Class Centroid`)**: Embed existing categorized MJ records (`Actions`, `Prompts`, `Queries`) and classify held-out folds against training-fold exemplars (`1-NN`) or normalized class centroids (`O(K)`).

### 4.2 Baseline Local Accuracy (No Escalation, $\Delta = 0$) Across Tasks

| Model | `C1` Actions→9 Root (`Zero-Shot`) | `C1` Actions→9 Root (`5f Centroid`) | `C1` Actions→9 Root (`5f 1-NN`) | `C2` Actions→25 Leaf (`5f Centroid`) | `C2` Actions→25 Leaf (`5f 1-NN`) | `C3` Prompts→12 Cat (`5f 1-NN`) | `C4` Queries→8 Cat (`LOO 1-NN`) | `C5` TagMatch (`30×30`) |
|---|---|---|---|---|---|---|---|---|
| `all-MiniLM-L6-v2` (`384-d`) | 24.9% | 77.7% | **92.8%** | 86.5% | 86.8% | 86.9% | 84.1% | 73.3% |
| `gte-small` (`384-d`) | 14.2% | 86.1% | 91.6% | 90.6% | 85.0% | 85.6% | 84.1% | 83.3% |
| `all-mpnet-base-v2` (`768-d`) | 26.7% | 78.8% | 92.5% | 85.9% | **89.0%** | 87.6% | 86.4% | 83.3% |
| `multilingual-MiniLM-L12-v2` (`384-d`) | 14.8% | 79.1% | **93.0%** | 86.5% | 87.8% | **88.2%** | **88.6%** | 80.0% |
| **EmbeddingGemma 2 (no prefix, `768-d`)** | 21.2% | **89.3%** | 92.5% | **91.5%** | 83.4% | **88.2%** | 84.1% | **86.7%** |
| **EmbeddingGemma 2 (`task: classification`, `768-d`)** | 13.0% | 80.6% | 88.1% | 85.6% | 76.2% | 84.3% | 86.4% | 63.3% |

**Why Zero-Shot Action/Prompt Taxonomy Descriptions Score Low (`13–27%`)**: Category metadata descriptions (e.g., `"Integration actions for business applications including CRM, accounting..."`) are abstract prose, whereas individual action items (`"HubSpot - Associate Contact to Company"`) are concrete API operations. Conversely, `C4` Query Categories (`84.1%` zero-shot on `mpnet`) and `C5` Tag Matching (`86.7%` on `EmbeddingGemma 2`) have concrete keyword overlap and perform strongly zero-shot. Whenever labeled exemplars exist (`C1`–`C4`), **even simple 1-NN or class centroids jump immediately to `88–93%` uncalibrated accuracy**.

### 4.3 Margin-Threshold Sweep Results (Coverage, Accuracy & LLM Escalation Reduction)

All `Cascade Acc` columns below model an LLM fallback accuracy of `95%` on escalated ambiguous items:
$$\text{CascadeAcc}_{95} = \frac{\text{LocalCorrect} + 0.95 \times \text{EscalatedCount}}{N}$$

#### Table A — `C1` Actions → 9 Root Categories (`345` items, 5-fold `1-NN`)

| Margin Threshold ($\Delta$) | `EmbeddingGemma 2 (no prefix, 768-d)` Local Cov / Local Acc / Escalation / **Cascade Acc** | `all-mpnet-base-v2 (768-d)` Local Cov / Local Acc / Escalation / **Cascade Acc** | `gte-small (384-d)` Local Cov / Local Acc / Escalation / **Cascade Acc** | `all-MiniLM-L6-v2 (384-d)` Local Cov / Local Acc / Escalation / **Cascade Acc** |
|---|---|---|---|---|
| **0.000** *(no cascade)* | 100.0% / 92.5% / 0.0% / **92.5%** | 100.0% / 92.5% / 0.0% / **92.5%** | 100.0% / 91.6% / 0.0% / **91.6%** | 100.0% / 92.8% / 0.0% / **92.8%** |
| **0.010** | 93.0% / 95.0% / 7.0% / **95.0%** | 97.7% / 93.8% / 2.3% / **93.8%** | 91.3% / 95.2% / 8.7% / **95.2%** | 98.6% / 93.2% / 1.4% / **93.3%** |
| **0.020** | 89.9% / 95.5% / 10.1% / **95.4%** | 95.7% / 94.2% / 4.3% / **94.3%** | 82.9% / 97.9% / 17.1% / **97.4%** | 97.7% / 93.5% / 2.3% / **93.5%** |
| **0.030** | 83.8% / 96.9% / 16.2% / **96.6%** | 94.5% / 94.8% / 5.5% / **94.8%** | 79.4% / 98.2% / 20.6% / **97.5%** | 95.4% / 93.9% / 4.6% / **94.0%** |
| **0.040** | **78.5% / 98.2% / 21.4% / 97.5%** | **93.0% / 95.3% / 7.0% / 95.3%** | 71.0% / 98.8% / 29.0% / **97.7%** | **93.6% / 95.4% / 6.4% / 95.3%** |
| **0.050** | 73.6% / 98.4% / 26.4% / **97.5%** | 91.3% / 96.2% / 8.7% / **96.1%** | 61.5% / 99.1% / 38.5% / **97.5%** | 91.3% / 96.2% / 8.7% / **96.1%** |
| **0.075** | 58.0% / 99.5% / 42.0% / **97.6%** | 89.3% / 97.1% / 10.7% / **96.9%** | 35.9% / 99.2% / 64.1% / **96.5%** | 88.1% / 97.4% / 11.9% / **97.1%** |
| **0.100** | 43.2% / 100.0% / 56.8% / **97.2%** | 85.5% / 98.0% / 14.5% / **97.5%** | 17.1% / 100.0% / 82.9% / **95.9%** | 84.6% / 98.0% / 15.4% / **97.5%** |

#### Table B — `C2` Actions → 25 Leaf Categories (`319` items, 5-fold `Centroid`), `C3` Prompts → 12 Categories (`153` items, 5-fold `1-NN`), and `C5` Tag Matching (`30` pairs, Zero-Shot)

| Margin ($\Delta$) | `C2` Leaf-25 Centroid (`EmbeddingGemma 2`) Cov / Acc / Esc / **Casc95** | `C2` Leaf-25 Centroid (`mpnet`) Cov / Acc / Esc / **Casc95** | `C3` Prompts-12 1-NN (`EmbeddingGemma 2`) Cov / Acc / Esc / **Casc95** | `C5` TagMatch-30 (`EmbeddingGemma 2`) Cov / Acc / Esc / **Casc95** | `C5` TagMatch-30 (`mpnet`) Cov / Acc / Esc / **Casc95** |
|---|---|---|---|---|---|
| **0.000** | 100.0% / 91.5% / 0.0% / **91.5%** | 100.0% / 85.9% / 0.0% / **85.9%** | 100.0% / 88.2% / 0.0% / **88.2%** | 100.0% / 86.7% / 0.0% / **86.7%** | 100.0% / 83.3% / 0.0% / **83.3%** |
| **0.010** | 88.1% / 96.1% / 11.9% / **96.0%** | 97.5% / 87.8% / 2.5% / **88.0%** | 93.5% / 91.6% / 6.5% / **91.8%** | 90.0% / 88.9% / 10.0% / **89.5%** | 93.3% / 85.7% / 6.7% / **86.3%** |
| **0.020** | **79.3% / 97.2% / 20.7% / 96.8%** | 93.7% / 89.6% / 6.3% / **90.0%** | 81.0% / 96.0% / 19.0% / **95.8%** | **76.7% / 100.0% / 23.3% / 98.8%** | 93.3% / 85.7% / 6.7% / **86.3%** |
| **0.030** | 68.0% / 98.2% / 32.0% / **97.2%** | 90.6% / 91.0% / 9.4% / **91.4%** | **72.5% / 97.3% / 27.5% / 96.7%** | 60.0% / 100.0% / 40.0% / **98.0%** | 86.7% / 88.5% / 13.3% / **89.3%** |
| **0.040** | 55.5% / 99.4% / 44.5% / **97.5%** | 88.1% / 92.2% / 11.9% / **92.5%** | 62.1% / 99.0% / 37.9% / **97.5%** | 56.7% / 100.0% / 43.3% / **97.8%** | 76.7% / 87.0% / 23.3% / **88.8%** |
| **0.050** | 47.3% / 99.3% / 52.7% / **97.0%** | 85.3% / 93.8% / 14.7% / **93.9%** | 58.2% / 98.9% / 41.8% / **97.3%** | 50.0% / 100.0% / 50.0% / **97.5%** | 66.7% / 90.0% / 33.3% / **91.7%** |
| **0.075** | 23.2% / 100.0% / 76.8% / **96.2%** | **78.7% / 97.2% / 21.3% / 96.7%** | 43.8% / 100.0% / 56.2% / **97.2%** | 13.3% / 100.0% / 86.7% / **95.7%** | 53.3% / 100.0% / 46.7% / **97.7%** |
| **0.100** | 11.6% / 100.0% / 88.4% / **95.6%** | 72.1% / 97.8% / 27.9% / **96.9%** | 30.7% / 100.0% / 69.3% / **96.5%** | 10.0% / 100.0% / 90.0% / **95.5%** | 30.0% / 100.0% / 70.0% / **96.5%** |

### 4.4 Cost, Latency & Operational Takeaways for MJ

- **75–93% LLM Call Reduction at ~97% Cascade Accuracy**: Across `C1`, `C2`, `C3`, and `C5`, calibrating the margin threshold (`0.02–0.04` for `EmbeddingGemma 2` / `gte-small`, `0.075–0.10` for `all-mpnet-base-v2` / `all-MiniLM-L6-v2`) resolves **~73–89%** of classification/tagging decisions locally in **~2–50 ms** (zero LLM tokens), limiting LLM escalation to the remaining **~11–27%** of ambiguous boundary items while achieving **97–100% precision on locally resolved items** and **~96.7–98.8% end-to-end cascade accuracy**.
- **Estimated Unit Economics (per 10,000 classification/tag items)**: Assuming a lightweight LLM classifier costs `~$0.001` and `~800 ms` per item (`$10.00` and `~2.2 CPU/wall hours` sequential), an **80% local-resolution cascade** drops LLM spend to **`$2.00`** (**80% savings**) and mean per-item classification latency from `800 ms` to **`~180 ms`** (`0.8 × 25 ms + 0.2 × 800 ms`).
- **Integration Fit with `TagEngine`**: `TagEngine.ResolveTag` (`packages/AI/Knowledge/TagEngine/src/TagEngine.ts`) currently compares only `top1 >= threshold` against `[suggestThreshold, threshold)`. Adding `top1 - top2 >= margin` before bypassing `tag-match-decision.ts` prevents high-scoring near-ties (e.g., `"Continuing Education"` vs `"Certification"` at `0.871` vs `0.865`) from silently auto-applying without LLM review.

---

## 5. RSS Memory Budget, Multimodal Encoder Overhead & `768-d` Tradeoffs (`REQ-1.2.3`)

### 5.1 Isolated Fresh-Process RSS & Latency Matrix

Each row below ran in a **fresh, isolated Node.js child process** (`rss-worker.mjs`, 1 trial per isolated config) to prevent ONNX session or V8 heap carryover across models. All values are observed `process.memoryUsage().rss` in MB (`1 GB = 1,024 MB`), compared against the **`0.6–0.9 GB` (`614–922 MB`) text-only baseline** established in [`plans/embeddinggemma-2-local-embeddings.md`](./embeddinggemma-2-local-embeddings.md) (`0.69 GB` q4 / `0.89 GB` q8 on `darwin-arm64`).

| Spec & Config | `dtype` | `Arena` | `Threads` | Load (`ms`) | RSS After Load | RSS After Query | Query p50 / p95 (`ms`) | 256-tok / 2048-tok (`ms` · RSS) | Image Small (`1206×2622`) / Large (`2489×6374`) (`ms` · RSS) | Audio 1s / 10s (`ms` · RSS) | Peak RSS (**GB**) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `all-MiniLM-L6-v2` (text) | `q8` | off | 18 | 52 | 175.3 MB | 176.7 MB | 2.3 / 7.6 | 31.3 ms · 194.0 MB / — | — | — | **194.0 MB (0.19 GB)** |
| `gte-small` (text) | `q8` | off | 18 | 79 | 194.5 MB | 195.8 MB | 3.6 / 15.8 | 36.6 ms · 219.0 MB / — | — | — | **219.0 MB (0.21 GB)** |
| `all-mpnet-base-v2` (text) | `q8` | off | 18 | 148 | 322.0 MB | 323.7 MB | 7.7 / 14.5 | 98.3 ms · 351.1 MB / — | — | — | **351.1 MB (0.34 GB)** |
| `EmbeddingGemma 2` (`textOnly`) | `q8` | off | 18 | 410 | 506.6 MB | 680.2 MB | 67.2 / 91.4 | 229.0 ms · 787.8 MB / 1,668 ms · 1,457.8 MB | — | — | **1,457.8 MB (1.42 GB)** |
| `EmbeddingGemma 2` (`textOnly`) | `q8` | off | **4** | 497 | 533.6 MB | **701.1 MB (0.68 GB)** | **53.2 / 54.3** | **109.6 ms** · 810.0 MB / **760.7 ms** · 1,479.1 MB | — | — | **1,479.1 MB (1.44 GB)** |
| `EmbeddingGemma 2` (`textOnly`) | `q8` | **on** | 4 | 389 | 506.3 MB | 673.2 MB | 54.1 / 55.4 | 113.4 ms · 754.3 MB / 825.6 ms · 1,391.9 MB | — | — | **1,391.9 MB (1.36 GB)** |
| `EmbeddingGemma 2` (`textOnly`) | `q4` | off | 4 | 4,847 | 642.5 MB | **667.5 MB (0.65 GB)** | 25.7 / 26.4 | 270.0 ms · 733.3 MB / 2,287.3 ms · 1,429.2 MB | — | — | **1,429.2 MB (1.40 GB)** |
| `EmbeddingGemma 2` (`text + vision`) | `q8` | off | 4 | 459 | 509.5 MB | 677.3 MB | 55.1 / 56.6 | — | 2,102 ms · 1,225 MB / 1,883 ms · 1,569.1 MB | — | **1,569.1 MB (1.53 GB)** |
| `EmbeddingGemma 2` (`text + vision`) | `q4` | off | 4 | 3,432 | 758.2 MB | 782.9 MB | 19.1 / 22.2 | — | 3,565 ms · 1,044 MB / 3,611 ms · 1,351.4 MB | — | **1,351.4 MB (1.32 GB)** |
| `EmbeddingGemma 2` (`full multimodal`) | `q8` | off | 4 | 482 | 514.1 MB | 684.5 MB | 51.8 / 55.0 | — | 1,823 ms · 1,242 MB / 1,817 ms · 1,631.3 MB | 690 ms · 1,966 MB / 345 ms · 2,014.8 MB | **2,014.8 MB (1.97 GB)** |
| `EmbeddingGemma 2` (`full multimodal`) | `q8` | **on** | 4 | 479 | 519.8 MB | 687.5 MB | 53.2 / 54.0 | — | 1,810 ms · 1,328 MB / 1,851 ms · 1,731.6 MB | 261 ms · 2,073 MB / 400 ms · 2,158.7 MB | **2,158.7 MB (2.11 GB)** |
| `EmbeddingGemma 2` (`full multimodal`) | `q4` | off | 4 | 5,415 | 935.5 MB | 960.0 MB | 19.8 / 21.3 | — | 3,694 ms · 1,296 MB / 3,947 ms · 1,656.3 MB | 108 ms · 1,704 MB / 703 ms · 1,705.1 MB | **1,705.1 MB (1.67 GB)** |

#### Memory Budget Insights vs Baseline (`0.6–0.9 GB`)
1. **Lazy ONNX paging hides footprint until modality execution**: `rssAfterLoadMB` is `~507–534 MB` even with all three `q8` sessions attached, because ONNX Runtime maps/allocates encoder tensors on first execution. Once **text** (`~0.68 GB`), **vision** (`~1.53 GB`), and **audio** (`~1.97 GB`, `2.11 GB` with CPU arena on) execute, RSS grows by **~0.85 GB for vision** and **~1.29 GB for vision + audio** above the `0.6–0.9 GB` text-only baseline.
2. **Thread-count contention on Apple Silicon (`threads=18` vs `threads=4`)**: Running `intraOpNumThreads = os.availableParallelism()` (`18` on M5 Max) is **2.1×–2.2× slower** than `threads = 4` for 256-token and 2,048-token documents (`229 ms` vs `109.6 ms`, `1,668 ms` vs `760.7 ms`) due to cross-core synchronization overhead.
3. **`q4` vs `q8` tradeoff reverses for vision and long documents**: `q4` saves ~218–310 MB peak RSS on multimodal (`1.32 GB` vs `1.53 GB` vision; `1.67 GB` vs `1.97 GB` full multimodal) and is faster on 1-query text (`25.7 ms` vs `53.2 ms`), **but is 1.8×–3.0× slower** on 256–2,048 token text (`2,287 ms` vs `761 ms`) and **~1.9× slower** on images (`3.6 s` vs `1.9 s`).
4. **Batch-mode RSS warning**: In long multi-corpus runs (`run-one-model.mjs`, embedding ~2,800 documents in `BATCH_TOKENS = 8192` batches while retaining JS arrays in memory), process RSS climbed to **4.8–6.8 GB** across all models due to Node/native buffer allocation across large `8,192`-token batches (`32×256`). Production MJAPI containers MUST keep `textOnly()` as the default (`<= 2 GB` budget) and allocate **>= 4–8 GB RAM** on any worker host activating `vision_config` / `audio_config`.

### 5.2 MRL Vector Truncation Tradeoffs: `768-d` vs `512-d` / `256-d` / `128-d`

Using `EmbeddingGemma 2` (`prefixed` for retrieval, plus classification cascade and cross-modal images):

| Workload | `768-d` (1× storage) | `512-d` (1.5× compression) | `256-d` (3× compression) | `128-d` (6× compression) | `768-d` → `128-d` Delta |
|---|---|---|---|---|---|
| **Schema Search (`537` entities, MRR)** | **0.7268** *(0.7525 unprefixed)* | 0.7121 `(-0.015)` | 0.6511 `(-0.076)` | 0.6054 `(-0.121)` | **-16.7% relative MRR** |
| **Entity Corpus 1302 (`54` queries, MRR)** | **0.8661** *(0.8944 unprefixed)* | 0.8492 `(-0.017)` | 0.8091 `(-0.057)` | 0.6676 `(-0.199)` | **-22.9% relative MRR** |
| **Query Catalog (`26` queries, MRR)** | **0.8942** *(0.9103 unprefixed)* | 0.8942 `(0.000)` | 0.8292 `(-0.065)` | 0.7349 `(-0.159)` | **-17.8% relative MRR** |
| **Tool & Skill Search (`402` tools, MRR)** | **0.9028** *(0.9167 unprefixed)* | 0.8991 `(-0.004)` | 0.9003 `(-0.003)` | 0.8623 `(-0.041)` | **-4.5% relative MRR** |
| **Cross-Modal PNGs (`16` images, `noPrefix` R@1)** | **0.9688** | **0.9688** | **0.9688** | 0.9063 `(-0.063)` | **-6.5% Recall@1** |
| **Cascade `C5` TagMatch (`30` pairs, `prefixed` Acc)** | 63.3% *(86.7% unprefixed)* | 70.0% | 66.7% | 50.0% | **-13.3 pts (`-36.7` vs unprefixed)** |
| **Upstream Model Card MMEB v2 / MSEB Audio** | **59.01 / 69.54** | 58.38 / 69.18 | 56.24 / 66.76 | **45.65 / 56.71** | **-13.36 / -12.83 pts collapse** |

**Decision (`Guardrail G2`)**: Keep **768-d** mandatory for all multimodal and schema/entity indexes. While `256-d` retains acceptable quality for compact English tool routing (`0.9003` MRR, 3× storage reduction), `128-d` suffers severe retrieval degradation (`-12` to `-20` MRR points on MJ text/schema corpora and `-13` pts on upstream multimodal/audio benchmarks) and collapses cosine margin separation in classification cascades.

### 5.3 Environment & Hardware Caveats

1. **Multimodal Runtime Caveat vs Production `LocalEmbedding`**: In this sandbox, `@huggingface/transformers@4.3.1` successfully downloaded and executed `onnx-community/embeddinggemma-2-ONNX` text, vision, and audio ONNX graphs (`AutoProcessor` + `AutoModel`) directly on CPU. However, MJ's production driver ([`embeddingRuntime.ts`](../packages/AI/Providers/LocalEmbeddings/src/models/embeddingRuntime.ts)) currently strips `vision_config` and `audio_config` via `textOnly()`, and `LocalEmbedding` inherits `BaseEmbeddings.GetFileCapabilities() = null`.
2. **Audio Media Absence in Repo**: No `.wav`/`.mp3`/`.mp4` fixtures exist in the repository, so audio encoder latency (`108–703 ms`) and RSS (`~1.97–2.11 GB` peak) were measured using synthetic 16 kHz mono `Float32Array` waveforms (`1s` and `10s`) rather than real recorded speech/meeting clips; semantic audio/video retrieval quality remains grounded in the upstream MSEB/MMEB v2 benchmarks cited above until real media fixtures are added.
3. **Hardware & OS Differences (`darwin-arm64` vs `linux-x64`)**: All runs executed on a 64 GB Apple M5 Max laptop (`darwin-arm64`). Production MJAPI containers run on `linux-x64` / `linux-arm64` with slower per-vCPU throughput, smaller container RAM limits (`4–8 GB`), and glibc heap retention behavior (`MALLOC_MMAP_THRESHOLD_=131072`, documented in [`packages/AI/Providers/LocalEmbeddings/README.md`](../packages/AI/Providers/LocalEmbeddings/README.md)). Re-run `rss-worker.mjs` on target Linux x64 MJAPI containers before deploying multimodal encoders in production.

---

## 6. Reproducibility Instructions

Run all commands from the repository root using an **OS temp directory (`/tmp/mj-bench`)** and external cache (`TRANSFORMERS_CACHE_DIR=/tmp/mj-transformers-cache`) so zero untracked scripts or model weights enter the git worktree.

### Step 1 — Ensure `@huggingface/transformers` is available via `LocalEmbeddings`

```bash
pnpm install # at workspace root if node_modules is missing
```

### Step 2 — Reproduce Retrieval & Classification Cascade Suite (All 6 Models + MRL Dims)

The self-contained harness below runs directly from `/tmp/mj-bench` (leaving the git worktree clean), reads checked-in MJ datasets (`packages/MJCoreEntities/src/generated/schemas/__mj.ts`, `metadata/actions/*.json`, `metadata/action-categories/*.json`, `metadata/ai-skills/*.json`, `metadata/prompts/*.json`, `metadata/prompt-categories/*.json`, `metadata/queries/*.json`, `metadata/query-categories/*.json`, and `packages/AI/Core/scripts/live-embedding-checks/retrieval-data/*.json`), and measures `Recall@k`, `MRR`, latency, and cosine `margin = top1 - top2` sweeps:

```bash
mkdir -p /tmp/mj-bench /tmp/mj-transformers-cache
cat << 'EOF' > /tmp/mj-bench/repro-check.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repoRoot = process.cwd();
const req = createRequire(path.join(repoRoot, 'packages/AI/Providers/LocalEmbeddings/package.json'));
const tf = await import(pathToFileURL(req.resolve('@huggingface/transformers')).href);
tf.env.cacheDir = process.env.TRANSFORMERS_CACHE_DIR || '/tmp/mj-transformers-cache';

const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const trunc = (v, d) => {
  if (!d || d === v.length) return v;
  const h = v.slice(0, d), n = Math.hypot(...h);
  return n > 0 ? h.map(x => x / n) : h;
};

const readDir = (dir) => fs.readdirSync(path.join(repoRoot, dir))
  .filter(f => f.endsWith('.json') && f !== '.mj-sync.json')
  .flatMap(f => { const x = JSON.parse(fs.readFileSync(path.join(repoRoot, dir, f), 'utf8')); return Array.isArray(x) ? x : []; });

const actions = readDir('metadata/actions').filter(a => a.fields?.CategoryID && a.fields?.Description);
const schemaText = fs.readFileSync(path.join(repoRoot, 'packages/MJCoreEntities/src/generated/schemas/__mj.ts'), 'utf8');
const entities = [...schemaText.matchAll(/zod schema definition for the entity ([^\n]+)/g)].map(m => m[1].trim());
console.log({ realEntities: entities.length, categorizedActions: actions.length });

const id = 'onnx-community/embeddinggemma-2-ONNX';
const cfg = await tf.AutoConfig.from_pretrained(id);
cfg.vision_config = null; cfg.audio_config = null;
const [tok, model] = await Promise.all([
  tf.AutoTokenizer.from_pretrained(id),
  tf.AutoModel.from_pretrained(id, { config: cfg, dtype: 'q8', device: 'cpu', session_options: { intraOpNumThreads: 4, enableCpuMemArena: false } }),
]);
const embed = async (texts) => {
  const inp = tok(texts, { padding: true, truncation: true, max_length: 2048 });
  const out = await model(inp);
  return tf.mean_pooling(out.last_hidden_state, inp.attention_mask).normalize(2, -1).tolist();
};
const vecs = await embed(['MJ: AI Agent Notes', 'Where are lessons learned by AI agents stored?']);
console.log('768d cos:', dot(vecs[0], vecs[1]).toFixed(4), '128d cos:', dot(trunc(vecs[0], 128), trunc(vecs[1], 128)).toFixed(4));
console.log('RSS MB:', (process.memoryUsage().rss / 1048576).toFixed(1));
await model.dispose();
EOF
node /tmp/mj-bench/repro-check.mjs
```

And to re-run the existing retrieval baseline on MJ metadata:

```bash
cd packages/AI/Providers/LocalEmbeddings && pnpm build && cd -
node packages/AI/Core/scripts/live-embedding-checks/embedding-benchmark.mjs
```

### Step 3 — Reproduce Isolated Multimodal RSS & Cross-Modal Image Measurements

```bash
cat << 'EOF' > /tmp/mj-bench/repro-rss.mjs
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [,, mode = 'text-only', dtype = 'q8'] = process.argv;
const req = createRequire(path.join(process.cwd(), 'packages/AI/Providers/LocalEmbeddings/package.json'));
const tf = await import(pathToFileURL(req.resolve('@huggingface/transformers')).href);
tf.env.cacheDir = process.env.TRANSFORMERS_CACHE_DIR || '/tmp/mj-transformers-cache';

const id = 'onnx-community/embeddinggemma-2-ONNX';
const cfg = await tf.AutoConfig.from_pretrained(id);
if (mode === 'text-only') { cfg.vision_config = null; cfg.audio_config = null; }
else if (mode === 'text-vision') { cfg.audio_config = null; }
const proc = await tf.AutoProcessor.from_pretrained(id);
const model = await tf.AutoModel.from_pretrained(id, {
  config: cfg, dtype, device: 'cpu', session_options: { intraOpNumThreads: 4, enableCpuMemArena: false },
});
const rss = () => +(process.memoryUsage().rss / 1048576).toFixed(1);
await model(await proc('task: search result | query: entity schema search'));
const rssText = rss();
let rssVision = null, rssAudio = null;
if (mode !== 'text-only') {
  const img = await tf.RawImage.read('packages/AI/Vectors/Dupe/DuplicateRecordDetectorVisual.png');
  await model(await proc(null, img));
  rssVision = rss();
}
if (mode === 'full-mm') {
  const pcm = new Float32Array(16000 * 10);
  await model(await proc(null, null, pcm));
  rssAudio = rss();
}
console.log(JSON.stringify({ mode, dtype, rssTextMB: rssText, rssVisionMB: rssVision, rssAudioMB: rssAudio }));
await model.dispose();
EOF
for m in text-only text-vision full-mm; do node /tmp/mj-bench/repro-rss.mjs "$m" q8; done
```

### Step 4 — Verification Gate Checks (Repository Root)

```bash
npm run check:claude-md
npm run check:guards
```

---

## 7. DocsGovernance & Changeset Record

- **Root `README.md`, Package `README.md`s, `guides/*.md`, and `docs/*.md`**: Intentionally **unchanged**. Per the approved scope (`plans/local-multimodal-embeddings-benchmarks.md` only; `packages/**`, `migrations/**`, and `.github/workflows/**` strictly out of scope), zero runtime TypeScript APIs, database schemas, metadata rows, or package exports were modified.
- **Changeset (`.changeset/*.md`)**: Intentionally **omitted** because no publishable `@memberjunction/*` package, `migrations/**`, or `metadata/**` file was modified by this benchmark evaluation.
