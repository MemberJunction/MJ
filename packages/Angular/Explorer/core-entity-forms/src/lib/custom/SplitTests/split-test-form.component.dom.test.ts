import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EntityInfo, Metadata, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { MJSplitTestEntity, MJSplitTestGoalEntity, MJSplitTestVariantEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { BaseFormComponent, BaseFormPolicy, ExplorerEntityDataGridComponent, type FormChromeContext, type FormChromeGroup, type FormChromeSpec } from '@memberjunction/ng-base-forms';
import type { EngagementEventRow, SplitTestAssignmentRow } from '@memberjunction/ng-pages';
import { SharedService } from '@memberjunction/ng-shared';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { MemberJunctionCoreEntityFormsModule } from '../custom-forms.module';
import { LoadMJSplitTestFormComponentExtended, MJSplitTestFormComponentExtended, MJSplitTestFormPolicy } from './split-test-form.component';

/**
 * DOM + registration coverage for the custom `MJ: Split Tests` form: the lead "Analytics & Results"
 * panel embeds `<mj-split-test-analytics>` in AutoLoad mode, which loads a 6-arm (A–F) test through
 * the form's provider and renders every arm in the table, line chart (6 paths, 6 de-collided end
 * labels), interval chart (6 dots + whiskers) and guardrails with distinct `data-series` 0..5 and a
 * dynamic `P(F beats A)` KPI. Also covers the 25 Details fields, the 6 related sections, the
 * unsaved-record empty state and ClassFactory registration.
 */

const TEST_ID = 'ST000000-0000-4000-8000-000000000006';
const DAY = 86_400_000;
const START = Date.now() - 12 * DAY;
const ARM_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
/** Conversions per 400 exposed visitors: F is the clear winner (13%) over control A (5%). */
const CONVERSIONS: Readonly<Record<(typeof ARM_KEYS)[number], number>> = { A: 20, B: 24, C: 26, D: 28, E: 30, F: 52 };
const DETAIL_FIELDS = [
    'Name', 'Slug', 'Description', 'SplitTestGroupID', 'TargetKind', 'OwnerEntityID', 'OwnerRecordID', 'AudienceSourceJSON', 'PartitionStrategy',
    'StratifyByFields', 'AllocationMode', 'HoldoutPct', 'HoldoutCount', 'HoldoutListID', 'AttributionWindowHours', 'MinSampleSizePerVariant',
    'ConfidenceThreshold', 'Configuration', 'Status', 'WinnerVariantID', 'KillReason', 'StartedAt', 'EndedAt', '__mj_CreatedAt', '__mj_UpdatedAt',
];
const RELATED_SECTIONS = ['mJPages', 'mJSplitTestVariants', 'mJSplitTestGoals', 'mJSplitTestSnapshots', 'mJSplitTestAssignments', 'mJEngagementEvents', 'mJSplitTestRunObservations'];
const NUMERIC = new Set(['HoldoutPct', 'HoldoutCount', 'AttributionWindowHours', 'MinSampleSizePerVariant', 'ConfidenceThreshold']);
const DATES = new Set(['StartedAt', 'EndedAt', '__mj_CreatedAt', '__mj_UpdatedAt']);

const RUN_OBS_ENTITY_INFO = new EntityInfo({
    ID: 'E0000000-0000-4000-8000-0000000000RO',
    Name: 'MJ: Split Test Run Observations',
    BaseView: 'vwSplitTestRunObservations',
    Fields: ['ID', 'SplitTestID', 'SplitTestVariantID', 'Status', 'SamplingDisposition'].map((Name) => ({
        Name,
        Type: Name.endsWith('ID') ? 'uniqueidentifier' : 'nvarchar',
        IsPrimaryKey: Name === 'ID',
        AllowsNull: Name !== 'ID',
        AllowUpdateAPI: Name !== 'ID',
    })),
    UserPermissions: { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
});

const SPLIT_TEST_ENTITY_INFO = new EntityInfo({
    ID: 'E0000000-0000-4000-8000-0000000000ST',
    Name: 'MJ: Split Tests',
    Fields: ['ID', ...DETAIL_FIELDS].map((Name) => ({
        Name,
        Type: Name.endsWith('ID') ? 'uniqueidentifier' : NUMERIC.has(Name) ? 'decimal' : DATES.has(Name) ? 'datetimeoffset' : 'nvarchar',
        IsPrimaryKey: Name === 'ID',
        AllowUpdateAPI: Name !== 'ID',
        AllowsNull: Name !== 'ID' && Name !== 'Name',
    })),
    RelatedEntities: [
        {
            EntityID: 'E0000000-0000-4000-8000-0000000000ST',
            RelatedEntityID: 'E0000000-0000-4000-8000-0000000000RO',
            RelatedEntity: 'MJ: Split Test Run Observations',
            RelatedEntityJoinField: 'SplitTestID',
            Type: 'One To Many',
        },
    ],
    UserPermissions: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
});

function variantID(key: string): string {
    return `SV000000-0000-4000-8000-0000000000${key}0`;
}

const VARIANTS: Partial<MJSplitTestVariantEntity>[] = ARM_KEYS.map((k, i) => ({
    ID: variantID(k), SplitTestID: TEST_ID, VariantKey: k, Name: `Variant ${k}`, IsControl: i === 0, IsHoldout: false, TrafficWeight: 1, AlphaPrior: null, BetaPrior: null,
}));
const GOALS: Partial<MJSplitTestGoalEntity>[] = [
    { ID: 'G1', SplitTestID: TEST_ID, Name: 'Form Submit', GoalRole: 'Primary', GoalKind: 'Engagement Event', Direction: 'Maximize', GuardrailKillThreshold: null, ConfigurationObject: { EventType: 'Form Submit', Channel: 'Web' } },
    { ID: 'G2', SplitTestID: TEST_ID, Name: 'Bounce rate', GoalRole: 'Guardrail', GoalKind: 'Engagement Event', Direction: 'Minimize', GuardrailKillThreshold: 0.65, ConfigurationObject: { EventType: 'Custom', Channel: 'Web' } },
];

/** 400 exposed visitors per arm over 10 days, conversions per {@link CONVERSIONS}, ~20% bounce. */
function buildWorld(): { Assignments: SplitTestAssignmentRow[]; Events: EngagementEventRow[] } {
    const assignments: SplitTestAssignmentRow[] = [];
    const events: EngagementEventRow[] = [];
    for (const key of ARM_KEYS) {
        for (let i = 0; i < 400; i++) {
            const vid = `VI0000${key}0-${String(i).padStart(4, '0')}-4000-8000-000000000000`;
            const exposed = new Date(START + (i % 10) * DAY);
            assignments.push({ ID: `AS-${vid}`, SplitTestID: TEST_ID, SplitTestVariantID: variantID(key), VisitorID: vid, PromotedFromVisitorID: null, SubjectKey: vid, AssignedAt: exposed, FirstExposedAt: exposed, ExposureCount: 1 });
            const ev = (type: EngagementEventRow['EventType'], offset: number): EngagementEventRow => ({
                ID: `${type}-${vid}`, VisitorID: vid, EventType: type, Channel: 'Web', SourceEntityID: null, SourceRecordID: null, SplitTestID: TEST_ID, SplitTestVariantID: variantID(key), IsMachineEvent: false, OccurredAt: new Date(exposed.getTime() + offset),
            });
            if (i < CONVERSIONS[key]) events.push(ev('Form Submit', 3_600_000));
            if (i % 5 === 0) events.push(ev('Custom', 60_000));
        }
    }
    return { Assignments: assignments, Events: events };
}

function createProvider(seen: RunViewParams[]): IMetadataProvider {
    const world = buildWorld();
    return Object.assign(
        CreateFakeProvider<object>({
            currentUser: { ID: 'user-1', Name: 'Ada Lovelace', Email: 'ada@example.com', UserRoles: [] },
            entities: [SPLIT_TEST_ENTITY_INFO, RUN_OBS_ENTITY_INFO],
            roles: [],
            entityByName: (name: string) => {
                if (name === 'MJ: Split Tests') return SPLIT_TEST_ENTITY_INFO;
                if (name === 'MJ: Split Test Run Observations') return RUN_OBS_ENTITY_INFO;
                return undefined;
            },
            runViewResults: (params: RunViewParams) => {
                seen.push(params);
                const forTest = typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(TEST_ID);
                if (!forTest) return [];
                switch (params.EntityName) {
                    case 'MJ: Split Test Variants': return VARIANTS;
                    case 'MJ: Split Test Goals': return GOALS;
                    case 'MJ: Split Test Assignments': return world.Assignments;
                    case 'MJ: Engagement Events': return world.Events;
                    default: return [];
                }
            },
        }),
        {
            Authorizations: [],
            Applications: [],
            GetRecordFavoriteStatus: vi.fn().mockResolvedValue(false),
            SetRecordFavoriteStatus: vi.fn().mockResolvedValue(true),
            GetRecordChanges: vi.fn().mockResolvedValue([]),
        },
    );
}

async function makeTest(saved = true): Promise<MJSplitTestEntity> {
    const record = new MJSplitTestEntity(SPLIT_TEST_ENTITY_INFO);
    if (!saved) {
        record.NewRecord();
        record.Name = 'Draft test';
        return record;
    }
    await record.LoadFromData({
        ID: TEST_ID, Name: 'Six-way hero test', Slug: 'six-way-hero', TargetKind: 'Page', PartitionStrategy: 'Thompson Sampling', AllocationMode: 'Adaptive',
        MinSampleSizePerVariant: 100, ConfidenceThreshold: 0.95, AttributionWindowHours: 168, Status: 'Running', StartedAt: new Date(START).toISOString(),
        EndedAt: null, WinnerVariantID: null, __mj_CreatedAt: new Date(START).toISOString(), __mj_UpdatedAt: new Date(START).toISOString(),
    });
    return record;
}

async function settle(fixture: ComponentFixture<MJSplitTestFormComponentExtended>): Promise<void> {
    for (let i = 0; i < 6; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        fixture.detectChanges();
        await fixture.whenStable();
    }
    fixture.detectChanges();
}

async function render(saved = true): Promise<{ host: HTMLElement; seen: RunViewParams[]; fixture: ComponentFixture<MJSplitTestFormComponentExtended>; globalProvider: IMetadataProvider; localProvider: IMetadataProvider }> {
    const seen: RunViewParams[] = [];
    const localProvider = createProvider(seen);
    const globalProvider = createProvider([]);
    vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(globalProvider);
    await TestBed.configureTestingModule({
        imports: [NoopAnimationsModule, MemberJunctionCoreEntityFormsModule],
        providers: [
            { provide: SharedService, useValue: { CreateSimpleNotification: vi.fn(), OpenEntityRecord: vi.fn() } },
            { provide: MJConfirmService, useValue: { confirm: vi.fn() } },
        ],
    })
        // The related grids size themselves from live layout, which jsdom settles only after the first
        // check (a dev-mode NG0100 unrelated to this form); their own specs cover them, so render them empty.
        .overrideComponent(ExplorerEntityDataGridComponent, { set: { template: '', host: {} } })
        .compileComponents();
    const fixture = TestBed.createComponent(MJSplitTestFormComponentExtended);
    fixture.componentInstance.record = await makeTest(saved);
    fixture.componentInstance.EditMode = false;
    Object.defineProperty(fixture.componentInstance, 'ProviderToUse', { value: localProvider, configurable: true });
    await settle(fixture);
    return { host: fixture.nativeElement as HTMLElement, seen, fixture, globalProvider, localProvider };
}

function seriesOf(host: HTMLElement, selector: string): string[] {
    return Array.from(host.querySelectorAll(selector)).map((el) => el.getAttribute('data-series') ?? '');
}

function group(Key: string): FormChromeGroup {
    return { Key, Title: Key, Icon: 'fa-solid fa-folder', IsMore: false, IsLead: false, SectionKeys: [Key] };
}

describe('MJSplitTestFormComponentExtended — registration & policy', () => {
    it('registers the form (priority 100) and the policy with ClassFactory', () => {
        LoadMJSplitTestFormComponentExtended();
        const formReg = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseFormComponent).find((r) => r.SubClass === MJSplitTestFormComponentExtended);
        expect(formReg?.Key).toBe('MJ: Split Tests');
        expect(formReg?.Priority).toBe(100);
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseFormComponent, 'MJ: Split Tests')?.SubClass).toBe(MJSplitTestFormComponentExtended);
        const policyReg = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseFormPolicy).find((r) => r.SubClass === MJSplitTestFormPolicy);
        expect(policyReg?.Metadata).toMatchObject({ entity: 'MJ: Split Tests' });
    });

    it('makes Analytics & Results the lead group, first on the rail', () => {
        const spec: FormChromeSpec = { Layout: 'left-nav', RelatedRoles: new Map(), MoreSectionKeys: [], Groups: [group('details'), group('mJSplitTestVariants'), group('testAnalytics')] };
        const decorated = new MJSplitTestFormPolicy().DecorateChrome(spec, {} as FormChromeContext);
        expect(decorated.Groups.map((g) => g.Key)).toEqual(['testAnalytics', 'details', 'mJSplitTestVariants']);
        expect(decorated.Groups[0].IsLead).toBe(true);
    });
});

describe('MJSplitTestFormComponentExtended (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        TestBed.resetTestingModule();
    });

    it('auto-loads and renders a 6-arm test across table, charts, legend and guardrails with distinct series', async () => {
        const { host, seen } = await render();
        const widget = host.querySelector('mj-collapsible-panel [data-testid="st-form-analytics"] mj-split-test-analytics');
        expect(widget).not.toBeNull();
        const distinct = ['0', '1', '2', '3', '4', '5'];
        const rows = Array.from(host.querySelectorAll('[data-testid="st-variant-row"]'));
        expect(rows).toHaveLength(6);
        expect(rows.map((r) => r.querySelector('.st-key')?.textContent?.trim())).toEqual([...ARM_KEYS]);
        expect(seriesOf(host, '[data-testid="st-variant-row"] .st-key')).toEqual(distinct);
        expect(seriesOf(host, '[data-testid="st-line-chart"] path.st-line')).toEqual(distinct);
        expect(seriesOf(host, '[data-testid="st-legend-item"] .st-legend-swatch')).toEqual(distinct);
        expect(seriesOf(host, '[data-testid="st-interval-chart"] circle.st-dot')).toEqual(distinct);
        expect(seriesOf(host, '[data-testid="st-interval-chart"] line.st-whisker')).toEqual(distinct);
        expect(host.querySelectorAll('[data-testid="st-interval-chart"] line.st-whisker-cap')).toHaveLength(12);
        const labelYs = Array.from(host.querySelectorAll('[data-testid="st-end-label"]')).map((l) => Number(l.getAttribute('y'))).sort((a, b) => a - b);
        expect(labelYs).toHaveLength(6);
        for (let i = 1; i < labelYs.length; i++) {
            expect(labelYs[i] - labelYs[i - 1]).toBeGreaterThanOrEqual(14 - 1e-6);
        }
        expect(host.querySelector('[data-testid="st-kpi-prob-label"]')?.textContent?.trim()).toBe('P(F beats A)');
        expect(host.querySelector('[data-testid="st-kpi-assigned"]')?.textContent?.trim()).toBe('2,400');
        expect(host.querySelector('[data-testid="st-kpi-guardrails"]')?.textContent).toContain('Healthy');
        expect(Array.from(host.querySelectorAll('[data-testid="st-guardrail-arm"]')).map((a) => a.textContent?.trim().split(' ')[0])).toEqual([...ARM_KEYS]);
        const entities = seen.map((p) => p.EntityName);
        expect(entities).toEqual(expect.arrayContaining(['MJ: Split Test Variants', 'MJ: Split Test Goals', 'MJ: Split Test Snapshots', 'MJ: Split Test Assignments', 'MJ: Engagement Events']));
    });

    it('keeps all 25 Details fields, the 7 related sections and the panel slots', async () => {
        const { host } = await render();
        const fieldNames = Array.from(host.querySelectorAll('mj-collapsible-panel[SectionKey="details"] mj-form-field, mj-collapsible-panel[sectionkey="details"] mj-form-field'))
            .map((f) => f.getAttribute('FieldName') ?? f.getAttribute('fieldname'));
        expect(fieldNames).toEqual(DETAIL_FIELDS);
        const ownKeys = ['testAnalytics', 'details', ...RELATED_SECTIONS];
        const sectionKeys = Array.from(host.querySelectorAll('mj-collapsible-panel'))
            .map((p) => p.getAttribute('SectionKey') ?? p.getAttribute('sectionkey'))
            .filter((k): k is string => !!k && ownKeys.includes(k));
        expect(sectionKeys).toEqual(ownKeys);
        const formSlots = ['before-fields', 'after-fields', 'after-related'];
        const slots = Array.from(host.querySelectorAll('mj-form-panel-slot')).map((s) => s.getAttribute('Slot') ?? s.getAttribute('slot')).filter((s) => formSlots.includes(s ?? ''));
        expect(slots).toEqual(formSlots);
        const obsPanel = host.querySelector('mj-collapsible-panel[SectionKey="mJSplitTestRunObservations"], mj-collapsible-panel[sectionkey="mJSplitTestRunObservations"]');
        const obsGridEl = obsPanel?.querySelector('mj-explorer-entity-data-grid');
        expect(obsGridEl).not.toBeNull();
        expect(obsPanel?.querySelector('[data-testid="st-form-run-observations"]')).not.toBeNull();
    });

    it('forwards the local ProviderToUse (distinct from global) and SplitTestID filter to the read-only Run Observations grid', async () => {
        const { fixture, globalProvider, localProvider } = await render();
        expect(localProvider).not.toBe(globalProvider);
        const obsDe = fixture.debugElement.query((de) => de.nativeElement.matches?.('[data-testid="st-form-run-observations"] mj-explorer-entity-data-grid'));
        expect(obsDe).not.toBeNull();
        const instance = obsDe.componentInstance as ExplorerEntityDataGridComponent;
        expect(instance.Provider).toBe(localProvider);
        expect(instance.Provider).not.toBe(globalProvider);
        expect(instance.Params?.EntityName).toBe('MJ: Split Test Run Observations');
        expect(instance.Params?.ExtraFilter).toContain(TEST_ID);
        expect(instance.ShowNewButton).toBe(false);
        expect(instance.ShowDeleteButton).toBe(false);
        expect(instance.ShowMergeButton).toBe(false);
        expect(instance.ShowDuplicateSearchButton).toBe(false);
    });

    it('shows an empty state for an unsaved test and never loads analytics rows', async () => {
        const { host, seen } = await render(false);
        expect(host.querySelector('[data-testid="st-form-unsaved"]')).not.toBeNull();
        expect(host.querySelector('mj-split-test-analytics')).toBeNull();
        expect(seen.filter((p) => p.EntityName?.startsWith('MJ: Split Test') || p.EntityName === 'MJ: Engagement Events')).toEqual([]);
    });

    it('reloads the analytics after RecordRefreshed and RecordSaved', async () => {
        const { fixture, seen } = await render();
        const variantLoads = (): number => seen.filter((p) => p.EntityName === 'MJ: Split Test Variants').length;
        const initial = variantLoads();
        expect(initial).toBe(1);
        const form = fixture.componentInstance;

        form.RecordRefreshed.emit({ EntityName: 'MJ: Split Tests', Record: form.record });
        await settle(fixture);
        expect(form.AnalyticsRefreshToken).toBe(1);
        expect(variantLoads()).toBe(initial + 1);

        form.RecordSaved.emit({ EntityName: 'MJ: Split Tests', RecordId: TEST_ID, Result: { Success: true } });
        await settle(fixture);
        expect(form.AnalyticsRefreshToken).toBe(2);
        expect(variantLoads()).toBe(initial + 2);
        expect(fixture.nativeElement.querySelectorAll('[data-testid="st-variant-row"]')).toHaveLength(6);
    });

    it('does not double-load on the first save of a new test (the widget mounts and loads itself)', async () => {
        const { fixture } = await render(false);
        const form = fixture.componentInstance;
        form.RecordSaved.emit({ EntityName: 'MJ: Split Tests', RecordId: TEST_ID, Result: { Success: true } });
        await settle(fixture);
        expect(form.AnalyticsRefreshToken).toBe(0);
    });
});
