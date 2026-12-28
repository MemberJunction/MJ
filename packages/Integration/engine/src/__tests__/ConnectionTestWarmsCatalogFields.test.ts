/**
 * Cold-start discovery warms per-connection catalog fields before ConnectionTest (#6953).
 *
 * After a restart, a connection that already has rows in `CompanyIntegrationObject` and
 * `CompanyIntegrationObjectField` enters discovery via `IntegrationConnectorCreationPipeline.Run`.
 * `LoadCatalogScope` loads objects and dependency edges, NOT field rows. When the connector's
 * `TestConnection` calls `GetCachedFields` for one of those per-connection objects, an unwarmed
 * cache falls through to the resident shared index and returns `[]`, causing `ConnectionTest` to
 * fail before contacting the external system.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UserInfo } from '@memberjunction/core';
import type { MJCompanyIntegrationEntity } from '@memberjunction/core-entities';
import type { IntegrationRunResult, SyncWarning } from '@memberjunction/integration-progress-artifacts';
import {
    CATALOG_FIELD_COLUMNS,
    CATALOG_OBJECT_COLUMNS,
    ENTITY_COMPANY_INTEGRATION_OBJECTS,
    ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS,
    IntegrationEngineBase,
} from '@memberjunction/integration-engine-base';
import type {
    ConnectionTestResult,
    FetchBatchResult,
    FetchContext,
} from '../BaseIntegrationConnector.js';
import type { PaginationState, PaginationType, RESTAuthContext, RESTResponse } from '../BaseRESTIntegrationConnector.js';

interface CapturedParams {
    EntityName: string;
    ExtraFilter?: string;
    ResultType?: string;
    Fields?: string[];
    BypassCache?: boolean;
    IgnoreMaxRows?: boolean;
}

interface MockRunViewResult {
    Success: boolean;
    Results?: unknown[];
    ErrorMessage?: string;
}

const runViewCalls: CapturedParams[] = [];
let objectsByConnection: Record<string, Array<Record<string, unknown>>> = {};
let fieldsByObject: Record<string, Array<Record<string, unknown>>> = {};
let fieldReadError: string | null = null;
let failFieldReadForObjectID: string | null = null;
let fieldReadGateForObjectID: { objectID: string; promise: Promise<void>; onEntered?: () => void } | null = null;
let generatedRowCounter = 0;

interface MockRow {
    Fields: Array<{ Name: string }>;
    LatestResult: { CompleteMessage: string };
    Get: (col: string) => unknown;
    Set: (col: string, val: unknown) => void;
    NewRecord: () => void;
    Save: () => Promise<boolean>;
    Delete: () => Promise<boolean>;
}

function makeRecord(columns: readonly string[], values: Record<string, unknown>): Record<string, unknown> {
    const all: Record<string, unknown> = {};
    for (const c of columns) all[c] = null;
    Object.assign(all, values);
    return all;
}

function hydrateRow(
    columns: readonly string[],
    snapshot: Record<string, unknown>,
    entityKind: 'object' | 'field',
): MockRow {
    // Separate copy per entity instance — matches real DB semantics where CatalogScope's cached
    // BaseEntity rows and CatalogWriter's saveable entity instances are distinct objects.
    const state: Record<string, unknown> = makeRecord(columns, snapshot);
    return {
        Fields: columns.map(Name => ({ Name })),
        LatestResult: { CompleteMessage: '' },
        Get: (col: string) => state[col],
        Set: (col: string, val: unknown) => {
            state[col] = val;
        },
        NewRecord: () => {
            for (const c of columns) state[c] = null;
        },
        Save: async () => {
            if (!state.ID) {
                generatedRowCounter++;
                state.ID = `99999999-0000-0000-0000-${String(generatedRowCounter).padStart(12, '0')}`;
            }
            const persisted = { ...state };
            if (entityKind === 'object') {
                const ciID = String(state.CompanyIntegrationID ?? '');
                const list = (objectsByConnection[ciID] ??= []);
                const idx = list.findIndex(r => String(r.ID).toLowerCase() === String(state.ID).toLowerCase());
                if (idx >= 0) list[idx] = persisted;
                else list.push(persisted);
            } else {
                const objID = String(state.CompanyIntegrationObjectID ?? '');
                const list = (fieldsByObject[objID] ??= []);
                const idx = list.findIndex(r => String(r.ID).toLowerCase() === String(state.ID).toLowerCase());
                if (idx >= 0) list[idx] = persisted;
                else list.push(persisted);
            }
            return true;
        },
        Delete: async () => {
            if (entityKind === 'object') {
                const ciID = String(state.CompanyIntegrationID ?? '');
                const list = objectsByConnection[ciID];
                if (list) {
                    const idx = list.findIndex(r => String(r.ID).toLowerCase() === String(state.ID).toLowerCase());
                    if (idx >= 0) list.splice(idx, 1);
                }
            } else {
                const objID = String(state.CompanyIntegrationObjectID ?? '');
                const list = fieldsByObject[objID];
                if (list) {
                    const idx = list.findIndex(r => String(r.ID).toLowerCase() === String(state.ID).toLowerCase());
                    if (idx >= 0) list.splice(idx, 1);
                }
            }
            return true;
        },
    };
}

function parseObjectIDsFromFilter(filter: string): string[] {
    const inMatch = /CompanyIntegrationObjectID IN \(([^)]+)\)/.exec(filter);
    if (inMatch) {
        return [...inMatch[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
    }
    const eqMatch = /CompanyIntegrationObjectID = '([^']+)'/.exec(filter);
    return eqMatch ? [eqMatch[1]] : [];
}

function answerRunView(p: CapturedParams): MockRunViewResult {
    runViewCalls.push(p);
    if (p.EntityName === 'MJ: Company Integrations') {
        const ci = /ID='([^']+)'/.exec(p.ExtraFilter ?? '')?.[1] ?? '';
        return { Success: true, Results: ci ? [{ ID: ci }] : [] };
    }
    if (p.EntityName === ENTITY_COMPANY_INTEGRATION_OBJECTS) {
        const ci = /CompanyIntegrationID = '([^']+)'/.exec(p.ExtraFilter ?? '')?.[1] ?? '';
        const rows = (objectsByConnection[ci] ?? []).map(r => hydrateRow(CATALOG_OBJECT_COLUMNS, r, 'object'));
        return { Success: true, Results: rows };
    }
    if (p.EntityName === ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS) {
        if (p.ResultType === 'simple') {
            if (p.Fields?.includes('IsPrimaryKey')) {
                const ids = parseObjectIDsFromFilter(p.ExtraFilter ?? '');
                const rows: Array<Record<string, unknown>> = [];
                for (const id of ids) {
                    for (const f of fieldsByObject[id] ?? []) {
                        rows.push({
                            CompanyIntegrationObjectID: f.CompanyIntegrationObjectID,
                            IsPrimaryKey: f.IsPrimaryKey,
                        });
                    }
                }
                return { Success: true, Results: rows };
            }
            return { Success: true, Results: [] };
        }
        if (fieldReadError) {
            return { Success: false, ErrorMessage: fieldReadError };
        }
        const ids = parseObjectIDsFromFilter(p.ExtraFilter ?? '');
        if (failFieldReadForObjectID && ids.includes(failFieldReadForObjectID)) {
            return { Success: false, ErrorMessage: `simulated batch failure on ${failFieldReadForObjectID}` };
        }
        const rows: MockRow[] = [];
        for (const id of ids) {
            for (const r of fieldsByObject[id] ?? []) {
                rows.push(hydrateRow(CATALOG_FIELD_COLUMNS, r, 'field'));
            }
        }
        return { Success: true, Results: rows };
    }
    return { Success: true, Results: [] };
}

vi.mock('@memberjunction/core', async (orig) => {
    const actual = await orig<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: () => {},
        RunView: class {
            async RunView(p: CapturedParams): Promise<MockRunViewResult> {
                if (
                    fieldReadGateForObjectID
                    && p.EntityName === ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS
                    && p.ResultType !== 'simple'
                ) {
                    const ids = parseObjectIDsFromFilter(p.ExtraFilter ?? '');
                    if (ids.includes(fieldReadGateForObjectID.objectID)) {
                        const gate = fieldReadGateForObjectID;
                        gate.onEntered?.();
                        await gate.promise;
                    }
                }
                return answerRunView(p);
            }
        },
        Metadata: class {
            static get Provider() {
                return {
                    EntityByName: (n: string) => ({ Name: n }),
                    GetEntityObject: async (entityName: string) => {
                        if (entityName === ENTITY_COMPANY_INTEGRATION_OBJECTS) {
                            return hydrateRow(CATALOG_OBJECT_COLUMNS, {}, 'object');
                        }
                        if (entityName === ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS) {
                            return hydrateRow(CATALOG_FIELD_COLUMNS, {}, 'field');
                        }
                        return null;
                    },
                };
            }
        },
    };
});

const { IntegrationConnectorCreationPipeline } = await import('../IntegrationConnectorCreationPipeline.js');
const { BaseRESTIntegrationConnector } = await import('../BaseRESTIntegrationConnector.js');
const {
    CatalogFieldCacheStats,
    EvictCatalogScope,
    FIELD_ROW_BUDGET,
    RefreshCatalogScope,
    UnpinCatalogObjects,
    WarmCatalogObject,
    WarmCatalogObjects,
    WithCatalogScope,
} = await import('../CatalogScope.js');
const { Metadata: MockedMetadata } = await import('@memberjunction/core');

const INTEGRATION_ID = 'AAAAAAAA-1111-2222-3333-444444444444';
const CI_ID = 'CCCCCCCC-0000-0000-0000-000000006953';
const OTHER_CI_ID = 'CCCCCCCC-0000-0000-0000-000000009999';
const OBJ_MEMBERS = 'BBBBBBBB-0000-0000-0000-000000000001';
const OBJ_INDIVIDUAL = 'BBBBBBBB-0000-0000-0000-000000000002';
const OBJ_ORDERS = 'BBBBBBBB-0000-0000-0000-000000000003';
const SHARED_OBJ_ID = 'DDDDDDDD-0000-0000-0000-000000000001';
const USER = { ID: 'u-6953', Name: 'tester' } as unknown as UserInfo;

type MockRecord = Record<string, unknown>;

function makeObjectRow(
    id: string,
    ciID: string,
    name: string,
    sequence: number,
    metadataSource: 'Declared' | 'Discovered' | 'Custom' = 'Declared',
    extra: MockRecord = {},
): MockRecord {
    return makeRecord(CATALOG_OBJECT_COLUMNS, {
        ID: id,
        CompanyIntegrationID: ciID,
        IntegrationID: INTEGRATION_ID,
        Name: name,
        Status: 'Active',
        Sequence: sequence,
        MetadataSource: metadataSource,
        APIPath: `/${name.toLowerCase()}`,
        ...extra,
    });
}

function makeFieldRow(
    id: string,
    objectID: string,
    name: string,
    sequence: number,
    status: 'Active' | 'Disabled' = 'Active',
    extra: MockRecord = {},
): MockRecord {
    return makeRecord(CATALOG_FIELD_COLUMNS, {
        ID: id,
        CompanyIntegrationObjectID: objectID,
        Name: name,
        Type: 'nvarchar',
        Status: status,
        Sequence: sequence,
        IsPrimaryKey: sequence === 1,
        MetadataSource: 'Declared',
        ...extra,
    });
}

function makeBulkFieldRows(objectID: string, count: number): MockRecord[] {
    return Array.from({ length: count }, (_, idx) =>
        makeFieldRow(`${objectID}-f-${idx}`, objectID, `col_${idx}`, idx + 1)
    );
}

/**
 * Concrete REST connector whose TestConnection mirrors a metadata-driven connector (e.g. SOQL /
 * SOAP / query-based REST): it looks up a target object via GetCachedObject and reads its active
 * columns via GetCachedFields before issuing a probe query.
 */
class FieldProbingRESTConnector extends BaseRESTIntegrationConnector {
    public ObservedColumns: string[] = [];
    public ObservedPinnedDuringTest = 0;
    public ExternalProbeReached = false;
    private readonly probeObjectName: string;
    private readonly failMode: 'none' | 'return-false' | 'throw';

    constructor(probeObjectName: string, failMode: 'none' | 'return-false' | 'throw' = 'none') {
        super();
        this.probeObjectName = probeObjectName;
        this.failMode = failMode;
    }

    public async TestConnection(
        companyIntegration: MJCompanyIntegrationEntity,
        _contextUser: UserInfo,
    ): Promise<ConnectionTestResult> {
        const obj = this.GetCachedObject(companyIntegration.IntegrationID, this.probeObjectName);
        const fields = this.GetCachedFields(obj.ID);
        this.ObservedColumns = fields.map(f => f.Name);
        this.ObservedPinnedDuringTest = CatalogFieldCacheStats().Pinned;

        if (fields.length === 0) {
            return {
                Success: false,
                Message: `No columns available to query "${this.probeObjectName}"`,
            };
        }

        this.ExternalProbeReached = true;
        if (this.failMode === 'return-false') {
            return { Success: false, Message: 'Simulated vendor rejection' };
        }
        if (this.failMode === 'throw') {
            throw new Error('Simulated socket error');
        }
        return { Success: true, Message: `Queried ${fields.length} column(s) from ${this.probeObjectName}` };
    }

    // IntrospectSchema stops the test right after ConnectionTest succeeds so the test stays
    // strictly focused on stageConnectionTest without needing full Persist/PKClassify mocks.
    public override async IntrospectSchema(): Promise<never> {
        throw new Error('STOP_AFTER_CONNECTION_TEST');
    }

    protected async Authenticate(): Promise<RESTAuthContext> { return {}; }
    protected BuildHeaders(): Record<string, string> { return {}; }
    protected async MakeHTTPRequest(): Promise<RESTResponse> { return { Status: 200, Body: [], Headers: {} }; }
    protected NormalizeResponse(): Record<string, unknown>[] { return []; }
    protected ExtractPaginationInfo(_b: unknown, _t: PaginationType): PaginationState { return { HasMore: false }; }
    protected GetBaseURL(): string { return 'https://example.test'; }
    public override async FetchChanges(_ctx: FetchContext): Promise<FetchBatchResult> { return { Records: [], HasMore: false }; }
}

function clearPipelineCaches(): void {
    const cls = IntegrationConnectorCreationPipeline as unknown as {
        inFlightRuns: Map<string, unknown>;
        recentRuns: Map<string, unknown>;
    };
    cls.inFlightRuns.clear();
    cls.recentRuns.clear();
}

function fieldWarmQueries(): CapturedParams[] {
    return runViewCalls.filter(
        c => c.EntityName === ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS
            && c.ResultType !== 'simple'
            && Array.isArray(c.Fields)
    );
}

function readRunWarnings(rootDir: string, runID: string): SyncWarning[] {
    const raw = readFileSync(join(rootDir, runID, 'result.json'), 'utf-8');
    const parsed = JSON.parse(raw) as IntegrationRunResult;
    return parsed.warnings ?? [];
}

describe('cold-start discovery warms per-connection catalog fields before ConnectionTest (#6953)', () => {
    let rootDir: string;

    beforeEach(() => {
        rootDir = mkdtempSync(join(tmpdir(), 'mj-6953-'));
        clearPipelineCaches();
        EvictCatalogScope();
        runViewCalls.length = 0;
        objectsByConnection = {};
        fieldsByObject = {};
        fieldReadError = null;
        failFieldReadForObjectID = null;
        fieldReadGateForObjectID = null;
        generatedRowCounter = 0;
        vi.spyOn(IntegrationEngineBase.Instance, 'ProviderToUse', 'get').mockImplementation(
            () => MockedMetadata.Provider as never
        );
        IntegrationEngineBase.Instance.SeedForTesting({
            IntegrationObjects: [
                { ID: SHARED_OBJ_ID, IntegrationID: INTEGRATION_ID, Name: 'Individual', Status: 'Active', Sequence: 1 },
            ] as never,
            IntegrationObjectFields: [
                { ID: 'sf-1', IntegrationObjectID: SHARED_OBJ_ID, Name: 'SharedID', Status: 'Active', Sequence: 1 },
            ] as never,
            CompanyIntegrationObjects: [],
            CompanyIntegrationObjectFields: [],
        });
    });

    afterEach(() => {
        rmSync(rootDir, { recursive: true, force: true });
        clearPipelineCaches();
        EvictCatalogScope();
    });

    function runPipeline(connector: FieldProbingRESTConnector, ciID = CI_ID) {
        return new IntegrationConnectorCreationPipeline().Run({
            Connector: connector,
            CompanyIntegration: {
                ID: ciID,
                IntegrationID: INTEGRATION_ID,
                Integration: 'SyntheticConnector',
            } as unknown as MJCompanyIntegrationEntity,
            ContextUser: USER,
            ArtifactRootDir: rootDir,
            ConsoleMirror: false,
        });
    }

    it('warms cold per-connection fields so GetCachedFields returns active columns and ConnectionTest succeeds', async () => {
        objectsByConnection[CI_ID] = [
            makeObjectRow(OBJ_MEMBERS, CI_ID, 'Members', 1, 'Declared'),
            makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 2, 'Declared'),
            makeObjectRow(OBJ_ORDERS, CI_ID, 'Orders', 3, 'Discovered'),
        ];
        fieldsByObject[OBJ_MEMBERS] = [
            makeFieldRow('m-1', OBJ_MEMBERS, 'MemberKey', 1),
        ];
        fieldsByObject[OBJ_INDIVIDUAL] = [
            makeFieldRow('i-2', OBJ_INDIVIDUAL, 'Email', 2),
            makeFieldRow('i-1', OBJ_INDIVIDUAL, 'IndividualKey', 1),
            makeFieldRow('i-3', OBJ_INDIVIDUAL, 'InactiveCol', 3, 'Disabled'),
        ];
        fieldsByObject[OBJ_ORDERS] = [
            makeFieldRow('o-1', OBJ_ORDERS, 'OrderKey', 1),
        ];

        const connector = new FieldProbingRESTConnector('Individual');
        const result = await runPipeline(connector);

        // ConnectionTest succeeded and execution moved past it into IntrospectSchema
        expect(result.FailureMessage).toContain('STOP_AFTER_CONNECTION_TEST');
        expect(connector.ExternalProbeReached).toBe(true);
        expect(connector.ObservedColumns).toEqual(['IndividualKey', 'Email']);
        expect(connector.ObservedPinnedDuringTest).toBeGreaterThan(0);

        // Batched into 1 query for all 3 objects (no N+1 queries)
        expect(fieldWarmQueries()).toHaveLength(1);
        expect(fieldWarmQueries()[0].IgnoreMaxRows).toBe(true);
        expect(fieldWarmQueries()[0].BypassCache).toBe(true);

        // All pins released and cold-loaded rows dropped after ConnectionTest completes
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 0, Rows: 0, Pinned: 0 });
        // All active objects were warmed within budget — no partial-warm warning
        expect(readRunWarnings(rootDir, result.RunID)).toEqual([]);
    });

    it('prioritizes lowest-Sequence and Declared objects and stops warming at FIELD_ROW_BUDGET on wide catalogs', async () => {
        // 50 objects × 600 fields = 30,000 rows (> FIELD_ROW_BUDGET of 10,000).
        // Put the Declared probe object at Sequence 999 so priority ordering is proven.
        const objects: MockRecord[] = [];
        for (let i = 1; i <= 49; i++) {
            const id = `BBBBBBBB-0000-0000-0000-${String(i).padStart(12, '0')}`;
            objects.push(makeObjectRow(id, CI_ID, `Discovered_${i}`, i, 'Discovered'));
            fieldsByObject[id] = makeBulkFieldRows(id, 600);
        }
        const declaredID = 'BBBBBBBB-0000-0000-0000-000000000999';
        objects.push(makeObjectRow(declaredID, CI_ID, 'Individual', 999, 'Declared'));
        fieldsByObject[declaredID] = makeBulkFieldRows(declaredID, 600);
        objectsByConnection[CI_ID] = objects;

        const connector = new FieldProbingRESTConnector('Individual');
        const result = await runPipeline(connector);

        expect(result.FailureMessage).toContain('STOP_AFTER_CONNECTION_TEST');
        expect(connector.ExternalProbeReached).toBe(true);
        expect(connector.ObservedColumns).toHaveLength(600);

        // Stopped at budget — did NOT load all 50 objects (would take 3+ batches / 30,000 rows)
        expect(fieldWarmQueries()).toHaveLength(1);
        // After unpin in finally, cache evicts back down within FIELD_ROW_BUDGET
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
        expect(CatalogFieldCacheStats().Rows).toBeLessThanOrEqual(FIELD_ROW_BUDGET);

        // Emits a structured warning naming how many objects were left cold past the row budget
        const warnings = readRunWarnings(rootDir, result.RunID);
        const partialWarn = warnings.find(w => w.code === 'CONNECTION_TEST_CATALOG_FIELDS_PARTIAL_WARM');
        expect(partialWarn).toBeDefined();
        expect(partialWarn?.stage).toBe('ConnectionTest');
        expect(partialWarn?.message).toContain('30 object(s) were left cold');
        expect(partialWarn?.data).toEqual({
            warmedCount: 20,
            coldCount: 30,
            totalActiveObjects: 50,
            fieldRowBudget: FIELD_ROW_BUDGET,
        });
    });

    it('emits a partial-warm diagnostic warning when TestConnection probes a Custom/Discovered object left cold past the budget', async () => {
        // 50 objects × 600 fields = 30,000 rows (> FIELD_ROW_BUDGET of 10,000).
        // Sequence 1..49 are Discovered and Sequence 50 is Custom, so CustomLateObject falls past
        // the first batch cutoff and remains cold.
        const objects: MockRecord[] = [];
        for (let i = 1; i <= 49; i++) {
            const id = `BBBBBBBB-0000-0000-0000-${String(i).padStart(12, '0')}`;
            objects.push(makeObjectRow(id, CI_ID, `Discovered_${i}`, i, 'Discovered'));
            fieldsByObject[id] = makeBulkFieldRows(id, 600);
        }
        const customID = 'BBBBBBBB-0000-0000-0000-000000000050';
        objects.push(makeObjectRow(customID, CI_ID, 'CustomLateObject', 50, 'Custom'));
        fieldsByObject[customID] = makeBulkFieldRows(customID, 600);
        objectsByConnection[CI_ID] = objects;

        const connector = new FieldProbingRESTConnector('CustomLateObject');
        const result = await runPipeline(connector);

        expect(result.Success).toBe(false);
        expect(result.FailureMessage).toContain('No columns available to query "CustomLateObject"');
        expect(connector.ObservedColumns).toEqual([]);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);

        // The run artifact carries the warning naming the 30 cold objects so the failure is diagnosable
        const warnings = readRunWarnings(rootDir, result.RunID);
        const partialWarn = warnings.find(w => w.code === 'CONNECTION_TEST_CATALOG_FIELDS_PARTIAL_WARM');
        expect(partialWarn).toBeDefined();
        expect(partialWarn?.stage).toBe('ConnectionTest');
        expect(partialWarn?.message).toContain('30 object(s) were left cold');
        expect(partialWarn?.data).toEqual({
            warmedCount: 20,
            coldCount: 30,
            totalActiveObjects: 50,
            fieldRowBudget: FIELD_ROW_BUDGET,
        });
    });

    it('warms cleanly even when another connection previously filled the cache to FIELD_ROW_BUDGET', async () => {
        const otherObjID = 'EEEEEEEE-0000-0000-0000-000000000001';
        objectsByConnection[OTHER_CI_ID] = [makeObjectRow(otherObjID, OTHER_CI_ID, 'OtherBig', 1, 'Declared')];
        fieldsByObject[otherObjID] = makeBulkFieldRows(otherObjID, FIELD_ROW_BUDGET);

        // Warm and release another connection's rows so unpinned rows sit at FIELD_ROW_BUDGET.
        await WithCatalogScope(OTHER_CI_ID, async () => {
            await WarmCatalogObject(otherObjID, USER);
            UnpinCatalogObjects([otherObjID]);
        }, USER);
        expect(CatalogFieldCacheStats().Rows).toBe(FIELD_ROW_BUDGET);
        runViewCalls.length = 0;

        objectsByConnection[CI_ID] = [makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 1, 'Declared')];
        fieldsByObject[OBJ_INDIVIDUAL] = [makeFieldRow('i-1', OBJ_INDIVIDUAL, 'IndividualKey', 1)];

        const connector = new FieldProbingRESTConnector('Individual');
        const result = await runPipeline(connector);

        expect(result.FailureMessage).toContain('STOP_AFTER_CONNECTION_TEST');
        expect(connector.ObservedColumns).toEqual(['IndividualKey']);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
    });

    it('issues zero field-warming queries when the connection has no per-connection catalog yet', async () => {
        objectsByConnection[CI_ID] = [];

        const connector = new FieldProbingRESTConnector('Individual');
        const result = await runPipeline(connector);

        expect(result.FailureMessage).toContain('STOP_AFTER_CONNECTION_TEST');
        expect(connector.ObservedColumns).toEqual(['SharedID']);
        expect(fieldWarmQueries()).toHaveLength(0);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
    });

    it('releases pins when TestConnection returns Success=false or throws', async () => {
        const ciFalse = 'CCCCCCCC-0000-0000-0000-000000006954';
        const ciThrow = 'CCCCCCCC-0000-0000-0000-000000006955';
        objectsByConnection[ciFalse] = [makeObjectRow(OBJ_INDIVIDUAL, ciFalse, 'Individual', 1, 'Declared')];
        objectsByConnection[ciThrow] = [makeObjectRow(OBJ_INDIVIDUAL, ciThrow, 'Individual', 1, 'Declared')];
        fieldsByObject[OBJ_INDIVIDUAL] = [makeFieldRow('i-1', OBJ_INDIVIDUAL, 'IndividualKey', 1)];

        const falseConnector = new FieldProbingRESTConnector('Individual', 'return-false');
        const falseResult = await runPipeline(falseConnector, ciFalse);
        expect(falseResult.Success).toBe(false);
        expect(falseResult.FailureMessage).toContain('Simulated vendor rejection');
        expect(falseConnector.ObservedColumns).toEqual(['IndividualKey']);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);

        const throwConnector = new FieldProbingRESTConnector('Individual', 'throw');
        const throwResult = await runPipeline(throwConnector, ciThrow);
        expect(throwResult.Success).toBe(false);
        expect(throwResult.FailureMessage).toContain('Simulated socket error');
        expect(throwConnector.ObservedColumns).toEqual(['IndividualKey']);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
    });

    it('fails the run cleanly and leaks zero pins when the per-connection field read fails', async () => {
        objectsByConnection[CI_ID] = [makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 1, 'Declared')];
        fieldReadError = 'permission denied for CompanyIntegrationObjectField';

        const connector = new FieldProbingRESTConnector('Individual');
        const result = await runPipeline(connector);

        expect(result.Success).toBe(false);
        expect(result.FailureMessage).toContain('permission denied for CompanyIntegrationObjectField');
        expect(connector.ExternalProbeReached).toBe(false);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
    });

    it('warms objects declared by GetConnectionTestObjectNames on a wide catalog past FIELD_ROW_BUDGET without partial-warm warning', async () => {
        const objects: MockRecord[] = [];
        for (let i = 1; i <= 49; i++) {
            const id = `BBBBBBBB-0000-0000-0000-${String(i).padStart(12, '0')}`;
            objects.push(makeObjectRow(id, CI_ID, `Discovered_${i}`, i, 'Discovered'));
            fieldsByObject[id] = makeBulkFieldRows(id, 600);
        }
        const customID = 'BBBBBBBB-0000-0000-0000-000000000050';
        objects.push(makeObjectRow(customID, CI_ID, 'CustomLateObject', 50, 'Custom'));
        fieldsByObject[customID] = makeBulkFieldRows(customID, 600);
        objectsByConnection[CI_ID] = objects;

        let hookSawCatalogNames: string[] = [];
        class HookedProbeConnector extends FieldProbingRESTConnector {
            public override async GetConnectionTestObjectNames(
                companyIntegration: MJCompanyIntegrationEntity,
                _contextUser: UserInfo,
            ): Promise<readonly string[]> {
                hookSawCatalogNames = IntegrationEngineBase.Instance
                    .GetActiveIntegrationObjects(companyIntegration.IntegrationID)
                    .map(o => o.Name);
                return ['CustomLateObject'];
            }
        }

        const connector = new HookedProbeConnector('CustomLateObject');
        const result = await runPipeline(connector);

        expect(result.FailureMessage).toContain('STOP_AFTER_CONNECTION_TEST');
        expect(connector.ExternalProbeReached).toBe(true);
        expect(connector.ObservedColumns).toHaveLength(600);
        expect(hookSawCatalogNames).toContain('CustomLateObject');

        // Targeted warm: exactly 1 query for ONLY CustomLateObject (not a 20-object batch)
        const warmQueries = fieldWarmQueries();
        expect(warmQueries).toHaveLength(1);
        expect(parseObjectIDsFromFilter(warmQueries[0].ExtraFilter ?? '')).toEqual([customID]);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
        expect(readRunWarnings(rootDir, result.RunID)).toEqual([]);
    });

    it('skips field pre-warming entirely when GetConnectionTestObjectNames returns an empty array', async () => {
        objectsByConnection[CI_ID] = [
            makeObjectRow(OBJ_MEMBERS, CI_ID, 'Members', 1, 'Declared'),
            makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 2, 'Declared'),
        ];
        fieldsByObject[OBJ_MEMBERS] = [makeFieldRow('m-1', OBJ_MEMBERS, 'MemberKey', 1)];
        fieldsByObject[OBJ_INDIVIDUAL] = [makeFieldRow('i-1', OBJ_INDIVIDUAL, 'IndividualKey', 1)];

        class NoCatalogProbeConnector extends FieldProbingRESTConnector {
            public override GetConnectionTestObjectNames(): readonly string[] {
                return [];
            }

            public override async TestConnection(): Promise<ConnectionTestResult> {
                this.ExternalProbeReached = true;
                return { Success: true, Message: 'Ping endpoint OK' };
            }
        }

        const connector = new NoCatalogProbeConnector('Individual');
        const result = await runPipeline(connector);

        expect(result.FailureMessage).toContain('STOP_AFTER_CONNECTION_TEST');
        expect(connector.ExternalProbeReached).toBe(true);
        expect(fieldWarmQueries()).toHaveLength(0);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
        expect(readRunWarnings(rootDir, result.RunID)).toEqual([]);
    });

    it('warms all objects declared by GetConnectionTestObjectNames across batches even past FIELD_ROW_BUDGET and evicts on unpin', async () => {
        // 21 declared objects × 600 fields = 12,600 rows across 2 batches (20 + 1), exceeding
        // FIELD_ROW_BUDGET (10,000). Every explicitly declared object must still be warm during
        // TestConnection, then evicted back down to FIELD_ROW_BUDGET once unpinned in finally.
        const objects: MockRecord[] = [];
        const declaredNames: string[] = [];
        for (let i = 1; i <= 21; i++) {
            const id = `BBBBBBBB-0000-0000-0000-${String(i).padStart(12, '0')}`;
            const name = `ProbeObj_${i}`;
            objects.push(makeObjectRow(id, CI_ID, name, i, 'Custom'));
            fieldsByObject[id] = makeBulkFieldRows(id, 600);
            declaredNames.push(name);
        }
        objectsByConnection[CI_ID] = objects;

        let observedFirstAndLast: number[] = [];
        class MultiBatchProbeConnector extends FieldProbingRESTConnector {
            public override GetConnectionTestObjectNames(): readonly string[] {
                return declaredNames;
            }

            public override async TestConnection(
                companyIntegration: MJCompanyIntegrationEntity,
            ): Promise<ConnectionTestResult> {
                const first = this.GetCachedObject(companyIntegration.IntegrationID, 'ProbeObj_1');
                const last = this.GetCachedObject(companyIntegration.IntegrationID, 'ProbeObj_21');
                observedFirstAndLast = [
                    this.GetCachedFields(first.ID).length,
                    this.GetCachedFields(last.ID).length,
                ];
                this.ExternalProbeReached = true;
                return { Success: observedFirstAndLast.every(c => c > 0), Message: 'All declared objects warm' };
            }
        }

        const connector = new MultiBatchProbeConnector('ProbeObj_21');
        const result = await runPipeline(connector);

        expect(result.FailureMessage).toContain('STOP_AFTER_CONNECTION_TEST');
        expect(observedFirstAndLast).toEqual([600, 600]);
        expect(fieldWarmQueries()).toHaveLength(2);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
        expect(CatalogFieldCacheStats().Rows).toBeLessThanOrEqual(FIELD_ROW_BUDGET);
        expect(readRunWarnings(rootDir, result.RunID)).toEqual([]);
    });

    it('matches GetConnectionTestObjectNames case-insensitively and falls back to default warming when none match', async () => {
        const objects: MockRecord[] = [];
        for (let i = 1; i <= 49; i++) {
            const id = `BBBBBBBB-0000-0000-0000-${String(i).padStart(12, '0')}`;
            objects.push(makeObjectRow(id, CI_ID, `Discovered_${i}`, i, 'Discovered'));
            fieldsByObject[id] = makeBulkFieldRows(id, 600);
        }
        const customID = 'BBBBBBBB-0000-0000-0000-000000000050';
        objects.push(makeObjectRow(customID, CI_ID, 'CustomLateObject', 50, 'Custom'));
        fieldsByObject[customID] = makeBulkFieldRows(customID, 600);
        objectsByConnection[CI_ID] = objects;

        class MixedCaseHookConnector extends FieldProbingRESTConnector {
            public override GetConnectionTestObjectNames(): readonly string[] {
                return ['NotInCatalog', '  customlateobject  '];
            }
        }

        const mixedConnector = new MixedCaseHookConnector('CustomLateObject');
        const mixedResult = await runPipeline(mixedConnector);

        expect(mixedResult.FailureMessage).toContain('STOP_AFTER_CONNECTION_TEST');
        expect(mixedConnector.ObservedColumns).toHaveLength(600);
        expect(fieldWarmQueries()).toHaveLength(1);
        expect(parseObjectIDsFromFilter(fieldWarmQueries()[0].ExtraFilter ?? '')).toEqual([customID]);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);

        // When NONE of the declared names exist in the per-connection catalog, fall back to
        // default prioritized warming so a connector whose TestConnection falls back to the first
        // active object still has warm fields.
        const ciFallback = 'CCCCCCCC-0000-0000-0000-000000006956';
        objectsByConnection[ciFallback] = [
            makeObjectRow(OBJ_MEMBERS, ciFallback, 'Members', 1, 'Declared'),
        ];
        fieldsByObject[OBJ_MEMBERS] = [makeFieldRow('m-1', OBJ_MEMBERS, 'MemberKey', 1)];

        class UnmatchedHookConnector extends FieldProbingRESTConnector {
            public override GetConnectionTestObjectNames(): readonly string[] {
                return ['RenamedAwayObject'];
            }
        }

        const fallbackConnector = new UnmatchedHookConnector('Members');
        const fallbackResult = await runPipeline(fallbackConnector, ciFallback);

        expect(fallbackResult.FailureMessage).toContain('STOP_AFTER_CONNECTION_TEST');
        expect(fallbackConnector.ObservedColumns).toEqual(['MemberKey']);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
    });

    it('fails the run cleanly and leaks zero pins when GetConnectionTestObjectNames rejects', async () => {
        objectsByConnection[CI_ID] = [makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 1, 'Declared')];
        fieldsByObject[OBJ_INDIVIDUAL] = [makeFieldRow('i-1', OBJ_INDIVIDUAL, 'IndividualKey', 1)];

        class ThrowingHookConnector extends FieldProbingRESTConnector {
            public override async GetConnectionTestObjectNames(): Promise<readonly string[]> {
                throw new Error('hook config lookup failed');
            }
        }

        const connector = new ThrowingHookConnector('Individual');
        const result = await runPipeline(connector);

        expect(result.Success).toBe(false);
        expect(result.FailureMessage).toContain('hook config lookup failed');
        expect(connector.ExternalProbeReached).toBe(false);
        expect(fieldWarmQueries()).toHaveLength(0);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
    });

    it('drops cold-loaded rows after ConnectionTest so IntrospectSchema stays cold and declared-field upgrades survive Persist (F-1)', async () => {
        // Scenario: a connector upgrade changed declared Amount from Precision=10, Scale=2,
        // Description="Pre-upgrade" to Precision=18, Scale=4, Description="Upgraded" and MJAPI
        // restarted. The connection's own row still holds the pre-upgrade values.
        const sharedInvoiceID = 'DDDDDDDD-0000-0000-0000-000000000101';
        const connInvoiceID = 'BBBBBBBB-0000-0000-0000-000000000101';
        IntegrationEngineBase.Instance.SeedForTesting({
            IntegrationObjects: [
                {
                    ID: sharedInvoiceID,
                    IntegrationID: INTEGRATION_ID,
                    Name: 'Invoice',
                    DisplayName: 'Invoice',
                    APIPath: '/invoices',
                    Status: 'Active',
                    Sequence: 1,
                    IsCustom: false,
                    MetadataSource: 'Metadata',
                },
            ] as never,
            IntegrationObjectFields: [
                {
                    ID: 'df-inv-id',
                    IntegrationObjectID: sharedInvoiceID,
                    Name: 'InvoiceID',
                    DisplayName: 'Invoice ID',
                    Type: 'nvarchar',
                    Length: 64,
                    AllowsNull: false,
                    IsPrimaryKey: true,
                    IsRequired: true,
                    IsCustom: false,
                    MetadataSource: 'Metadata',
                    Status: 'Active',
                    Sequence: 1,
                },
                {
                    ID: 'df-inv-amount',
                    IntegrationObjectID: sharedInvoiceID,
                    Name: 'Amount',
                    DisplayName: 'Amount',
                    Description: 'Upgraded decimal amount',
                    Type: 'decimal',
                    Precision: 18,
                    Scale: 4,
                    AllowsNull: true,
                    IsPrimaryKey: false,
                    IsRequired: false,
                    IsCustom: false,
                    MetadataSource: 'Metadata',
                    Status: 'Active',
                    Sequence: 2,
                },
            ] as never,
            CompanyIntegrationObjects: [],
            CompanyIntegrationObjectFields: [],
        });

        objectsByConnection[CI_ID] = [
            makeObjectRow(connInvoiceID, CI_ID, 'Invoice', 1, 'Declared', {
                IntegrationObjectID: sharedInvoiceID,
                DisplayName: 'Invoice',
                APIPath: '/invoices',
            }),
        ];
        fieldsByObject[connInvoiceID] = [
            makeFieldRow('cf-inv-id', connInvoiceID, 'InvoiceID', 1, 'Active', {
                IntegrationObjectFieldID: 'df-inv-id',
                Type: 'nvarchar',
                Length: 64,
                AllowsNull: false,
                IsPrimaryKey: true,
                IsRequired: true,
                MetadataSource: 'Declared',
            }),
            makeFieldRow('cf-inv-amount', connInvoiceID, 'Amount', 2, 'Active', {
                IntegrationObjectFieldID: 'df-inv-amount',
                Description: 'Pre-upgrade amount',
                Type: 'decimal',
                Precision: 10,
                Scale: 2,
                AllowsNull: true,
                IsPrimaryKey: false,
                IsRequired: false,
                MetadataSource: 'Declared',
            }),
        ];

        let cachedFieldsAtIntrospectStart: string[] | null = null;
        class FullPipelineRESTConnector extends FieldProbingRESTConnector {
            public override async IntrospectSchema(
                companyIntegration: MJCompanyIntegrationEntity,
                contextUser: UserInfo,
                options?: Parameters<BaseRESTIntegrationConnector['IntrospectSchema']>[2],
            ) {
                cachedFieldsAtIntrospectStart = this.GetCachedFields(connInvoiceID).map(f => f.Name);
                // Delegate to the REAL BaseRESTIntegrationConnector.IntrospectSchema
                return BaseRESTIntegrationConnector.prototype.IntrospectSchema.call(
                    this,
                    companyIntegration,
                    contextUser,
                    options,
                );
            }

            public override async FetchChanges(): Promise<FetchBatchResult> {
                // Sample returns JSON records — carries no Precision, Scale, or Description.
                return {
                    Records: [
                        { ExternalID: 'INV-1', ObjectType: 'Invoice', Fields: { InvoiceID: 'INV-1', Amount: 42.5 } },
                        { ExternalID: 'INV-2', ObjectType: 'Invoice', Fields: { InvoiceID: 'INV-2', Amount: 99.75 } },
                    ],
                    HasMore: false,
                };
            }
        }

        const connector = new FullPipelineRESTConnector('Invoice');
        const result = await new IntegrationConnectorCreationPipeline().Run({
            Connector: connector,
            CompanyIntegration: {
                ID: CI_ID,
                IntegrationID: INTEGRATION_ID,
                Integration: 'SyntheticConnector',
                Configuration: JSON.stringify({ catalogSource: 'perConnection' }),
            } as unknown as MJCompanyIntegrationEntity,
            ContextUser: USER,
            ArtifactRootDir: rootDir,
            ConsoleMirror: false,
        });

        expect(result.Success).toBe(true);
        // ConnectionTest DID see the warmed columns
        expect(connector.ObservedColumns).toEqual(['InvoiceID', 'Amount']);
        // Persist must preserve the upgraded declared Precision, Scale, and Description rather
        // than reverting them to the connection's pre-upgrade cached values (10 / 2 / "Pre-upgrade").
        const persistedAmount = fieldsByObject[connInvoiceID].find(f => f.Name === 'Amount');
        expect(persistedAmount?.Precision).toBe(18);
        expect(persistedAmount?.Scale).toBe(4);
        expect(persistedAmount?.Description).toBe('Upgraded decimal amount');
        // IntrospectSchema must NOT see the transiently warmed rows
        expect(cachedFieldsAtIntrospectStart).toEqual([]);
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 0, Rows: 0, Pinned: 0 });
    });

    it('re-reads fresh field rows on a second discovery in the same process and preserves a PK saved by run 1 (F-2)', async () => {
        // Object exists only in the per-connection catalog (no declared PK). Run 1 starts with
        // ExternalRef keyless; PKClassify promotes ExternalRef to IsPrimaryKey=true and Persist
        // adds ExtraCol. Run 2 runs in the same process with no sync and no EvictCatalogScope in
        // between, and its sample names no key: Run 2 must see the fresh rows during
        // ConnectionTest and must NOT clear the saved primary key via stale IsPrimaryKey=false.
        const connItemsID = 'BBBBBBBB-0000-0000-0000-000000000201';
        IntegrationEngineBase.Instance.SeedForTesting({
            IntegrationObjects: [],
            IntegrationObjectFields: [],
            CompanyIntegrationObjects: [],
            CompanyIntegrationObjectFields: [],
        });

        objectsByConnection[CI_ID] = [
            makeObjectRow(connItemsID, CI_ID, 'Items', 1, 'Discovered', {
                DisplayName: 'Items',
                APIPath: '/items',
                IsCustom: true,
            }),
        ];
        fieldsByObject[connItemsID] = [
            makeFieldRow('cf-item-ref', connItemsID, 'ExternalRef', 1, 'Active', {
                Type: 'nvarchar',
                Length: 64,
                AllowsNull: false,
                IsPrimaryKey: false,
                IsRequired: false,
                IsCustom: true,
                MetadataSource: 'Discovered',
            }),
        ];

        const observedInTestConnection: Array<{ Columns: string[]; KeyColumns: string[] }> = [];
        let runNumber = 1;

        class TwoRunRESTConnector extends FieldProbingRESTConnector {
            public override async TestConnection(
                companyIntegration: MJCompanyIntegrationEntity,
            ): Promise<ConnectionTestResult> {
                const obj = this.GetCachedObject(companyIntegration.IntegrationID, 'Items');
                const fields = this.GetCachedFields(obj.ID);
                observedInTestConnection.push({
                    Columns: fields.map(f => f.Name),
                    KeyColumns: fields.filter(f => f.IsPrimaryKey).map(f => f.Name),
                });
                if (fields.length === 0) {
                    return { Success: false, Message: 'No columns available to query "Items"' };
                }
                return { Success: true, Message: 'OK' };
            }

            public override async IntrospectSchema(
                companyIntegration: MJCompanyIntegrationEntity,
                contextUser: UserInfo,
                options?: Parameters<BaseRESTIntegrationConnector['IntrospectSchema']>[2],
            ) {
                return BaseRESTIntegrationConnector.prototype.IntrospectSchema.call(
                    this,
                    companyIntegration,
                    contextUser,
                    options,
                );
            }

            public override async FetchChanges(): Promise<FetchBatchResult> {
                // Single-row sample: below statistical PK significance so DiscoverFieldsViaFetch
                // leaves IsPrimaryKey=undefined (no opinion). Run 1 also introduces ExtraCol.
                const fields: Record<string, unknown> = runNumber === 1
                    ? { ExternalRef: 'REF-1', ExtraCol: 'hello' }
                    : { ExternalRef: 'REF-1' };
                return {
                    Records: [{ ExternalID: 'REF-1', ObjectType: 'Items', Fields: fields }],
                    HasMore: false,
                };
            }
        }

        const ci = {
            ID: CI_ID,
            IntegrationID: INTEGRATION_ID,
            Integration: 'SyntheticConnector',
            Configuration: JSON.stringify({ catalogSource: 'perConnection' }),
        } as unknown as MJCompanyIntegrationEntity;

        // Run 1: PKClassify promotes ExternalRef via UniversalPKConvention, Persist creates ExtraCol.
        // Reuse the SAME connector instance across both runs to also prove BaseRESTIntegrationConnector's
        // per-instance GetCachedFields memo invalidates when CatalogScope drops or refreshes rows.
        const connector = new TwoRunRESTConnector('Items');
        const run1 = await new IntegrationConnectorCreationPipeline().Run({
            Connector: connector,
            CompanyIntegration: ci,
            ContextUser: USER,
            UniversalPKConvention: 'ExternalRef',
            ArtifactRootDir: rootDir,
            ConsoleMirror: false,
        });
        expect(run1.Success).toBe(true);
        expect(run1.UnresolvedObjects).toEqual([]);
        expect(observedInTestConnection[0]).toEqual({ Columns: ['ExternalRef'], KeyColumns: [] });
        expect(fieldsByObject[connItemsID].find(f => f.Name === 'ExternalRef')?.IsPrimaryKey).toBe(true);
        expect(fieldsByObject[connItemsID].find(f => f.Name === 'ExtraCol')).toBeDefined();

        // Simulate second discovery after the 5s coalesce window in the SAME process (no sync,
        // no EvictCatalogScope). Omit UniversalPKConvention so if Persist wrongly wipes the key,
        // PKClassify cannot rescue it.
        clearPipelineCaches();
        runNumber = 2;
        const run2 = await new IntegrationConnectorCreationPipeline().Run({
            Connector: connector,
            CompanyIntegration: ci,
            ContextUser: USER,
            ArtifactRootDir: rootDir,
            ConsoleMirror: false,
        });
        expect(run2.Success).toBe(true);
        // Run 2's Persist must preserve ExternalRef as PK rather than clearing it with stale IsPrimaryKey=false.
        expect(fieldsByObject[connItemsID].find(f => f.Name === 'ExternalRef')?.IsPrimaryKey).toBe(true);
        expect(run2.UnresolvedObjects).toEqual([]);
        // Run 2's ConnectionTest must see the fresh rows persisted by Run 1 (including PK + ExtraCol).
        expect(observedInTestConnection[1]).toEqual({
            Columns: ['ExternalRef', 'ExtraCol'],
            KeyColumns: ['ExternalRef'],
        });
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 0, Rows: 0, Pinned: 0 });
    });

    it('keeps pre-existing resident rows intact while dropping cold objects loaded for ConnectionTest', async () => {
        objectsByConnection[CI_ID] = [
            makeObjectRow(OBJ_MEMBERS, CI_ID, 'Members', 1, 'Declared'),
            makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 2, 'Declared'),
        ];
        fieldsByObject[OBJ_MEMBERS] = [makeFieldRow('m-1', OBJ_MEMBERS, 'MemberKey', 1)];
        fieldsByObject[OBJ_INDIVIDUAL] = [
            makeFieldRow('i-1', OBJ_INDIVIDUAL, 'IndividualKey', 1),
            makeFieldRow('i-2', OBJ_INDIVIDUAL, 'Email', 2),
        ];

        // Pre-warm OBJ_MEMBERS and unpin it before discovery runs (simulating an earlier sync).
        await WithCatalogScope(CI_ID, async () => {
            await WarmCatalogObject(OBJ_MEMBERS, USER);
            UnpinCatalogObjects([OBJ_MEMBERS]);
        }, USER);
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 0 });
        runViewCalls.length = 0;

        const connector = new FieldProbingRESTConnector('Individual');
        const result = await runPipeline(connector);

        expect(result.FailureMessage).toContain('STOP_AFTER_CONNECTION_TEST');
        expect(connector.ObservedColumns).toEqual(['IndividualKey', 'Email']);
        // Only the cold object (OBJ_INDIVIDUAL) was fetched; OBJ_MEMBERS reused its resident entry.
        const warmQueries = fieldWarmQueries();
        expect(warmQueries).toHaveLength(1);
        expect(parseObjectIDsFromFilter(warmQueries[0].ExtraFilter ?? '')).toEqual([OBJ_INDIVIDUAL]);
        // OBJ_INDIVIDUAL was dropped on release, while pre-existing OBJ_MEMBERS stayed resident.
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 0 });
        const remaining = await WithCatalogScope(CI_ID, async () => ({
            members: IntegrationEngineBase.Instance.GetIntegrationObjectFields(OBJ_MEMBERS).map(f => f.Name),
            individual: IntegrationEngineBase.Instance.GetIntegrationObjectFields(OBJ_INDIVIDUAL).map(f => f.Name),
        }), USER);
        expect(remaining.members).toEqual(['MemberKey']);
        expect(remaining.individual).toEqual([]);
    });

    it('does not drop rows that another concurrent caller pins while ConnectionTest is running', async () => {
        objectsByConnection[CI_ID] = [
            makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 1, 'Declared'),
        ];
        fieldsByObject[OBJ_INDIVIDUAL] = [makeFieldRow('i-1', OBJ_INDIVIDUAL, 'IndividualKey', 1)];

        class ConcurrentPinConnector extends FieldProbingRESTConnector {
            public override async TestConnection(
                companyIntegration: MJCompanyIntegrationEntity,
                contextUser: UserInfo,
            ): Promise<ConnectionTestResult> {
                // Simulate a concurrent sync pinning the same object while TestConnection runs.
                await WarmCatalogObject(OBJ_INDIVIDUAL, contextUser);
                return super.TestConnection(companyIntegration, contextUser);
            }
        }

        const connector = new ConcurrentPinConnector('Individual');
        const result = await runPipeline(connector);

        expect(result.FailureMessage).toContain('STOP_AFTER_CONNECTION_TEST');
        expect(connector.ObservedColumns).toEqual(['IndividualKey']);
        // The concurrent caller still holds its pin, so ConnectionTest must NOT drop OBJ_INDIVIDUAL.
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 1 });

        UnpinCatalogObjects([OBJ_INDIVIDUAL]);
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 0 });
    });

    it('drops newly-loaded batch 1 rows and preserves pre-existing resident rows if batch 2 of WarmCatalogObjects fails', async () => {
        const preWarmID = 'BBBBBBBB-0000-0000-0000-000000000500';
        const coldIDs: string[] = [];
        const objects: MockRecord[] = [makeObjectRow(preWarmID, CI_ID, 'PreWarmed', 0, 'Declared')];
        fieldsByObject[preWarmID] = [makeFieldRow('pw-1', preWarmID, 'PreKey', 1)];

        // 21 cold objects -> 2 batches (20 + 1); fail the 21st object so batch 2 rejects after
        // batch 1 has already populated fieldCache.
        for (let i = 1; i <= 21; i++) {
            const id = `BBBBBBBB-0000-0000-0000-${String(500 + i).padStart(12, '0')}`;
            coldIDs.push(id);
            objects.push(makeObjectRow(id, CI_ID, `Cold_${i}`, i, 'Discovered'));
            fieldsByObject[id] = [makeFieldRow(`${id}-f1`, id, 'Col', 1)];
        }
        objectsByConnection[CI_ID] = objects;

        await WithCatalogScope(CI_ID, async () => {
            await WarmCatalogObject(preWarmID, USER);
            UnpinCatalogObjects([preWarmID]);
            expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 0 });

            failFieldReadForObjectID = coldIDs[20];
            await expect(WarmCatalogObjects([preWarmID, ...coldIDs], USER)).rejects.toThrow(
                `simulated batch failure on ${coldIDs[20]}`
            );
        }, USER);

        // Zero leaked pins and zero leaked batch-1 cold rows; pre-warmed object remains intact.
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 0 });
    });

    it('releases pins and drops cold rows when a never-settling TestConnection hits RunDeadlineMs so subsequent syncs see fresh fields (F-1)', async () => {
        objectsByConnection[CI_ID] = [
            makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 1, 'Declared'),
        ];
        fieldsByObject[OBJ_INDIVIDUAL] = [
            makeFieldRow('i-1', OBJ_INDIVIDUAL, 'OldCol', 1),
        ];

        class HangingTestConnectionConnector extends FieldProbingRESTConnector {
            public override TestConnection(): Promise<ConnectionTestResult> {
                return new Promise<ConnectionTestResult>(() => { /* never settles */ });
            }
        }

        const connector = new HangingTestConnectionConnector('Individual');
        const result = await new IntegrationConnectorCreationPipeline().Run({
            Connector: connector,
            CompanyIntegration: {
                ID: CI_ID,
                IntegrationID: INTEGRATION_ID,
                Integration: 'SyntheticConnector',
            } as unknown as MJCompanyIntegrationEntity,
            ContextUser: USER,
            ArtifactRootDir: rootDir,
            ConsoleMirror: false,
            RunDeadlineMs: 150,
        });

        expect(result.Success).toBe(false);
        expect(result.FailureMessage).toContain('ConnectionTest');
        // Pins and cold-loaded rows must be released as soon as the run stops waiting.
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 0, Rows: 0, Pinned: 0 });

        // Simulate schema change in the database, then run the exact RefreshCatalogScope +
        // WarmCatalogObject sequence a subsequent sync performs.
        fieldsByObject[OBJ_INDIVIDUAL] = [
            makeFieldRow('i-1', OBJ_INDIVIDUAL, 'OldCol', 1),
            makeFieldRow('i-2', OBJ_INDIVIDUAL, 'NewCol', 2),
        ];
        const freshNames = await WithCatalogScope(CI_ID, async () => {
            await RefreshCatalogScope(CI_ID, USER);
            await WarmCatalogObject(OBJ_INDIVIDUAL, USER);
            try {
                return IntegrationEngineBase.Instance
                    .GetIntegrationObjectFields(OBJ_INDIVIDUAL)
                    .map(f => f.Name);
            } finally {
                UnpinCatalogObjects([OBJ_INDIVIDUAL]);
            }
        }, USER);

        expect(freshNames).toEqual(['OldCol', 'NewCol']);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
    });

    it('does not decrement another caller pin when a timed-out TestConnection settles late (F-1)', async () => {
        objectsByConnection[CI_ID] = [
            makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 1, 'Declared'),
        ];
        fieldsByObject[OBJ_INDIVIDUAL] = [
            makeFieldRow('i-1', OBJ_INDIVIDUAL, 'OldCol', 1),
        ];

        let settleLate!: (res: ConnectionTestResult) => void;
        class LateSettlingConnector extends FieldProbingRESTConnector {
            public override TestConnection(): Promise<ConnectionTestResult> {
                return new Promise<ConnectionTestResult>(resolve => {
                    settleLate = resolve;
                });
            }
        }

        const connector = new LateSettlingConnector('Individual');
        const result = await new IntegrationConnectorCreationPipeline().Run({
            Connector: connector,
            CompanyIntegration: {
                ID: CI_ID,
                IntegrationID: INTEGRATION_ID,
                Integration: 'SyntheticConnector',
            } as unknown as MJCompanyIntegrationEntity,
            ContextUser: USER,
            ArtifactRootDir: rootDir,
            ConsoleMirror: false,
            RunDeadlineMs: 150,
        });

        expect(result.Success).toBe(false);
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 0, Rows: 0, Pinned: 0 });

        // Another caller (e.g. a sync) now warms and holds a pin on OBJ_INDIVIDUAL.
        await WithCatalogScope(CI_ID, async () => {
            await WarmCatalogObject(OBJ_INDIVIDUAL, USER);
        }, USER);
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 1 });

        // Now the abandoned TestConnection settles late; stageConnectionTest's finally must be a no-op.
        settleLate({ Success: true, Message: 'late ok' });
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 1 });
        const observed = await WithCatalogScope(CI_ID, async () =>
            IntegrationEngineBase.Instance.GetIntegrationObjectFields(OBJ_INDIVIDUAL).map(f => f.Name)
        , USER);
        expect(observed).toEqual(['OldCol']);

        UnpinCatalogObjects([OBJ_INDIVIDUAL]);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
    });

    it('preserves another caller pin without unhandled rejection when a timed-out TestConnection rejects late (F-1)', async () => {
        objectsByConnection[CI_ID] = [
            makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 1, 'Declared'),
        ];
        fieldsByObject[OBJ_INDIVIDUAL] = [
            makeFieldRow('i-1', OBJ_INDIVIDUAL, 'OldCol', 1),
        ];

        let rejectLate!: (err: Error) => void;
        class LateRejectingConnector extends FieldProbingRESTConnector {
            public override TestConnection(): Promise<ConnectionTestResult> {
                return new Promise<ConnectionTestResult>((_resolve, reject) => {
                    rejectLate = reject;
                });
            }
        }

        const connector = new LateRejectingConnector('Individual');
        const result = await new IntegrationConnectorCreationPipeline().Run({
            Connector: connector,
            CompanyIntegration: {
                ID: CI_ID,
                IntegrationID: INTEGRATION_ID,
                Integration: 'SyntheticConnector',
            } as unknown as MJCompanyIntegrationEntity,
            ContextUser: USER,
            ArtifactRootDir: rootDir,
            ConsoleMirror: false,
            RunDeadlineMs: 150,
        });

        expect(result.Success).toBe(false);
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 0, Rows: 0, Pinned: 0 });

        await WithCatalogScope(CI_ID, async () => {
            await WarmCatalogObject(OBJ_INDIVIDUAL, USER);
        }, USER);
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 1 });

        rejectLate(new Error('late socket reset'));
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 1 });
        UnpinCatalogObjects([OBJ_INDIVIDUAL]);
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
    });

    it('releases pins immediately and discards stale rows if field warming settles after the deadline has fired (F-1)', async () => {
        objectsByConnection[CI_ID] = [
            makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 1, 'Declared'),
        ];
        fieldsByObject[OBJ_INDIVIDUAL] = [
            makeFieldRow('i-1', OBJ_INDIVIDUAL, 'OldCol', 1),
        ];

        let releaseFieldRead!: () => void;
        fieldReadGateForObjectID = {
            objectID: OBJ_INDIVIDUAL,
            promise: new Promise<void>(resolve => {
                releaseFieldRead = resolve;
            }),
        };

        let testConnectionCalled = false;
        class ProbeTrackingConnector extends FieldProbingRESTConnector {
            public override async TestConnection(
                ci: MJCompanyIntegrationEntity,
                user: UserInfo,
            ): Promise<ConnectionTestResult> {
                testConnectionCalled = true;
                return super.TestConnection(ci, user);
            }
        }

        const connector = new ProbeTrackingConnector('Individual');
        const result = await new IntegrationConnectorCreationPipeline().Run({
            Connector: connector,
            CompanyIntegration: {
                ID: CI_ID,
                IntegrationID: INTEGRATION_ID,
                Integration: 'SyntheticConnector',
            } as unknown as MJCompanyIntegrationEntity,
            ContextUser: USER,
            ArtifactRootDir: rootDir,
            ConsoleMirror: false,
            RunDeadlineMs: 120,
        });

        expect(result.Success).toBe(false);
        expect(result.FailureMessage).toContain('ConnectionTest');
        // Pins must already be 0 before the slow DB read even resolves.
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 0, Rows: 0, Pinned: 0 });

        // Now let the abandoned field read complete; it must NOT invoke TestConnection,
        // leak pins, or leave stale rows in the cache.
        releaseFieldRead();
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(testConnectionCalled).toBe(false);
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 0, Rows: 0, Pinned: 0 });

        // A subsequent sync reads fresh rows cleanly.
        fieldReadGateForObjectID = null;
        fieldsByObject[OBJ_INDIVIDUAL] = [
            makeFieldRow('i-1', OBJ_INDIVIDUAL, 'OldCol', 1),
            makeFieldRow('i-2', OBJ_INDIVIDUAL, 'NewCol', 2),
        ];
        const freshNames = await WithCatalogScope(CI_ID, async () => {
            await RefreshCatalogScope(CI_ID, USER);
            await WarmCatalogObject(OBJ_INDIVIDUAL, USER);
            try {
                return IntegrationEngineBase.Instance
                    .GetIntegrationObjectFields(OBJ_INDIVIDUAL)
                    .map(f => f.Name);
            } finally {
                UnpinCatalogObjects([OBJ_INDIVIDUAL]);
            }
        }, USER);
        expect(freshNames).toEqual(['OldCol', 'NewCol']);
    });

    it('bounds ConnectionTest separately even when RunDeadlineMs is disabled (0) and releases pins on timeout (F-1)', async () => {
        objectsByConnection[CI_ID] = [
            makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 1, 'Declared'),
        ];
        fieldsByObject[OBJ_INDIVIDUAL] = [
            makeFieldRow('i-1', OBJ_INDIVIDUAL, 'OldCol', 1),
        ];

        class HangingTestConnectionConnector extends FieldProbingRESTConnector {
            public override TestConnection(): Promise<ConnectionTestResult> {
                return new Promise<ConnectionTestResult>(() => { /* never settles */ });
            }
        }

        const connector = new HangingTestConnectionConnector('Individual');
        const result = await new IntegrationConnectorCreationPipeline().Run({
            Connector: connector,
            CompanyIntegration: {
                ID: CI_ID,
                IntegrationID: INTEGRATION_ID,
                Integration: 'SyntheticConnector',
            } as unknown as MJCompanyIntegrationEntity,
            ContextUser: USER,
            ArtifactRootDir: rootDir,
            ConsoleMirror: false,
            RunDeadlineMs: 0,
            ConnectionTestTimeoutMs: 200,
        });

        expect(result.Success).toBe(false);
        expect(result.FailureMessage).toContain('ConnectionTest timeout');
        expect(result.FailureMessage).toContain('0.2s');
        expect(result.FailureMessage).toContain('Configuration.connectionTestTimeoutMs');
        expect(result.FailureMessage).toContain('MJ_INTEGRATION_CONNECTION_TEST_TIMEOUT_MS');
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 0, Rows: 0, Pinned: 0 });

        fieldsByObject[OBJ_INDIVIDUAL] = [
            makeFieldRow('i-1', OBJ_INDIVIDUAL, 'OldCol', 1),
            makeFieldRow('i-2', OBJ_INDIVIDUAL, 'NewCol', 2),
        ];
        const freshNames = await WithCatalogScope(CI_ID, async () => {
            await RefreshCatalogScope(CI_ID, USER);
            await WarmCatalogObject(OBJ_INDIVIDUAL, USER);
            try {
                return IntegrationEngineBase.Instance
                    .GetIntegrationObjectFields(OBJ_INDIVIDUAL)
                    .map(f => f.Name);
            } finally {
                UnpinCatalogObjects([OBJ_INDIVIDUAL]);
            }
        }, USER);
        expect(freshNames).toEqual(['OldCol', 'NewCol']);
    });

    it('allows slow-but-healthy ConnectionTests exceeding 60s (e.g., 15min warehouse resume) under the default timeout and still bounds hangs below IN_FLIGHT_MAX_AGE_MS (F-1)', async () => {
        objectsByConnection[CI_ID] = [
            makeObjectRow(OBJ_INDIVIDUAL, CI_ID, 'Individual', 1, 'Declared'),
        ];
        fieldsByObject[OBJ_INDIVIDUAL] = [
            makeFieldRow('i-1', OBJ_INDIVIDUAL, 'Col1', 1),
        ];

        const ENV = 'MJ_INTEGRATION_CONNECTION_TEST_TIMEOUT_MS';
        const prevEnv = process.env[ENV];
        delete process.env[ENV];
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
            // 1. A slow-but-healthy 15-minute TestConnection (e.g., resuming a suspended cloud
            // warehouse) must NOT be killed by the default ConnectionTest timeout.
            class SlowHealthyConnector extends FieldProbingRESTConnector {
                public override async TestConnection(
                    ci: MJCompanyIntegrationEntity,
                    user: UserInfo,
                ): Promise<ConnectionTestResult> {
                    await new Promise<void>(resolve => { setTimeout(resolve, 15 * 60_000); });
                    return super.TestConnection(ci, user);
                }
            }

            const slowConnector = new SlowHealthyConnector('Individual');
            const slowRun = new IntegrationConnectorCreationPipeline().Run({
                Connector: slowConnector,
                CompanyIntegration: {
                    ID: CI_ID,
                    IntegrationID: INTEGRATION_ID,
                    Integration: 'SyntheticConnector',
                } as unknown as MJCompanyIntegrationEntity,
                ContextUser: USER,
                ArtifactRootDir: rootDir,
                ConsoleMirror: false,
            });
            await vi.advanceTimersByTimeAsync(15 * 60_000 + 10);
            const slowResult = await slowRun;

            expect(slowResult.FailureMessage).toContain('STOP_AFTER_CONNECTION_TEST');
            expect(slowConnector.ExternalProbeReached).toBe(true);
            expect(slowConnector.ObservedColumns).toEqual(['Col1']);
            expect(CatalogFieldCacheStats()).toEqual({ Objects: 0, Rows: 0, Pinned: 0 });

            // Clear coalescing cache before verifying the default ceiling on a truly hung probe.
            clearPipelineCaches();

            // 2. A truly hung TestConnection still fires at the 16min default (< 20min
            // IN_FLIGHT_MAX_AGE_MS), releases catalog pins, and names both override settings.
            class HangingConnector extends FieldProbingRESTConnector {
                public override TestConnection(): Promise<ConnectionTestResult> {
                    return new Promise<ConnectionTestResult>(() => { /* never settles */ });
                }
            }

            const hungRun = new IntegrationConnectorCreationPipeline().Run({
                Connector: new HangingConnector('Individual'),
                CompanyIntegration: {
                    ID: CI_ID,
                    IntegrationID: INTEGRATION_ID,
                    Integration: 'SyntheticConnector',
                } as unknown as MJCompanyIntegrationEntity,
                ContextUser: USER,
                ArtifactRootDir: rootDir,
                ConsoleMirror: false,
                RunDeadlineMs: 0,
            });
            await vi.advanceTimersByTimeAsync(16 * 60_000 + 10);
            const hungResult = await hungRun;

            expect(hungResult.Success).toBe(false);
            expect(hungResult.FailureMessage).toContain('16min');
            expect(hungResult.FailureMessage).toContain('Configuration.connectionTestTimeoutMs');
            expect(hungResult.FailureMessage).toContain('MJ_INTEGRATION_CONNECTION_TEST_TIMEOUT_MS');
            expect(CatalogFieldCacheStats()).toEqual({ Objects: 0, Rows: 0, Pinned: 0 });
        } finally {
            vi.useRealTimers();
            if (prevEnv === undefined) delete process.env[ENV];
            else process.env[ENV] = prevEnv;
        }
    });

    it('resolves ConnectionTestTimeoutMs with explicit > config > env > 16min default and ignores non-positive values', () => {
        const resolveTimeout = (opts: unknown): number =>
            (IntegrationConnectorCreationPipeline as unknown as {
                resolveConnectionTestTimeoutMs: (o: unknown) => number;
            }).resolveConnectionTestTimeoutMs(opts);

        const DEFAULT_MS = 16 * 60_000;
        const IN_FLIGHT_MAX_AGE_MS = 20 * 60_000;
        const ENV = 'MJ_INTEGRATION_CONNECTION_TEST_TIMEOUT_MS';
        const prevEnv = process.env[ENV];
        try {
            delete process.env[ENV];
            expect(resolveTimeout({})).toBe(DEFAULT_MS);
            expect(resolveTimeout({})).toBeGreaterThan(15 * 60_000);
            expect(resolveTimeout({})).toBeLessThan(IN_FLIGHT_MAX_AGE_MS);
            expect(resolveTimeout({ ConnectionTestTimeoutMs: 0 })).toBe(DEFAULT_MS);
            expect(resolveTimeout({ ConnectionTestTimeoutMs: -500 })).toBe(DEFAULT_MS);
            expect(resolveTimeout({ ConnectionTestTimeoutMs: 0.5 })).toBe(DEFAULT_MS);
            expect(resolveTimeout({
                CompanyIntegration: { Configuration: JSON.stringify({ connectionTestTimeoutMs: 0 }) },
            })).toBe(DEFAULT_MS);
            expect(resolveTimeout({
                CompanyIntegration: { Configuration: '{malformed' },
            })).toBe(DEFAULT_MS);

            process.env[ENV] = '15000';
            expect(resolveTimeout({})).toBe(15_000);

            process.env[ENV] = '0';
            expect(resolveTimeout({})).toBe(DEFAULT_MS);

            process.env[ENV] = '15000';
            expect(resolveTimeout({
                CompanyIntegration: { Configuration: JSON.stringify({ connectionTestTimeoutMs: 25_000 }) },
            })).toBe(25_000);

            expect(resolveTimeout({
                CompanyIntegration: { Configuration: JSON.stringify({ connectionTestTimeoutMs: 25_000 }) },
                ConnectionTestTimeoutMs: 12_000,
            })).toBe(12_000);
        } finally {
            if (prevEnv === undefined) delete process.env[ENV];
            else process.env[ENV] = prevEnv;
        }
    });

    it('releases batch-1 pins and detaches an aborted batch-2 load synchronously when WarmCatalogObjects receives an AbortSignal', async () => {
        const preWarmID = 'BBBBBBBB-0000-0000-0000-000000000600';
        const coldIDs: string[] = [];
        const objects: MockRecord[] = [makeObjectRow(preWarmID, CI_ID, 'PreWarmed', 0, 'Declared')];
        fieldsByObject[preWarmID] = [makeFieldRow('pw-1', preWarmID, 'PreKey', 1)];

        for (let i = 1; i <= 21; i++) {
            const id = `BBBBBBBB-0000-0000-0000-${String(600 + i).padStart(12, '0')}`;
            coldIDs.push(id);
            objects.push(makeObjectRow(id, CI_ID, `Cold_${i}`, i, 'Discovered'));
            fieldsByObject[id] = [makeFieldRow(`${id}-f1`, id, 'Col', 1)];
        }
        objectsByConnection[CI_ID] = objects;

        let batch2Entered!: () => void;
        const batch2Started = new Promise<void>(resolve => { batch2Entered = resolve; });
        let releaseBatch2!: () => void;
        fieldReadGateForObjectID = {
            objectID: coldIDs[20],
            onEntered: () => batch2Entered(),
            promise: new Promise<void>(resolve => { releaseBatch2 = resolve; }),
        };

        const controller = new AbortController();
        await WithCatalogScope(CI_ID, async () => {
            await WarmCatalogObject(preWarmID, USER);
            UnpinCatalogObjects([preWarmID]);
            expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 0 });

            const warmPromise = WarmCatalogObjects([preWarmID, ...coldIDs], USER, { Signal: controller.signal });
            await batch2Started;

            // Abort while batch 2 is in flight; batch-1 cold rows and all pins must clear synchronously.
            controller.abort(new Error('deadline expired'));
            expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 0 });

            await expect(warmPromise).rejects.toThrow('deadline expired');
        }, USER);

        // Even after batch 2's abandoned RunView eventually finishes, stale rows must not enter cache.
        releaseBatch2();
        await new Promise(resolve => setTimeout(resolve, 25));
        expect(CatalogFieldCacheStats()).toEqual({ Objects: 1, Rows: 1, Pinned: 0 });
    });
});
