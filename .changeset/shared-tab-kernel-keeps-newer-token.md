---
"@memberjunction/graphql-dataprovider": patch
---

Fix a sign-in loop when an older browser tab keeps the shared-tab worker alive with an expired token. A tab that joins the worker now keeps its own token when that token expires later than the worker's token, and sends it to the worker, which shares it with the other tabs. Before, the joining tab always took the worker's token, so a tab that had just signed in sent an expired token, failed the cross-tab refresh, and returned to the login page.
