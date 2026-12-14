# MJ #6995 — Selector-Free Main-Content Extraction Investigation

Investigation package for [MemberJunction/MJ#6995](https://github.com/MemberJunction/MJ/issues/6995). Evaluates pure-JS selector-free extractors (`defuddle` on `linkedom` async & sync, `defuddle` on `jsdom`, `@mozilla/readability` on `jsdom` & `linkedom`) against MJ's current baselines (`WebPageContentAction` and `HtmlContentCleaner`) and Python `trafilatura` (`2.4.0`, `standard` and `precision` modes with default `include_comments=True`) across a 70-page multi-category web corpus.

## Directory Layout

- [`recommendation.md`](./recommendation.md) — Executive recommendation, honest bake-off tables, and 6-constraint architectural matrix.
- [`follow-up-issues.md`](./follow-up-issues.md) — Ready-to-file implementation specs for the two integration points (`WebPageContentAction` + `@memberjunction/ai-segmentation` `'AutoHtml'` cleaner).
- [`results/summary-by-extractor.csv`](./results/summary-by-extractor.csv) & [`results/summary-by-category.csv`](./results/summary-by-category.csv) — Machine-readable summary tables generated directly by `harness/run-bakeoff.mjs`.
- [`corpus/manifest.json`](./corpus/manifest.json) & [`corpus/fetch-corpus.mjs`](./corpus/fetch-corpus.mjs) — Ground-truth URLs, categories, SHA-256 hashes, must-keep probes, and boilerplate probes. *(Raw third-party HTML snapshots are intentionally excluded from git and ignored via `.gitignore` to avoid repo bloat and third-party redistribution.)*
- [`harness/`](./harness/) — Isolated, reproducible bake-off runner (`run-bakeoff.mjs`, `scoring.mjs`, `scoring.test.mjs`, JS & Python adapters).

## Reproducing the Bake-Off

```bash
# 1. Install isolated harness JS and Python dependencies (ignored by local .gitignore; never modifies MJ workspace lockfile)
cd plans/mj-6995-main-content-extraction/harness
npm install
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt

# 2. Obtain the HTML snapshots outside git in /tmp/mj-6995-corpus:
#    Option A (exact frozen snapshots): unpack mj-6995-corpus-pages-70.tar.gz from Issue #6995 into /tmp/mj-6995-corpus
#      mkdir -p /tmp/mj-6995-corpus && tar -xzf mj-6995-corpus-pages-70.tar.gz -C /tmp/mj-6995-corpus
#    Option B (fresh live fetch): writes /tmp/mj-6995-corpus/pages/ and /tmp/mj-6995-corpus/manifest.json
#      (leaves the committed corpus/manifest.json untouched)
node ../corpus/fetch-corpus.mjs --out=/tmp/mj-6995-corpus

# 3. Run the bake-off (uses <corpus>/manifest.json if present, or falls back to committed corpus/manifest.json)
TRAFILATURA_PYTHON=.venv/bin/python node run-bakeoff.mjs \
  --corpus=/tmp/mj-6995-corpus \
  --output=/tmp/mj-6995-results/bakeoff-results.json \
  --csv-dir=/tmp/mj-6995-results
```

## Running Tests

```bash
# Harness scoring unit tests (no corpus snapshots required)
cd plans/mj-6995-main-content-extraction/harness
npm test

# Corpus snapshot integrity test (requires unpacked or fetched HTML snapshots)
MJ_6995_CORPUS_DIR=/tmp/mj-6995-corpus node --test ../corpus/validate-corpus.test.mjs
```
