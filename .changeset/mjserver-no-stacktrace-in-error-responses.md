---
"@memberjunction/server": patch
---

Error responses never carry a stack trace, whatever `NODE_ENV` is (#4172). Apollo is built with `includeStacktraceInErrorResponses: false`, and a terminal JSON error handler now answers any error no route handled instead of Express's HTML stack page: in Apollo's error shape for the GraphQL route (e.g. a body that is not JSON), `{ "error": "..." }` elsewhere. The error's HTTP status is kept; only a caller's own mistake (an exposed 4xx) keeps its message. Extensions' post-route error handlers still see every error first, and errors are logged server-side without query strings or request bodies.
