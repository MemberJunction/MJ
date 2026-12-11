# Web Content Extraction, RSS, URL Inspection & Worker Architecture

> [Core Actions Root](../../../../README.md) / [Web](../README.md) / **Content Extraction & Workers**

Details the non-search web actions and the dedicated worker-thread architecture that keeps MJAPI's Node.js event loop responsive during heavy HTML/PDF parsing.

---

## 1. Content & Metadata Actions

| Action | Source File | Capabilities & Protections |
|---|---|---|
| `__WebPageContent` | [`web-page-content.action.ts`](../web-page-content.action.ts) + [`web-content-transforms.ts`](../web-content-transforms.ts) | Fetches and transforms HTML (to clean Markdown via `jsdom` + `turndown`), JSON, PDF, DOCX, XML, and CSV. Enforces SSRF protection (`SSRF_BLOCKED`) and size bounds (`CONTENT_TOO_LARGE`). |
| `Read RSS Feed` | [`rss-feed-read.action.ts`](../rss-feed-read.action.ts) + [`rss-feed-parsing.ts`](../rss-feed-parsing.ts) | Reads one or more RSS/Atom feeds concurrently, filtering by `MaxAgeDays`, `IncludeUndated`, and `MaxResults`, with per-feed diagnostics (`FeedStatuses`, `FailedFeedCount`, `RequireAllFeeds`). |
| `__URLMetadataExtractor` | [`url-metadata-extractor.action.ts`](../url-metadata-extractor.action.ts) | Extracts OpenGraph, Twitter Cards, Schema.org JSON-LD, basic meta tags, and favicons. Enforces `NOT_HTML`, `CONTENT_TOO_LARGE`, `TIMEOUT`, and `SSRF_BLOCKED`. |
| `__URLLinkValidator` | [`url-link-validator.action.ts`](../url-link-validator.action.ts) | Validates single or batched URLs (HTTP status, redirect chains, headers, optional SSL checks). |

---

## 2. Worker-Thread Isolation (`src/custom/web/worker/`)

`jsdom`, `turndown`, and PDF parsing are synchronous CPU-bound operations that can stall MJAPI's main event loop for >1s on large pages or PDFs. To prevent event-loop starvation, `WebPageContentAction` offloads HTML-to-Markdown and PDF parsing to a dedicated Node.js `worker_threads` host:

| File | Responsibility |
|---|---|
| `WorkerThreadHost.ts` | Abstract resilient worker-thread lifecycle manager with bounded crash window (`CRASH_WINDOW_MS = 60_000` ms) to disable runaway crash loops |
| `WebContentWorkerHost.ts` | Concrete `WorkerThreadHost` subclass driving `WebContentWorker.ts` for `WebPageContentAction` |
| `WebContentWorker.ts` / `WebContentWorkerHandler.ts` / `ServeWorkerRequests.ts` | Worker entrypoint and request dispatcher executing HTML/PDF transforms off the main thread |
| `WorkerProtocol.ts` / `WebContentWorkerProtocol.ts` | Typed message protocol between host and worker thread |

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const page = await ActionEngineServer.Instance.RunAction({
    ActionName: '__WebPageContent',
    Params: [
        { Name: 'URL', Value: 'https://docs.memberjunction.org/' },
        { Name: 'ExtractMainContent', Value: true },
        { Name: 'IncludeMetadata', Value: true },
        { Name: 'MaxContentLength', Value: 25000 },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Web README](../README.md)
- [Web Search Providers Guide](./search-providers.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
