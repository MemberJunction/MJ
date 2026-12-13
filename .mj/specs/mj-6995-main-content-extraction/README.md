# MJ #6995: Selector-Free Main-Content Extraction Investigation

> Offline benchmark corpus, multi-extractor evaluation harness, empirical bake-off results, architectural recommendation, and implementation issue specifications for replacing or augmenting MemberJunction's selector-driven HTML extraction heuristics.

**Recommendation:** Adopt **`defuddle`** (`defuddle/node`, `useAsync: false`) backed by **`linkedom`** (`0.9333` overall Probe F1, `0.8929` Probe F1 on non-semantic pages, `0%` failures across 70 pages, `89.55 ms` mean / `52.22 ms` p50 latency) in both `WebPageContentAction` and `@memberjunction/ai-segmentation` (as a new keyed cleaner, retaining selector-driven `HtmlContentCleaner` for tuned sources). See [`recommendation.md`](./recommendation.md) and [`follow-up-issues.md`](./follow-up-issues.md).

---

## Directory Layout

| Path | Purpose |
|---|---|
| [`corpus/`](./corpus/README.md) | Frozen 70-page UTF-8 HTML corpus across 5 categories (`association`, `news`, `documentation`, `forums`, `product`; 28 pages without `<main>`/`<article>`), ground-truth [`manifest.json`](./corpus/manifest.json), [`fetch-corpus.mjs`](./corpus/fetch-corpus.mjs), and [`validate-corpus.test.mjs`](./corpus/validate-corpus.test.mjs). |
| [`harness/`](./harness/README.md) | Isolated Node + Python benchmark runner ([`run-bakeoff.mjs`](./harness/run-bakeoff.mjs)), scoring engine ([`scoring.mjs`](./harness/scoring.mjs)), adapters ([`mj-baselines.mjs`](./harness/adapters/mj-baselines.mjs), [`js-candidates.mjs`](./harness/adapters/js-candidates.mjs), [`run_trafilatura.py`](./harness/adapters/run_trafilatura.py)), and [`extractors.test.mjs`](./harness/extractors.test.mjs). |
| [`results/`](./results/bakeoff-analysis.md) | Compiled [`bakeoff-results.json`](./results/bakeoff-results.json), [`summary-by-extractor.csv`](./results/summary-by-extractor.csv), [`summary-by-category.csv`](./results/summary-by-category.csv), qualitative/quantitative [`bakeoff-analysis.md`](./results/bakeoff-analysis.md), and [`validate-results.test.mjs`](./results/validate-results.test.mjs). |
| [`recommendation.md`](./recommendation.md) | Decision, starting hypothesis evaluation, bake-off metric synthesis, and full 6-constraint architectural analysis. |
| [`follow-up-issues.md`](./follow-up-issues.md) | Ready-to-file GitHub issue drafts for `WebPageContentAction` (`web-content-transforms.ts`) and `@memberjunction/ai-segmentation` (`BaseContentCleaner`). |

---

## How to Reproduce the Bake-Off

### 1. Validate the Frozen Corpus and Compiled Results (Zero Extra Installs)

From the repository root, the corpus integrity checks and compiled result verification tests run using Node's built-in test runner:

```bash
node --test .mj/specs/mj-6995-main-content-extraction/corpus/validate-corpus.test.mjs
node --test .mj/specs/mj-6995-main-content-extraction/results/validate-results.test.mjs
```

### 2. Install Isolated Harness Dependencies (Node + Python `trafilatura`)

The benchmark harness is intentionally isolated from the MemberJunction `pnpm` workspace so candidate libraries (`defuddle`, `@mozilla/readability`, `linkedom`) do not touch workspace `package.json` or `pnpm-lock.yaml` files:

```bash
cd .mj/specs/mj-6995-main-content-extraction/harness
npm install --no-package-lock
uv venv .venv --python 3.13
uv pip install --python .venv/bin/python -r requirements.txt
```

### 3. Run Extractor Unit & Smoke Tests

```bash
node --test .mj/specs/mj-6995-main-content-extraction/harness/extractors.test.mjs
```

### 4. Re-Run the Offline Bake-Off Across All 70 Pages

From the repository root (or inside `.mj/specs/mj-6995-main-content-extraction/harness/`):

```bash
# Full 70-page sweep (all 7 extractors, writing JSON output to a custom path)
node .mj/specs/mj-6995-main-content-extraction/harness/run-bakeoff.mjs --output=/tmp/bakeoff-results.json

# Targeted subsets while iterating
node .mj/specs/mj-6995-main-content-extraction/harness/run-bakeoff.mjs --limit=5
node .mj/specs/mj-6995-main-content-extraction/harness/run-bakeoff.mjs --only=docs-git-commit
node .mj/specs/mj-6995-main-content-extraction/harness/run-bakeoff.mjs --category=forums
```

To rebuild `corpus/manifest.json` from the frozen snapshots (without re-fetching over HTTP):

```bash
node .mj/specs/mj-6995-main-content-extraction/corpus/fetch-corpus.mjs --manifest-only
```

---

## Root `README.md` Evaluation & Non-Modification Rationale

The repository root [`README.md`](../../../README.md) was evaluated and **intentionally left unmodified**. This investigation is a scoped architectural evaluation and specification package under `.mj/specs/mj-6995-main-content-extraction/` and makes zero runtime, dependency, package, migration, or metadata changes to MemberJunction itself. Advertising `defuddle` or a new `BaseContentCleaner` strategy in the root `README.md` before the follow-up implementation issues in [`follow-up-issues.md`](./follow-up-issues.md) are implemented would document unshipped behavior. When those follow-up issues are implemented, user- and developer-facing documentation updates belong in [`packages/Actions/CoreActions/src/custom/web/docs/content-extraction-and-workers.md`](../../../packages/Actions/CoreActions/src/custom/web/docs/content-extraction-and-workers.md), [`packages/AI/Segmentation/README.md`](../../../packages/AI/Segmentation/README.md), and [`guides/CONTENT_SEGMENTATION_GUIDE.md`](../../../guides/CONTENT_SEGMENTATION_GUIDE.md).
