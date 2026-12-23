---
"@memberjunction/tours-server": patch
"@memberjunction/cli": patch
"@memberjunction/integration-test-suite": patch
---

Fix `mj migrate` stopping at a release metadata migration with a violation of `UQ_TourVersion_Tour_Version` on a database into which `mj sync push` had already brought the guided tours. Saving an active tour creates its `MJ: Tour Versions` row, and that row had a random ID on every database, so the migration did not find it and created the same version again.

- `TourPublisherService` computes the ID of a tour version from the tour ID and the version number (`ComputeTourVersionID`), so every database gives the same version the same ID.
- `mj migrate` gives tour versions that already have another ID the ID that the pending migrations (core or Open App) use, and moves `Tour.CurrentVersionID` and `TourRun.TourVersionID` to it.
- The content hash of a tour no longer depends on the letter case of a step type's component ID, so a push on PostgreSQL no longer creates an extra version of an unchanged tour.
