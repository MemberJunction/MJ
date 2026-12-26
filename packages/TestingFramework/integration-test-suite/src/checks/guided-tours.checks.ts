/**
 * guided-tours.checks.ts — the 'guided-tours' deterministic server bundle (GT1–GT6).
 *
 * Exercises the Guided Tours persistence, versioning, security, and remote-operation seams
 * directly against the live database and entity server subclasses:
 *  - GT1: Seeded Guided Tours metadata & default Sage Voice Guide feature flag (`false`).
 *  - GT2: Tour + Step CRUD and `TourPublisherService` canonical SHA-256 idempotency + v1→v2 bump.
 *  - GT3: `MJTourVersionEntityServer` immutability and FK-referenced delete guards.
 *  - GT4: `ToursRecordEventsServerOperation` authenticated UI-role persistence (read-only UI role
 *         writes runs/steps through the service path) + cross-user `FORBIDDEN` isolation.
 *  - GT5: `ToursRecordEventsServerOperation` rejects synthetic non-UUID `TourVersionId` labels
 *         and auto-snapshots v1 for tours with `CurrentVersionID = NULL`.
 *  - GT6: `ToursClaimGuestRunsServerOperation` guest-to-user attribution + guest caller refusal.
 */
import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView, UserInfo, type RoleInfo } from '@memberjunction/core';
import {
    MJInstanceConfigurationEntity,
    MJTourEntity,
    MJTourLearningPathEntity,
    MJTourRunEntity,
    MJTourRunStepEntity,
    MJTourStepEntity,
    MJTourStepTypeEntity,
    MJTourVersionEntity,
    MJUserEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    ComputeTourVersionID,
    LoadToursServer,
    TourPublisherService,
    ToursClaimGuestRunsServerOperation,
    ToursRecordEventsServerOperation,
} from '@memberjunction/tours-server';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';

LoadToursServer();

const BUNDLE = 'guided-tours';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface GuidedToursFixtureState {
    Suffix: string;
    PublishedTourId?: string;
    PublishedTourKey?: string;
    PublishedStep1Id?: string;
    PublishedStep2Id?: string;
    Version1Id?: string;
    Version2Id?: string;
    UnversionedTourId?: string;
    UnversionedTourKey?: string;
    CreatedRunIds: string[];
    CreatedUserIds: string[];
    ModalStepTypeId?: string;
    SpotlightStepTypeId?: string;
    UserA?: UserInfo;
    UserB?: UserInfo;
}

const state: GuidedToursFixtureState = {
    Suffix: '',
    CreatedRunIds: [],
    CreatedUserIds: [],
};

function resetState(): void {
    state.Suffix = randomUUID().slice(0, 8);
    state.PublishedTourId = undefined;
    state.PublishedTourKey = undefined;
    state.PublishedStep1Id = undefined;
    state.PublishedStep2Id = undefined;
    state.Version1Id = undefined;
    state.Version2Id = undefined;
    state.UnversionedTourId = undefined;
    state.UnversionedTourKey = undefined;
    state.CreatedRunIds = [];
    state.CreatedUserIds = [];
    state.ModalStepTypeId = undefined;
    state.SpotlightStepTypeId = undefined;
    state.UserA = undefined;
    state.UserB = undefined;
}

function requireDefined<T>(value: T | undefined | null, message: string): T {
    if (value === undefined || value === null) {
        throw new Error(message);
    }
    return value;
}

function assertToursEntitiesPresent(ctx: IntegrationCheckContext): void {
    if (!ctx.Provider.EntityByName('MJ: Tours')) {
        throw new Error('Entity MJ: Tours not found in metadata');
    }
}

function wrapAsUiRoleUser(ctx: IntegrationCheckContext, baseUser: UserInfo, uiRole: RoleInfo): UserInfo {
    return new UserInfo(ctx.Provider, {
        ID: baseUser.ID,
        Name: baseUser.Name,
        Email: baseUser.Email,
        FirstName: baseUser.FirstName,
        LastName: baseUser.LastName,
        Type: 'User',
        IsActive: true,
        UserRoles: [{ UserID: baseUser.ID, RoleID: uiRole.ID, RoleName: uiRole.Name }],
    });
}

async function ensureTwoUiPrincipals(ctx: IntegrationCheckContext): Promise<{ UserA: UserInfo; UserB: UserInfo }> {
    if (state.UserA && state.UserB) {
        return { UserA: state.UserA, UserB: state.UserB };
    }

    const uiRole = requireDefined(
        ctx.Provider.Roles.find((r) => r.Name.trim().toLowerCase() === 'ui'),
        'Expected seeded UI role in metadata provider.',
    );

    const existingUsers = UserCache.Instance.Users.filter((u) => u.IsActive && !u.IsMagicLinkAnonymous);
    let baseA = existingUsers[0] ?? ctx.User;
    let baseB = existingUsers.find((u) => !UUIDsEqual(u.ID, baseA.ID));

    if (!baseB) {
        const createdUser = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
        createdUser.NewRecord();
        createdUser.Name = `Guided Tours Test User ${state.Suffix}`;
        createdUser.FirstName = 'GuidedTours';
        createdUser.LastName = state.Suffix;
        createdUser.Email = `guided-tours-it-${state.Suffix}@integration.test`;
        createdUser.Type = 'User';
        createdUser.IsActive = true;
        const saved = await createdUser.Save();
        Assert(saved, `Failed creating fixture user B: ${createdUser.LatestResult?.CompleteMessage ?? 'unknown'}`);
        state.CreatedUserIds.push(createdUser.ID);
        baseB = new UserInfo(ctx.Provider, {
            ID: createdUser.ID,
            Name: createdUser.Name,
            Email: createdUser.Email,
            FirstName: createdUser.FirstName,
            LastName: createdUser.LastName,
            Type: 'User',
            IsActive: true,
            UserRoles: [{ UserID: createdUser.ID, RoleID: uiRole.ID, RoleName: uiRole.Name }],
        });
    }

    state.UserA = wrapAsUiRoleUser(ctx, baseA, uiRole);
    state.UserB = wrapAsUiRoleUser(ctx, baseB, uiRole);
    return { UserA: state.UserA, UserB: state.UserB };
}

async function deleteTourCascade(ctx: IntegrationCheckContext, tourId: string): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const esc = EscapeSQLString(tourId);

    // 1. Delete TourRunSteps and TourRuns referencing this tour
    const runsRes = await rv.RunView<MJTourRunEntity>(
        { EntityName: 'MJ: Tour Runs', ExtraFilter: `TourID='${esc}'`, ResultType: 'entity_object' },
        ctx.User,
    );
    for (const run of runsRes.Results ?? []) {
        const stepsRes = await rv.RunView<MJTourRunStepEntity>(
            { EntityName: 'MJ: Tour Run Steps', ExtraFilter: `TourRunID='${EscapeSQLString(run.ID)}'`, ResultType: 'entity_object' },
            ctx.User,
        );
        for (const rs of stepsRes.Results ?? []) {
            rs.ContextCurrentUser = ctx.User;
            await rs.Delete();
        }
        run.ContextCurrentUser = ctx.User;
        await run.Delete();
    }

    // 2. Flip Tour to Draft and clear CurrentVersionID (with auto-snapshot suppressed)
    //    so MJTourVersionEntityServer delete guard permits cleanup.
    await TourPublisherService.Instance.RunWithoutAutoSnapshot(async () => {
        const tour = await ctx.Provider.GetEntityObject<MJTourEntity>('MJ: Tours', ctx.User);
        if (await tour.Load(tourId)) {
            if (tour.Status !== 'Draft' || tour.CurrentVersionID != null) {
                tour.Status = 'Draft';
                tour.CurrentVersionID = null;
                await tour.Save();
            }
        }

        // 3. Delete TourVersions
        const versionsRes = await rv.RunView<MJTourVersionEntity>(
            { EntityName: 'MJ: Tour Versions', ExtraFilter: `TourID='${esc}'`, ResultType: 'entity_object' },
            ctx.User,
        );
        for (const v of versionsRes.Results ?? []) {
            v.ContextCurrentUser = ctx.User;
            await v.Delete();
        }

        // 4. Delete TourSteps
        const tourStepsRes = await rv.RunView<MJTourStepEntity>(
            { EntityName: 'MJ: Tour Steps', ExtraFilter: `TourID='${esc}'`, ResultType: 'entity_object' },
            ctx.User,
        );
        for (const step of tourStepsRes.Results ?? []) {
            step.ContextCurrentUser = ctx.User;
            await step.Delete();
        }

        // 5. Delete Tour itself
        const freshTour = await ctx.Provider.GetEntityObject<MJTourEntity>('MJ: Tours', ctx.User);
        if (await freshTour.Load(tourId)) {
            await freshTour.Delete();
        }
    });
}

IntegrationCheckRegistry.Instance.RegisterLifecycle(BUNDLE, {
    Setup: async (): Promise<void> => {
        resetState();
    },
    Teardown: async (ctx: IntegrationCheckContext): Promise<void> => {
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        for (const runId of state.CreatedRunIds) {
            const stepsRes = await rv.RunView<MJTourRunStepEntity>(
                { EntityName: 'MJ: Tour Run Steps', ExtraFilter: `TourRunID='${EscapeSQLString(runId)}'`, ResultType: 'entity_object' },
                ctx.User,
            );
            for (const rs of stepsRes.Results ?? []) {
                rs.ContextCurrentUser = ctx.User;
                await rs.Delete();
            }
            const run = await ctx.Provider.GetEntityObject<MJTourRunEntity>('MJ: Tour Runs', ctx.User);
            if (await run.Load(runId)) {
                await run.Delete();
            }
        }

        if (state.PublishedTourId) {
            await deleteTourCascade(ctx, state.PublishedTourId);
        }
        if (state.UnversionedTourId) {
            await deleteTourCascade(ctx, state.UnversionedTourId);
        }
        for (const uid of state.CreatedUserIds) {
            const u = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
            if (await u.Load(uid)) {
                await u.Delete();
            }
        }
    },
});

export const GuidedToursChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.GT1`,
        Name: 'GT1: seeded Guided Tours metadata, step types, learning paths, and default Sage flag exist',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            assertToursEntitiesPresent(ctx);
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const [toursRes, stepsRes, stepTypesRes, pathsRes, sageCfgRes] = await rv.RunViews(
                [
                    { EntityName: 'MJ: Tours', ExtraFilter: `Status='Active'`, Fields: ['ID', 'TourKey'], ResultType: 'simple' },
                    { EntityName: 'MJ: Tour Steps', Fields: ['ID'], ResultType: 'simple' },
                    { EntityName: 'MJ: Tour Step Types', ResultType: 'entity_object' },
                    { EntityName: 'MJ: Tour Learning Paths', ExtraFilter: `Status='Active'`, Fields: ['ID', 'PathKey'], ResultType: 'simple' },
                    {
                        EntityName: 'MJ: Instance Configurations',
                        ExtraFilter: `FeatureKey='Tours.SageVoiceGuide.Enabled'`,
                        ResultType: 'entity_object',
                    },
                ],
                ctx.User,
            );

            Assert(toursRes.Success && toursRes.Results.length >= 10, `Expected >=10 active seeded tours, got ${toursRes.Results?.length ?? 0}`);
            Assert(stepsRes.Success && stepsRes.Results.length >= 50, `Expected >=50 seeded tour steps, got ${stepsRes.Results?.length ?? 0}`);
            Assert(pathsRes.Success && pathsRes.Results.length >= 5, `Expected >=5 active seeded learning paths, got ${pathsRes.Results?.length ?? 0}`);

            const stepTypes = (stepTypesRes.Results ?? []) as MJTourStepTypeEntity[];
            const modalType = requireDefined(
                stepTypes.find((st) => st.Name === 'Modal'),
                'Expected seeded Modal Tour Step Type.',
            );
            const spotlightType = requireDefined(
                stepTypes.find((st) => st.Name === 'Spotlight'),
                'Expected seeded Spotlight Tour Step Type.',
            );
            const choiceType = requireDefined(
                stepTypes.find((st) => st.Name === 'Choice'),
                'Expected seeded Choice Tour Step Type.',
            );
            Assert(Boolean(choiceType.ID), 'Expected seeded Choice Tour Step Type ID.');
            state.ModalStepTypeId = modalType.ID;
            state.SpotlightStepTypeId = spotlightType.ID;

            const sageRows = (sageCfgRes.Results ?? []) as MJInstanceConfigurationEntity[];
            Assert(sageRows.length >= 1, 'Expected Tours.SageVoiceGuide.Enabled in MJ: Instance Configurations.');
            AssertEqual(sageRows[0].Value.trim().toLowerCase(), 'false', 'Tours.SageVoiceGuide.Enabled should default to false.');
        },
    },
    {
        Id: `${BUNDLE}.GT2`,
        Name: 'GT2: Tour + Step CRUD and TourPublisherService canonical SHA-256 snapshotting (v1 -> unchanged -> v2)',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            assertToursEntitiesPresent(ctx);
            const modalStepTypeId = requireDefined(state.ModalStepTypeId, 'GT1 must populate Modal step type ID.');
            const spotlightStepTypeId = requireDefined(state.SpotlightStepTypeId, 'GT1 must populate Spotlight step type ID.');

            const tourKey = `core.it-guided-tours-${state.Suffix}`;
            const tour = await ctx.Provider.GetEntityObject<MJTourEntity>('MJ: Tours', ctx.User);
            tour.NewRecord();
            tour.TourKey = tourKey;
            tour.Name = `IT Guided Tours ${state.Suffix}`;
            tour.Description = 'Deterministic SQL integration test tour.';
            tour.Status = 'Draft';
            tour.DefaultGuideMode = 'Visual';
            tour.AllowAgentActions = false;
            tour.RunInAuthenticatedHosts = true;
            tour.Priority = 100;
            Assert(await tour.Save(), `Failed saving fixture tour: ${tour.LatestResult?.CompleteMessage ?? 'unknown'}`);
            state.PublishedTourId = tour.ID;
            state.PublishedTourKey = tourKey;

            const step1 = await ctx.Provider.GetEntityObject<MJTourStepEntity>('MJ: Tour Steps', ctx.User);
            step1.NewRecord();
            step1.TourID = tour.ID;
            step1.StepKey = 'welcome';
            step1.Sequence = 10;
            step1.StepTypeID = modalStepTypeId;
            step1.Title = 'Welcome Step';
            step1.Body = 'First step body';
            step1.Placement = 'Center';
            step1.Mode = 'Show';
            step1.OnMissing = 'Center';
            step1.IsOptional = false;
            Assert(await step1.Save(), `Failed saving step 1: ${step1.LatestResult?.CompleteMessage ?? 'unknown'}`);
            state.PublishedStep1Id = step1.ID;

            const step2 = await ctx.Provider.GetEntityObject<MJTourStepEntity>('MJ: Tour Steps', ctx.User);
            step2.NewRecord();
            step2.TourID = tour.ID;
            step2.StepKey = 'highlight';
            step2.Sequence = 20;
            step2.StepTypeID = spotlightStepTypeId;
            step2.Title = 'Highlight Step';
            step2.Body = 'Second step body';
            step2.Placement = 'Bottom';
            step2.Mode = 'Guide';
            step2.OnMissing = 'Center';
            step2.IsOptional = false;
            Assert(await step2.Save(), `Failed saving step 2: ${step2.LatestResult?.CompleteMessage ?? 'unknown'}`);
            state.PublishedStep2Id = step2.ID;

            // Publish v1
            const pub1 = await TourPublisherService.Instance.SnapshotIfChanged(tour, ctx.User, ctx.Provider, {
                ChangeSummary: 'Initial v1 snapshot',
                ValidateGraph: true,
            });
            Assert(pub1.Success && Boolean(pub1.TourVersionId), `v1 publish failed: ${pub1.ErrorMessage ?? 'unknown'}`);
            AssertEqual(pub1.VersionNumber, 1, 'First snapshot should be VersionNumber 1.');
            AssertEqual(pub1.UnchangedSnapshot, false, 'First snapshot should not be marked unchanged.');
            Assert(
                UUIDsEqual(pub1.TourVersionId ?? '', ComputeTourVersionID(tour.ID, 1)),
                'v1 must have the ID that every database gives to version 1 of this tour.',
            );
            state.Version1Id = pub1.TourVersionId;

            // Identical re-publish must be idempotent
            const pubRepeat = await TourPublisherService.Instance.SnapshotIfChanged(tour, ctx.User, ctx.Provider, {
                ChangeSummary: 'No-op re-publish',
                ValidateGraph: true,
            });
            Assert(pubRepeat.Success, `Repeat publish failed: ${pubRepeat.ErrorMessage ?? 'unknown'}`);
            AssertEqual(pubRepeat.UnchangedSnapshot, true, 'Identical re-publish must reuse existing TourVersion.');
            Assert(UUIDsEqual(pubRepeat.TourVersionId ?? '', pub1.TourVersionId ?? ''), 'Unchanged re-publish must keep v1 TourVersionId.');

            // Edit step 2 title -> publish v2
            step2.Title = 'Highlight Step (v2)';
            Assert(await step2.Save(), `Failed updating step 2: ${step2.LatestResult?.CompleteMessage ?? 'unknown'}`);

            const pub2 = await TourPublisherService.Instance.SnapshotIfChanged(tour, ctx.User, ctx.Provider, {
                ChangeSummary: 'Updated step 2 title',
                ValidateGraph: true,
            });
            Assert(pub2.Success && Boolean(pub2.TourVersionId), `v2 publish failed: ${pub2.ErrorMessage ?? 'unknown'}`);
            AssertEqual(pub2.VersionNumber, 2, 'Edited tour should publish VersionNumber 2.');
            AssertEqual(pub2.UnchangedSnapshot, false, 'Edited tour must mint a new snapshot.');
            Assert(!UUIDsEqual(pub2.TourVersionId ?? '', pub1.TourVersionId ?? ''), 'v2 TourVersionId must differ from v1.');
            state.Version2Id = pub2.TourVersionId;

            // Flip tour Active for subsequent remote-op checks
            tour.Status = 'Active';
            Assert(await tour.Save(), `Failed activating fixture tour: ${tour.LatestResult?.CompleteMessage ?? 'unknown'}`);
        },
    },
    {
        Id: `${BUNDLE}.GT3`,
        Name: 'GT3: MJTourVersionEntityServer enforces immutability and blocks deleting referenced versions',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            assertToursEntitiesPresent(ctx);
            const version1Id = requireDefined(state.Version1Id, 'GT2 must create v1.');
            const version2Id = requireDefined(state.Version2Id, 'GT2 must create v2.');

            const v1 = await ctx.Provider.GetEntityObject<MJTourVersionEntity>('MJ: Tour Versions', ctx.User);
            Assert(await v1.Load(version1Id), 'Expected v1 TourVersion to load.');
            v1.Definition = JSON.stringify({ mutated: true });
            const mutatedSave = await v1.Save();
            Assert(!mutatedSave, 'Mutating Definition on a persisted MJ: Tour Versions row must be rejected.');

            const v2 = await ctx.Provider.GetEntityObject<MJTourVersionEntity>('MJ: Tour Versions', ctx.User);
            Assert(await v2.Load(version2Id), 'Expected v2 TourVersion to load.');
            const deletedCurrent = await v2.Delete();
            Assert(!deletedCurrent, 'Deleting a TourVersion referenced by Tour.CurrentVersionID must be rejected.');
        },
    },
    {
        Id: `${BUNDLE}.GT4`,
        Name: 'GT4: Tours.RecordEvents persists TourRun + TourRunStep for UI-role users and blocks cross-user updates',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            assertToursEntitiesPresent(ctx);
            const publishedTourKey = requireDefined(state.PublishedTourKey, 'GT2 must create active published tour.');
            const version2Id = requireDefined(state.Version2Id, 'GT2 must create v2.');
            const { UserA, UserB } = await ensureTwoUiPrincipals(ctx);

            const runId = randomUUID();
            state.CreatedRunIds.push(runId);

            const op = new ToursRecordEventsServerOperation();
            const now = new Date().toISOString();
            const res = await op.ExecuteServer(
                {
                    Events: [
                        {
                            RunClientId: runId,
                            TourKey: publishedTourKey,
                            TourVersionId: version2Id,
                            EventType: 'RunStarted',
                            CurrentStepKey: 'welcome',
                            GuideMode: 'Visual',
                            DirectorType: 'Visual',
                            LaunchSource: 'Launcher',
                            Timestamp: now,
                        },
                        {
                            RunClientId: runId,
                            TourKey: publishedTourKey,
                            EventType: 'StepEntered',
                            CurrentStepKey: 'welcome',
                            StepSequence: 1,
                            AnchorResolution: 'Registered',
                            Timestamp: now,
                        },
                        {
                            RunClientId: runId,
                            TourKey: publishedTourKey,
                            EventType: 'StepCompleted',
                            CurrentStepKey: 'welcome',
                            StepSequence: 1,
                            StepOutcome: 'Completed',
                            AnchorResolution: 'Registered',
                            Timestamp: now,
                        },
                        {
                            RunClientId: runId,
                            TourKey: publishedTourKey,
                            EventType: 'RunCompleted',
                            CurrentStepKey: 'welcome',
                            Timestamp: now,
                        },
                    ],
                },
                { provider: ctx.Provider, user: UserA, emitProgress: () => undefined },
            );

            Assert(res.Success, `Tours.RecordEvents failed for UI-role user: ${res.ErrorMessage ?? 'unknown'}`);
            AssertEqual(res.Output?.ProcessedCount, 4, 'Expected all 4 tour lifecycle events to be processed.');

            // Verify persisted DB rows
            const persistedRun = await ctx.Provider.GetEntityObject<MJTourRunEntity>('MJ: Tour Runs', ctx.User);
            Assert(await persistedRun.Load(runId), 'Expected TourRun row to exist in DB.');
            AssertEqual(persistedRun.Status, 'Completed', 'Expected TourRun.Status to be Completed.');
            Assert(UUIDsEqual(persistedRun.UserID ?? '', UserA.ID), 'Expected TourRun.UserID to match caller UserA.');

            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const stepRows = await rv.RunView<MJTourRunStepEntity>(
                {
                    EntityName: 'MJ: Tour Run Steps',
                    ExtraFilter: `TourRunID='${EscapeSQLString(runId)}'`,
                    ResultType: 'entity_object',
                },
                ctx.User,
            );
            Assert(stepRows.Success && stepRows.Results.length === 1, `Expected 1 TourRunStep row, got ${stepRows.Results?.length ?? 0}`);
            AssertEqual(stepRows.Results[0].Outcome, 'Completed', 'Expected TourRunStep.Outcome to be Completed.');

            // Cross-user hijack attempt by User B must fail with FORBIDDEN
            const hijackRes = await op.ExecuteServer(
                {
                    Events: [
                        {
                            RunClientId: runId,
                            TourKey: publishedTourKey,
                            EventType: 'RunDismissed',
                            Timestamp: new Date().toISOString(),
                        },
                    ],
                },
                { provider: ctx.Provider, user: UserB, emitProgress: () => undefined },
            );
            Assert(!hijackRes.Success, 'User B must not be allowed to modify User A tour run.');
            AssertEqual(hijackRes.ResultCode, 'FORBIDDEN', 'Cross-user run modification must return FORBIDDEN.');

            const afterHijack = await ctx.Provider.GetEntityObject<MJTourRunEntity>('MJ: Tour Runs', ctx.User);
            Assert(await afterHijack.Load(runId), 'TourRun should still load after refused cross-user update.');
            AssertEqual(afterHijack.Status, 'Completed', 'TourRun.Status must remain Completed after refused hijack.');
        },
    },
    {
        Id: `${BUNDLE}.GT5`,
        Name: 'GT5: Tours.RecordEvents rejects synthetic non-UUID TourVersionId and auto-snapshots v1',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            assertToursEntitiesPresent(ctx);
            const modalStepTypeId = requireDefined(state.ModalStepTypeId, 'GT1 must populate Modal step type ID.');
            const { UserA } = await ensureTwoUiPrincipals(ctx);

            const tourKey = `core.it-unversioned-${state.Suffix}`;
            const tour = await ctx.Provider.GetEntityObject<MJTourEntity>('MJ: Tours', ctx.User);
            tour.NewRecord();
            tour.TourKey = tourKey;
            tour.Name = `IT Unversioned Tour ${state.Suffix}`;
            tour.Status = 'Active';
            tour.CurrentVersionID = null;
            tour.DefaultGuideMode = 'Visual';
            tour.AllowAgentActions = false;
            tour.RunInAuthenticatedHosts = true;
            tour.Priority = 100;
            Assert(await tour.Save(), `Failed saving unversioned fixture tour: ${tour.LatestResult?.CompleteMessage ?? 'unknown'}`);
            state.UnversionedTourId = tour.ID;
            state.UnversionedTourKey = tourKey;

            const step = await ctx.Provider.GetEntityObject<MJTourStepEntity>('MJ: Tour Steps', ctx.User);
            step.NewRecord();
            step.TourID = tour.ID;
            step.StepKey = 'intro';
            step.Sequence = 10;
            step.StepTypeID = modalStepTypeId;
            step.Title = 'Intro';
            step.Placement = 'Center';
            step.Mode = 'Show';
            step.OnMissing = 'Center';
            step.IsOptional = false;
            Assert(await step.Save(), `Failed saving unversioned tour step: ${step.LatestResult?.CompleteMessage ?? 'unknown'}`);

            const runId = randomUUID();
            state.CreatedRunIds.push(runId);

            const op = new ToursRecordEventsServerOperation();
            const res = await op.ExecuteServer(
                {
                    Events: [
                        {
                            RunClientId: runId,
                            TourKey: tourKey,
                            TourVersionId: `${tourKey}@v1`,
                            EventType: 'RunStarted',
                            CurrentStepKey: 'intro',
                            Timestamp: new Date().toISOString(),
                        },
                    ],
                },
                { provider: ctx.Provider, user: UserA, emitProgress: () => undefined },
            );

            Assert(res.Success, `Tours.RecordEvents with synthetic TourVersionId failed: ${res.ErrorMessage ?? 'unknown'}`);
            AssertEqual(res.Output?.ProcessedCount, 1, 'Expected auto-snapshotted run event to process.');

            const persistedRun = await ctx.Provider.GetEntityObject<MJTourRunEntity>('MJ: Tour Runs', ctx.User);
            Assert(await persistedRun.Load(runId), 'Expected auto-snapshotted TourRun to persist.');
            Assert(UUID_REGEX.test(persistedRun.TourVersionID), `Expected valid UUID TourVersionID, got '${persistedRun.TourVersionID}'.`);

            const refreshedTour = await ctx.Provider.GetEntityObject<MJTourEntity>('MJ: Tours', ctx.User);
            Assert(await refreshedTour.Load(tour.ID), 'Expected unversioned tour to reload.');
            Assert(
                UUIDsEqual(refreshedTour.CurrentVersionID ?? '', persistedRun.TourVersionID),
                'Auto-snapshotted v1 TourVersionID should be stamped onto Tour.CurrentVersionID and TourRun.TourVersionID.',
            );
        },
    },
    {
        Id: `${BUNDLE}.GT6`,
        Name: 'GT6: Tours.ClaimGuestRuns re-attributes anonymous VisitorKey runs to authenticated user and rejects guests',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            assertToursEntitiesPresent(ctx);
            const publishedTourId = requireDefined(state.PublishedTourId, 'GT2 must create published tour.');
            const version2Id = requireDefined(state.Version2Id, 'GT2 must create v2.');
            const { UserA } = await ensureTwoUiPrincipals(ctx);

            const visitorKey = `vk_it_${state.Suffix}`;
            const guestRun = await ctx.Provider.GetEntityObject<MJTourRunEntity>('MJ: Tour Runs', ctx.User);
            guestRun.NewRecord();
            guestRun.UserID = null;
            guestRun.VisitorKey = visitorKey;
            guestRun.TourID = publishedTourId;
            guestRun.TourVersionID = version2Id;
            guestRun.Status = 'Completed';
            guestRun.GuideMode = 'Visual';
            guestRun.DirectorType = 'Visual';
            guestRun.LaunchSource = 'Launcher';
            guestRun.StartedAt = new Date();
            guestRun.CompletedAt = new Date();
            guestRun.IsHoldout = false;
            Assert(await guestRun.Save(), `Failed creating guest fixture TourRun: ${guestRun.LatestResult?.CompleteMessage ?? 'unknown'}`);
            state.CreatedRunIds.push(guestRun.ID);

            const claimOp = new ToursClaimGuestRunsServerOperation();

            // Guest caller must be rejected
            const guestCaller = new UserInfo(ctx.Provider, {
                ID: UserA.ID,
                Name: 'Guest',
                Email: 'guest@magic-link.local',
                IsActive: true,
                UserRoles: [],
            });
            guestCaller.IsMagicLinkAnonymous = true;
            const guestDenied = await claimOp.ExecuteServer(
                { VisitorKey: visitorKey },
                { provider: ctx.Provider, user: guestCaller, emitProgress: () => undefined },
            );
            Assert(!guestDenied.Success && guestDenied.ResultCode === 'FORBIDDEN', 'Guest callers must be rejected by ClaimGuestRuns.');

            // Authenticated user without verified ReturningVisitorContext.VisitorKey must be rejected
            const unverifiedDenied = await claimOp.ExecuteServer(
                { VisitorKey: visitorKey },
                { provider: ctx.Provider, user: UserA, emitProgress: () => undefined },
            );
            Assert(
                !unverifiedDenied.Success && unverifiedDenied.ResultCode === 'FORBIDDEN',
                'Callers without a verified ReturningVisitorContext.VisitorKey claim must be rejected by ClaimGuestRuns.',
            );

            // Authenticated user with verified ReturningVisitorContext.VisitorKey claims the guest run
            const verifiedUserA = new UserInfo(ctx.Provider, {
                ID: UserA.ID,
                Name: UserA.Name,
                Email: UserA.Email,
                IsActive: true,
                UserRoles: UserA.UserRoles,
            });
            verifiedUserA.ReturningVisitorContext = { VisitorKey: visitorKey };
            const claimed = await claimOp.ExecuteServer(
                { VisitorKey: visitorKey },
                { provider: ctx.Provider, user: verifiedUserA, emitProgress: () => undefined },
            );
            Assert(claimed.Success, `ClaimGuestRuns failed: ${claimed.ErrorMessage ?? 'unknown'}`);
            AssertEqual(claimed.Output?.ClaimedRunCount, 1, 'Expected ClaimedRunCount === 1.');

            const reloaded = await ctx.Provider.GetEntityObject<MJTourRunEntity>('MJ: Tour Runs', ctx.User);
            Assert(await reloaded.Load(guestRun.ID), 'Claimed TourRun should reload from DB.');
            Assert(UUIDsEqual(reloaded.UserID ?? '', UserA.ID), 'Claimed TourRun.UserID must now equal UserA.ID.');

            // Clean up composite key reference explicitly to avoid unused import warnings if needed
            Assert(CompositeKey.FromID(reloaded.ID).KeyValuePairs.length === 1, 'Expected valid primary key.');
        },
    },
];

for (const check of GuidedToursChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
