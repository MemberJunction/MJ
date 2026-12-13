---
"@memberjunction/server": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/core": patch
"@memberjunction/ai-vectors-memory": patch
---

Cut event-loop time and allocation on server hot paths. Large responses (64 KB and up) are now compressed on the libuv thread pool instead of with synchronous brotli/gzip, producing the same bytes; small responses still compress inline. RunView rows are renamed for transport with the new `FieldMapper.MapFieldsToCopy`, which builds the copy without `delete`, so rows no longer drop into V8 dictionary mode; the wire output is unchanged. `TelemetryManager` trims its event and insight lists in place instead of copying the full list on every event. `SimpleVectorService.ElbowMethod` no longer computes the O(n²) silhouette score it discarded for each k.
