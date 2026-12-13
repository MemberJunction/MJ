# Scheduled Geocoding Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/geo/`)

Maintenance action that backfills missing geocodes, retries failed geocoding attempts, and cleans up orphaned `RecordGeoCode` rows across all geo-enabled entities (`Entity.SupportsGeoCoding = 1`).

> **Live vs. Scheduled:** Live geocoding-on-save runs inline via `BaseEntity.OnSaveCompleted`. This scheduled action acts as a safety net for records inserted via bulk SQL imports or direct DB writes that bypassed `BaseEntity.Save()`.

---

## Action Catalog

| Action Name | Class Name | Key Parameters | Result Codes | Notes |
|---|---|---|---|---|
| `Scheduled Geocoding` | `ScheduledGeocodingAction` | `MaxRetries`, `BatchSize`, `MaxTotalRecords`, `GeocodingProvider` | `SUCCESS`, `MISSING_USER` | Default scheduled job cadence: Saturday 2 AM UTC (`metadata/scheduled-jobs/.geocoding-maintenance-job.json`) |

### Keyset Pagination Performance
For single-column orderable primary keys (the standard MJ entity pattern), the missing-record scan uses **keyset (seek) pagination** so every page executes in `O(log N)` even on multi-million-row tables. Composite-PK entities automatically fall back to `StartRow` offset pagination. See [`KEYSET_PAGINATION_GUIDE.md`](../../../../../../guides/KEYSET_PAGINATION_GUIDE.md).

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const result = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Scheduled Geocoding',
    Params: [
        { Name: 'BatchSize', Value: 200 },
        { Name: 'MaxTotalRecords', Value: 5000 },
        { Name: 'MaxRetries', Value: 3 },
    ],
    ContextUser: systemUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- Related: [Utilities — Address & Geo Services](../utilities/docs/address-and-geo-services.md)
