# Utilities, Address Services, Document Renderers & Vector Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/utilities/`)

A cross-cutting branch (17 files, 12 registered actions + shared services/base classes) spanning Google address/geocoding services, IP geolocation, US Census lookup, business-day math, QR codes, vector embedding & re-embedding, external change detection, artifact snapshotting, and core shared infrastructure (`BaseFileHandlerAction`, `ArtifactBuilderService`, PDF/DOCX/XLSX renderers, `JSONParamHelper`, `SafeMathEvaluator`).

---

## Sub-Area Deep-Dives

| Area | Documentation | Components |
|---|---|---|
| **Address, Geo, IP & Census Services** | [Address & Geo Services Guide](./docs/address-and-geo-services.md) | `Postal Code Lookup`, `Geocode Address`, `Reverse Geocode`, `Validate Address`, `__IPGeolocation`, `__CensusDataLookup` |
| **Document Renderers, Vectors & Shared Helpers** | [Document Renderers, Vectors & Helpers Guide](./docs/document-renderers-and-vectors.md) | `ArtifactBuilderService`, `pdf-renderer.ts`, `docx-renderer.ts`, `xlsx-renderer.ts`, `__RefreshAndSnapshotArtifact`, `__VectorizeEntity`, `Re-embed Local Vectors`, `BaseFileHandlerAction`, `JSONParamHelper`, `SafeMathEvaluator` |

---

## Action Catalog (12 actions)

| Action Name | Class Name | Key Parameters | Result Codes / Notes |
|---|---|---|---|
| `Postal Code Lookup` | `PostalCodeLookupAction` | `PostalCode`, `Country`, `Provider` | Google Geocoding API (`google.geocoding.apiKey` / `GOOGLE_GEOCODING_API_KEY`) |
| `Geocode Address` | `GeocodeAddressAction` | `Address`, `Country`, `Provider` | Returns structured components + `Latitude`/`Longitude` |
| `Reverse Geocode` | `ReverseGeocodeAction` | `Latitude`, `Longitude`, `Provider` | Converts coordinates into structured address |
| `Validate Address` | `ValidateAddressAction` | `Address`, `Country` | Google Address Validation API — returns `Corrected*`, `IsComplete`, `Deliverable`, `ValidationGranularity`, `DPVConfirmation` |
| `__IPGeolocation` | `IPGeolocationAction` | `IPAddress` | Public IP geolocation (location, timezone, ISP) |
| `__CensusDataLookup` | `CensusDataLookupAction` | `ZipCode`, `City`, `State`, `Dataset` | US Census Bureau geocoder / demographic lookup |
| `__BusinessDaysCalculator` | `BusinessDaysCalculatorAction` | `Operation`, `StartDate`, `EndDate`, `Days`, `ExcludeHolidays`, `Country` | Business-day span or add/subtract arithmetic |
| `__QRCode` | `QRCodeAction` | `Operation` (`generate` \| `read`), `Data`, `Size`, `ErrorCorrection`, `Margin`, `DarkColor`, `LightColor` | Generates QR images from text/URLs |
| `__VectorizeEntity` | `VectorizeEntityAction` | `EntityNames`, `EntityDocumentType` | Generates and syncs vector embeddings via `@memberjunction/ai-vector-sync` |
| `Re-embed Local Vectors` | `ReembedLocalVectorsAction` | `EntityNames` | Re-embeds persisted local vectors produced by a non-default model (`Report` output) |
| `__RunExternalChangeDetection` | `ExternalChangeDetectionAction` | `EntityList` (comma-separated, optional) | Thin wrapper over `ExternalChangeDetectorEngine.DetectAndReplayChanges()` |
| `__RefreshAndSnapshotArtifact` | `RefreshAndSnapshotArtifactAction` | Artifact ID, `FreezeRefreshedBlocks`, `ForceSaveIfUnchanged`, `ForceRefreshFrozen`, `PostToConversation` | Refreshes live embedded data blocks in a governed artifact and snapshots a new `ArtifactVersion` |

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- [Address & Geo Services Guide](./docs/address-and-geo-services.md)
- [Document Renderers, Vectors & Helpers Guide](./docs/document-renderers-and-vectors.md)
