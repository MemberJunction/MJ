# Database Querying, Schema Inspection & Data Transforms

> [Core Actions Root](../../../../README.md) / [Data](../README.md) / **Querying & Data Transforms**

Covers entity/schema discovery, saved and ad-hoc query execution, bulk record processing, and structured data transformations.

---

## 1. Schema Discovery & Query Execution

Recommended agent workflow for answering database questions:
1. **`Get Entity List`** (`get-entity-list.action.ts`) — lightweight list of entity names, schemas, and descriptions.
2. **`Explore Database Schema`** (`explore-database-schema.action.ts`) or **`Get Entity Details`** (`get-entity-details.action.ts`) — drill into fields, relationships, permissions, sample rows (default 3, max 10), optional `AlternateBaseView`, and graph-scoped `Canon` metadata.
3. **`Search Query Catalog`** (`search-query-catalog.action.ts`) — semantic search over approved/reusable `MJ: Queries` before writing new SQL.
4. **`Run Stored Query`** (`run-stored-query.action.ts`) — preferred execution path; runs full `{{query:"..."}}` composition, Nunjucks parameter templating, caching, and audit logging.
5. **`Run Ad-hoc Query`** (`run-adhoc-query.action.ts`) — fallback for one-off read-only queries, gated by **`adhoc-sql-gate.ts`** which rejects mutating/dangerous SQL (`DANGEROUS_QUERY`), enforces query timeouts (`QUERY_TIMEOUT`), and applies caller/agent permissions (`PERMISSION_DENIED`).
6. **`Search Entity`** (`search-entity.action.ts`) — unified hybrid (`RRFK`, `LexicalWeight`, `SemanticWeight`), semantic, or lexical search over any entity via `Provider.SearchEntity`.
7. **`Run Record Process`** (`run-record-process.action.ts`) — delegates to `RecordProcessExecutor` (`@memberjunction/record-set-processor`) to execute governed `MJ: Record Processes` definitions with `DryRun` and `OverwriteHumanValues` controls.

---

## 2. Structured Data Transformations

| Action Name | Input Sources | Key Options | Safety / Libraries |
|---|---|---|---|
| `CSV Parser` | `CSVData`, `FileID`, `FileURL` (`BaseFileHandlerAction`) | `HasHeaders`, `Delimiter`, `QuoteChar`, `EscapeChar`, `SkipEmptyRows`, `TrimValues`, `DynamicTyping`, `MaxRows` | `papaparse` |
| `XML Parser` | XML string, `FileID`, `FileURL` (`BaseFileHandlerAction`) | `XPathExpression`, `NamespaceMap`, `ReturnType`, `PreserveAttributes`, `ExplicitArray`, `IgnoreAttributes` | `xml2js`, `xpath`, `@xmldom/xmldom` |
| `JSON Transform` | JSON object/string | `Expression`, `TransformType` (`jsonpath` \| `jmespath`), `Multiple`, `Flatten`, `WrapScalar` | `jsonpath-plus`, `jmespath` |
| `Aggregate Data` | Array of objects | `GroupBy`, `Aggregations` (`sum:`, `avg:`, `count:`, `min:`, `max:`), `IncludeEmptyGroups`, `SortBy`, `SortOrder` | Pure JS aggregation |
| `Data Mapper` | JSON object/array + template | `TemplateType`, `IterateArrays`, `CustomFilters`, `StrictVariables` | `nunjucks` guarded by `mapping-template-guard.ts` against template injection |

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const queryResult = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Run Stored Query',
    Params: [
        { Name: 'QueryName', Value: 'Active Customers By Region' },
        { Name: 'Parameters', Value: { Region: 'North America' } },
        { Name: 'MaxRows', Value: 100 },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Data Branch README](../README.md)
- [Canon & Semantic Graph Guide](./canon-and-semantic-graph.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
