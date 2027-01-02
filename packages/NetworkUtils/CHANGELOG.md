# @memberjunction/network-utils

## 6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 077e75d: Fix concurrency, ordering, transaction lifecycle, cache invalidation, and state-management bugs across core, global, network, database provider, Redis, and schema engine packages:
  - `@memberjunction/core`: serialize RunView cache invalidations with `ApplyRowChanges`, keep slots stored during a clear or an eviction reachable by invalidation, skip slots that are being rewritten when evicting, hold entity-event batch `pendingEntities` until async cache apply/invalidation finishes, route full `reloadStaleCachedMetadata` reloads through `ReloadMetadata` single-flight locking, and track per-property mutation generations in `BaseEngine` so older external row deltas cannot regress newer rows.
  - `@memberjunction/core-entities`: await any in-flight flush promise before returning in `ApplicationSettingEngine.FlushPendingSettings` and `UserInfoEngine.FlushPendingSettings`.
  - `@memberjunction/core-entities-server`: serialize system-user field-security guard check-and-write paths across concurrent `UserRole` and `EntityFieldPermission` mutations using a transaction-scoped database advisory lock combined with an in-process queue per provider, and roll back a guarded write that reports failure.
  - `@memberjunction/generic-database-provider`: close the `LocalCacheManager` entity-event batch inside `WithTransactionLock` while waiting for the cache store after the lock is released, and promote parent-scope post-commit tasks when nested savepoint creation fails.
  - `@memberjunction/global`: protect `KeyedSerialTaskQueue` callbacks and epoch-scoped flush counters, coalesce concurrent `ShutdownRegistry.ShutdownAll` calls and drain mid-shutdown registrations, record replayable events before live dispatch in `MJGlobal.RaiseEvent`, and isolate `null`/`undefined` vs string cache keys in `ClassFactory.GetRegistration`.
  - `@memberjunction/network-utils`: clamp `RateLimiter` burst capacity to at least `1`, keep throttle freeze windows monotonic in `ReportThrottle`, and move `HttpClient` `OnResponse` callbacks outside the retry loop.
  - `@memberjunction/postgresql-dataprovider`: verify new pools before publishing and guard concurrent `Initialize`/`Close` calls with a lifecycle generation counter in `PGConnectionManager` (a replaced `Initialize` settles with the result of the newer call), and destroy dirty standalone clients or throw on `COMMIT` returning `ROLLBACK` in `PostgreSQLTransactionGroup`.
  - `@memberjunction/redis-provider`: handle failed `WithKeyLock` renewals instead of advancing `confirmedAt`, and retry `SubscribeToChannel` if a concurrent unsubscribe detaches the handler set.
  - `@memberjunction/schema-engine`: fix migration mutex lock stealing, stop post-migration pipeline fallthrough when `RunCodeGen` fails, serialize concurrent `RunPipelineBatch` calls (a waiting batch is validated at once, reported as `run.queued`, and refused with an `RSUError` when the API restarts or after `RSU_PIPELINE_WAIT_TIMEOUT_MS`, default 20 minutes), and prevent `RunPipelineBatchWithRetry` from replaying committed DDL migrations.
  - `@memberjunction/sqlserver-dataprovider`: always mark ended or abandoned physical transaction handles in `_endedHandles`, prevent stale in-flight scans/probes from overwriting invalidated view-column-order and MSTVF capability caches, avoid releasing pinned pool connections while a TDS query is still in-flight after SQL logging rejects, and cancel a request that is still running when its transaction is rolled back.

## 6.3.0-edge.7

## 6.3.0-edge.6

## 6.3.0-edge.5

## 6.3.0-edge.4

## 6.3.0-edge.3

### Minor Changes

- 09041a8: Two login Access drivers open a cookie session for a members-only site, with the user name and password from MJ: Credentials (mapped by `Configuration.AccessCredentials`, as for `Credential`) and the rest from the source's settings.

  `FormLogin` posts the login form through `network-utils`' `HttpRequest` with the SSRF guard on every hop (`HttpResponse.SetCookies` keeps each `Set-Cookie` header on its own; `SafeFetch` / `HttpRequest` gain an `OnRedirect` hook that sees each redirect and may change the next request), keeping cookies in a `tough-cookie` jar (RFC 6265 matching, public suffixes refused) (optionally after a GET of the login page for its cookies and hidden fields, as a form or JSON, with `LoginUsernameField` / `LoginPasswordField` / `LoginExtraFields`, and `LoginSuccessMarker` / `LoginFailureMarker`), following redirects through the SSRF guard and keeping their cookies. `BrowserLogin` drives the login page in the Headless renderer's browser (pre-click, user name, continue, password, submit, confirm, success selector, cookie marker). Both return the session for `SessionOrigins` (default the source's origin) as one `Cookie` header per origin in the new `AccessArtifact.OriginHeaders` (read with `AccessHeadersFor` in content-pipeline-base; every consumer of a session uses it), so a host-only or `Secure` cookie never reaches another origin and same-named cookies of different origins both survive; it expires with the first cookie or `SessionTtlMinutes`. A FormLogin seed GET that answers an error fails the login before anything is posted; a relative `LoginActionURL` resolves against the seed's final URL; a login that runs out of time reports a timeout. `BrowserLogin` checks every redirect hop against the SSRF guard (a redirected navigation becomes a checked navigation; no request that still carries its body, navigation or script fetch, is followed by a 307/308 to another origin, so credentials are never re-posted to another site; a hop to another origin drops the browser's cookie and authorization headers; other requests' redirects are followed hop by hop) and refuses WebSockets, which request routing does not see. `LoginCookieMarker` is checked against the cookies that go to the session's origins; a login whose session lives only in `localStorage` is accepted; an already-cancelled request starts no browser. It also puts the browser's storage state, cut to the session's origins (their cookies and `localStorage`; an identity provider's own cookies stay behind), in `AccessArtifact.Extensions.StorageState` (`SessionStorageState` in content-pipeline-base), and the `Headless` renderer restores it, cookies and localStorage, into each page on the session's origins: the cookies host-only, for the access hosts only. The renderer also forwards no cookie or authorization header on a subresource redirect to another origin, keeps settling (`WaitSelector`, `ScrollToBottom`) within `TimeoutMs` and the cancel signal (a `WaitSelectorTimeoutMs` of 0 or less means the default), and reads a page with no `<body>`. `SafeFetch` releases a redirect's body before calling `OnRedirect` (no socket is held when the hook refuses), and headers `OnRedirect` returns are kept under `StripHeadersOnCrossOriginRedirect`. The server-bootstrap class manifest registers both drivers.

  The `Headless` renderer loads a frame whose navigation redirects to another origin in that origin (the frame is sent on, never served the other origin's page under its own address). Restored session cookies are matched to hosts without regard to case and kept to the schemes the access origins allow (a host reached only over https gets them `Secure`; a `Secure` cookie is not restored for an http-only host), and the session's `Cookie` header is left to the browser only for the origins (scheme and host) those cookies go to. `SafeFetch` strips headers on a hop away from the origin they were chosen for, so an `OnRedirect` hook's headers for B never return to A on A → B → A.

- 09041a8: The Html extractor decodes a page by its byte-order mark, else the charset it was served with (`ExtractRequest.ContentType`, new), else its own `<meta>` declaration (a declared UTF-16 means UTF-8, per the HTML standard; a declaration in a comment or inside another attribute's text does not count), else UTF-8, so a windows-1252 page keeps its accented letters. `ExtractorOptions.Html.TitleSelector` takes the title from an element instead of `<title>` when the site's `<title>` is the same on every page; a selector that is not valid CSS is reported. `network-utils` gains `KnownCharset` and `CharsetOfContentType`, the one charset reader the HTTP client, the Html extractor and the website crawl share.

  The content-type helpers (`IsImageContentType`, `IsTextContentType`, `IsPdfContentType`, `IsSpreadsheetContentType`, `IsWordContentType`) move from `@memberjunction/document-parsing`, which never used them itself, to `@memberjunction/network-utils` (no dependencies), with a new `IsDocumentContentType` built from them. **document-parsing no longer exports them: code that imported them from `@memberjunction/document-parsing` must import them from `@memberjunction/network-utils`** (Get File Content now does).

  The `<meta>` prescan reads a tag to its first `>` outside a quoted value, drops a self-closing slash from an unquoted value (`charset=iso-8859-1/`), lets a blank `charset=""` defer to the tag's `http-equiv`, and, like `CharsetOfContentType`, takes `charset` only as a parameter of its own (not `x-charset=`).

- 09041a8: The website crawl behind `AutotagWebsite.Discover` reports only pages it has fetched and found alive, and reads sites politely.

  A link is now fetched before it is reported: a lasting client error (a 4xx other than 408, 425 and 429) is remembered as dead and never becomes an item; a Cloudflare challenge (`cf-mitigated`), a server error or no answer is tried once more at the end of the queue and then reported for Extract to decide; a file that is not HTML is reported without its links being read. The pages one level past `MaxDepth` are fetched (to know they are alive) but not read for links. `MaxPages` keeps its meaning, the most pages whose links are read: once it is reached the pages already found are still checked and reported, unread, and dead pages, files and retries do not count. A page's `Last-Modified` (read from the crawl's own fetch) now filters it against the walk's `Since`, as a sitemap `lastmod` already did; the separate HEAD request per page that did this before is gone (a rendered page keeps the `Last-Modified` of the HEAD or plain fetch before it). `Website.CheckLeafPages: false` reports the pages whose links will not be read unfetched, as before, saving the crawl one request per page at the cost of dead links becoming items. The resume token is now version 2; a version-1 token restarts the walk from the start page.

  Politeness: each host has its own rate limiter; a host that answers 429 (or 503 with Retry-After) is slowed and the fetch retried after the longer of what it asks and an exponential backoff; a page still limited goes to the back of the queue rather than losing its links (`Configuration.Website.RateLimit`: `MaxRetries` 3, `BackoffMs` 2000, `MaxBackoffMs` 60000, `RequestsPerSecond` 10, `MinRequestsPerSecond` 0.5).

  `RetryAfter` (`ParseRetryAfterValue`, `ExtractRetryAfterFromError`), `RetryRunner` (`WithRetry`, which gains a `Sleep` hook) and `RateLimiter` move from `@memberjunction/integration-engine` to `@memberjunction/network-utils`, unchanged otherwise, so the crawl shares them; integration-engine now imports them from there and **no longer exports them: code that imported them from `@memberjunction/integration-engine` must import them from `@memberjunction/network-utils`**. `Website.Concurrency` (default 1) fetches that many pages at a time.

  New, all off by default: `Website.MergeWwwAndScheme`, `StripTrackingParams` / `StripQueryParams`, `DedupCanonical`, `DedupRedirects`, `LoopLimit`, `SkipCalendarPaths`, `IncludePatterns` / `ExcludePatterns` (substrings, or `re:` regular expressions; the start page is always visited for its links), `UserAgent` (default `Mozilla/5.0 (compatible; MemberJunction/1.0)`, for the crawl's and Extract's plain requests; before, they sent the runtime's own) and `MaxResponseBytes`. A page's body that has not finished arriving 30 s after its headers, or when the walk is cancelled, is given up rather than read forever. `network-utils` gains `HttpRequestConfig.UserAgent` and `MaxResponseBytes` (refused while reading, `HttpError.IsTooLarge`; an error answer past it keeps its status, with no body). A sitemap is read up to the protocol's 50 MB rather than `MaxResponseBytes`, and a sitemap that cannot be read is logged. The options are documented on `IContentSourceConfiguration` (metadata JSONType); the generated `MJContentSourceEntity_IContentSource*` types are regenerated with them. To change the crawl, subclass: `AutotagWebsite.CreateCrawl` / `CreateCrawlFetchers`, and `WebsiteCrawl.ParsePage` / `CreateScope` / `CreateRateLimiter` are protected extension points.

  Safety and order: a URL the SSRF guard refuses is dropped (never rendered, retried or reported); a link that redirects off the site or onto an excluded page is not reported; `RootURL` is matched by origin and path segment (`/docs` does not cover `/docs-private`, and a look-alike host or another port is outside); robots.txt- and index-named sitemaps are read only on the start page's site, an HTML answer is not a sitemap, and sitemap reading resumes across parts. In `Always` mode a HEAD answering 429, 503 with Retry-After, or a challenge backs off instead of rendering; a failed render keeps the plain fetch's `retry-after` / `cf-mitigated`; a host's pause is capped at `MaxBackoffMs`, and only a real answer counts as a success for the rate limiter. The crawl's settings follow the pipeline's order: run, source `Configuration`, `SourceSpecificConfiguration` (its flat crawl keys included), source type, then the type's declared defaults. Each walk carries its own request, so overlapping walks on one driver never share a session or drop the SSRF guard. `MaxPages` of 0 or less means no limit; a duplicate page (`DedupCanonical` / `DedupRedirects`) does not count toward it. Login sessions' per-origin cookies (`AccessArtifact.OriginHeaders`) are sent by the crawl and by the RSS feed driver only to their own origin.

  The RSS feed driver sends a session only when the feed is on one of the session's origins (`AccessAppliesTo`, content-pipeline-base, which the content fetcher now shares). A page outside the results claims no dedup identity, so it cannot hide the page it redirects to or names as canonical; a start page outside the results that lands on a page inside them reports where it landed. A blank or null key in the settings' own `Website` no longer hides the same flat setting.

## 6.3.0-edge.2

## 6.3.0-edge.1

## 6.3.0-edge.0

## 6.2.0

### Minor Changes

- 1090caa: Add the content pipeline framework: Discover, Extract, Tag, Segment, Embed and Delete stages that run over
  Content Sources, Items and Chunks through Record Set Processing's new `Pipeline Stage` work type. One
  working record passes between stages, each well-known field carrying a confidence score so stages resolve
  a shared field on merit. Only the hydrator and committer touch the database, so a test run is the same
  code with commits withheld.

  The stages reuse what MJ already has. Discover and Extract call the Content Source Type's existing driver
  (new optional `Discover` and `Fetch` on `AutotagBase`); file-type detection reads `MJ: Content File Types`
  (new `ByteSignature`, `IsText`, `ExtractorKey` columns, seeded in metadata); durable copies go through
  `FileStorageEngine.UploadFile`; Tag, Embed and Delete share the autotagger's prompt helpers and its new
  `ContentVectorInfrastructure`, which also routes a source or content type that names only a `VectorIndexID`
  (with no `EmbeddingModelID`) to that index using the index's own `EmbeddingModelID`. Document parsing moves
  into `@memberjunction/document-parsing`, used by Get File Content (which now trims extracted PDF and Word
  text) and the pipeline. Record Set Processing gains a per-work-type tracker pairing, so scheduled and
  on-change runs record the same detail rows as manual ones. Additionally, `AutotagLocalFileSystem` skips
  symbolic links and recurses into subfolders during tagging; `AutotagCloudStorage` normalizes extensions
  written with or without a leading dot and prefers the provider's first configured `MJ: File Storage Accounts`
  row over environment variables; `NormalizeAutotagKeywords` in `@memberjunction/content-autotagging` drops blank
  tag names; and `ContentItemTagBridge` in `@memberjunction/tag-engine` delegates `MJ: Tagged Items` creation to
  `TagEngine.CreateTaggedItem` (updating the stored weight on re-tagging).

## 6.2.0-edge.8

## 6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- 1090caa: Add the content pipeline framework: Discover, Extract, Tag, Segment, Embed and Delete stages that run over
  Content Sources, Items and Chunks through Record Set Processing's new `Pipeline Stage` work type. One
  working record passes between stages, each well-known field carrying a confidence score so stages resolve
  a shared field on merit. Only the hydrator and committer touch the database, so a test run is the same
  code with commits withheld.

  The stages reuse what MJ already has. Discover and Extract call the Content Source Type's existing driver
  (new optional `Discover` and `Fetch` on `AutotagBase`); file-type detection reads `MJ: Content File Types`
  (new `ByteSignature`, `IsText`, `ExtractorKey` columns, seeded in metadata); durable copies go through
  `FileStorageEngine.UploadFile`; Tag, Embed and Delete share the autotagger's prompt helpers and its new
  `ContentVectorInfrastructure`, which also routes a source or content type that names only a `VectorIndexID`
  (with no `EmbeddingModelID`) to that index using the index's own `EmbeddingModelID`. Document parsing moves
  into `@memberjunction/document-parsing`, used by Get File Content (which now trims extracted PDF and Word
  text) and the pipeline. Record Set Processing gains a per-work-type tracker pairing, so scheduled and
  on-change runs record the same detail rows as manual ones. Additionally, `AutotagLocalFileSystem` skips
  symbolic links and recurses into subfolders during tagging; `AutotagCloudStorage` normalizes extensions
  written with or without a leading dot and prefers the provider's first configured `MJ: File Storage Accounts`
  row over environment variables; `NormalizeAutotagKeywords` in `@memberjunction/content-autotagging` drops blank
  tag names; and `ContentItemTagBridge` in `@memberjunction/tag-engine` delegates `MJ: Tagged Items` creation to
  `TagEngine.CreateTaggedItem` (updating the stored weight on re-tagging).

## 6.2.0-edge.5

## 6.2.0-edge.4

## 6.2.0-edge.3

## 6.2.0-edge.2

## 6.2.0-edge.1

## 6.2.0-edge.0

## 6.1.0

### Patch Changes

- 7857d8e: Add `@memberjunction/network-utils` and remove `axios` from the repository.

  The SSRF guard added for the web/HTTP actions was Actions-specific but the concern is not, so it
  moves into a new dependency-free, Node-only package (`node:dns` + `node:net` only) that any
  server-side package can depend on: `AssertPublicUrl`, `SafeFetch`, `IsBlockedIPAddress`, `SSRFError`.

  The same package ships `HttpClient` / `HttpRequest` — a native-`fetch` HTTP client that replaces
  `axios` across all 11 packages that used it. Consolidating on one client removes the third-party
  dependency and puts the SSRF guard one option flag (`ValidateUrl`) away from every outbound call
  site, which was impossible when each package reached for `axios` directly.

  Also fixes an SSRF sink the original pass missed: the `API Rate Limiter` action takes a
  caller-controlled URL and returns the response body, and is now guarded.

  Public exports use `PascalCase`, per repo convention.

- 9cbe17f: Fix a resource leak introduced by the axios→native-`fetch` migration: several call sites (SharePoint/Box/Dropbox drivers, GraphQL Query, URL Metadata Extractor, Web Page Content, the generic file-URL loader, LearnWorlds, SendGrid Inbound Parse delete) discarded a `fetch`/`SafeFetch` response on an error or retry-discard branch without ever reading or cancelling its body, pinning the underlying connection out of Node's keep-alive pool until GC finalized it. Added `DrainResponseBody` to `@memberjunction/network-utils` and wired it into every affected branch, plus closed the same latent gap in `HttpRequest`'s own `ResponseType: 'stream'` + non-2xx path.

## 6.1.0-edge.7

## 6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- 9cbe17f: Fix a resource leak introduced by the axios→native-`fetch` migration: several call sites (SharePoint/Box/Dropbox drivers, GraphQL Query, URL Metadata Extractor, Web Page Content, the generic file-URL loader, LearnWorlds, SendGrid Inbound Parse delete) discarded a `fetch`/`SafeFetch` response on an error or retry-discard branch without ever reading or cancelling its body, pinning the underlying connection out of Node's keep-alive pool until GC finalized it. Added `DrainResponseBody` to `@memberjunction/network-utils` and wired it into every affected branch, plus closed the same latent gap in `HttpRequest`'s own `ResponseType: 'stream'` + non-2xx path.

## 6.1.0-edge.4

### Patch Changes

- 7857d8e: Add `@memberjunction/network-utils` and remove `axios` from the repository.

  The SSRF guard added for the web/HTTP actions was Actions-specific but the concern is not, so it
  moves into a new dependency-free, Node-only package (`node:dns` + `node:net` only) that any
  server-side package can depend on: `AssertPublicUrl`, `SafeFetch`, `IsBlockedIPAddress`, `SSRFError`.

  The same package ships `HttpClient` / `HttpRequest` — a native-`fetch` HTTP client that replaces
  `axios` across all 11 packages that used it. Consolidating on one client removes the third-party
  dependency and puts the SSRF guard one option flag (`ValidateUrl`) away from every outbound call
  site, which was impossible when each package reached for `axios` directly.

  Also fixes an SSRF sink the original pass missed: the `API Rate Limiter` action takes a
  caller-controlled URL and returns the response body, and is now guarded.

  Public exports use `PascalCase`, per repo convention.
