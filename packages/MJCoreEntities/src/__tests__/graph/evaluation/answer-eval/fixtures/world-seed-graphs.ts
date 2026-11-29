/**
 * @fileoverview Multi-entity cross-graph world seed fixture for D35 Answer Evaluation integration checks.
 *
 * Spans organizations, people, roles, entity & field-level permissions, multiple active & disabled
 * Canon graphs, concepts across statuses (`Approved`, `Proposed`, `Draft`), alternate base views,
 * governed queries, stored edges, and confidential provenance records.
 */

import {
    EntityInfo,
    InMemoryLocalStorageProvider,
    PotentialDuplicateResponse,
    ProviderBase,
    RecordMergeResult,
    type CompositeKey,
    type DatasetItemFilterType,
    type DatasetResultType,
    type DatasetStatusResultType,
    type EntityMergeOptions,
    type EntityRecordNameInput,
    type EntityRecordNameResult,
    type GetRecordDependenciesOptions,
    type ILocalStorageProvider,
    type IMetadataProvider,
    type PotentialDuplicateRequest,
    type ProviderType,
    type QueryExecutionSpec,
    type RecordDependency,
    type RecordMergeRequest,
    type RunQueryParams,
    type RunQueryResult,
    type RunViewParams,
    type RunViewResult,
    type TransactionGroupBase,
    type UserInfo,
} from '@memberjunction/core';
import { MJQueryEntityExtended } from '../../../../../custom/MJQueryEntityExtended';
import { MJQueryEntityEntity } from '../../../../../generated/entity_subclasses';
import {
    CanonMetadataRows,
    FakeGraphProvider,
    IDS,
    MakeUser,
    NODE,
    StandardEntitySpecs,
    StoredEdge,
    type FakeEntitySpec,
    type FakeRow,
} from '../../../graphTestFixtures';
import { GRAPH_FINANCE_CANON_ID, GRAPH_FINANCE_CANON_NAME } from './finance-canon.fixtures';
import { GRAPH_GOVERNANCE_ID, GRAPH_GOVERNANCE_NAME } from './governance-compliance.fixtures';
import { GRAPH_PLATFORM_OPS_ID, GRAPH_PLATFORM_OPS_NAME } from './platform-operations.fixtures';

export interface WorldOrganizationSeed {
    readonly ID: string;
    readonly Name: string;
    readonly Domain: string;
}

export interface WorldPersonSeed {
    readonly ID: string;
    readonly OrganizationID: string;
    readonly FullName: string;
    readonly Role: string;
    readonly User: UserInfo;
}

export interface WorldGraphPermissionSeed {
    readonly GraphID: string;
    readonly Role: string;
    readonly CanRead: boolean;
    readonly CanUse: boolean;
    readonly CanApprove: boolean;
}

export const WORLD_DISABLED_GRAPH_ID = '10000000-0000-4000-8000-000000000099';
export const WORLD_DISABLED_GRAPH_NAME = 'Legacy Deprecated Canon';

export const WORLD_CONCEPT_IDS = {
    OpenAr: '20000000-0000-4000-8000-000000000001',
    NetRevenue: '20000000-0000-4000-8000-000000000002',
    QuarterlyLiquidity: '20000000-0000-4000-8000-000000000003',
    QuarterlyLeverage: '20000000-0000-4000-8000-000000000004',
    ExpansionMrrProposed: '20000000-0000-4000-8000-000000000005',
    MembershipGrace: '20000000-0000-4000-8000-000000000006',
    ExpenseLimit: '20000000-0000-4000-8000-000000000007',
    IncidentEscalation: '20000000-0000-4000-8000-000000000008',
    ContractEscalation: '20000000-0000-4000-8000-000000000009',
    ActiveCustomerAccounts: '20000000-0000-4000-8000-000000000010',
    EdgeDirectionContract: '20000000-0000-4000-8000-000000000011',
    McpTokenLimit: '20000000-0000-4000-8000-000000000012',
    EmbeddingTokenLimit: '20000000-0000-4000-8000-000000000013',
    RestrictedExecComp: '20000000-0000-4000-8000-000000000014',
    DraftInternalNote: '20000000-0000-4000-8000-000000000015',
} as const;

export const WORLD_EDGE_TYPES = {
    PreferredOver: '88888888-8888-4888-8888-000000000010',
    Defines: '88888888-8888-4888-8888-000000000011',
    Supersedes: '88888888-8888-4888-8888-000000000012',
    SourcedFrom: '88888888-8888-4888-8888-000000000013',
} as const;

export const WORLD_QUERY_IDS = {
    ArAging: IDS.QueryArAging,
    RecognizedNetRevenue: '66666666-6666-4666-8666-666666666610',
    ExecutiveCompQuery: IDS.QueryRestricted,
} as const;

export const WORLD_ABV_ACTIVE_ACCOUNTS_ID = '55555555-5555-4555-8555-555555555510';

export const WORLD_ORGANIZATIONS: readonly WorldOrganizationSeed[] = [
    { ID: 'org-northstar-01', Name: 'Northstar Treasury & Risk Group', Domain: 'Finance & Metrics' },
    { ID: 'org-meridian-02', Name: 'Meridian Governance Guild', Domain: 'Governance & Policy' },
];

export const WORLD_USERS = {
    Steward: MakeUser('u-world-steward', ['Steward', 'Analyst'], 'Owner'),
    Analyst: MakeUser('u-world-analyst', ['Analyst'], 'User'),
    Contractor: MakeUser('u-world-contractor', ['Contractor'], 'User'),
} as const;

export const WORLD_PEOPLE: readonly WorldPersonSeed[] = [
    {
        ID: 'u-world-steward',
        OrganizationID: 'org-meridian-02',
        FullName: 'Marcus Sterling',
        Role: 'Steward',
        User: WORLD_USERS.Steward,
    },
    {
        ID: 'u-world-analyst',
        OrganizationID: 'org-northstar-01',
        FullName: 'Elena Vance',
        Role: 'Analyst',
        User: WORLD_USERS.Analyst,
    },
    {
        ID: 'u-world-contractor',
        OrganizationID: 'org-northstar-01',
        FullName: 'Casey Contractor',
        Role: 'Contractor',
        User: WORLD_USERS.Contractor,
    },
];

export const WORLD_GRAPH_PERMISSIONS: readonly WorldGraphPermissionSeed[] = [
    { GraphID: GRAPH_FINANCE_CANON_ID, Role: 'Steward', CanRead: true, CanUse: true, CanApprove: true },
    { GraphID: GRAPH_FINANCE_CANON_ID, Role: 'Analyst', CanRead: true, CanUse: true, CanApprove: false },
    { GraphID: GRAPH_FINANCE_CANON_ID, Role: 'Contractor', CanRead: false, CanUse: false, CanApprove: false },
    { GraphID: GRAPH_GOVERNANCE_ID, Role: 'Steward', CanRead: true, CanUse: true, CanApprove: true },
    { GraphID: GRAPH_GOVERNANCE_ID, Role: 'Analyst', CanRead: true, CanUse: true, CanApprove: false },
    { GraphID: GRAPH_PLATFORM_OPS_ID, Role: 'Steward', CanRead: true, CanUse: true, CanApprove: true },
    { GraphID: GRAPH_PLATFORM_OPS_ID, Role: 'Analyst', CanRead: true, CanUse: true, CanApprove: false },
];

/** Builds entity specs with realistic RLS/FLS restrictions for the multi-graph world seed. */
export function BuildWorldEntitySpecs(): FakeEntitySpec[] {
    const base = StandardEntitySpecs({
        SecretDeals: { ReadRoles: ['Steward'] },
        'MJ: Graph Concepts': {
            ReadRoles: ['Steward', 'Analyst'],
            RowFiltered: true,
            DeniedReadFieldsByRole: {
                Contractor: ['Name', 'Synonyms', 'Specification'],
            },
        },
        'MJ: Queries': {
            ReadRoles: ['Steward', 'Analyst'],
        },
    });

    return base.map((spec) => {
        if (spec.ID === IDS.Accounts) {
            return {
                ...spec,
                AlternateBaseViews: [
                    {
                        ID: WORLD_ABV_ACTIVE_ACCOUNTS_ID,
                        Name: 'vwActiveCustomerAccounts',
                        Description: 'Active customer accounts excluding archived and test tenants',
                        IsUsable: true,
                        ViewName: 'vwActiveCustomerAccounts',
                        Status: 'Active',
                    },
                ],
            };
        }
        return spec;
    });
}

/**
 * Strongly-typed {@link ProviderBase} wrapper around {@link FakeGraphProvider} so tests pass a true
 * {@link IMetadataProvider} instance without type assertions or `unknown` casts.
 */
export class WorldGraphMetadataProvider extends ProviderBase {
    private readonly fake = new FakeGraphProvider();

    public get Fake(): FakeGraphProvider {
        return this.fake;
    }

    public get HiddenFor(): Record<string, string[]> {
        return this.fake.HiddenFor;
    }

    public Reset(rows: Record<string, FakeRow[]>, specs: FakeEntitySpec[] = StandardEntitySpecs()): this {
        this.fake.Reset(rows, specs);
        return this;
    }

    protected get AllowRefresh(): boolean {
        return false;
    }

    public get ProviderType(): ProviderType {
        return 'Database';
    }

    public get DatabaseConnection(): object {
        return {};
    }

    public get InstanceConnectionString(): string {
        return 'world://answer-eval-fixture';
    }

    public override get Entities(): EntityInfo[] {
        return this.fake.Entities;
    }

    public override EntityByName(name: string): EntityInfo | undefined {
        return this.fake.EntityByName(name);
    }

    public override EntityByID(id: string): EntityInfo | undefined {
        return this.fake.EntityByID(id);
    }

    public override get CurrentUser(): UserInfo {
        return WORLD_USERS.Steward;
    }

    public override async RunView<T = FakeRow>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
        return this.fake.RunView<T>(params, contextUser);
    }

    public override async RunViews<T = FakeRow>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        return this.fake.RunViews<T>(params, contextUser);
    }

    public override async RunQuery(params: RunQueryParams, contextUser?: UserInfo): Promise<RunQueryResult> {
        return this.fake.RunQuery(params, contextUser);
    }

    protected async InternalGetEntityRecordName(): Promise<string> {
        return '';
    }

    protected async InternalGetEntityRecordNames(): Promise<EntityRecordNameResult[]> {
        return [];
    }

    public async GetRecordFavoriteStatus(): Promise<boolean> {
        return false;
    }

    public async SetRecordFavoriteStatus(): Promise<void> {
        // no-op for in-memory world fixture
    }

    protected async InternalRunView<T = FakeRow>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
        return this.fake.RunView<T>(params, contextUser);
    }

    protected async InternalRunViews<T = FakeRow>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        return this.fake.RunViews<T>(params, contextUser);
    }

    protected async InternalRunQuery(params: RunQueryParams, contextUser?: UserInfo): Promise<RunQueryResult> {
        return this.fake.RunQuery(params, contextUser);
    }

    protected async InternalRunQueries(params: RunQueryParams[], contextUser?: UserInfo): Promise<RunQueryResult[]> {
        return Promise.all(params.map((p) => this.fake.RunQuery(p, contextUser)));
    }

    protected async searchEntitiesSemanticPass(): Promise<never[]> {
        return [];
    }

    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec, contextUser?: UserInfo): Promise<RunQueryResult> {
        return this.fake.RunQuery({ QueryName: '' }, contextUser);
    }

    protected async GetCurrentUser(): Promise<UserInfo> {
        return WORLD_USERS.Steward;
    }

    public async GetRecordDependencies(): Promise<RecordDependency[]> {
        return [];
    }

    public async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> {
        const response = new PotentialDuplicateResponse();
        response.Status = 'Success';
        response.PotentialDuplicateResult = [];
        return response;
    }

    public async MergeRecords(request: RecordMergeRequest): Promise<RecordMergeResult> {
        const result = new RecordMergeResult();
        result.Success = true;
        result.OverallStatus = 'Success';
        result.RecordStatus = [];
        result.RecordMergeLogID = null;
        result.Request = request;
        return result;
    }

    public async GetDatasetByName(datasetName: string): Promise<DatasetResultType> {
        return {
            DatasetID: 'world-dataset',
            DatasetName: datasetName,
            Success: true,
            Status: 'Success',
            LatestUpdateDate: new Date(),
            Results: [],
        };
    }

    public async GetDatasetStatusByName(datasetName: string): Promise<DatasetStatusResultType> {
        return {
            DatasetID: 'world-dataset',
            DatasetName: datasetName,
            Success: true,
            Status: 'Ready',
            LatestUpdateDate: new Date(),
            EntityUpdateDates: [],
        };
    }

    public async CreateTransactionGroup(): Promise<TransactionGroupBase> {
        throw new Error('TransactionGroup is not supported by WorldGraphMetadataProvider.');
    }

    private readonly localStorage = new InMemoryLocalStorageProvider();

    public get LocalStorageProvider(): ILocalStorageProvider {
        return this.localStorage;
    }

    protected get Metadata(): IMetadataProvider {
        return this;
    }
}

/** Populates {@link WorldGraphMetadataProvider} or {@link FakeGraphProvider} with all 3 active Canon graphs, concepts, edges, and confidential rows. */
export function PopulateWorldGraphProvider(provider: WorldGraphMetadataProvider | FakeGraphProvider): void {
    const base = CanonMetadataRows();

    const graphs: FakeRow[] = [
        {
            ID: GRAPH_FINANCE_CANON_ID,
            Name: GRAPH_FINANCE_CANON_NAME,
            GraphTypeID: IDS.GraphTypeCanon,
            GraphType: 'Canon',
            LoadMode: 'Preload',
            Status: 'Active',
        },
        {
            ID: GRAPH_GOVERNANCE_ID,
            Name: GRAPH_GOVERNANCE_NAME,
            GraphTypeID: IDS.GraphTypeCanon,
            GraphType: 'Canon',
            LoadMode: 'Preload',
            Status: 'Active',
        },
        {
            ID: GRAPH_PLATFORM_OPS_ID,
            Name: GRAPH_PLATFORM_OPS_NAME,
            GraphTypeID: IDS.GraphTypeCanon,
            GraphType: 'Canon',
            LoadMode: 'Preload',
            Status: 'Active',
        },
        {
            ID: WORLD_DISABLED_GRAPH_ID,
            Name: WORLD_DISABLED_GRAPH_NAME,
            GraphTypeID: IDS.GraphTypeCanon,
            GraphType: 'Canon',
            LoadMode: 'Preload',
            Status: 'Disabled',
        },
    ];

    const edgeTypes: FakeRow[] = [
        ...base['MJ: Graph Edge Types'],
        { ID: WORLD_EDGE_TYPES.PreferredOver, Name: 'Preferred Over', IsDirected: true, DefaultWeight: 1.0, AllowStored: true, GraphID: null },
        { ID: WORLD_EDGE_TYPES.Defines, Name: 'Defines', IsDirected: true, DefaultWeight: 1.0, AllowStored: true, GraphID: null },
        { ID: WORLD_EDGE_TYPES.Supersedes, Name: 'Supersedes', IsDirected: true, DefaultWeight: 1.0, AllowStored: true, GraphID: null },
        { ID: WORLD_EDGE_TYPES.SourcedFrom, Name: 'SourcedFrom', IsDirected: true, DefaultWeight: 1.0, AllowStored: true, GraphID: null },
    ];

    const concepts: FakeRow[] = [
        {
            ID: WORLD_CONCEPT_IDS.OpenAr,
            GraphID: GRAPH_FINANCE_CANON_ID,
            Graph: GRAPH_FINANCE_CANON_NAME,
            Name: 'Open AR',
            Synonyms: JSON.stringify(['Unpaid Invoices', 'Receivables']),
            Description: 'Unpaid customer invoices past billing date',
            Specification: 'Query Invoices.vwInvoicesOpen where Balance > 0.',
            AuthorityTier: 'BoardPolicy',
            ConceptType: 'Metric',
            Status: 'Approved',
        },
        {
            ID: WORLD_CONCEPT_IDS.NetRevenue,
            GraphID: GRAPH_FINANCE_CANON_ID,
            Graph: GRAPH_FINANCE_CANON_NAME,
            Name: 'Net Revenue',
            Synonyms: JSON.stringify(['Recognized Net Revenue']),
            Description: 'Recognized revenue net of refunds, credits, and pass-through sales tax',
            Specification: 'Executed via Finance/Recognized Net Revenue.',
            AuthorityTier: 'BoardPolicy',
            ConceptType: 'Metric',
            Status: 'Approved',
        },
        {
            ID: WORLD_CONCEPT_IDS.QuarterlyLiquidity,
            GraphID: GRAPH_FINANCE_CANON_ID,
            Graph: GRAPH_FINANCE_CANON_NAME,
            Name: 'Quarterly Liquidity Ratio',
            Synonyms: JSON.stringify(['Quarterly Ratio']),
            Description: 'Quarter-end liquid assets divided by short-term liabilities',
            Specification: 'Liquid assets / current liabilities at quarter close.',
            AuthorityTier: 'BoardPolicy',
            ConceptType: 'Metric',
            Status: 'Approved',
        },
        {
            ID: WORLD_CONCEPT_IDS.QuarterlyLeverage,
            GraphID: GRAPH_FINANCE_CANON_ID,
            Graph: GRAPH_FINANCE_CANON_NAME,
            Name: 'Quarterly Leverage Ratio',
            Synonyms: JSON.stringify(['Quarterly Ratio']),
            Description: 'Quarter-end total debt divided by total equity',
            Specification: 'Total debt / total equity at quarter close.',
            AuthorityTier: 'BoardPolicy',
            ConceptType: 'Metric',
            Status: 'Approved',
        },
        {
            ID: WORLD_CONCEPT_IDS.ExpansionMrrProposed,
            GraphID: GRAPH_FINANCE_CANON_ID,
            Graph: GRAPH_FINANCE_CANON_NAME,
            Name: 'Expansion MRR Efficiency',
            Synonyms: null,
            Description: 'Proposed efficiency metric awaiting steward approval',
            Specification: 'Requires steward ratification prior to board use.',
            AuthorityTier: 'DepartmentPractice',
            ConceptType: 'Metric',
            Status: 'Proposed',
        },
        {
            ID: WORLD_CONCEPT_IDS.RestrictedExecComp,
            GraphID: GRAPH_FINANCE_CANON_ID,
            Graph: GRAPH_FINANCE_CANON_NAME,
            Name: 'Executive Compensation Pool',
            Synonyms: JSON.stringify(['Secret Bonus Pool']),
            Description: 'Confidential executive compensation formula',
            Specification: 'Restricted to Canon Stewards and Board.',
            AuthorityTier: 'Bylaws',
            ConceptType: 'Policy',
            Status: 'Approved',
        },
        {
            ID: WORLD_CONCEPT_IDS.DraftInternalNote,
            GraphID: GRAPH_FINANCE_CANON_ID,
            Graph: GRAPH_FINANCE_CANON_NAME,
            Name: 'Draft Sandbox Ratio',
            Synonyms: null,
            Description: 'Unreviewed draft ratio',
            Specification: 'Never visible in Approved/Proposed queries.',
            AuthorityTier: 'Reference',
            ConceptType: 'Term',
            Status: 'Draft',
        },
        {
            ID: WORLD_CONCEPT_IDS.MembershipGrace,
            GraphID: GRAPH_GOVERNANCE_ID,
            Graph: GRAPH_GOVERNANCE_NAME,
            Name: 'Membership Grace Period',
            Synonyms: JSON.stringify(['Dues Grace Window', 'Late Renewal Grace Period']),
            Description: '60-day dues grace window prior to membership suspension',
            Specification: 'Bylaws guarantee 60 days grace window.',
            AuthorityTier: 'Bylaws',
            ConceptType: 'Policy',
            Status: 'Approved',
        },
        {
            ID: WORLD_CONCEPT_IDS.ExpenseLimit,
            GraphID: GRAPH_GOVERNANCE_ID,
            Graph: GRAPH_GOVERNANCE_NAME,
            Name: 'Travel & Expense Reimbursement Limit',
            Synonyms: JSON.stringify(['T&E Daily Limit']),
            Description: '$150/day reimbursement cap under ExecutiveSOP',
            Specification: 'Supersedes older $75/day draft memo.',
            AuthorityTier: 'ExecutiveSOP',
            ConceptType: 'Policy',
            Status: 'Approved',
        },
        {
            ID: WORLD_CONCEPT_IDS.IncidentEscalation,
            GraphID: GRAPH_GOVERNANCE_ID,
            Graph: GRAPH_GOVERNANCE_NAME,
            Name: 'Incident Sev-1 Escalation SLA',
            Synonyms: JSON.stringify(['Escalation']),
            Description: '15-minute Commander ack and 1-hour executive brief',
            Specification: 'Mandatory Sev-1 response SLA.',
            AuthorityTier: 'ExecutiveSOP',
            ConceptType: 'Process',
            Status: 'Approved',
        },
        {
            ID: WORLD_CONCEPT_IDS.ContractEscalation,
            GraphID: GRAPH_GOVERNANCE_ID,
            Graph: GRAPH_GOVERNANCE_NAME,
            Name: 'Contract Dispute Escalation',
            Synonyms: JSON.stringify(['Escalation']),
            Description: 'Legal escalation workflow for customer contract disputes',
            Specification: 'Escalate to General Counsel within 24 hours.',
            AuthorityTier: 'ExecutiveSOP',
            ConceptType: 'Process',
            Status: 'Approved',
        },
        {
            ID: WORLD_CONCEPT_IDS.ActiveCustomerAccounts,
            GraphID: GRAPH_PLATFORM_OPS_ID,
            Graph: GRAPH_PLATFORM_OPS_NAME,
            Name: 'Active Customer Accounts',
            Synonyms: null,
            Description: 'Canonical customer population excluding archived and test accounts',
            Specification: 'Query Accounts.vwActiveCustomerAccounts.',
            AuthorityTier: 'ExecutiveSOP',
            ConceptType: 'Domain',
            Status: 'Approved',
        },
        {
            ID: WORLD_CONCEPT_IDS.EdgeDirectionContract,
            GraphID: GRAPH_PLATFORM_OPS_ID,
            Graph: GRAPH_PLATFORM_OPS_NAME,
            Name: 'Graph Edge Direction Contract',
            Synonyms: null,
            Description: 'Defines, Measures, Describes, Implements point artifact -> Concept',
            Specification: 'Source is the artifact, Target is the Concept.',
            AuthorityTier: 'BoardPolicy',
            ConceptType: 'Policy',
            Status: 'Approved',
        },
        {
            ID: WORLD_CONCEPT_IDS.McpTokenLimit,
            GraphID: GRAPH_PLATFORM_OPS_ID,
            Graph: GRAPH_PLATFORM_OPS_NAME,
            Name: 'MCP Session Token Limit',
            Synonyms: JSON.stringify(['Token Limit']),
            Description: 'Token limit governing MCP tool responses',
            Specification: 'Controlled via LimitsConfigResolver.',
            AuthorityTier: 'ExecutiveSOP',
            ConceptType: 'Term',
            Status: 'Approved',
        },
        {
            ID: WORLD_CONCEPT_IDS.EmbeddingTokenLimit,
            GraphID: GRAPH_PLATFORM_OPS_ID,
            Graph: GRAPH_PLATFORM_OPS_NAME,
            Name: 'Embedding Chunk Token Limit',
            Synonyms: JSON.stringify(['Token Limit']),
            Description: 'Token limit governing content pipeline chunking',
            Specification: 'Default 512 tokens per semantic chunk.',
            AuthorityTier: 'ExecutiveSOP',
            ConceptType: 'Term',
            Status: 'Approved',
        },
    ];

    const edges: FakeRow[] = [
        StoredEdge(
            GRAPH_FINANCE_CANON_ID,
            WORLD_EDGE_TYPES.Defines,
            'Defines',
            NODE.Abv(IDS.InvoicesOpenAbv),
            NODE.Concept(WORLD_CONCEPT_IDS.OpenAr),
            1.0,
        ),
        StoredEdge(
            GRAPH_FINANCE_CANON_ID,
            IDS.EdgeTypeMeasures,
            'Measures',
            NODE.Query(WORLD_QUERY_IDS.ArAging),
            NODE.Concept(WORLD_CONCEPT_IDS.OpenAr),
            1.0,
        ),
        StoredEdge(
            GRAPH_FINANCE_CANON_ID,
            IDS.EdgeTypeDescribes,
            'Describes',
            NODE.Entity(IDS.Invoices),
            NODE.Concept(WORLD_CONCEPT_IDS.OpenAr),
            1.0,
        ),
        StoredEdge(
            GRAPH_FINANCE_CANON_ID,
            WORLD_EDGE_TYPES.PreferredOver,
            'Preferred Over',
            NODE.Abv(IDS.InvoicesOpenAbv),
            NODE.Entity(IDS.Invoices),
            1.0,
        ),
        StoredEdge(
            GRAPH_FINANCE_CANON_ID,
            IDS.EdgeTypeMeasures,
            'Measures',
            NODE.Query(WORLD_QUERY_IDS.RecognizedNetRevenue),
            NODE.Concept(WORLD_CONCEPT_IDS.NetRevenue),
            1.0,
        ),
        StoredEdge(
            GRAPH_PLATFORM_OPS_ID,
            WORLD_EDGE_TYPES.Defines,
            'Defines',
            NODE.Abv(WORLD_ABV_ACTIVE_ACCOUNTS_ID),
            NODE.Concept(WORLD_CONCEPT_IDS.ActiveCustomerAccounts),
            1.0,
        ),
        StoredEdge(
            GRAPH_PLATFORM_OPS_ID,
            WORLD_EDGE_TYPES.PreferredOver,
            'Preferred Over',
            NODE.Abv(WORLD_ABV_ACTIVE_ACCOUNTS_ID),
            NODE.Entity(IDS.Accounts),
            1.0,
        ),
    ];

    provider.Reset(
        {
            ...base,
            'MJ: Graphs': graphs,
            'MJ: Graph Edge Types': edgeTypes,
            'MJ: Graph Concepts': concepts,
            'MJ: Graph Edges': edges,
        },
        BuildWorldEntitySpecs(),
    );

    // Row-level security: Analyst cannot read confidential Executive Compensation Pool
    provider.HiddenFor[WORLD_USERS.Analyst.ID] = [`MJ: Graph Concepts|${WORLD_CONCEPT_IDS.RestrictedExecComp}`];
    provider.HiddenFor[WORLD_USERS.Contractor.ID] = [`MJ: Graph Concepts|${WORLD_CONCEPT_IDS.RestrictedExecComp}`];
}

const WORLD_QUERIES_ENTITY_INFO = new EntityInfo({
    ID: IDS.QueryMeta,
    Name: 'MJ: Queries',
    Status: 'Active',
    Fields: [],
});

const WORLD_QUERY_ENTITIES_INFO = new EntityInfo({
    ID: '22222222-2222-4222-8222-222222222299',
    Name: 'MJ: Query Entities',
    Status: 'Active',
    Fields: [],
});

class WorldQueryEntityStub extends MJQueryEntityExtended {
    private readonly stubID: string;
    private readonly stubName: string;
    private readonly stubCategoryPath: string;
    private readonly stubDescription: string;
    private readonly stubStatus: MJQueryEntityExtended['Status'];
    private readonly canRunFor: (u: UserInfo) => boolean;

    public constructor(
        id: string,
        name: string,
        categoryPath: string,
        canRunFor: (u: UserInfo) => boolean,
    ) {
        super(WORLD_QUERIES_ENTITY_INFO);
        this.stubID = id;
        this.stubName = name;
        this.stubCategoryPath = categoryPath;
        this.stubDescription = `Governed query ${name}`;
        this.stubStatus = 'Approved';
        this.canRunFor = canRunFor;
    }

    public override get ID(): string {
        return this.stubID;
    }

    public override get Name(): string {
        return this.stubName;
    }

    public override get CategoryPath(): string {
        return this.stubCategoryPath;
    }

    public override get Description(): string {
        return this.stubDescription;
    }

    public override get Status(): MJQueryEntityExtended['Status'] {
        return this.stubStatus;
    }

    public override UserCanRun(user: UserInfo): { canRun: boolean; deniedEntities: string[] } {
        return { canRun: this.canRunFor(user), deniedEntities: [] };
    }
}

class WorldQueryEntityLinkStub extends MJQueryEntityEntity {
    private readonly stubQueryID: string;
    private readonly stubEntityID: string;
    private readonly stubEntityName: string;
    private readonly stubAlternateBaseView: string | null;

    public constructor(
        queryId: string,
        entityId: string,
        entityName: string,
        alternateBaseView: string | null,
    ) {
        super(WORLD_QUERY_ENTITIES_INFO);
        this.stubQueryID = queryId;
        this.stubEntityID = entityId;
        this.stubEntityName = entityName;
        this.stubAlternateBaseView = alternateBaseView;
    }

    public override get QueryID(): string {
        return this.stubQueryID;
    }

    public override get EntityID(): string {
        return this.stubEntityID;
    }

    public override get Entity(): string {
        return this.stubEntityName;
    }

    public override get AlternateBaseView(): string | null {
        return this.stubAlternateBaseView;
    }
}

/** Builds typed query entities matching {@link WORLD_QUERY_IDS} for `QueryEngine` stubs. */
export function BuildWorldQueryRecords(): MJQueryEntityExtended[] {
    return [
        new WorldQueryEntityStub(
            WORLD_QUERY_IDS.ArAging,
            'AR Aging',
            'Finance/AR',
            (u) => u.ID !== WORLD_USERS.Contractor.ID,
        ),
        new WorldQueryEntityStub(
            WORLD_QUERY_IDS.RecognizedNetRevenue,
            'Recognized Net Revenue',
            'Finance',
            (u) => u.ID !== WORLD_USERS.Contractor.ID,
        ),
        new WorldQueryEntityStub(
            WORLD_QUERY_IDS.ExecutiveCompQuery,
            'Executive Bonus Pool',
            'Executive',
            (u) => u.ID === WORLD_USERS.Steward.ID,
        ),
    ];
}

/** Builds typed {@link MJQueryEntityEntity} links matching {@link BuildWorldQueryRecords}. */
export function BuildWorldQueryEntityLinks(queries: readonly MJQueryEntityExtended[]): MJQueryEntityEntity[] {
    return [
        new WorldQueryEntityLinkStub(queries[0].ID, IDS.Invoices, 'Invoices', 'Open Invoices'),
        new WorldQueryEntityLinkStub(queries[1].ID, IDS.Invoices, 'Invoices', null),
        new WorldQueryEntityLinkStub(queries[2].ID, IDS.Accounts, 'Accounts', null),
    ];
}
