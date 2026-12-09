# Web Search, Content Extraction, RSS & URL Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/web/`)

Provides multi-provider web search (unified router + Brave, Perplexity, Tavily, Google Custom Search, and rate-limited DuckDuckGo), worker-isolated web page/PDF/DOCX extraction, RSS/Atom feed reading, URL health validation, and OpenGraph/Schema.org metadata extraction (9 actions + `worker/` thread pool).

---

## Sub-Area Deep-Dives

| Area | Documentation | Components |
|---|---|---|
| **Web Search Providers & Configuration** | [Web Search Providers Guide](./docs/search-providers.md) | `__WebSearch`, `Brave Search`, `Perplexity Search`, `Tavily Search`, `Google Custom Search`, `DuckDuckGoRateLimiter`, config keys & provider selection guidance |
| **Content Extraction, RSS, URLs & Worker Pool** | [Content Extraction & Workers Guide](./docs/content-extraction-and-workers.md) | `__WebPageContent`, `Read RSS Feed`, `__URLLinkValidator`, `__URLMetadataExtractor`, SSRF guards, and `worker/` thread-isolated JSDOM/PDF processing |

---

## Action Catalog (9 actions)

| Action Name | Class Name | Key Parameters | Outputs / Notes |
|---|---|---|---|
| `__WebSearch` | `WebSearchAction` | `Query`/`SearchTerms`, `Provider`, `Freshness`, `SafeSearch`, `Country`, `Language`, `IncludeAnswer` | Unified multi-provider router; outputs `Results`, `ResultCount`, `ProviderUsed`, `Answer`, `Attempts`, `SearchResultDetails` |
| `Brave Search` | `BraveSearchAction` | `Query`, `SafeSearch`, `Freshness`, `Count`, `Offset`, `ExtraSnippets`, `Country`, `SearchLang` | **Recommended** independent web-search index (`braveApiKey` / `BRAVE_SEARCH_API_KEY`) |
| `Perplexity Search` | `PerplexitySearchAction` | `Query`, `Mode` (`search` \| `answer`), `SearchRecencyFilter`, `MaxResults`, `Country`, `Model`, `ReturnImages`, `ReturnRelatedQuestions`, `MaxTokens`, `Temperature` | Dual-mode raw `/search` or Sonar synthesized answers (`perplexityApiKey` / `PERPLEXITY_API_KEY`) |
| `Tavily Search` | `TavilySearchAction` | `Query`, `SearchDepth`, `Topic`, `MaxResults`, `IncludeAnswer`, `IncludeRawContent` | LLM-optimized cleaned results + optional answer (`tavilyApiKey` / `TAVILY_API_KEY`) |
| `Google Custom Search` | `GoogleCustomSearchAction` | `Query`/`SearchTerms`, `MaxResults`, `StartIndex`, `SafeSearch`, `SiteSearch`, `DateRestrict`, `SearchType`, `FileType`, `Region`, `Verbosity` | Legacy — **closed to new customers**, retiring `2027-01-01` (`google.customSearch.apiKey` + `.cx`) |
| `__WebPageContent` | `WebPageContentAction` | `URL`, `ContentType`, `ExtractMainContent`, `IncludeMetadata`, `MaxContentLength` | Multi-format fetcher (HTML/Markdown, JSON, PDF, DOCX, XML, CSV) with worker-thread isolation & `SSRF_BLOCKED` guard |
| `Read RSS Feed` | `ReadRSSFeedAction` | `Feeds`, `MaxAgeDays`, `MaxResults`, `IncludeUndated`, `RequireAllFeeds` | Outputs `Articles`, `ArticleCount`, `FeedStatuses`, `TotalFetched`, `FilteredOutTooOld`, `UndatedCount`, `FailedFeedCount` |
| `__URLLinkValidator` | `URLLinkValidatorAction` | `URL` or `URLs`, `TimeoutMs`, `FollowRedirects`, `CheckSSL`, `UserAgent` | Reachability, HTTP status, redirect chains, and SSL checks (`TOO_MANY_URLS` cap) |
| `__URLMetadataExtractor` | `URLMetadataExtractorAction` | `URL`, `IncludeOpenGraph`, `IncludeTwitterCards`, `IncludeSchemaOrg`, `IncludeBasicMeta`, `IncludeFavicon` | Extracts structured page metadata with SSRF and size protections |

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- [Web Search Providers Guide](./docs/search-providers.md)
- [Content Extraction & Workers Guide](./docs/content-extraction-and-workers.md)
- [Google Search Testing Guide](../../../GOOGLE_SEARCH_TESTING.md)
