# MJ #6995 — Selector-Free Main-Content Extraction Investigation

Investigation package for [MemberJunction/MJ#6995](https://github.com/MemberJunction/MJ/issues/6995). Evaluates pure-JS selector-free extractors (`defuddle` on `linkedom` async & sync, `defuddle` on `jsdom`, `@mozilla/readability` on `jsdom` & `linkedom`) against MJ's current baselines (`WebPageContentAction` and `HtmlContentCleaner`) and Python `trafilatura` (`2.4.0`, `standard` and `precision` modes with default `include_comments=True`) across a 70-page multi-category web corpus.

## Directory Layout

- [`recommendation.md`](./recommendation.md) — Executive recommendation, honest bake-off tables, and 6-constraint architectural matrix.
- [`follow-up-issues.md`](./follow-up-issues.md) — Ready-to-file implementation specs for the two integration points (`WebPageContentAction` + `@memberjunction/ai-segmentation` `'AutoHtml'` cleaner).
- [`results/summary-by-extractor.csv`](./results/summary-by-extractor.csv) & [`results/summary-by-category.csv`](./results/summary-by-category.csv) — Machine-readable summary tables generated directly by `harness/run-bakeoff.mjs`.
- [`corpus/manifest.json`](./corpus/manifest.json) & [`corpus/fetch-corpus.mjs`](./corpus/fetch-corpus.mjs) — Ground-truth URLs, categories, SHA-256 hashes, must-keep probes, and boilerplate probes. *(Raw third-party HTML snapshots are intentionally not committed to git or redistributed on public GitHub issues to avoid repo bloat and third-party redistribution; `corpus/manifest.json` records exact URLs and SHA-256 hashes of the frozen run.)*
- [`harness/`](./harness/) — Isolated, reproducible bake-off runner (`run-bakeoff.mjs`, `scoring.mjs`, `scoring.test.mjs`, JS & Python adapters).

## Reproducing the Bake-Off

### 1. Install isolated harness dependencies

```bash
# Ignored by local .gitignore; never modifies the MJ workspace lockfile
cd plans/mj-6995-main-content-extraction/harness
npm install
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
```

### 2. Fetch pages into an external directory

The frozen third-party HTML snapshots are intentionally not published on the public repo or Issue `#6995` (to avoid redistributing third-party web pages). Fetch fresh snapshots outside git with `--out` (leaves the committed `corpus/manifest.json` untouched):

```bash
cd plans/mj-6995-main-content-extraction/harness
node ../corpus/fetch-corpus.mjs --out=/tmp/mj-6995-corpus
```

*(If you have an internal/local snapshot archive `mj-6995-corpus-pages-70.tar.gz`, unpack it into `/tmp/mj-6995-corpus` **instead of** running `fetch-corpus.mjs` above: `mkdir -p /tmp/mj-6995-corpus && tar -xzf mj-6995-corpus-pages-70.tar.gz -C /tmp/mj-6995-corpus`.)*

### 3. Run the bake-off

```bash
# Uses <corpus>/manifest.json if present, or falls back to committed corpus/manifest.json
cd plans/mj-6995-main-content-extraction/harness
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

# Corpus snapshot integrity test (requires fetched or unpacked HTML snapshots; exits non-zero if missing)
MJ_6995_CORPUS_DIR=/tmp/mj-6995-corpus node --test ../corpus/validate-corpus.test.mjs
```
