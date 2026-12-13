# Selector-Free Main-Content Extraction Bake-Off Harness

An isolated, offline evaluation harness for comparing MemberJunction's existing HTML extraction baselines against selector-free JavaScript candidates (`@mozilla/readability`, `defuddle`) and Python `trafilatura` (`standard` and `favor_precision=True` modes) over the frozen 70-page corpus in `../corpus/`.

## Architecture

- `adapters/mj-baselines.mjs`:
  - `runActionBaseline`: Mirrors `WebPageContentAction` (`packages/Actions/CoreActions/src/custom/web/web-content-transforms.ts`) — strips `script, style, nav, header, footer, aside`, evaluates main selectors (`main`, `article`, `[role="main"]`, `.content`, `#content`, `.post`, `.article`) requiring `textContent.trim().length > 100`, falls back to `body.innerHTML`, and converts to text via JSDOM.
  - `runHtmlCleanerBaseline`: Mirrors `HtmlContentCleaner` (`packages/AI/Segmentation/src/generic/HtmlContentCleaner.ts`) — removes `DEFAULT_HTML_EXCLUDE_SELECTORS` via `cheerio`, appends block-boundary `\n\n`, normalizes whitespace, and falls back to original input when cleaning empties content.
- `adapters/js-candidates.mjs`:
  - `runReadabilityJsdom`: `@mozilla/readability` backed by `jsdom`.
  - `runReadabilityLinkedom`: `@mozilla/readability` backed by `linkedom` with base/document URI alignment.
  - `runDefuddle`: `defuddle/node` configured for offline execution (`useAsync: false`) with explicit Node DOM polyfills (`linkedom` default or `jsdom`).
- `adapters/run_trafilatura.py`:
  - Offline Python runner invoking `trafilatura.bare_extraction` (with `trafilatura.extract` fallback) on pre-fetched HTML strings in both `standard` and `favor_precision=True` modes, returning extracted text, metadata (`title`, `author`, `date`, `siteName`, `excerpt`), elapsed timing, and structured error payloads.
- `scoring.mjs`:
  - `scoreExtractionResult` & `aggregateExtractorScores`: Scores must-keep probe recall, boilerplate probe rejection rate, composite F1, character/token ratio vs `trafilatura-standard`, expected metadata completeness, and latency percentiles (`mean`, `p50`, `p95`, `max`), segmented by category and semantic-landmark presence.
- `run-bakeoff.mjs`:
  - Orchestrates all seven extractors across the frozen corpus (`--limit=N`, `--only=<id>`, `--category=<cat>`, `--output=<file>`).

## Setup & Execution

```bash
cd .mj/specs/mj-6995-main-content-extraction/harness
npm install --no-package-lock
uv venv .venv --python 3.13
uv pip install --python .venv/bin/python -r requirements.txt
```

Run the deterministic unit and corpus-smoke suite:

```bash
node --test .mj/specs/mj-6995-main-content-extraction/harness/extractors.test.mjs
```

Run the full corpus bake-off:

```bash
node .mj/specs/mj-6995-main-content-extraction/harness/run-bakeoff.mjs
```
