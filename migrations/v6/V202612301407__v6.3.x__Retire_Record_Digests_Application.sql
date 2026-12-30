/*
  Retires the standalone Record Digests application.

  WHY
  ---
  Record Digests originally shipped with a standalone top-level application (`Record Digests`,
  path `/app/record-digests`) bundling three distinct surfaces: the Record Dossier Viewer,
  the Digest Types & Multi-App Sources Studio, and the Record Processes Work Queue Dashboard.
  Each surface belongs natively inside an existing MJExplorer home rather than a 39th top-level app:

  1. Record Dossier Viewer & On-Demand Generate -> Any Entity Record Form via the unpinned-by-default
     `Digests` toolbar action (`RecordDigestsToolbarAction`), slide-in drawer (`RecordDigestDrawerService`),
     and self-hiding wildcard `RecordDigestFormPanel` when active Ready digests exist.
  2. Digest Types & Multi-App Sources Studio -> Knowledge Hub -> `Digests` tab (`RecordDigestStudioResource`),
     alongside `Feature Pipelines` and `Classify`.
  3. Generic Record Processes Work Queue Dashboard -> Admin -> `System & Dev` -> `Record Processes`
     (`RecordProcessesQueueResource`), operating across all 8 `RecordProcess.WorkType` workloads.

  All 7 RecordDigest* tables, ProcessRunItem, ProcessScheduleState, all 10 `RecordDigest.*` Remote
  Operations, and both digest prompts are preserved completely intact. Only the standalone Angular
  application shell row is retired.

  WHAT THIS DOES
  --------------
  Deletes the `Application` row (`9E4C7A12-6D3B-4F88-B912-3A6E5C8D4F10`) and every child row
  referencing it in strict foreign-key order (`UserApplicationEntity` -> `UserApplication` ->
  `ApplicationEntity` / `ApplicationSetting` / `ApplicationRole` -> `Application`).

  Idempotent, and a no-op on a clean install built after `.record-digests-application.json` was removed.
*/

DECLARE @RecordDigestsAppID UNIQUEIDENTIFIER = '9E4C7A12-6D3B-4F88-B912-3A6E5C8D4F10';

IF EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Application] WHERE [ID] = @RecordDigestsAppID)
BEGIN
    PRINT 'Retiring the standalone Record Digests application...';

    -- Per-user application state first: these carry FKs to Application, and a user row surviving its
    -- application would leave a dead tile on a user's home screen.
    DELETE FROM [${flyway:defaultSchema}].[UserApplicationEntity]
    WHERE [UserApplicationID] IN (
        SELECT [ID] FROM [${flyway:defaultSchema}].[UserApplication] WHERE [ApplicationID] = @RecordDigestsAppID
    );

    DELETE FROM [${flyway:defaultSchema}].[UserApplication] WHERE [ApplicationID] = @RecordDigestsAppID;

    -- Defensive cleanup for any environment-specific entity/setting/role bindings attached to the app.
    DELETE FROM [${flyway:defaultSchema}].[ApplicationEntity]  WHERE [ApplicationID] = @RecordDigestsAppID;
    DELETE FROM [${flyway:defaultSchema}].[ApplicationSetting] WHERE [ApplicationID] = @RecordDigestsAppID;
    DELETE FROM [${flyway:defaultSchema}].[ApplicationRole]    WHERE [ApplicationID] = @RecordDigestsAppID;

    -- DefaultNavItems lives as JSON on the Application row, so deleting the parent removes it cleanly.
    DELETE FROM [${flyway:defaultSchema}].[Application] WHERE [ID] = @RecordDigestsAppID;

    PRINT 'Standalone Record Digests application retired. Digests now live on Record Forms, Knowledge Hub -> Digests, and Admin -> System & Dev -> Record Processes.';
END
ELSE
BEGIN
    PRINT 'Standalone Record Digests application not present — nothing to retire.';
END
GO
