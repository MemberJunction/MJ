import '@angular/compiler';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ChangeDetectorRef, Injector, runInInjectionContext } from '@angular/core';
import { NavigationService } from '@memberjunction/ng-shared';
import { RunView } from '@memberjunction/core';
import {
    MJProcessRunEntity,
    MJProcessScheduleStateEntity,
    MJRecordDigestTypeEntity,
    MJRecordProcessEntity,
    RecordDigestRefreshOperation,
    RecordProcessPauseRunOperation,
} from '@memberjunction/core-entities';
import { MJRecordDossierPanelComponent } from '../RecordDigests/record-dossier-panel.component';
import { AdminSystemDevComponent } from '../Admin/admin-system-dev.component';
import { HealthObservatoryService } from '../HealthObservatory/services/health-observatory.service';
import { RecordDigestStudioResourceComponent } from '../RecordDigests/record-digest-studio-resource.component';
import {
    ALL_RECORD_PROCESS_WORK_TYPES,
    MapProcessRunStatus,
    RecordProcessesQueueResourceComponent,
} from '../RecordDigests/record-processes-queue-resource.component';

function createBaseMockProvider() {
    return {
        CurrentUser: { ID: 'user-owner-1', Name: 'Amelie Laurent', Type: 'Owner', IsActive: true },
        Entities: [
            { ID: 'ent-users', Name: 'MJ: Users' },
            { ID: 'ent-orgs', Name: 'MJ: Organizations' },
        ],
        EntityByID: (id: string) =>
            id === 'ent-users'
                ? { ID: 'ent-users', Name: 'MJ: Users' }
                : id === 'ent-orgs'
                    ? { ID: 'ent-orgs', Name: 'MJ: Organizations' }
                    : undefined,
        EntityByName: (name: string) => (name === 'MJ: Users' ? { ID: 'ent-users', Name: 'MJ: Users' } : undefined),
    };
}

describe('RecordDigestStudioResourceComponent (Knowledge Hub -> Digests)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('H11: distinguishes two Digest Types sharing the same TypeKey across different entities via immutable ID', () => {
        const provider = createBaseMockProvider();
        const typeA = {
            ID: '11111111-1111-4111-8111-111111111101',
            EntityID: 'ent-users',
            TypeKey: 'shared.executive.brief',
            Name: 'Users Executive Brief',
            OwnerApp: 'core',
            Status: 'Active',
            Revision: 2,
            ReaderRoleID: 'role-sales',
            MaxCostUSD: 0.35,
            MaxDurationSeconds: 60,
            MaxDepth: 2,
            MaxRecords: 50,
            TargetWords: 450,
        } as unknown as MJRecordDigestTypeEntity;
        const typeB = {
            ID: '22222222-2222-4222-8222-222222222202',
            EntityID: 'ent-orgs',
            TypeKey: 'shared.executive.brief',
            Name: 'Organizations Executive Brief',
            OwnerApp: 'core',
            Status: 'Active',
            Revision: 3,
            ReaderRoleID: 'role-sales',
            MaxCostUSD: 0.4,
            MaxDurationSeconds: 60,
            MaxDepth: 2,
            MaxRecords: 50,
            TargetWords: 500,
        } as unknown as MJRecordDigestTypeEntity;

        const comp = Object.create(RecordDigestStudioResourceComponent.prototype) as RecordDigestStudioResourceComponent;
        Object.assign(comp, {
            cdr: { markForCheck: vi.fn() },
            Provider: provider,
            LiveTypes: [typeA, typeB],
            liveSources: [],
            AvailableRoles: [{ ID: 'role-sales', Name: 'Sales' }],
            SelectedTypeId: '',
            SelectedTypeKey: '',
            WorkspaceState: { ActiveTab: 'studio', Dossier: {}, Studio: {}, Queue: {} },
            selectionGeneration: 0,
            navigationService: { SetAgentContext: vi.fn(), SetAgentClientTools: vi.fn() },
            UpdateQueryParams: vi.fn(),
        });

        comp.OnDigestTypeSelectEvent({ target: { value: typeB.ID } } as unknown as Event);
        expect(comp.SelectedTypeId).toBe(typeB.ID);
        expect(comp.WorkspaceState.Studio.TargetEntityName).toBe('MJ: Organizations');
        expect(comp.WorkspaceState.Studio.ShowDemoControls).toBe(false);
    });

    it('H10: requires ReaderRoleID before creating a new Draft Digest Type', () => {
        const comp = Object.create(RecordDigestStudioResourceComponent.prototype) as RecordDigestStudioResourceComponent;
        Object.assign(comp, {
            NewTypeName: 'Member Dossier',
            NewTypeKey: 'common.member.dossier',
            NewTypeEntityId: 'ent-users',
            NewTypeReaderRoleId: '',
            NewTypeMaxCostUSD: 0.35,
            NewTypeTargetWords: 450,
        });
        expect(comp.CanSubmitNewType).toBe(false);
        comp.NewTypeReaderRoleId = 'role-ui';
        expect(comp.CanSubmitNewType).toBe(true);
    });

    it('H12 & H13: rejects non-transactional save cleanly without mutating another selected type', async () => {
        const provider = createBaseMockProvider(); // No CreateTransactionGroup
        const typeA = {
            ID: '11111111-1111-4111-8111-111111111101',
            EntityID: 'ent-users',
            TypeKey: 'type.a',
            Name: 'Type A',
            Revision: 1,
        } as unknown as MJRecordDigestTypeEntity;
        const comp = Object.create(RecordDigestStudioResourceComponent.prototype) as RecordDigestStudioResourceComponent;
        Object.assign(comp, {
            cdr: { markForCheck: vi.fn() },
            Provider: provider,
            LiveTypes: [typeA],
            liveSources: [],
            activeDigestTypeEntity: typeA,
            SelectedTypeId: typeA.ID,
            selectionGeneration: 1,
            StatusBanner: null,
            StatusBannerTone: 'info',
        });

        await comp.OnSavePolicy({
            DisplayName: 'Type A',
            TypeKey: 'type.a',
            OwnerApp: 'core',
            TargetEntityName: 'MJ: Users',
            Status: 'Active',
            Revision: 1,
            MaxCostUSD: 0.35,
            MaxDurationSeconds: 60,
            MaxDepth: 2,
            MaxRecords: 50,
            TargetWords: 450,
            AudienceLabel: 'Sales',
            Sources: [],
            UninstalledApps: [],
        });

        expect(comp.StatusBannerTone).toBe('error');
        expect(comp.StatusBanner).toContain('CreateTransactionGroup');
    });
});

describe('RecordProcessesQueueResourceComponent (Admin -> System & Dev -> Record Processes)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('covers all 8 entity-derived WorkTypes and maps every real MJProcessRunEntity Status accurately (H19)', () => {
        expect(ALL_RECORD_PROCESS_WORK_TYPES).toHaveLength(8);
        expect(ALL_RECORD_PROCESS_WORK_TYPES).toEqual([
            'Action',
            'Agent',
            'Clone',
            'FieldRules',
            'Infer',
            'ML Model',
            'Pipeline Stage',
            'Record Digest',
        ]);

        expect(MapProcessRunStatus('Pending')).toBe('Pending');
        expect(MapProcessRunStatus('Running')).toBe('Running');
        expect(MapProcessRunStatus('Paused')).toBe('Paused');
        expect(MapProcessRunStatus('Completed')).toBe('Completed');
        expect(MapProcessRunStatus('Failed')).toBe('Failed');
        expect(MapProcessRunStatus('Cancelled')).toBe('Cancelled');
        expect(MapProcessRunStatus(null)).toBe('Idle');
    });

    it('H16, H17, H18, H19: preserves deferred ?processId= before hydration, leaves Cron histogram empty, and reloads authoritative DB state after Pause', async () => {
        const provider = createBaseMockProvider();
        const cronProc = {
            ID: 'aaaa1111-1111-4111-8111-111111111111',
            Name: 'Nightly Cron Inference',
            WorkType: 'Infer',
            ExecutionMode: 'Queue',
            ScheduleMode: 'Cron',
            EntityID: 'ent-users',
            RunCostCapUSD: 50,
            MaxConcurrency: 4,
            MissedRunPolicy: 'Skip',
        } as unknown as MJRecordProcessEntity;
        const digestProc = {
            ID: 'bbbb2222-2222-4222-8222-222222222222',
            Name: 'Monthly Executive Dossier',
            WorkType: 'Record Digest',
            ExecutionMode: 'Queue',
            ScheduleMode: 'Evenly Spread Monthly',
            EntityID: 'ent-users',
            RunCostCapUSD: 125,
            MaxConcurrency: 6,
            MissedRunPolicy: 'RunOnce',
        } as unknown as MJRecordProcessEntity;

        let runStatus: MJProcessRunEntity['Status'] = 'Running';
        let runGen = 2;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({ Success: true, Results: [cronProc, digestProc] })),
            RunViews: vi.fn(async (paramsList: Array<{ EntityName: string; ExtraFilter?: string }>) =>
                paramsList.map((p) => {
                    if (p.EntityName === 'MJ: Process Runs') {
                        const isDigest = p.ExtraFilter?.includes(digestProc.ID);
                        return {
                            Success: true,
                            Results: isDigest
                                ? [
                                      {
                                          ID: 'run-digest-1',
                                          RecordProcessID: digestProc.ID,
                                          Status: runStatus,
                                          ControlGeneration: runGen,
                                          TotalItemCount: 500,
                                          ProcessedItems: 200,
                                          UnchangedSkippedCount: 40,
                                          ErrorCount: 1,
                                          SettledCostUSD: 12.5,
                                          ReservedCostUSD: 1.0,
                                      },
                                  ]
                                : [],
                        };
                    }
                    // Empty schedule states for Cron, 2 states for Digest
                    const isDigest = p.ExtraFilter?.includes(digestProc.ID);
                    return {
                        Success: true,
                        Results: isDigest
                            ? [
                                  { PeriodKey: '2026-12', SlotIndex: 0, SlotCount: 2, PlannedRecordCount: 0, ProcessedRecordCount: 0, ProcessRunID: 'run-digest-1', DispatchedAt: new Date() },
                                  { PeriodKey: '2026-12', SlotIndex: 1, SlotCount: 2, PlannedRecordCount: 250, ProcessedRecordCount: 0, ProcessRunID: null, DispatchedAt: null },
                              ] as unknown as MJProcessScheduleStateEntity[]
                            : [],
                    };
                }),
            ),
        } as never);

        const comp = Object.create(RecordProcessesQueueResourceComponent.prototype) as RecordProcessesQueueResourceComponent;
        Object.assign(comp, {
            cdr: { markForCheck: vi.fn() },
            Provider: provider,
            AllProcesses: [],
            FilteredProcesses: [],
            SelectedWorkType: 'All',
            SelectedProcessId: null,
            HasLoadedOnce: false,
            LoadError: null,
            StatusBanner: null,
            StatusBannerTone: 'info',
            WorkspaceState: { ActiveTab: 'queue', Dossier: {}, Studio: {}, Queue: {} },
            requestedWorkType: null,
            requestedProcessId: null,
            hasLiveQueryParams: false,
            loadGeneration: 0,
            detailGeneration: 0,
            navigationService: { SetAgentContext: vi.fn(), SetAgentClientTools: vi.fn() },
            UpdateQueryParams: vi.fn(),
        });

        // H16: Deliver deep-link ?processId= BEFORE initial RefreshData completes
        (comp as unknown as { OnQueryParamsChanged: (p: Record<string, string>, s: string) => void }).OnQueryParamsChanged(
            { processId: digestProc.ID },
            'deeplink',
        );
        await comp.RefreshData();
        expect(comp.SelectedProcessId).toBe(digestProc.ID);
        // H18: Slot 0 hydrated from linked ProcessRun (500) rather than staying 0!
        expect(comp.WorkspaceState.Queue.SlotHistogram).toEqual([500, 250]);

        // Switch to Cron process -> H18 must render empty histogram (NOT 30 fake slots) and Idle status!
        await (comp as unknown as { applyFilterAndSelection: (w: string, p: string | null, u: boolean) => Promise<void> })
            .applyFilterAndSelection('Infer', cronProc.ID, false);
        expect(comp.WorkspaceState.Queue.SlotHistogram).toEqual([]);
        expect(comp.WorkspaceState.Queue.RunStatus).toBe('Idle');

        // Switch back to digest process and dispatch Pause -> H19 reloads authoritative status & ControlGeneration from DB
        await (comp as unknown as { applyFilterAndSelection: (w: string, p: string | null, u: boolean) => Promise<void> })
            .applyFilterAndSelection('All', digestProc.ID, false);
        vi.spyOn(RecordProcessPauseRunOperation.prototype, 'Execute').mockImplementation(async () => {
            runStatus = 'Paused';
            runGen = 3;
            return { Success: true, Output: { status: 'Paused' } } as never;
        });
        await comp.OnQueueControl('Pause');
        expect(comp.WorkspaceState.Queue.RunStatus).toBe('Paused');
        expect(comp.WorkspaceState.Queue.ControlGeneration).toBe(3);
    });

    it('H20: mounts Record Processes directly after Execution Limits inside AdminSystemDevComponent.Sections', () => {
        const injector = Injector.create({
            providers: [
                { provide: NavigationService, useValue: null },
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
                { provide: HealthObservatoryService, useValue: {} },
            ],
        });
        const adminComp = runInInjectionContext(injector, () => new AdminSystemDevComponent());
        const allIds = adminComp.Sections.map((s) => s.id);
        const execIdx = allIds.indexOf('execution-limits');
        const rpIdx = allIds.indexOf('record-processes');
        expect(execIdx).toBeGreaterThanOrEqual(0);
        expect(rpIdx).toBe(execIdx + 1);
        const rpSection = adminComp.Sections[rpIdx];
        expect(rpSection.source).toEqual({ kind: 'resource', driverClass: 'RecordProcessesQueueResource' });
        expect(rpSection.group).toBe('Governance & Schema');
    });
});


describe('Wave 3 Studio, Queue, and Admin Container invariants (H11, H14, H15, H16, H17, H18, H19)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('H11: RecordDigestStudioResourceComponent rejects ambiguous bare TypeKey instead of blindly picking matches[0]', () => {
        const provider = createBaseMockProvider();
        const typeA = {
            ID: '11111111-1111-4111-8111-111111111101',
            EntityID: 'ent-users',
            TypeKey: 'shared.brief',
            Name: 'Users Brief',
            OwnerApp: 'core',
            Status: 'Active',
            Revision: 1,
            ReaderRoleID: 'role-1',
        } as unknown as MJRecordDigestTypeEntity;
        const typeB = {
            ID: '22222222-2222-4222-8222-222222222202',
            EntityID: 'ent-orgs',
            TypeKey: 'shared.brief',
            Name: 'Orgs Brief',
            OwnerApp: 'core',
            Status: 'Active',
            Revision: 1,
            ReaderRoleID: 'role-1',
        } as unknown as MJRecordDigestTypeEntity;

        const comp = Object.create(RecordDigestStudioResourceComponent.prototype) as RecordDigestStudioResourceComponent;
        Object.defineProperty(comp, 'ProviderToUse', { get: () => provider, configurable: true });
        Object.assign(comp, {
            cdr: { markForCheck: vi.fn() },
            LiveTypes: [typeA, typeB],
            SelectedTypeId: typeB.ID,
            SelectedTypeKey: typeB.TypeKey,
            StatusBanner: null,
            StatusBannerTone: 'info',
            WorkspaceState: { ActiveTab: 'studio', Dossier: {}, Studio: {}, Queue: {} },
            navigationService: { SetAgentContext: vi.fn(), SetAgentClientTools: vi.fn() },
            UpdateQueryParams: vi.fn(),
        });

        comp.OnDigestTypeSelected('shared.brief');
        expect(comp.SelectedTypeId).toBe(typeB.ID);
        expect(comp.StatusBannerTone).toBe('error');
        expect(comp.StatusBanner).toContain('Ambiguous TypeKey');
    });

    it('H14/H16/H17/H18: RecordProcessesQueueResource handles GetQueryParams fallback, older Paused run behind 25 Completed runs, 30 linked monthly runs, and cross-process control guard', async () => {
        const provider = createBaseMockProvider();
        const procA = {
            ID: 'aaaa1111-1111-4111-8111-111111111111',
            Name: 'Monthly Digest Spread',
            WorkType: 'Record Digest',
            ScheduleMode: 'Evenly Spread Monthly',
            MaxConcurrency: 4,
            IsEnabled: true,
        } as unknown as MJRecordProcessEntity;
        const procB = {
            ID: 'bbbb2222-2222-4222-8222-222222222222',
            Name: 'Nightly Cron Cleanup',
            WorkType: 'Clean',
            ScheduleMode: 'Cron',
            MaxConcurrency: 2,
            IsEnabled: true,
        } as unknown as MJRecordProcessEntity;

        const olderPausedRun = {
            ID: 'run-paused-old',
            RecordProcessID: procA.ID,
            Status: 'Paused',
            ControlGeneration: 4,
            TotalItemCount: 1000,
            ProcessedItems: 250,
            UnchangedSkippedCount: 40,
            SettledCostUSD: 12.5,
            ReservedCostUSD: 0,
            CostCapUSD: 50,
            ErrorCount: 0,
            ReviewHoldCount: 1,
        } as unknown as MJProcessRunEntity;

        const slots = Array.from({ length: 30 }, (_, idx) => ({
            ID: `slot-${idx + 1}`,
            RecordProcessID: procA.ID,
            PeriodKey: '2026-12',
            SlotIndex: idx,
            CompletedCount: 0,
            ProcessRunID: `linked-run-${idx + 1}`,
        })) as unknown as MJProcessScheduleStateEntity[];

        const linkedRuns = Array.from({ length: 30 }, (_, idx) => ({
            ID: `linked-run-${idx + 1}`,
            RecordProcessID: procA.ID,
            Status: 'Completed',
            ProcessedItems: 10,
            TotalItemCount: 10,
        })) as unknown as MJProcessRunEntity[];

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: { EntityName: string; ExtraFilter?: string }) => {
                if (p.EntityName === 'MJ: Record Processes') {
                    return { Success: true, Results: [procA, procB] };
                }
                if (p.EntityName === 'MJ: Process Runs' && p.ExtraFilter?.includes('ID IN (')) {
                    return { Success: true, Results: linkedRuns };
                }
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn(async (paramsList: Array<{ EntityName: string; ExtraFilter?: string }>) =>
                paramsList.map((p) => {
                    if (p.EntityName === 'MJ: Process Runs' && p.ExtraFilter?.includes("Status IN ('Running'")) {
                        return { Success: true, Results: p.ExtraFilter.includes(procA.ID) ? [olderPausedRun] : [] };
                    }
                    if (p.EntityName === 'MJ: Process Runs' && p.ExtraFilter?.includes('ID IN (')) {
                        return { Success: true, Results: linkedRuns };
                    }
                    if (p.EntityName === 'MJ: Process Runs') {
                        return { Success: true, Results: [] };
                    }
                    if (p.EntityName === 'MJ: Process Schedule States') {
                        return { Success: true, Results: p.ExtraFilter?.includes(procA.ID) ? slots : [] };
                    }
                    return { Success: true, Results: [] };
                }),
            ),
        } as never);

        const comp = Object.create(RecordProcessesQueueResourceComponent.prototype) as RecordProcessesQueueResourceComponent;
        Object.defineProperty(comp, 'ProviderToUse', { get: () => provider, configurable: true });
        Object.assign(comp, {
            cdr: { markForCheck: vi.fn() },
            Data: { Configuration: { queryParams: { processId: procA.ID } } },
            GetQueryParams: () => ({ processId: procA.ID }),
            Processes: [],
            FilteredProcesses: [],
            SelectedWorkType: 'All',
            SelectedProcessId: null,
            SelectedProcess: null,
            activeRun: null,
            RecentRuns: [],
            ScheduleStates: [],
            IsLoading: false,
            LoadError: null,
            StatusBanner: null,
            StatusBannerTone: 'info',
            WorkspaceState: { ActiveTab: 'queue', Dossier: {}, Studio: {}, Queue: {} },
            requestedWorkType: null,
            requestedProcessId: null,
            hasLiveQueryParams: false,
            loadGeneration: 0,
            detailGeneration: 0,
            navigationService: { SetAgentContext: vi.fn(), SetAgentClientTools: vi.fn() },
            UpdateQueryParams: vi.fn(),
        });

        await comp.RefreshData();
        // H16: restored from GetQueryParams fallback
        expect(comp.SelectedProcessId).toBe(procA.ID);
        // H17: surfaced older Paused run from separate actionable query
        expect(comp.WorkspaceState.Queue.RunStatus).toBe('Paused');
        expect(comp.WorkspaceState.Queue.ControlGeneration).toBe(4);
        // H18: hydrated all 30 linked monthly runs -> 30 * 10 = 300!
        expect(comp.WorkspaceState.Queue.SlotHistogram?.length).toBe(30);
        expect(comp.WorkspaceState.Queue.PeriodTotalCount).toBe(300);

        // H14: cross-process guard refuses dispatching control when activeRun belongs to another process
        comp.SelectedProcessId = procB.ID;
        const pauseSpy = vi.spyOn(RecordProcessPauseRunOperation.prototype, 'Execute');
        await comp.OnQueueControl('Pause');
        expect(pauseSpy).not.toHaveBeenCalled();
    });

    it('H15: BaseAdminContainerComponent destroys and recreates cached section component when ProviderToUse changes', async () => {
        const { BaseAdminContainerComponent } = await import('../Admin/base-admin-container.component');
        class TestAdminContainer extends BaseAdminContainerComponent {
            public readonly Sections = [
                {
                    id: 'record-processes',
                    label: 'Record Processes',
                    icon: 'fa-solid fa-bars-progress',
                    description: 'Generic Record Processes Work Queue',
                    group: 'Governance & Schema',
                    source: { kind: 'resource' as const, driverClass: 'RecordProcessesQueueResource' },
                },
            ];
            public readonly DefaultSectionId = 'record-processes';
            public readonly ContainerTitle = 'System & Dev';
            public readonly ContainerIcon = 'fa-solid fa-screwdriver-wrench';
            public readonly ContainerSubtitle = 'System and developer governance tools';
        }

        const provider1 = { ID: 'prov-1' } as never;
        const provider2 = { ID: 'prov-2' } as never;
        let currentProvider: unknown = provider1;
        const destroyedRefs: string[] = [];
        let createdCount = 0;

        const oldRef = {
            instance: { Provider: provider1 },
            hostView: { id: 'old-view' },
            destroy: () => destroyedRefs.push('old-ref'),
        };
        const newRef = {
            instance: { Provider: provider2 },
            hostView: { id: 'new-view' },
            destroy: () => destroyedRefs.push('new-ref'),
        };

        const sectionDef = {
            id: 'record-processes',
            label: 'Record Processes',
            icon: 'fa-solid fa-bars-progress',
            description: 'Generic Record Processes Work Queue',
            group: 'Governance & Schema',
            source: { kind: 'resource' as const, driverClass: 'RecordProcessesQueueResource' },
        };

        const comp = Object.create(TestAdminContainer.prototype) as TestAdminContainer;
        Object.defineProperty(comp, 'ProviderToUse', { get: () => currentProvider, configurable: true });
        Object.assign(comp, {
            Sections: [sectionDef],
            cdr: { markForCheck: vi.fn(), detectChanges: vi.fn() },
            cache: new Map([['record-processes', oldRef]]),
            cachedProviders: new Map([['record-processes', provider1]]),
            currentSectionId: null,
            contentHost: {
                indexOf: () => -1,
                detach: vi.fn(),
                insert: vi.fn(),
                length: 0,
                get: () => null,
            },
            detachCurrent: vi.fn(),
            keepOnlyActiveSectionAttached: vi.fn(),
            createResourceRef: vi.fn(async () => {
                createdCount++;
                return newRef;
            }),
        });

        // Switch ProviderToUse from provider1 to provider2 and activate the section
        currentProvider = provider2;
        await (comp as unknown as { renderSection: (s: unknown) => Promise<void> }).renderSection(sectionDef);

        expect(destroyedRefs).toEqual(['old-ref']);
        expect(createdCount).toBe(1);
        expect((comp as unknown as { cachedProviders: Map<string, unknown> }).cachedProviders.get('record-processes')).toBe(provider2);
    });
});

describe('MJRecordDossierPanelComponent (FORBIDDEN refresh handling)', () => {
    it('shows a plain permission message when RecordDigest.Refresh returns ResultCode FORBIDDEN', async () => {
        vi.spyOn(RecordDigestRefreshOperation.prototype, 'Execute').mockResolvedValueOnce({
            Success: false,
            ResultCode: 'FORBIDDEN',
            ErrorMessage: 'Permission denied: raw internal detail',
        } as never);
        const panel = Object.create(MJRecordDossierPanelComponent.prototype) as MJRecordDossierPanelComponent;
        Object.assign(panel, {
            cdr: { markForCheck: vi.fn() },
            Provider: createBaseMockProvider(),
            EntityName: 'MJ: Users',
            RecordID: 'user-1',
            DigestTypeKey: 'core.user.brief',
            State: { Dossier: { RefreshProgressPct: 0, RefreshStageText: '' } },
        });
        await panel.OnRefreshDigest('core.user.brief');
        expect(panel.State.Dossier.RefreshStageText).toBe('You do not have permission to refresh this digest.');
        expect(panel.State.Dossier.RefreshStageText).not.toContain('raw internal detail');
    });
});
