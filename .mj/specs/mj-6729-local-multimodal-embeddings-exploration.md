# MJ-6729: Local Multimodal Embeddings — Exploration & Spike Decision Brief

- **Epic / Issue**: `MJ-6729` (Explore New Uses for Local Multimodal Embeddings)
- **Status**: Pre-Commitment Exploration Complete (3 Prioritized Spikes Recommended)
- **Full Evaluation & 17-Idea Matrix**: [`plans/local-multimodal-embeddings-exploration.md`](../../plans/local-multimodal-embeddings-exploration.md)
- **Baseline Audit & Contract Mapping**: [`plans/local-multimodal-embeddings-baseline.md`](../../plans/local-multimodal-embeddings-baseline.md)
- **Empirical Benchmarks**: [`plans/local-multimodal-embeddings-benchmarks.md`](../../plans/local-multimodal-embeddings-benchmarks.md)

---

## 1. Recommended Spikes (Prioritized Top 3)

| Priority | Spike | Scope & Target MJ Seams | Rough Effort | Success / Kill Threshold |
|---|---|---|---|---|
| **1** | **Margin-Gated Embedding-First Classification Cascade** *(Idea 6 / Prototype 2)* | Add `margin = top1 - top2 >= Δ` gating to `TagEngine.ResolveTag` + `tag-match-decision.ts` and a local `1-NN`/centroid metadata classifier (`Actions`, `Prompts`, `Queries`). Keep `EmbeddingGemma 2` prefixes **off** for classification (`63.3%` prefixed vs `86.7%` unprefixed on tag matching) and calibrate `Δ` per model. | **3–5 eng days** | **Ship** if shadow replay cuts LLM escalations **`>= 60%`** at **`>= 97%`** local precision (`0.68–0.89 GB` text-only RSS). **Kill auto-apply** if local precision `< 95%` or margin calibration drifts across taxonomies. |
| **2** | **Forge / MJ Schema, Tool & Cross-Lingual Search** *(Ideas 16, 8, 11, 13 / Prototype 3 Winner)* | Stand up a dedicated `768-d` `EmbeddingGemma 2 (Local)` `MJ: Vector Indexes` configuration for `EntityInfo` schemas (`packages/MJCoreEntities/src/generated/schemas/__mj.ts`), `Actions`/`AI Skills` (`catalog-narrowing.ts`, `SearchEntity`), `QueryGen` (`EmbeddingService.ts`), and offline Forge schema/tool lookup. | **4–6 eng days** | **Ship** if schema/tool `Recall@5` improves **`>= +10` pts** over `gte-small`, multilingual MRR is **`>= 0.80`**, `linux-x64` query latency `<= 25 ms`, and RSS `<= 1.5 GB`. **Keep opt-in** if latency `> 100 ms` or batch RSS `> 2.0 GB`. |
| **3** | **Opt-In Vision-First `LocalEmbedding.EmbedContent` + `ContentPipeline`** *(Ideas 1, 3, 7 / Prototype 1 Image-First)* | Expose `GetFileCapabilities()` (`image/png`, `image/jpeg`, `image/webp`, `>= 768-d`) and `EmbedContent()` in `LocalEmbedding` (`embeddingRuntime.ts`, `EmbeddingWorkerProtocol.ts`) behind an opt-in `vision_config` flag (`audio_config` stays `null`), wired into `BaseEmbedStage` and `ContentMediaLoader` for image autotagging, screen memory, and cross-format duplicate candidates. | **1–2 weeks** (`6–10 eng days`) | **Ship** if `linux-x64` worker RSS stays **`<= 2.2 GB`** under bounded concurrency (`ClearEmbeddingPipelines()` verified) and text→image MRR is **`>= 0.85`** on `>= 50` MJ visual assets. **Defer/Kill** in-process vision if RSS `> 2.5 GB` or CPU latency `> 5 s/image`. |

*Deferred / Rejected*: **Recording Moment Search** (*Idea 2 / Prototype 3b*, `3–4 weeks` — gated on FFmpeg `[StartMs, EndMs]` clip slicing, missing repo audio/video fixtures, and `1.97–2.11 GB` single-clip / `4.8–6.8 GB` batch RSS), **Semantic prompt cache** (*Idea 9* — subtle RLS/parameter mismatch risk vs `PrefixPromptCache`), **WebGPU** (*Idea 12* — client bundle & quantization drift vs server-side architecture), and **Lookalike audiences** (*Idea 17*).

---

## 2. Key Empirical Measurements (Real MJ Data)

Measured via `@huggingface/transformers@4.3.1` (`onnxruntime-node`, `q8`, `intraOpNumThreads = 4`, `enableCpuMemArena = false`) on checked-in MJ datasets (`537` entity schemas, `402` Actions/Skills, `1,302`-doc entity corpus, `345` categorized Actions, `153` Prompts, `44` Queries, `30` Tag-Matching pairs, and `16` real MJ UI/architecture PNGs):

- **Real MJ Schema Search (`537` entities, avg ~288 tokens)**: `EmbeddingGemma 2 (768-d, unprefixed)` reaches **`0.7525` MRR (`0.9667` Recall@10)** vs `0.5791` for `all-mpnet-base-v2` (**+30% relative**) and `0.4169` for `gte-small` (current Search default).
- **Action & AI Skill Search (`402` tools)**: `EmbeddingGemma 2 (768-d, unprefixed)` reaches **`0.9167` MRR (`0.9861` Recall@5)** vs `0.8582` (`all-mpnet-base-v2`) and `0.9039` (`gte-small`).
- **Cross-Lingual Retrieval (`es`, `de`, `fr`)**: `EmbeddingGemma 2` achieves **`0.8750` MRR** (prefixed Schema Search), **`0.7500` MRR** (Tool Search), and **`1.000` MRR** (prefixed `1,302`-doc Entity Corpus) vs `0.1245–0.5327` for English-centric local models.
- **Cross-Modal Text→Image (`16` real MJ PNGs)**: Live `vision_encoder` + `AutoProcessor` (`768-d`) hits **`1.000` MRR (`0.9688` Recall@1, `1.000` Recall@3)** at `1.8–2.5 s/image`.
- **Classification Cascade Economics**:
  - `C1` Actions → 9 Root (`1-NN`, `margin >= 0.04`): `EmbeddingGemma 2` resolves **78.5%** locally at **98.2% accuracy** (`97.5%` cascade); `all-mpnet-base-v2` resolves **93.0%** locally at **95.3% accuracy**.
  - `C2` Actions → 25 Leaf (`Centroid`, `margin >= 0.02`): `EmbeddingGemma 2` resolves **79.3%** locally at **97.2% accuracy**.
  - `C5` Tag Matching (`margin >= 0.02`, unprefixed): `EmbeddingGemma 2` resolves **76.7%** locally at **100.0% precision** (`98.8%` cascade).
  - Unit economics: **~80% LLM spend savings** (`$10 → $2` per 10k items) and **~4.4× faster mean latency** (`800 ms → ~180 ms`).
- **RSS & MRL Dimensionality Floor**:
  - Isolated fresh-process RSS (`q8`, `4 threads`): **`0.68 GB`** (`701.1 MB`) after query (`textOnly`), **`1.44 GB`** (`1,479.1 MB`) at 2,048 tokens, **`1.53 GB`** (`1,569.1 MB`) with `vision_encoder` on `2489×6374` PNG, and **`1.97–2.11 GB`** with `vision + audio` on a synthetic `10s` waveform (rising to `4.8–6.8 GB` under large unthrottled batches).
  - Truncating `768-d → 128-d` drops `Entity Corpus 1302` MRR by **`-0.199`** (`0.8661 → 0.6676`), `Schema Search` by **`-0.121`** (`0.7268 → 0.6054`), and unprefixed image `Recall@1` (`0.9688 → 0.9063`).

---

## 3. Guardrails (Mandatory Enforcement Across All Spikes)

1. **G1 — No Mixing Models in One Index**: Pin every `MJ: Vector Indexes` row to `(EmbeddingModelID, Dimensions)` and encoder mode (`textOnly` vs `vision`); require a dedicated index or full forced re-embed (`"Re-embed Local Vectors"` / `ContentPipeline`) on changes.
2. **G2 — `768-d` Multimodal Minimum**: Enforce `Dimensions >= 768` for all multimodal and schema indexes (prohibit `256-d` / `128-d` truncation).
3. **G3 — RSS Memory Budgeting Beyond Text-Only Baseline (`0.6–0.9 GB`)**: Keep `textOnly()` default; gate `vision_config` (`~1.53 GB` peak) and `audio_config` (`~1.97–2.11 GB` peak) behind explicit opt-in flags, `>= 4–8 GB` worker RAM, `intraOpNumThreads = 4`, `enableCpuMemArena: false`, and `ClearEmbeddingPipelines()`.
4. **G4 — No Biometric Face or Voice Identity Matching**: Prohibit face recognition, speaker re-identification, or voiceprint workflows across `Dupe`, `Clustering`, `ContentAutotagging`, and `TranscriptSegmenter`.
5. **G5 — Retrieval-Only Non-Judgment Usage**: Restrict embeddings to retrieval, candidate generation, exploratory clustering, and uncertainty-gated routing (`margin < Δ` escalates to LLM/reasoning); never use for safety tuning, moderation verdicts, compliance gating, or unverified auto-merges.

---

## 4. Verification & Governance

- **Scope**: Exploration docs only (`plans/local-multimodal-embeddings-exploration.md` and `.mj/specs/mj-6729-local-multimodal-embeddings-exploration.md`); `packages/**`, `migrations/**`, `.github/workflows/**`, and `.changeset/**` are untouched.
- **Root `README.md`**: Intentionally unchanged (pre-commitment investigation with zero shipped runtime APIs or user-facing features).
- **Local Verification**:
  - `npm run check:claude-md`
  - `npm run check:guards`
  - `npm run check:changeset`
  - Deterministic completeness checks (`REQ-2.1.1`, `REQ-2.1.2`, `REQ-2.1.3`)
