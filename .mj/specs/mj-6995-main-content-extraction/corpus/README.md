# Main-Content Extraction Evaluation Corpus

A frozen, deterministic 70-page HTML benchmark corpus and ground-truth manifest for evaluating selector-free main-content extractors offline without network flakiness or JavaScript execution.

## Corpus Composition

| Category | Pages | Non-Semantic (`<main>` & `<article>` absent) | Snapshot Directory |
| --- | ---: | ---: | --- |
| `association` | 14 | 3 | `pages/association/` |
| `news` | 14 | 0 | `pages/news/` |
| `documentation` | 14 | 8 | `pages/documentation/` |
| `forums` | 14 | 9 | `pages/forums/` |
| `product` | 14 | 8 | `pages/product/` |
| **Total** | **70** | **28 (40.0%)** | `pages/` |

- All 70 HTML snapshots are UTF-8 with LF line endings, ranging from 4,712 bytes to 2,035,674 bytes, fetched via plain HTTP (`fetch-corpus.mjs`) without headless browser rendering.
- 28 pages (40.0%) omit both `<main>` and `<article>` landmarks so extractors are tested on legacy table/div layouts as well as semantic HTML5 markup.

## Files

- `manifest.json`: Index containing corpus summary counts, landmark totals, and per-page metadata (`id`, `url`, `finalUrl`, `category`, `snapshotPath`, `fetchedAt`, `httpStatus`, `contentType`, `byteLength`, `sha256`, `hasMainTag`, `hasArticleTag`, `mustKeepPhrases`, `boilerplatePhrases`, and `expectedMetadata`).
- `pages/<category>/<id>.html`: Raw pre-fetched HTML snapshots indexed by `manifest.json`.
- `fetch-corpus.mjs`: Reproducible fetch-and-freeze script (`--manifest-only` rebuilds `manifest.json` from local snapshots; `--only=<id>` refreshes targeted entries).
- `validate-corpus.test.mjs`: Deterministic `node:test` validation suite verifying corpus size, category balance, snapshot integrity and checksums, zero orphan files, DOM landmark parity, must-keep content probes, non-overlapping boilerplate probes, and grounded title/author/date metadata.

## Running Validation

```bash
node --test .mj/specs/mj-6995-main-content-extraction/corpus/validate-corpus.test.mjs
```
