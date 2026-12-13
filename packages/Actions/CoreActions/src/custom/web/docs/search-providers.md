# Web Search Providers & Configuration

> [Core Actions Root](../../../../README.md) / [Web](../README.md) / **Search Providers**

Compares the five web-search capabilities in `src/custom/web/` and documents exact configuration keys loaded via [`src/config.ts`](../../../config.ts).

---

## Provider Comparison & Configuration

| Provider / Action | `mj.config.cjs` Key | Environment Variable | Best For / Status |
|---|---|---|---|
| **`Brave Search`** *(recommended for web search)* | `braveApiKey` | `BRAVE_SEARCH_API_KEY` | Independent search index returning structured `title`/`url`/`snippet` results with low latency. Note: Brave meters against a stored card (no free tier as of 2026) — set a budget alert. |
| **`Perplexity Search`** | `perplexityApiKey` | `PERPLEXITY_API_KEY` | Two modes behind one key: `Mode='search'` (default, flat per-query raw `/search`) and `Mode='answer'` (Sonar chat models returning prose + `Citations`, billed per token). |
| **`Tavily Search`** | `tavilyApiKey` | `TAVILY_API_KEY` | Search designed specifically for LLM consumption (`IncludeRawContent`, cleaned extracts, optional synthesized `Answer`). |
| **`Google Custom Search`** | `google.customSearch.apiKey` + `google.customSearch.cx` | `GOOGLE_CUSTOM_SEARCH_API_KEY` + `GOOGLE_CUSTOM_SEARCH_CX` | **Closed to new customers; discontinued `2027-01-01`.** Existing deployments can continue through 2026 and migrate to `braveApiKey`. See [`GOOGLE_SEARCH_TESTING.md`](../../../../GOOGLE_SEARCH_TESTING.md). |
| **`__WebSearch` (Unified Router + DuckDuckGo)** | Uses configured providers via `@memberjunction/web-search-engine` | Falls back to DuckDuckGo when no paid key is selected | Routes across configured providers (reporting `ProviderUsed` and `Attempts`) and uses `DuckDuckGoRateLimiter` (adaptive queue activating automatically on HTTP `202`/`403`/`429`). |

---

## Example `mj.config.cjs`

```javascript
module.exports = {
  braveApiKey: process.env.BRAVE_SEARCH_API_KEY,
  perplexityApiKey: process.env.PERPLEXITY_API_KEY,
  tavilyApiKey: process.env.TAVILY_API_KEY,
};
```

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const search = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Brave Search',
    Params: [
        { Name: 'Query', Value: 'MemberJunction actions architecture' },
        { Name: 'Count', Value: 5 },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Web README](../README.md)
- [Content Extraction & Workers Guide](./content-extraction-and-workers.md)
- [Google Search Testing Guide](../../../../GOOGLE_SEARCH_TESTING.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
