# Internal & Scoped Search Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/search/`)

Thin wrappers over `@memberjunction/search-engine` exposing unified multi-source search (database entities, vector embeddings, files, and knowledge sources) to AI agents and workflows, plus scope-bound search constrained by `Search Scopes` and AI Skills.

---

## Action Catalog (2 actions)

| Action Name | Class Name | Key Parameters | Outputs | Notes |
|---|---|---|---|---|
| `__Internal_Search` | `SearchAction` | `Query`, `MaxResults`, `MinScore`, `IncludeSources`, `EntityNames`, `Tags` | `Results`, `TotalCount`, `ElapsedMs`, `SourceCounts` | General cross-source search under `ContextUser` |
| `__Scoped_Search` | `ScopedSearchAction` | `ScopeID`, `Query`, `AgentID`, `StreamingMode`, `MaxResults`, `MinScore`, `AISkillID`, `PrimaryScopeRecordID`, `SecondaryScopes` | `Results`, `TotalCount`, `ElapsedMs`, `SourceCounts`, `ScopeID_Resolved`, `ScopeName_Resolved`, `ProgressEvents` | Executes search constrained to a configured search scope / record hierarchy |

Supporting helper: `search-query.util.ts` provides shared query normalization and option building.

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const hits = await ActionEngineServer.Instance.RunAction({
    ActionName: '__Internal_Search',
    Params: [
        { Name: 'Query', Value: 'enterprise SLA escalation process' },
        { Name: 'MaxResults', Value: 10 },
        { Name: 'MinScore', Value: 0.5 },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- Related: [Data — Search Entity & Query Catalog](../data/README.md) | [Web Search](../web/README.md)
