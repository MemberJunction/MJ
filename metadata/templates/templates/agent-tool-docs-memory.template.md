## In-Flight Memory Tools (`memoryToolCalls`)
You may issue inline `memoryToolCalls` (zero extra turn cost) to search visible Canon concepts/notes or expand a visible concept neighborhood:
- `searchMemory`: `{ "query": string, "graphId"?: string, "maxResults"?: number, "asOfDate"?: string }`
- `expandMemoryGraph`: `{ "conceptId": string, "graphId"?: string, "depth"?: 1|2, "maxResults"?: number, "asOfDate"?: string }`
Results respect user/audience permissions and label Provisional vs Approved status.