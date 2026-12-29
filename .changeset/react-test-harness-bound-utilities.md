---
"@memberjunction/react-test-harness": patch
---

React test harness: two corrections for components that run against a live MJ provider.

- The data utilities that the harness makes when the caller gives none (`utilities.rv.RunView`, `utilities.rv.RunViews`, `utilities.rq.RunQuery` and `utilities.md.GetEntityObject`) now stay bound to their objects. Before, a component that read data through them failed with "Cannot read properties of undefined (reading 'RunView')".
- The entity metadata copied into the test page now comes from each entity's `toJSON()`. Before, it was a shallow copy that kept private caches. After an entity save, one of these caches holds the provider and its database pool, and `page.evaluate` failed with "Attempting to serialize unexpected value".
