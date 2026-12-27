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
let objectsByConnection: Record<string, MockRow[]> = {};
let fieldsByObject: Record<string, MockRow[]> = {};
let fieldReadError: string | null = null;

interface MockRow {
    Fields: Array<{ Name: string }>;
    Get: (col: string) => unknown;
}

function makeRow(columns: readonly string[], values: Record<string, unknown>): MockRow {
    const all: Record<string, unknown> = {};
    for (const c of columns) all[c] = null;
    Object.assign(all, values);
    return {
        Fields: Object.keys(all).map(Name => ({ Name })),
        Get: (col: string) => all[col],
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
    if (p.EntityName === ENTITY_COMPANY_INTEGRATION_OBJECTS) {
        const ci = /CompanyIntegrationID = '([^']+)'/.exec(p.ExtraFilter ?? '')?.[1] ?? '';
        return { Success: true, Results: objectsByConnection[ci] ?? [] };
    }
    if (p.EntityName === ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS) {
        if (p.ResultType === 'simple') {
            return { Success: true, Results: [] };
        }
        if (fieldReadError) {
            return { Success: false, ErrorMessage: fieldReadError };
        }
        const ids = parseObjectIDsFromFilter(p.ExtraFilter ?? '');
        const rows: MockRow[] = [];
        for (const id of ids) {
            rows.push(...(fieldsByObject[id] ?? []));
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
                return answerRunView(p);
            }
        },
        Metadata: class {
            static get Provider() {
                return { EntityByName: (n: string) => ({ Name: n }) };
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
    UnpinCatalogObjects,
    WarmCatalogObject,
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

function makeObjectRow(
    id: string,
    ciID: string,
    name: string,
    sequence: number,
    metadataSource: 'Declared' | 'Discovered' | 'Custom' = 'Declared',
): MockRow {
    return makeRow(CATALOG_OBJECT_COLUMNS, {
        ID: id,
        CompanyIntegrationID: ciID,
        IntegrationID: INTEGRATION_ID,
        Name: name,
        Status: 'Active',
        Sequence: sequence,
        MetadataSource: metadataSource,
    });
}

function makeFieldRow(
    id: string,
    objectID: string,
    name: string,
    sequence: number,
    status: 'Active' | 'Disabled' = 'Active',
): MockRow {
    return makeRow(CATALOG_FIELD_COLUMNS, {
        ID: id,
        CompanyIntegrationObjectID: objectID,
        Name: name,
        Type: 'nvarchar',
        Status: status,
        Sequence: sequence,
        IsPrimaryKey: sequence === 1,
    });
}

function makeBulkFieldRows(objectID: string, count: number): MockRow[] {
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
        c => c.EntityName === ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS && c.ResultType !== 'simple'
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

        // All pins released after ConnectionTest completes
        expect(CatalogFieldCacheStats().Pinned).toBe(0);
        // All active objects were warmed within budget — no partial-warm warning
        expect(readRunWarnings(rootDir, result.RunID)).toEqual([]);
    });

    it('prioritizes lowest-Sequence and Declared objects and stops warming at FIELD_ROW_BUDGET on wide catalogs', async () => {
        // 50 objects × 600 fields = 30,000 rows (> FIELD_ROW_BUDGET of 10,000).
        // Put the Declared probe object at Sequence 999 so priority ordering is proven.
        const objects: MockRow[] = [];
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
        const objects: MockRow[] = [];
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
        const objects: MockRow[] = [];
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
        const objects: MockRow[] = [];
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
        const objects: MockRow[] = [];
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
});
