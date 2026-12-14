# Address, Geocoding, IP & Census Services

> [Core Actions Root](../../../../README.md) / [Utilities](../README.md) / **Address & Geo Services**

Covers the location and demographic lookup actions in `address-services.action.ts`, `ip-geolocation.action.ts`, and `census-data-lookup.action.ts`.

---

## 1. Google Geocoding & Address Validation (`address-services.action.ts`)

Four actions share Google Cloud Maps API configuration loaded via `src/config.ts`:
- `mj.config.cjs`: `google.geocoding.apiKey`
- Environment variables: `GOOGLE_GEOCODING_API_KEY` or `GOOGLE_MAPS_API_KEY`
- Required Google Cloud APIs enabled on the project: **Geocoding API** (for lookup/geocode/reverse geocode) and **Address Validation API** (for `Validate Address`; returns `API_NOT_ENABLED` if disabled).

| Action Name | Inputs | Key Outputs |
|---|---|---|
| `Postal Code Lookup` | `PostalCode`, `Country`, `Provider` | `City`, `State`, `CountryCode`, `Latitude`, `Longitude`, `Provider`, `Confidence` |
| `Geocode Address` | `Address`, `Country`, `Provider` | Structured components, `FormattedAddress`, `Latitude`, `Longitude`, `Confidence` |
| `Reverse Geocode` | `Latitude`, `Longitude`, `Provider` | `FormattedAddress`, structured address fields |
| `Validate Address` | `Address`, `Country` | `CorrectedLine1`, `CorrectedLine2`, `CorrectedCity`, `CorrectedState`, `CorrectedPostalCode`, `CorrectedCountry`, `FormattedAddress`, `IsComplete`, `Deliverable`, `ValidationGranularity`, `DPVConfirmation` (USPS) |

> For background batch geocoding of geo-enabled MJ entities (`SupportsGeoCoding = 1`), see [`geo/README.md`](../../geo/README.md).

---

## 2. IP Geolocation & US Census Lookups

- **`__IPGeolocation` (`ip-geolocation.action.ts`):** Resolves location, timezone, and ISP for an `IPAddress` using public geolocation APIs (no API key required). Result codes: `SUCCESS`, `INVALID_IP`, `LOOKUP_FAILED`, `FAILED`.
- **`__CensusDataLookup` (`census-data-lookup.action.ts`):** Queries US Census Bureau geocoder/datasets by `ZipCode`, `City`, `State`, and `Dataset`. Result codes: `SUCCESS`, `MISSING_PARAMETERS`, `INVALID_ZIP`, `INVALID_STATE`, `NOT_FOUND`, `FAILED`.

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const validated = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Validate Address',
    Params: [
        { Name: 'Address', Value: '1600 Amphitheatre Pkwy, Mountain View, CA 94043' },
        { Name: 'Country', Value: 'US' },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Utilities README](../README.md)
- [Document Renderers, Vectors & Helpers Guide](./document-renderers-and-vectors.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
