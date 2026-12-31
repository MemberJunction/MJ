# @memberjunction/actions-fsome

Actions for the [FSOME](https://fsome.com) Data API: find and look up business contacts and companies, and find funding rounds. Every action only reads.

| Action | Driver class | FSOME credits |
|---|---|---|
| FSOME Search Contacts | `FsomeSearchContactsAction` | 1 per record |
| FSOME Search Companies | `FsomeSearchCompaniesAction` | 1 per record |
| FSOME Search Funding Rounds | `FsomeSearchFundingRoundsAction` | 1 per record |
| FSOME Enrich Contact | `FsomeEnrichContactAction` | 1 when found |
| FSOME Enrich Company | `FsomeEnrichCompanyAction` | 1 when found |

## Setup

Set `FSOME_API_KEY` to a key with the `read` and `enrich` scopes, created in your account at https://fsome.com, and import the package so that its classes register:

```ts
import '@memberjunction/actions-fsome';
```

The action records are in `metadata/actions/.fsome.json`.

## Notes

- `Filters` is a JSON object, for example `{"levels":["vp"],"company_countries":["Germany"]}`. A search without a filter is refused. All filters are listed at https://fsome.com/api-docs.
- `Limit` is 10 by default and 100 at most. Pass `NextCursor` back as `Cursor` for the next page.
- The enrich actions answer `NOT_FOUND`, and use no credit, when nothing matches.
