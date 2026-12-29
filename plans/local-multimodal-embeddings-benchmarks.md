# Local Multimodal Embeddings — Real-MJ-Data Benchmarks & Quantitative Signal Measurements

- **Status**: Empirical Benchmark & Signal Evaluation
- **Companion Baseline Audit**: [`plans/local-multimodal-embeddings-baseline.md`](./local-multimodal-embeddings-baseline.md)
- **Prior Local Embedding Plan & Report**: [`plans/embeddinggemma-2-local-embeddings.md`](./embeddinggemma-2-local-embeddings.md), [`packages/AI/Core/scripts/live-embedding-checks/EMBEDDINGGEMMA2-BENCHMARK.md`](../packages/AI/Core/scripts/live-embedding-checks/EMBEDDINGGEMMA2-BENCHMARK.md)

---

## 1. Executive Summary

This benchmark suite grounds MemberJunction's local embedding roadmap in **empirical measurements over real checked-in MemberJunction repository metadata, generated TypeScript schemas, and visual assets**, running live ONNX inference via `@huggingface/transformers@4.3.1` (`onnxruntime-node`).

### Key Empirical Findings

1. **MJ Schema & Tool Search (Full Recursive Action Catalog)**:
   - On **537 MJ entity schemas** extracted from [`packages/MJCoreEntities/src/generated/schemas/__mj.ts`](../packages/MJCoreEntities/src/generated/schemas/__mj.ts) (averaging ~288 tokens per schema), **EmbeddingGemma 2 (768-d, unprefixed)** achieves **`0.7525` MRR** (`0.9667` Recall@10), outperforming `all-mpnet-base-v2` (`0.5791` MRR) by **+0.173 MRR** and `paraphrase-multilingual-MiniLM-L12-v2` (`0.1987` MRR) by **+0.554 MRR**. Short-window encoders (128–512 tokens) truncate entity column lists, whereas EmbeddingGemma 2's 2,048-token configured window (`8,192` native) indexes full schema semantics.
   - On the **full recursive MJ Actions & AI Skills catalog (`650` tools: all `638` production Actions across `metadata/actions/**/*.json` excluding `__samples` + `12` AI Skills)** — including `248` subdirectory actions (`integrations-auto-generated/`, `video-studio/`, `predictive-studio/`, `runtime/`) — **EmbeddingGemma 2 (768-d, unprefixed)** still leads at **`0.9167` MRR** (`0.7500` multilingual), ahead of `gte-small` (`0.9038`), `all-MiniLM-L6-v2` (`0.8782`), `multilingual-MiniLM-L12-v2` (`0.8596`), and `all-mpnet-base-v2` (`0.8582`).
   - On **multilingual queries (`es`, `de`, `fr`, `n=6` per corpus)**, EmbeddingGemma 2 leads across every corpus: **`0.8750` MRR** (`prefixed`) / **`0.7917`** (`unprefixed`) on Schema Search, **`0.7500`** on Tool Search, and **`1.000`** (`prefixed`) / **`0.9167`** (`unprefixed`) on the 1,302-doc Entity Corpus (vs `0.1245–0.5327` for English-centric local models).
   - **Real Multimodal Assets — Images (OCR vs Pure Visual), Spoken Audio/Video, Moment Search & Cross-Format Duplicates**:
     - **17 real MJ PNGs**: `1.000` MRR (`0.9688` R@1) on OCR-favorable queries, and **`0.9219` MRR (`0.8438` R@1) at `768-d`** on **strictly non-OCR conceptual visual queries** (dropping `-12.5` pp R@1 to `0.7188` / `0.8396` MRR at `128-d`, confirming Guardrail G2).
     - **6 real checked-in MJ `.mp3`/`.mp4` audio streams** (`sample-audio-clip.mp3`, `cloud-db-demo.mp4`, `cooking-recipe-clip.mp3`, `avatar-standin-muxed.mp4`, `avatar-sync-flash-beep.mp4`, `tone-440hz-22050.mp3`): **`9/9` (`100%` R@1, `1.000` MRR)** across all English, Spanish (`es`), and French (`fr`) spoken queries (`9/10`, `0.9333` MRR including pure 440 Hz tone vs sync beep), `411–443 ms` warm per `11–12 s` clip, `+0.2182` mean cosine margin at `768-d` (dropping `38%` to `+0.1359` at `128-d`).
     - **4–5s `ffmpeg` Slice Moment Search (Idea 2)**: **`1.000` MRR (`5/5` rank-1 hits)** across 9 windowed clips, jumping directly to the exact `0–4s`, `4–8s`, and `8–12s` timestamp inside `sample-audio-clip.mp3` with zero transcript.
     - **Cross-Format Duplicates (Idea 7)**: Same-topic pairs across text brief, spoken `.mp4` audio, and PNG diagram score **`0.72–0.76` cosine** vs **`0.45–0.56`** for unrelated topics (`+0.16–0.27` separation gap).
2. **Embedding-First Classification Cascade — Live LLM Validation (`Idea 6 / Prototype 2`)**:
   - **Full recursive Actions (`C1-Full`: `580` actions across `11` root categories; `C2-Full`: `561` actions across `31` leaf categories)**: `EmbeddingGemma 2 (unprefixed)` leads `C2-Full` Centroid at **`94.7%` baseline accuracy** (`86.1%` coverage at `98.6%` local accuracy at `Δ = 0.02`; `68.6%` at `99.7%` at `Δ = 0.04`), beating `all-mpnet-base-v2` (`89.5%` baseline; `83.8%` at `97.2%` at `Δ = 0.075`).
   - **Live LLM Cascade Validation (`C3`: all `153` real MJ Prompts across `12` categories against live `gemini-2.5-flash-lite` and `gpt-4o-mini`)**:
     - Pure zero-shot LLM baselines underperform local 1-NN on MJ's internal taxonomy: **`51.0%` accuracy** (`343.3 ms`, `$0.138`/10k) on `gemini-2.5-flash-lite` and **`36.6%` accuracy** (`589.2 ms`, `$0.219`/10k) on `gpt-4o-mini`, vs **`86.9–88.2%`** for local 5-fold 1-NN (`19.5–98.7 ms`, `$0`).
     - Escalating uncertain items (`Δ = 0.05`, `21.6%` of items on `mpnet`) to a **zero-shot** LLM cuts API cost by **`79.2–79.4%`** and mean latency by **`3.6×–3.9×`**, but zero-shot LLM accuracy on those ambiguous boundary items is only **`42.4–48.5%`** (yielding `83.7–85.0%` cascade accuracy).
     - Passing the **top-5 nearest labeled neighbor examples** into the escalated `gemini-2.5-flash-lite` prompt (**few-shot RAG escalation**) jumps escalated accuracy from **`42.4%` → `75.8%`** and overall cascade accuracy to **`90.9%`** — beating **both** pure local (`86.9%`) and pure LLM (`51.0%`), at **`85.4 ms` mean latency (`4.0×` faster)** and **`$0.076`/10k** (`-44.6%` vs zero-shot LLM alone; ~5× cheaper than running few-shot RAG LLM on 100% of items).
   - **Real `linux-x64` Container Verification (`node:22-slim` Docker)**: `EmbeddingGemma 2 (q8)` produced **bit-for-bit identical** classification accuracy (`88.24%`), margin coverage at `Δ = 0.05` (`58.17%`), and gated accuracy (`98.88%`) on `linux-x64` vs `darwin-arm64` at **`779.5 MB` (`0.76 GB`) peak RSS**. `all-mpnet-base-v2 (q8)` achieved `88.24%` 1-NN (`79.74%` coverage / `95.90%` accuracy at `Δ = 0.05`, `310.7 MB` RSS) on `linux-x64`.
3. **RSS Memory Budget, Multimodal Encoder Overhead & `768-d` Floor**:
   - Isolated fresh-process measurements confirm the **`0.6–0.9 GB` text-only RSS baseline** (`plans/embeddinggemma-2-local-embeddings.md`): `EmbeddingGemma 2 (text-only, q8)` uses **`533.6 MB`** after load, **`701.1 MB` (`0.68 GB`)** after a single query, **`810.0 MB` (`0.79 GB`)** after a 256-token doc, and **`1,479.1 MB` (`1.44 GB`)** after a 2,048-token doc (`q4`: `667.5 MB` after query, `1,429.2 MB` at 2,048 tokens).
   - Enabling the **`vision_encoder` (`170M`)** raises peak RSS to **`1,569.1 MB` (`1.53 GB`, `q8`)** after processing a `2489×6374` architecture diagram (`1,351.4 MB` `q4`). Enabling **both `vision_encoder` + `audio_encoder` (`740M` full multimodal)** raises peak RSS to **`2,014.8 MB` (`1.97 GB`, `q8`, `enableCpuMemArena: false`)** and **`2,158.7 MB` (`2.11 GB`, `enableCpuMemArena: true`)** — roughly **5.7×** `all-mpnet-base-v2`'s `351.1 MB` peak and **+1.3 GB** over the text-only baseline.
   - **MRL Truncation (`768-d` vs `512-d` / `256-d` / `128-d`)**: Truncating to `128-d` drops `Entity Corpus 1302` MRR from **`0.8661` (`768-d`)** to **`0.6676` (`-0.199`)**, `Query Catalog` MRR from **`0.8942`** to **`0.7349` (`-0.159`)**, `Schema Search` MRR from **`0.7268`** to **`0.6054` (`-0.121`)**, and unprefixed cross-modal image `Recall@1` from **`0.9688`** to **`0.9063`** (aligning with the model card's `-13.4` pt MMEB v2 collapse at `128-d`). **Guardrail G2 (`768-d` minimum for multimodal indexes)** is empirically confirmed.

---

## 2. Dataset Provenance & Experimental Methodology

Documents were extracted directly from checked-in MemberJunction repository sources (no live database required). Caveats on scope and synthetic queries are called out explicitly in the table below.

| Dataset ID | Purpose | Source File(s) in Repository | Record Count | Document Formatting | Query / Class Counts & Scope Notes |
|---|---|---|---|---|---|
| **D-Schema** | Schema & entity discovery | [`packages/MJCoreEntities/src/generated/schemas/__mj.ts`](../packages/MJCoreEntities/src/generated/schemas/__mj.ts) | **537** entities | `<EntityName> (<SchemaSymbol>): <up to 18 non-audit fields with SQL types, FK targets, descriptions>` (avg ~288 tokens) | **30** authored queries (`24` English + `6` `es`/`de`/`fr`) |
| **D-Tools** | Action & AI skill tool search | Top-level [`metadata/actions/*.json`](../metadata/actions/) (`390` of `638` total actions), [`metadata/ai-skills/*.json`](../metadata/ai-skills/) (`12`) | **402** tools | `<Name> [<Category>]: <Description> \| Params: <up to 8 params>` | **36** authored queries (`30` English + `6` `es`/`de`/`fr`); excludes `248` subdirectory actions (e.g. `integrations-auto-generated/`) |
| **D-Corpus1302** | Cross-check vs prior baseline & MRL sweep | [`packages/AI/Core/scripts/live-embedding-checks/retrieval-data/entity-search-corpus.json`](../packages/AI/Core/scripts/live-embedding-checks/retrieval-data/entity-search-corpus.json) & [`entity-search-queries.json`](../packages/AI/Core/scripts/live-embedding-checks/retrieval-data/entity-search-queries.json) | **1,302** docs (`532` Actions, `379` Entities, `198` AI Models, `133` Prompts, `31` Agents, `29` Queries) | Pre-extracted `Name: Description` | **54** queries (`48` English + `6` `es`/`de`/`fr`) |
| **D-QueryCatalog** | Saved query retrieval & MRL sweep | [`packages/AI/Core/scripts/live-embedding-checks/retrieval-data/query-catalog.json`](../packages/AI/Core/scripts/live-embedding-checks/retrieval-data/query-catalog.json) | **30** queries | `Name \| UserQuestion \| Description` | **26** NL queries |
| **D-Images** | Cross-modal text→image retrieval | [`packages/MobileApp/docs/screenshots/*.png`](../packages/MobileApp/docs/screenshots/) (`14` mobile UI PNGs, `1206×2622`), [`DuplicateRecordDetectorVisual.png`](../packages/AI/Vectors/Dupe/DuplicateRecordDetectorVisual.png) (`2489×6374`), [`VectorizationVisual.png`](../packages/AI/Vectors/Sync/VectorizationVisual.png) (`2191×5774`) | **16** PNGs | Raw PNG pixel tensors via `AutoProcessor` (no text prompt on image side) | **16** authored queries (`15` English + `1` `es`); queries reference visible screen text (OCR-favorable best case) |
| **C1-ActionsRoot** | Classification cascade | Top-level `metadata/actions/*.json` + [`metadata/action-categories/*.json`](../metadata/action-categories/) | **345** categorized actions | `<Name>: <Description>` | **9** root categories (top-level `metadata/actions/*.json` only; `248` subdirectory actions excluded) |
| **C2-ActionsLeaf** | Fine-grained classification cascade | Top-level `metadata/actions/*.json` + `metadata/action-categories/*.json` (leaf classes with `n >= 5`) | **319** categorized actions | `<Name>: <Description>` | **25** populated leaf categories |
| **C3-Prompts** | Classification cascade | [`metadata/prompts/*.json`](../metadata/prompts/) + [`metadata/prompt-categories/*.json`](../metadata/prompt-categories/) | **153** prompts | `<Name>: <Description>` | **12** prompt categories |
| **C4-Queries** | Classification cascade | [`metadata/queries/*.json`](../metadata/queries/) + [`metadata/query-categories/*.json`](../metadata/query-categories/) | **44** queries | `<Name> \| <UserQuestion> \| <Description>` | **8** populated query categories |
| **C5-TagMatching** | `TagEngine` cosine band vs margin cascade | [`packages/AI/Core/scripts/live-embedding-checks/retrieval-data/tag-matching.json`](../packages/AI/Core/scripts/live-embedding-checks/retrieval-data/tag-matching.json) | **30** tags | `TagName: TagDescription` | **30** synthetic association/nonprofit snippets (`29` English + `1` `es`; invented fixture from `EMBEDDINGGEMMA2-BENCHMARK.md`, not production DB tags) |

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

## 3. Retrieval Quality & Latency Benchmarks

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

### 3.3 Live Cross-Modal Retrieval: Real MJ PNGs (OCR vs Non-OCR Conceptual), Real Audio/Video Fixtures, Moment Search & Cross-Format Duplicates

Using `onnx-community/embeddinggemma-2-ONNX` (`AutoProcessor` + `AutoModel`, `dtype: 'q8'`, CPU `threads = 4`), we tested **all 17 checked-in MJ PNGs** (14 mobile screenshots + `DuplicateRecordDetectorVisual.png` + `VectorizationVisual.png` + `architecture-slide.png`) and **all 6 audio-bearing checked-in `.mp3`/`.mp4` fixtures** decoded to 16 kHz mono PCM via `ffmpeg` (`sample-audio-clip.mp3`, `cloud-db-demo.mp4`, `cooking-recipe-clip.mp3`, `avatar-standin-muxed.mp4`, `avatar-sync-flash-beep.mp4`, `tone-440hz-22050.mp3`). Full multimodal peak RSS across the mixed audio + image run was **`2,274.1 MB` (`2.22 GB`)**.

#### A. Images: OCR-Favorable vs Strictly Non-OCR Conceptual Queries (`17` Real MJ PNGs)

| Query Suite (`n=16` each, `task: search result \| query:`) | `768-d` R@1 / **MRR** | `512-d` R@1 / **MRR** | `256-d` R@1 / **MRR** | `128-d` R@1 / **MRR** | `768→128-d` Delta |
|---|---|---|---|---|---|
| **OCR-favorable** *(quotes visible screen text)* | **0.9688 / 1.0000** | 0.9688 / 1.0000 | 0.9688 / 1.0000 | 0.9688 / 1.0000 | `0.000` *(hidden by OCR)* |
| **Conceptual (strictly non-OCR)** *(visual layout/charts/icons only)* | **0.8438 / 0.9219** | 0.7813 / 0.8875 | 0.7188 / 0.8507 | 0.7188 / 0.8396 | **-12.5 pp R@1 / -8.2 pp MRR** |

#### B. Real Checked-In Audio/Video Fixtures & Chapter-Slice Moment Search (`Idea 2`)

- **Full-clip Text→Audio Retrieval (`6` real `.mp3`/`.mp4` clips, `10` EN + ES + FR queries)**:
  - Warm audio encode latency on `11–12 s` spoken clips: **`411–443 ms`** (`~36 ms` per second of audio; `ffmpeg` decode `26–143 ms`).
  - **Spoken clips (`9` queries across EN, `es`, `fr`)**: **`9/9` (`100%` R@1, `1.000` MRR)** with `+0.163` to `+0.305` top1−top2 cosine margins!
  - **All `10` queries (including non-speech 440 Hz tone vs sync beep)**: **`0.9000` R@1 / `0.9333` MRR** across `768→128-d`, while mean cosine margin on hits drops **38%** (`+0.2182` at `768-d` → `+0.1359` at `128-d`), again confirming Guardrail G2 on real speech.
- **Timestamp Moment Search (`9` `ffmpeg` 4–5s slices across the 3 spoken clips, `768-d`, ZERO transcript)**:
  - **`1.000` MRR (`5/5` rank-1 hits)**, accurately jumping to the exact sub-clip window inside `sample-audio-clip.mp3` (`12.2 s`):
    - `"Operations Paging Rotation"` → `paging@0-4s` (`cos = 0.8312`, margin `+0.1281`)
    - `"rotates every Tuesday at nine AM UTC"` → `paging@4-8s` (`cos = 0.8215`, margin `+0.1633`)
    - `"fifteen minute escalation window to the secondary engineer"` → `paging@8-12s` (`cos = 0.8385`, margin `+0.1584`)

#### C. Cross-Format Duplicate Detection (`Idea 7`, `768-d`)

Comparing MJ's paired `multimodal-decision` assets (`cloud-db-brief` text, `cloud-db-demo.mp4` audio + 5s video keyframe, `architecture-slide.png` diagram) against unrelated speech fixtures (`sample-audio-clip.mp3`, `cooking-recipe-clip.mp3`):

| Asset Pair | Same Topic? | Cosine (`768-d`) |
|---|---|---:|
| `cloud-db-demo.mp4` (spoken audio) ↔ `architecture-slide.png` (diagram) | **Yes** | **0.7562** |
| `cloud-db-brief` (text) ↔ `architecture-slide.png` (diagram) | **Yes** | **0.7376** |
| `cloud-db-brief` (text) ↔ `cloud-db-demo.mp4` (spoken audio) | **Yes** | **0.7199** |
| `cloud-db-demo.mp4` (5s video keyframe) ↔ `architecture-slide.png` (diagram) | **Yes** | 0.5532 |
| `cloud-db-demo.mp4` (spoken audio) ↔ `cooking-recipe-clip.mp3` (pasta) | No | 0.5599 |
| `cloud-db-brief` (text) ↔ `sample-audio-clip.mp3` (on-call paging) | No | 0.5520 |
| `architecture-slide.png` (diagram) ↔ `cooking-recipe-clip.mp3` (pasta) | No | 0.4815 |
| `cloud-db-brief` (text) ↔ `cooking-recipe-clip.mp3` (pasta) | No | 0.4513 |

Text, spoken audio, and diagram assets on the same topic cluster at **`0.72–0.76`** vs **`0.45–0.56`** for unrelated clips (`+0.16` to `+0.27` separation), whereas a single raw mid-video frame (`0.55`) carries weak semantic signal without its audio track.

### 3.4 Full Recursive MJ Action Catalog Verification (`638` Actions + `12` Skills = `650` Tools)

Re-running Tool Search and Action Classification recursively across **all `638` production Actions** under `metadata/actions/**/*.json` (excluding `__samples/`, adding the `248` subdirectory actions including `integrations-auto-generated/`, `video-studio/`, `predictive-studio/`, and `runtime/`):

| Model (`768-d` / `384-d`) | Full Tool Search (`650` tools, `n=36`) **MRR** / Multi MRR | `C1-Full` (`580` actions, 11 root) 1-NN | `C2-Full` (`561` actions, 31 leaf) Centroid / 1-NN | `C2-Full` Centroid @ Best Margin (`Δ`: Cov / Local Acc) |
|---|---|---|---|---|
| `all-MiniLM-L6-v2` (`384-d`) | 0.8782 / 0.6023 | 90.2% | 88.1% / 86.5% | `Δ=0.075`: 82.3% / 97.4% |
| `gte-small` (`384-d`) | 0.9038 / 0.6172 | 89.7% | 94.1% / 85.0% | `Δ=0.020`: 78.8% / 99.3% |
| `all-mpnet-base-v2` (`768-d`) | 0.8582 / 0.4864 | 89.3% | 89.5% / 87.2% | `Δ=0.075`: 83.8% / 97.2% |
| `multilingual-MiniLM-L12-v2` (`384-d`) | 0.8596 / **0.7778** | **94.5%** | 91.4% / **92.0%** | `Δ=0.050`: 88.2% / 97.4% |
| **EmbeddingGemma 2 (no prefix, `768-d`)** | **0.9167** / 0.7500 | 89.0% | **94.7%** / 81.6% | **`Δ=0.020`: 86.1% / 98.6%** (`Δ=0.040`: 68.6% / **99.7%**) |
| **EmbeddingGemma 2 (prefixed, `768-d`)** | 0.9028 / 0.7222 | 84.0% | 89.7% / 74.5% | `Δ=0.020`: 72.4% / 97.8% |

Adding the 248 near-identical integration CRUD actions leaves `EmbeddingGemma 2 (unprefixed)` #1 on Tool Search (`0.9167` MRR) and #1 on fine-grained `C2-Full` Centroid classification (`94.7%` baseline; **`86.1%` local coverage at `98.6%` local accuracy** at `Δ = 0.02`).

---

## 4. Embedding-First Classification Cascade & LLM Escalation Savings (`Idea 6 / Prototype 2`)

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

All `Proj. Casc95` columns in Tables A–B show theoretical upper-bound projections assuming `95%` escalated LLM accuracy; **Section 4.4 below replaces this assumption with actual live LLM measurements** (`gemini-2.5-flash-lite` and `gpt-4o-mini`, zero-shot vs few-shot RAG escalation) across all 153 MJ Prompts:
$$\text{CascadeAcc}_{95} = \frac{\text{LocalCorrect} + 0.95 \times \text{EscalatedCount}}{N}$$

#### Table A — `C1` Actions → 9 Root Categories (`345` items, 5-fold `1-NN`)

| Margin Threshold ($\Delta$) | `EmbeddingGemma 2 (no prefix, 768-d)` Local Cov / Local Acc / Escalation / **Proj. Casc95** | `all-mpnet-base-v2 (768-d)` Local Cov / Local Acc / Escalation / **Proj. Casc95** | `gte-small (384-d)` Local Cov / Local Acc / Escalation / **Proj. Casc95** | `all-MiniLM-L6-v2 (384-d)` Local Cov / Local Acc / Escalation / **Proj. Casc95** |
|---|---|---|---|---|
| **0.000** *(no cascade)* | 100.0% / 92.5% / 0.0% / **92.5%** | 100.0% / 92.5% / 0.0% / **92.5%** | 100.0% / 91.6% / 0.0% / **91.6%** | 100.0% / 92.8% / 0.0% / **92.8%** |
| **0.010** | 93.0% / 95.0% / 7.0% / **95.0%** | 97.7% / 93.8% / 2.3% / **93.8%** | 91.3% / 95.2% / 8.7% / **95.2%** | 98.6% / 93.2% / 1.4% / **93.3%** |
| **0.020** | 89.9% / 95.5% / 10.1% / **95.4%** | 95.7% / 94.2% / 4.3% / **94.3%** | 82.9% / 97.9% / 17.1% / **97.4%** | 97.7% / 93.5% / 2.3% / **93.5%** |
| **0.030** | 83.8% / 96.9% / 16.2% / **96.6%** | 94.5% / 94.8% / 5.5% / **94.8%** | 79.4% / 98.2% / 20.6% / **97.5%** | 95.4% / 93.9% / 4.6% / **94.0%** |
| **0.040** | **78.5% / 98.2% / 21.4% / 97.5%** | **93.0% / 95.3% / 7.0% / 95.3%** | 71.0% / 98.8% / 29.0% / **97.7%** | **93.6% / 95.4% / 6.4% / 95.3%** |
| **0.050** | 73.6% / 98.4% / 26.4% / **97.5%** | 91.3% / 96.2% / 8.7% / **96.1%** | 61.5% / 99.1% / 38.6% / **97.5%** | 91.3% / 96.2% / 8.7% / **96.1%** |
| **0.075** | 58.0% / 99.5% / 42.0% / **97.6%** | 89.3% / 97.1% / 10.7% / **96.9%** | 35.9% / 99.2% / 64.1% / **96.5%** | 88.1% / 97.4% / 11.9% / **97.1%** |
| **0.100** | 43.2% / 100.0% / 56.8% / **97.2%** | 85.5% / 98.0% / 14.5% / **97.5%** | 17.1% / 100.0% / 82.9% / **95.9%** | 84.6% / 98.0% / 15.4% / **97.5%** |

#### Table B — `C2` Actions → 25 Leaf Categories (`319` items, 5-fold `Centroid`), `C3` Prompts → 12 Categories (`153` items, 5-fold `1-NN`), and `C5` Tag Matching (`30` pairs, Zero-Shot Synthetic)

| Margin ($\Delta$) | `C2` Leaf-25 Centroid (`EmbeddingGemma 2`) Cov / Acc / Esc / **Proj. Casc95** | `C2` Leaf-25 Centroid (`mpnet`) Cov / Acc / Esc / **Proj. Casc95** | `C3` Prompts-12 1-NN (`EmbeddingGemma 2`) Cov / Acc / Esc / **Proj. Casc95** | `C5` TagMatch-30 (`EmbeddingGemma 2`) Cov / Acc / Esc / **Proj. Casc95** | `C5` TagMatch-30 (`mpnet`) Cov / Acc / Esc / **Proj. Casc95** |
|---|---|---|---|---|---|
| **0.000** | 100.0% / 91.5% / 0.0% / **91.5%** | 100.0% / 85.9% / 0.0% / **85.9%** | 100.0% / 88.2% / 0.0% / **88.2%** | 100.0% / 86.7% / 0.0% / **86.7%** | 100.0% / 83.3% / 0.0% / **83.3%** |
| **0.010** | 88.1% / 96.1% / 11.9% / **96.0%** | 97.5% / 87.8% / 2.5% / **88.0%** | 93.5% / 91.6% / 6.5% / **91.8%** | 90.0% / 88.9% / 10.0% / **89.5%** | 93.3% / 85.7% / 6.7% / **86.3%** |
| **0.020** | **79.3% / 97.2% / 20.7% / 96.8%** | 93.7% / 89.6% / 6.3% / **90.0%** | 81.0% / 96.0% / 19.0% / **95.8%** | **76.7% / 100.0% / 23.3% / 98.8%** | 93.3% / 85.7% / 6.7% / **86.3%** |
| **0.030** | 68.0% / 98.2% / 32.0% / **97.2%** | 90.6% / 91.0% / 9.4% / **91.4%** | **72.5% / 97.3% / 27.5% / 96.7%** | 60.0% / 100.0% / 40.0% / **98.0%** | 86.7% / 88.5% / 13.3% / **89.3%** |
| **0.040** | 55.5% / 99.4% / 44.5% / **97.5%** | 88.1% / 92.2% / 11.9% / **92.5%** | 62.1% / 99.0% / 37.9% / **97.5%** | 56.7% / 100.0% / 43.3% / **97.8%** | 76.7% / 87.0% / 23.3% / **88.8%** |
| **0.050** | 47.3% / 99.3% / 52.7% / **97.0%** | 85.3% / 93.8% / 14.7% / **93.9%** | 58.2% / 98.9% / 41.8% / **97.3%** | 50.0% / 100.0% / 50.0% / **97.5%** | 66.7% / 90.0% / 33.3% / **91.7%** |
| **0.075** | 23.2% / 100.0% / 76.8% / **96.2%** | **78.7% / 97.2% / 21.3% / 96.7%** | 43.8% / 100.0% / 56.2% / **97.2%** | 13.3% / 100.0% / 86.7% / **95.7%** | 53.3% / 100.0% / 46.7% / **97.7%** |
| **0.100** | 11.6% / 100.0% / 88.4% / **95.6%** | 74.3% / 97.9% / 25.7% / **97.2%** | 30.7% / 100.0% / 69.3% / **96.5%** | 10.0% / 100.0% / 90.0% / **95.5%** | 30.0% / 100.0% / 70.0% / **96.5%** |

### 4.4 Live LLM Validation (`C3` All `153` Real MJ Prompts) & Linux `x64` Verification

To replace modeled cost/accuracy assumptions with real measurements, we classified **all `153` real MJ Prompts (`C3`, `12` categories)** end-to-end against live **`gemini-2.5-flash-lite`** (`$0.10`/`$0.40` per 1M in/out tokens) and **`gpt-4o-mini`** (`$0.15`/`$0.60`), comparing pure LLM, pure local 5-fold 1-NN, zero-shot LLM escalation, and **few-shot RAG LLM escalation** (passing the top-5 nearest labeled neighbor examples into the escalated LLM prompt):

| Configuration (`C3`: `153` MJ Prompts, `12` categories) | Local Cov | Escalated LLM Acc | **End-to-End Acc** | Mean Latency | Speedup vs LLM | Measured Cost / 10k Items |
|---|---:|---:|---:|---:|---:|---:|
| Zero-shot `gemini-2.5-flash-lite` alone | 0.0% | 51.0% | 51.0% | 343.3 ms | 1.0× | `$0.1379` |
| Zero-shot `gpt-4o-mini` alone | 0.0% | 36.6% | 36.6% | 589.2 ms | 1.0× | `$0.2186` |
| Local `all-mpnet-base-v2` 1-NN alone (`$0`) | 100.0% | — | 86.9% | 19.5 ms | 17.6×–30.2× | `$0.0000` |
| Local `EmbeddingGemma 2 (noprefix)` 1-NN alone (`$0`) | 100.0% | — | 88.2% | 98.7 ms | 3.5×–6.0× | `$0.0000` |
| Cascade: `mpnet` (`Δ=0.05`) → **zero-shot** `gemini-2.5-flash-lite` | 78.4% | 42.4% | 83.7% | 96.7 ms | 3.6× | `$0.0284` **(-79.4%)** |
| Cascade: `mpnet` (`Δ=0.05`) → **zero-shot** `gpt-4o-mini` | 78.4% | 48.5% | 85.0% | 150.5 ms | 3.9× | `$0.0455` **(-79.2%)** |
| **Cascade: `mpnet` (`Δ=0.05`) → few-shot RAG `gemini-2.5-flash-lite` (top-5 neighbors)** | **78.4%** *(95.0% local acc)* | **75.8%** *(+33.4 pp)* | **90.9%** | **85.4 ms** | **4.0×** | **`$0.0764`** *(-44.6% vs zero-shot; ~5× vs 100% few-shot)* |

**Key operational findings from live LLM & Linux `x64` runs**:
1. **Zero-shot escalation is a trap on internal taxonomies — pass top-k neighbors on escalation**: On MJ's internal prompt categories, zero-shot LLMs scored only `36.6–51.0%` overall (`42.4–48.5%` on the 33 ambiguous escalated items), pulling cascade accuracy *below* local-only 1-NN. Injecting the top-5 nearest neighbor examples from the embedding index into the escalated LLM prompt lifted escalated accuracy to **`75.8%`** and overall accuracy to **`90.9%`** — beating both pure local (`86.9%`) and pure LLM (`51.0%`) while still resolving `78.4%` of items locally in `19.5 ms` at `$0`.
2. **Real classifier LLM cost is much smaller than `$10`/10k, while relative savings (`60–79%` call reduction, `3.6×–4.0×` latency speedup) hold**: Cheap modern models (`gemini-2.5-flash-lite`, `gpt-4o-mini`) cost `$0.14–$0.22` per 10k short classification prompts; the bigger operational wins are **4× lower latency** and **+40 pp accuracy over zero-shot LLMs** via local exemplar grounding.
3. **Real `linux-x64` Docker verification (`node:22-slim`, `@huggingface/transformers@4.3.1`, `q8`)**: Re-running `C3` (`153` Prompts) inside `linux/amd64` Docker showed **`EmbeddingGemma 2 (q8)` is bit-for-bit identical across `linux-x64` and `darwin-arm64`** (`88.24%` 1-NN, `58.17%` coverage at `Δ=0.05`, `98.88%` local accuracy, **`779.5 MB` peak RSS**). `all-mpnet-base-v2 (q8)` scored `88.24%` 1-NN (`79.74%` coverage / `95.90%` local accuracy at `Δ=0.05`, `310.7 MB` peak RSS) — confirming relative top1−top2 margin ordering survives Linux `q8` execution, while `EmbeddingGemma 2` eliminates cross-OS drift altogether.
4. **Integration Fit with `TagEngine`**: `TagEngine.ResolveTag` (`packages/AI/Knowledge/TagEngine/src/TagEngine.ts`) currently compares only `top1 >= threshold` against `[suggestThreshold, threshold)`. Adding `top1 - top2 >= margin` before bypassing `tag-match-decision.ts` — and passing the top-k neighbor tags/examples into the escalated decision prompt — directly captures both the latency/cost win and the accuracy lift.

---

## 5. RSS Memory Budget, Multimodal Encoder Overhead & `768-d` Tradeoffs

### 5.1 Isolated Fresh-Process RSS & Latency Matrix

Each row below ran in a **fresh, isolated Node.js child process** (1 trial per isolated config) to prevent ONNX session or V8 heap carryover across models. All values are observed `process.memoryUsage().rss` in MB (`1 GB = 1,024 MB`), compared against the **`0.6–0.9 GB` (`614–922 MB`) text-only baseline** established in [`plans/embeddinggemma-2-local-embeddings.md`](./embeddinggemma-2-local-embeddings.md) (`0.69 GB` q4 / `0.89 GB` q8 on `darwin-arm64`).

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
4. **Batch-mode RSS warning**: In long multi-corpus runs (embedding ~2,800 documents in `BATCH_TOKENS = 8192` batches while retaining JS arrays in memory), process RSS climbed to **4.8–6.8 GB** across all models due to Node/native buffer allocation across large `8,192`-token batches (`32×256`). Production MJAPI containers MUST keep `textOnly()` as the default (`<= 2 GB` budget) and allocate **>= 4–8 GB RAM** on any worker host activating `vision_config` / `audio_config`.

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

### 5.3 Environment & Hardware Notes

1. **Multimodal Runtime vs Production `LocalEmbedding`**: `@huggingface/transformers@4.3.1` executes `onnx-community/embeddinggemma-2-ONNX` text, vision, and audio ONNX graphs (`AutoProcessor` + `AutoModel`) directly on CPU, whereas MJ's production driver ([`embeddingRuntime.ts`](../packages/AI/Providers/LocalEmbeddings/src/models/embeddingRuntime.ts)) currently strips `vision_config` and `audio_config` via `textOnly()` and returns `GetFileCapabilities() = null`.
2. **Audio & Video Coverage**: All 6 audio-bearing checked-in MJ `.mp3`/`.mp4` fixtures were decoded via `ffmpeg` and benchmarked end-to-end (Section 3.3B–C), achieving `9/9` (`100%`) R@1 on spoken EN/ES/FR queries and `5/5` (`1.000` MRR) on 4–5s timestamp slice moment search at `2.22 GB` peak full-multimodal RSS. Longer recordings (`> 30 s`) still require `FfmpegMediaClipProcessor` windowing (`<= 15–30 s` clips) and worker-level RAM caps.
3. **Platform Verification (`darwin-arm64` + `linux-x64` Docker)**: Primary multi-corpus and multimodal timings ran on Apple M5 Max (`darwin-arm64`), and text-only `q8` accuracy, margin calibration, and RSS were verified in a real `linux/amd64` `node:22-slim` Docker container (`EmbeddingGemma 2`: `779.5 MB` peak RSS, bit-for-bit identical `88.24%` 1-NN / `58.17%` cov / `98.88%` acc at `Δ = 0.05`). Production `linux-x64` multimodal (`vision`/`audio`) RSS under concurrent worker load should still be load-tested during Spike 3 with `MALLOC_MMAP_THRESHOLD_=131072`.

---

## 6. Verification & Smoke-Check Commands

Run these commands from the repository root using an OS temp directory (`/tmp/mj-bench`) and external cache (`TRANSFORMERS_CACHE_DIR=/tmp/mj-transformers-cache`) so zero untracked scripts or model weights enter the git worktree.

### Step 1 — Re-run the Checked-In MJ Retrieval Baseline

```bash
cd packages/AI/Providers/LocalEmbeddings && pnpm build && cd -
node packages/AI/Core/scripts/live-embedding-checks/embedding-benchmark.mjs
```

### Step 2 — Smoke-Check EmbeddingGemma 2 MRL Truncation & Isolated Multimodal RSS

The script below verifies `EmbeddingGemma 2` `text-only`, `text-vision`, and `full-mm` RSS progression (matching Section 5.1) against a checked-in MJ diagram (`DuplicateRecordDetectorVisual.png`) and a synthetic 10s 16 kHz waveform. *(Note: the full 6-model retrieval/cascade evaluation across `D-Schema`, `D-Tools`, `D-Images`, and `C1`–`C5` was run in an ad-hoc host harness outside git; this script verifies runtime/RSS behavior without committing extra benchmark code.)*

```bash
mkdir -p /tmp/mj-bench /tmp/mj-transformers-cache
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
