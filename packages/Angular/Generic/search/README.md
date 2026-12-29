# @memberjunction/ng-search

Reusable Angular search overlay, input, filter, scope selector, suggest, and results components (command palette / Spotlight-style search) for MemberJunction applications.

## Overview

`@memberjunction/ng-search` provides a framework-agnostic-routing (`"mjUILayer": "widgets"`) suite of search components using semantic `--mj-*` CSS design tokens for Light and Dark theme accessibility (WCAG 2.1 AA).

### Components

| Component | Selector | Purpose |
|---|---|---|
| `SearchInputComponent` | `mj-search-input` | Search input box with clear button and `<kbd class="search-input-shortcut">` shortcut badge (`--mj-text-secondary` on `--mj-bg-surface-sunken`, >= 4.5:1 Light/Dark contrast) |
| `SearchOverlayComponent` | `mj-search-overlay` | Spotlight-style modal search overlay |
| `SearchCompositeComponent` | `mj-search-composite` | Combined input, filters, suggestions, and results host |
| `SearchFilterComponent` | `mj-search-filter` | Entity/source filter controls |
| `SearchResultsComponent` | `mj-search-results` | Grouped search result rendering |
| `SearchSuggestComponent` | `mj-search-suggest` | Typeahead suggestions |
| `SearchScopeSelectorComponent` | `mj-search-scope-selector` | Scoped search entity selector |

## Build & Test

```bash
cd packages/Angular/Generic/search
pnpm run build
pnpm run test:types
pnpm test
```

## License

Business Source License 1.1 — see [LICENSE](../../../../LICENSE) for details.

## Related Guides

- [Search Overview](../../../../guides/SEARCH_OVERVIEW_GUIDE.md)
- [Entity Search Guide](../../../../guides/ENTITY_SEARCH_GUIDE.md)
- [Search Scopes & RAG Guide](../../../../guides/SEARCH_SCOPES_AND_RAG_GUIDE.md)
