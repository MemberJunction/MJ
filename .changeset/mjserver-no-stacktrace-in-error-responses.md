---
"@memberjunction/server": patch
---

Error responses never carry a stack trace, whatever `NODE_ENV` is (#4172). Apollo is built with `includeStacktraceInErrorResponses: false`, the GraphQL route answers a body the JSON parser rejects with a GraphQL-shaped JSON error instead of Express's HTML stack page, and a terminal JSON error handler answers any error no route handled (`{ "error": "..." }`, 4xx messages kept, 5xx messages replaced). Errors are still logged in full server-side.
