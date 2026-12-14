# MJ #6995 — Selector-Free Main-Content Extraction Investigation

Investigation package for [MemberJunction/MJ#6995](https://github.com/MemberJunction/MJ/issues/6995). Evaluates pure-JS selector-free extractors (`defuddle` on `linkedom` async & sync, `defuddle` on `jsdom`, `@mozilla/readability` on `jsdom` & `linkedom`) against MJ's current baselines (`WebPageContentAction` and `HtmlContentCleaner`) and Python `trafilatura` (`2.4.0`, `standard` and `precision` modes with default `include_comments=True`) across a 70-page multi-category web corpus.

## Directory Layout

- [`recommendation.md`](./recommendation.md) — Executive recommendation, honest bake-off tables, and 6-constraint architectural matrix.
- [`follow-up-issues.md`](./follow-up-issues.md) — Ready-to-file implementation specs for the two integration points (`WebPageContentAction` + `@memberjunction/ai-segmentation` `'AutoHtml'` cleaner).
- [`results/summary-by-extractor.csv`](./results/summary-by-extractor.csv) & [`results/summary-by-category.csv`](./results/summary-by-category.csv) — Machine-readable summary tables generated directly by `harness/run-bakeoff.mjs`.
- [`corpus/manifest.json`](./corpus/manifest.json) & [`corpus/fetch-corpus.mjs`](./corpus/fetch-corpus.mjs) — Ground-truth URLs, categories, SHA-256 hashes, must-keep probes, and boilerplate probes. *(Raw third-party HTML snapshots are intentionally excluded from git to avoid repo bloat and third-party redistribution; extract the Issue #6995 archive or run `fetch-corpus.mjs` into an external directory to reproduce.)*
- [`harness/`](./harness/) — Isolated, reproducible bake-off runner (`run-bakeoff.mjs`, `scoring.mjs`, JS & Python adapters).

## Reproducing the Bake-Off

```bash
# 1. Install isolated harness JS and Python dependencies (never modifies MJ workspace lockfile)
cd plans/mj-6995-main-content-extraction/harness
npm install
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt

# 2. Point --corpus at either an unpacked Issue #6995 corpus snapshot directory or freshly fetched pages
#    (to fetch live pages into /tmp/mj-6995-corpus):
#    node ../corpus/fetch-corpus.mjs --out=/tmp/mj-6995-corpus
TRAFILATURA_PYTHON=.venv/bin/python node run-bakeoff.mjs \
  --corpus=/tmp/mj-6995-corpus \
  --output=/tmp/mj-6995-results/bakeoff-results.json \
  --csv-dir=/tmp/mj-6995-results
```
