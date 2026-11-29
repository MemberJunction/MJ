import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseEntityEvent, RunView, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { MJGlobal, MJEventType } from '@memberjunction/global';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { LoadComponentSpec } from '../../models/dashboard-part-interfaces';
import {
    ComponentApprovalNode,
    ComponentSpecCacheService,
    ComponentSpecCacheStore,
    EvaluateTransitiveApproval,
} from '../component-spec-cache.service';

const AUTHOR_ID = 'AAAAAAAA-1111-4111-8111-111111111111';
const AUTHOR_ID_LOWER = AUTHOR_ID.toLowerCase();
const OTHER_USER_ID = 'BBBBBBBB-2222-4222-8222-222222222222';

function makeSpec(name: string, dependencies?: Array<{ name: string; namespace?: string }>): ComponentSpec {
    return {
        name,
        title: name,
        description: `${name} widget`,
        type: 'widget',
        location: 'embedded',
        code: 'export default () => null;',
        functionalRequirements: '',
        technicalDesign: '',
        exampleUsage: '',
        dependencies: dependencies?.map(d => makeSpec(d.name).constructor ? { ...makeSpec(d.name), namespace: d.namespace } : makeSpec(d.name)),
    };
}

describe('ComponentSpecCacheService (S1D-AC-3)', () => {
    afterEach(() => {
        ComponentSpecCacheStore.Instance.Clear();
        vi.restoreAllMocks();
    });

    it('caches MJ: Components specs per provider and deduplicates concurrent in-flight loads', async () => {
        const providerA = { CurrentUser: { ID: 'u1' } } as unknown as IMetadataProvider;
        const providerB = { CurrentUser: { ID: 'u2' } } as unknown as IMetadataProvider;

        const runViewA = vi.fn(async () => ({
            Success: true,
            Results: [{
                ID: 'c1',
                Name: 'RevenueCard',
                Namespace: 'analytics',
                Version: '1.0.0',
                ApprovalStatus: 'Approved',
                Specification: JSON.stringify(makeSpec('RevenueCard')),
            }],
        }));
        const runViewB = vi.fn(async () => ({
            Success: true,
            Results: [{
                ID: 'c2',
                Name: 'RevenueCard',
                Namespace: 'analytics',
                Version: '2.0.0',
                ApprovalStatus: 'Approved',
                Specification: JSON.stringify(makeSpec('RevenueCard')),
            }],
        }));

        vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((p) =>
            ({ RunView: p === providerA ? runViewA : runViewB }) as unknown as RunView,
        );

        const service = new ComponentSpecCacheService();

        // Concurrent calls on providerA coalesce into a single RunView call
        const [first, second] = await Promise.all([
            service.GetComponentSpec({ Name: 'RevenueCard', Namespace: 'analytics' }, providerA),
            LoadComponentSpec({ type: 'Component', componentName: 'RevenueCard', componentNamespace: 'analytics' }, providerA),
        ]);

        expect(first.name).toBe('RevenueCard');
        expect(second.name).toBe('RevenueCard');
        expect(runViewA).toHaveBeenCalledTimes(1);
        expect((runViewA.mock.calls[0] as unknown as [RunViewParams])[0].ResultType).toBe('simple');

        // Subsequent call hits memory cache
        await service.GetComponentSpec({ Name: 'RevenueCard', Namespace: 'analytics' }, providerA);
        expect(runViewA).toHaveBeenCalledTimes(1);

        // Separate provider maintains isolated cache
        await service.GetComponentSpec({ Name: 'RevenueCard', Namespace: 'analytics' }, providerB);
        expect(runViewB).toHaveBeenCalledTimes(1);
    });

    it('invalidates cached specs explicitly via Invalidate(name, namespace?) and on MJ: Components save events', async () => {
        const provider = { CurrentUser: { ID: 'u1' } } as unknown as IMetadataProvider;
        let versionCounter = 1;

        const runView = vi.fn(async (params: RunViewParams) => {
            const isOther = String(params.ExtraFilter).includes('crm');
            return {
                Success: true,
                Results: [{
                    ID: isOther ? 'c-crm' : 'c-sales',
                    Name: 'DealTile',
                    Namespace: isOther ? 'crm' : 'sales',
                    Version: `${versionCounter}.0.0`,
                    ApprovalStatus: 'Approved',
                    Specification: JSON.stringify({ ...makeSpec('DealTile'), version: `${versionCounter}.0.0` }),
                }],
            };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView } as unknown as RunView);

        const service = new ComponentSpecCacheService();
        const initialSales = await service.GetComponentSpec({ Name: 'DealTile', Namespace: 'sales' }, provider);
        const initialCrm = await service.GetComponentSpec({ Name: 'DealTile', Namespace: 'crm' }, provider);
        expect(initialSales.version).toBe('1.0.0');
        expect(initialCrm.version).toBe('1.0.0');
        expect(runView).toHaveBeenCalledTimes(2);

        // Namespace-scoped invalidation removes only sales entry
        versionCounter = 2;
        service.Invalidate('DealTile', 'sales');
        const reloadedSales = await service.GetComponentSpec({ Name: 'DealTile', Namespace: 'sales' }, provider);
        const stillCachedCrm = await service.GetComponentSpec({ Name: 'DealTile', Namespace: 'crm' }, provider);
        expect(reloadedSales.version).toBe('2.0.0');
        expect(stillCachedCrm.version).toBe('1.0.0');
        expect(runView).toHaveBeenCalledTimes(3);

        // Save event on MJ: Components invalidates matching entries automatically
        versionCounter = 3;
        const saveEvent = new BaseEntityEvent();
        saveEvent.type = 'save';
        saveEvent.baseEntity = {
            EntityInfo: { Name: 'MJ: Components' },
            Name: 'DealTile',
            Namespace: 'crm',
        } as unknown as BaseEntityEvent['baseEntity'];
        MJGlobal.Instance.RaiseEvent({
            component: {},
            event: MJEventType.ComponentEvent,
            eventCode: 'BaseEntityEvent',
            args: saveEvent,
        });

        const reloadedCrm = await service.GetComponentSpec({ Name: 'DealTile', Namespace: 'crm' }, provider);
        expect(reloadedCrm.version).toBe('3.0.0');
        expect(runView).toHaveBeenCalledTimes(4);
    });

    it('batch-loads multiple cache misses in a single RunView call', async () => {
        const provider = { CurrentUser: { ID: 'u1' } } as unknown as IMetadataProvider;
        const runView = vi.fn(async () => ({
            Success: true,
            Results: [
                { ID: '1', Name: 'WidgetOne', Namespace: 'ns', Version: '1.0.0', ApprovalStatus: 'Approved', Specification: JSON.stringify(makeSpec('WidgetOne')) },
                { ID: '2', Name: 'WidgetTwo', Namespace: 'ns', Version: '1.0.0', ApprovalStatus: 'Approved', Specification: JSON.stringify(makeSpec('WidgetTwo')) },
            ],
        }));
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView } as unknown as RunView);

        const service = new ComponentSpecCacheService();
        const batch = await service.GetComponentRecordsBatch(
            [{ Name: 'WidgetOne', Namespace: 'ns' }, { Name: 'WidgetTwo', Namespace: 'ns' }],
            provider,
        );

        expect(runView).toHaveBeenCalledTimes(1);
        expect(batch.size).toBe(2);
    });
});

describe('EvaluateTransitiveApproval (P10)', () => {
    it('allows rendering when root and all transitive child dependencies are Approved', () => {
        const root: ComponentApprovalNode = {
            Name: 'ExecutiveBoard',
            ApprovalStatus: 'Approved',
            AuthorUserId: AUTHOR_ID,
            Dependencies: [
                {
                    Name: 'ChartShell',
                    ApprovalStatus: 'Approved',
                    Dependencies: [{ Name: 'AxisLegend', ApprovalStatus: 'Approved' }],
                },
            ],
        };

        const result = EvaluateTransitiveApproval(root, { CurrentUserId: OTHER_USER_ID, AllowAuthorPreview: false });
        expect(result).toEqual({
            Allowed: true,
            Mode: 'Approved',
            IsAuthorPreview: false,
            DenialReasons: [],
        });
    });

    it('denies unapproved root for non-authors and permits AllowAuthorPreview solely when CurrentUserId matches author', () => {
        const root: ComponentApprovalNode = {
            Name: 'DraftWidget',
            ApprovalStatus: 'Pending',
            AuthorUserId: AUTHOR_ID,
            Dependencies: [{ Name: 'ApprovedSub', ApprovalStatus: 'Approved' }],
        };

        const deniedWithoutFlag = EvaluateTransitiveApproval(root, {
            CurrentUserId: AUTHOR_ID_LOWER,
            AllowAuthorPreview: false,
        });
        expect(deniedWithoutFlag.Allowed).toBe(false);
        expect(deniedWithoutFlag.Mode).toBe('Denied');
        expect(deniedWithoutFlag.DenialReasons[0].Code).toBe('ROOT_NOT_APPROVED');

        const deniedOtherUser = EvaluateTransitiveApproval(root, {
            CurrentUserId: OTHER_USER_ID,
            AllowAuthorPreview: true,
        });
        expect(deniedOtherUser.Allowed).toBe(false);
        expect(deniedOtherUser.Mode).toBe('Denied');
        expect(deniedOtherUser.DenialReasons[0].Code).toBe('AUTHOR_MISMATCH');

        const allowedAuthor = EvaluateTransitiveApproval(root, {
            CurrentUserId: AUTHOR_ID_LOWER,
            AllowAuthorPreview: true,
        });
        expect(allowedAuthor).toEqual({
            Allowed: true,
            Mode: 'AuthorPreview',
            IsAuthorPreview: true,
            DenialReasons: [],
        });
    });

    it('denies with structured DEPENDENCY_NOT_APPROVED when any transitive child dependency is unapproved, even during author preview', () => {
        const root: ComponentApprovalNode = {
            Name: 'RootPanel',
            ApprovalStatus: 'Pending',
            AuthorUserId: AUTHOR_ID,
            Dependencies: [
                {
                    Name: 'MiddleCard',
                    ApprovalStatus: 'Approved',
                    Dependencies: [
                        { Name: 'UnapprovedLeaf', Namespace: 'ui', ApprovalStatus: 'Rejected' },
                    ],
                },
            ],
        };

        const result = EvaluateTransitiveApproval(root, {
            CurrentUserId: AUTHOR_ID_LOWER,
            AllowAuthorPreview: true,
        });
        expect(result.Allowed).toBe(false);
        expect(result.Mode).toBe('Denied');
        expect(result.IsAuthorPreview).toBe(false);
        const depReason = result.DenialReasons.find(r => r.Code === 'DEPENDENCY_NOT_APPROVED');
        expect(depReason).toBeDefined();
        expect(depReason?.Path).toEqual(['RootPanel', 'MiddleCard', 'ui/UnapprovedLeaf']);
    });

    it('detects dependency cycles without infinite recursion while permitting diamond DAGs', () => {
        const sharedLeaf: ComponentApprovalNode = { Name: 'SharedLeaf', ApprovalStatus: 'Approved' };
        const dagRoot: ComponentApprovalNode = {
            Name: 'DagRoot',
            ApprovalStatus: 'Approved',
            Dependencies: [
                { Name: 'BranchA', ApprovalStatus: 'Approved', Dependencies: [sharedLeaf] },
                { Name: 'BranchB', ApprovalStatus: 'Approved', Dependencies: [sharedLeaf] },
            ],
        };
        expect(EvaluateTransitiveApproval(dagRoot).Allowed).toBe(true);

        const nodeA: ComponentApprovalNode = { Name: 'CycleA', ApprovalStatus: 'Approved', Dependencies: [] };
        const nodeB: ComponentApprovalNode = { Name: 'CycleB', ApprovalStatus: 'Approved', Dependencies: [nodeA] };
        nodeA.Dependencies = [nodeB];
        const cyclic = EvaluateTransitiveApproval(nodeA);
        expect(cyclic.Allowed).toBe(false);
        expect(cyclic.DenialReasons.some(r => r.Code === 'CYCLE_DETECTED')).toBe(true);
    });
});
