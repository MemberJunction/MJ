/**
 * Behavioral and adversarial regression tests for ApolloPersonSyncEngine across BOTH
 * FlatFKContactStoreAdapter and JunctionRelationshipStoreAdapter, backed by a strict in-memory
 * transactional entity store that validates fields, rejects unrecognized SQL clauses, simulates
 * truncation, models case-sensitive non-UUID keys, and performs real transaction rollback.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityTransactionScope, IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { IApolloPersonStoreAdapter, StoredPersonRecord } from '../sync/apollo-sync.types.js';

const runViewMock = vi.fn();

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    RegisterClass: () => (target: unknown) => target,
}));

vi.mock('@memberjunction/credentials', () => ({
    CredentialEngine: { Instance: { Config: vi.fn(), Credentials: [], getCredential: vi.fn() } },
}));

vi.mock('@memberjunction/core', () => ({
    BaseEntity: class BaseEntity {},
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    Metadata: class Metadata {
        static Provider = null;
    },
    RunView: class RunView {
        static FromMetadataProvider() {
            return { RunView: runViewMock };
        }
        RunView(...args: unknown[]) {
            return runViewMock(...args);
        }
    },
    RunInEntityTransaction: async (
        provider: {
            SupportsEntityTransactions?: boolean;
            BeginEntityTransaction?: () => Promise<EntityTransactionScope>;
        } | null | undefined,
        work: () => Promise<unknown>,
    ) => {
        if (provider?.SupportsEntityTransactions && provider.BeginEntityTransaction) {
            const scope = await provider.BeginEntityTransaction();
            try {
                const res = await work();
                await scope.Commit();
                return res;
            } catch (err) {
                await scope.Rollback();
                throw err;
            }
        }
        return work();
    },
    UserInfo: class UserInfo {},
    CompositeKey: {
        FromEntityRecord: (entity: { PrimaryKeys: { Name: string }[] }, row: Record<string, unknown>) => ({
            KeyValuePairs: entity.PrimaryKeys.map((pk) => ({ FieldName: pk.Name, Value: row[pk.Name] })),
        }),
    },
}));

const { ApolloPersonSyncEngine } = await import('../sync/ApolloPersonSyncEngine.js');
const { FlatFKContactStoreAdapter } = await import('../sync/FlatFKContactStoreAdapter.js');
const { JunctionRelationshipStoreAdapter } = await import('../sync/JunctionRelationshipStoreAdapter.js');
const { IsUUIDString } = await import('../sync/apollo-identity.js');
const { MapMatch } = await import('../people/ApolloPeopleClient.js');

type ApolloPersonMatch = ReturnType<typeof MapMatch>;
type Organization = import('../generic/apollo.types.js').OrganizationEnrichmentOrganization;
type PersonMoveEvent = import('../sync/apollo-sync.types.js').PersonMoveEvent;
type FieldMergePolicy = import('../sync/apollo-sync.types.js').FieldMergePolicy;

// ── Strict In-Memory Transactional Entity World (M9) ─────────────────────────

interface FieldDef {
    Name: string;
    NeedsQuotes: boolean;
    Length: number;
}
interface EntityDef {
    Name: string;
    PrimaryKeys: { Name: string }[];
    Fields: FieldDef[];
    FirstPrimaryKey: { Name: string };
}

function makeEntityDef(name: string, fields: Array<string | Partial<FieldDef>>): EntityDef {
    const extra: FieldDef[] = fields.map((f) =>
        typeof f === 'string'
            ? { Name: f, NeedsQuotes: true, Length: 0 }
            : { Name: f.Name ?? '', NeedsQuotes: f.NeedsQuotes ?? true, Length: f.Length ?? 0 },
    );
    const allFields: FieldDef[] = [{ Name: 'ID', NeedsQuotes: true, Length: 0 }, ...extra];
    return {
        Name: name,
        PrimaryKeys: [{ Name: 'ID' }],
        Fields: allFields,
        FirstPrimaryKey: { Name: 'ID' },
    };
}

function keysMatch(a: unknown, b: unknown): boolean {
    if (typeof a === 'string' && typeof b === 'string') {
        if (IsUUIDString(a) && IsUUIDString(b)) return a.trim().toLowerCase() === b.trim().toLowerCase();
        return a.trim() === b.trim();
    }
    return a === b;
}

class InMemoryEntity {
    public Values: Record<string, unknown>;
    public LatestResult: { CompleteMessage: string } | null = null;
    private readonly validFieldNames: Set<string>;

    constructor(
        public readonly EntityInfo: EntityDef,
        row: Record<string, unknown> | null,
        private readonly world: TransactionalWorld,
    ) {
        this.Values = row ? { ...row } : {};
        this.validFieldNames = new Set(EntityInfo.Fields.map((f) => f.Name.toLowerCase()));
    }

    get PrimaryKeys() {
        return this.EntityInfo.PrimaryKeys;
    }

    get FirstPrimaryKey() {
        return { Name: 'ID', Value: this.Values.ID, NeedsQuotes: true };
    }

    NewRecord() {
        this.Values = {};
    }

    Set(field: string, value: unknown) {
        if (!this.validFieldNames.has(field.toLowerCase())) {
            throw new Error(`StrictWorld: field '${field}' does not exist on entity '${this.EntityInfo.Name}'`);
        }
        this.Values[field] = value;
    }

    Get(field: string) {
        if (!this.validFieldNames.has(field.toLowerCase())) {
            throw new Error(`StrictWorld: field '${field}' does not exist on entity '${this.EntityInfo.Name}'`);
        }
        return this.Values[field];
    }

    async Save(): Promise<boolean> {
        this.world.SaveCallCount++;
        if (this.world.FailSave(this)) {
            this.LatestResult = { CompleteMessage: 'simulated transactional save failure' };
            return false;
        }
        this.world.PersistRow(this);
        return true;
    }
}

interface StrictMockProvider {
    SupportsEntityTransactions: boolean;
    BeginEntityTransaction(): Promise<EntityTransactionScope>;
    EntityByName(name: string): EntityDef | null;
    GetEntityObject(name: string, keyOrUser: unknown): Promise<InMemoryEntity>;
}

/**
 * Strict in-memory MJ metadata + entity + transaction store:
 *   - Throws on any unrecognized SQL filter clause (never silently matches!)
 *   - Rejects writes/reads to undeclared entity fields
 *   - Models case-sensitive non-UUID PKs and case-insensitive UUID PKs
 *   - Supports real transaction snapshot/rollback AND SupportsEntityTransactions toggling
 *   - Supports simulated query errors and TotalRowCount truncation
 */
class TransactionalWorld {
    public readonly Entities = new Map<string, EntityDef>();
    public readonly Tables = new Map<string, Record<string, unknown>[]>();
    public SaveCallCount = 0;
    public TransactionBegins = 0;
    public TransactionCommits = 0;
    public TransactionRollbacks = 0;
    public FailSave: (entity: InMemoryEntity) => boolean = () => false;
    public FailQuery: (entityName: string, filter: string) => string | null = () => null;
    public TruncateEntity: (entityName: string, rows: Record<string, unknown>[]) => { Rows: Record<string, unknown>[]; TotalRowCount: number } | null = () => null;
    public OnBeforeBeginTransaction: (() => void) | null = null;

    private idSeq = 1;

    public readonly MockProvider: StrictMockProvider = {
        SupportsEntityTransactions: true,
        BeginEntityTransaction: async () => {
            if (this.OnBeforeBeginTransaction) {
                const hook = this.OnBeforeBeginTransaction;
                this.OnBeforeBeginTransaction = null;
                hook();
            }
            this.TransactionBegins++;
            const snapshot = this.cloneTables();
            const savedIdSeq = this.idSeq;
            return {
                IsNested: false,
                Commit: async () => {
                    this.TransactionCommits++;
                },
                Rollback: async () => {
                    this.TransactionRollbacks++;
                    this.Tables.clear();
                    for (const [name, rows] of snapshot.entries()) {
                        this.Tables.set(name, rows);
                    }
                    this.idSeq = savedIdSeq;
                },
            };
        },
        EntityByName: (name: string) => this.Entities.get(name) ?? null,
        GetEntityObject: async (name: string, keyOrUser: unknown) => {
            const def = this.Entities.get(name);
            if (!def) throw new Error(`Entity '${name}' not defined`);
            const key = keyOrUser as { KeyValuePairs?: { FieldName: string; Value: unknown }[] };
            if (!key?.KeyValuePairs) {
                return new InMemoryEntity(def, null, this);
            }
            const row = (this.Tables.get(name) ?? []).find((r) =>
                key.KeyValuePairs!.every((kv) => keysMatch(r[kv.FieldName], kv.Value)),
            );
            if (!row) throw new Error(`Row not found in ${name}`);
            return new InMemoryEntity(def, row, this);
        },
    };

    public get Provider(): IMetadataProvider {
        return this.MockProvider as never;
    }

    public Define(name: string, fields: Array<string | Partial<FieldDef>>, initialRows: Record<string, unknown>[] = []): void {
        this.Entities.set(name, makeEntityDef(name, fields));
        this.Tables.set(name, initialRows.map((r) => ({ ...r })));
    }

    public Rows(name: string): Record<string, unknown>[] {
        return this.Tables.get(name) ?? [];
    }

    public PersistRow(entity: InMemoryEntity): void {
        const list = this.Tables.get(entity.EntityInfo.Name) ?? [];
        const existingIdx =
            entity.Values.ID !== undefined
                ? list.findIndex((r) => keysMatch(r.ID, entity.Values.ID))
                : -1;
        if (existingIdx >= 0) {
            list[existingIdx] = { ...list[existingIdx], ...entity.Values };
        } else {
            if (entity.Values.ID === undefined) {
                entity.Values.ID = `${entity.EntityInfo.Name.toLowerCase()}-${this.idSeq++}`;
            }
            list.push({ ...entity.Values });
        }
        this.Tables.set(entity.EntityInfo.Name, list);
    }

    public WireRunView(): void {
        runViewMock.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            const filter = params.ExtraFilter?.trim() ?? '';
            const queryErr = this.FailQuery(params.EntityName, filter);
            if (queryErr) {
                return { Success: false, ErrorMessage: queryErr, Results: [] };
            }
            const rows = this.Tables.get(params.EntityName) ?? [];
            const matched = !filter
                ? rows.map((r) => ({ ...r }))
                : rows.filter((row) => evaluateFilter(row, filter)).map((r) => ({ ...r }));

            const truncated = this.TruncateEntity(params.EntityName, matched);
            if (truncated) {
                return { Success: true, Results: truncated.Rows, TotalRowCount: truncated.TotalRowCount };
            }
            return { Success: true, Results: matched, TotalRowCount: matched.length };
        });
    }

    private cloneTables(): Map<string, Record<string, unknown>[]> {
        const copy = new Map<string, Record<string, unknown>[]>();
        for (const [k, rows] of this.Tables.entries()) {
            copy.set(k, rows.map((r) => ({ ...r })));
        }
        return copy;
    }
}

function splitTopLevel(expr: string, keyword: 'AND' | 'OR'): string[] {
    const parts: string[] = [];
    let depth = 0;
    let inQuote = false;
    let start = 0;
    const upper = expr.toUpperCase();
    const token = ` ${keyword} `;
    for (let i = 0; i < expr.length; i++) {
        const ch = expr[i];
        if (ch === "'") {
            if (inQuote && expr[i + 1] === "'") { i++; continue; }
            inQuote = !inQuote;
        } else if (!inQuote) {
            if (ch === '(') depth++;
            else if (ch === ')') depth--;
            else if (depth === 0 && upper.startsWith(token, i)) {
                parts.push(expr.slice(start, i).trim());
                i += token.length - 1;
                start = i + 1;
            }
        }
    }
    parts.push(expr.slice(start).trim());
    return parts;
}

function unwrapParens(expr: string): string {
    const trimmed = expr.trim();
    if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return trimmed;
    let depth = 0;
    let inQuote = false;
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === "'") {
            if (inQuote && trimmed[i + 1] === "'") { i++; continue; }
            inQuote = !inQuote;
        } else if (!inQuote) {
            if (ch === '(') depth++;
            else if (ch === ')') depth--;
            if (depth === 0 && i < trimmed.length - 1) return trimmed;
        }
    }
    return trimmed.slice(1, -1).trim();
}

function evaluateFilter(row: Record<string, unknown>, rawFilter: string): boolean {
    const expr = unwrapParens(rawFilter);
    const orParts = splitTopLevel(expr, 'OR');
    if (orParts.length > 1) return orParts.some((part) => evaluateFilter(row, part));
    const andParts = splitTopLevel(expr, 'AND');
    if (andParts.length > 1) return andParts.every((part) => evaluateFilter(row, part));
    return evaluateSingleClause(row, expr);
}

function matchLikePattern(value: string, sqlPattern: string): boolean {
    let regexStr = '^';
    for (let i = 0; i < sqlPattern.length; i++) {
        const ch = sqlPattern[i];
        if (ch === '!' && i + 1 < sqlPattern.length) {
            i++;
            regexStr += sqlPattern[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        } else if (ch === '%') {
            regexStr += '.*';
        } else if (ch === '_') {
            regexStr += '.';
        } else {
            regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }
    }
    regexStr += '$';
    return new RegExp(regexStr, 'i').test(value);
}

function evaluateSingleClause(row: Record<string, unknown>, clause: string): boolean {
    // LOWER(LTRIM(RTRIM([Field]))) LIKE 'pattern' ESCAPE '!'  OR  LOWER([Field]) LIKE 'pattern' ESCAPE '!'
    const likeMatch = /^LOWER\((?:LTRIM\(RTRIM\()?(?:\[(\w+)\])(?:\)\))?\)\s+LIKE\s+'((?:[^']|'')*)'\s+ESCAPE\s+'!'$/i.exec(clause);
    if (likeMatch) {
        const [, field, rawPattern] = likeMatch;
        const val = String(row[field] ?? '').trim().toLowerCase();
        const pattern = rawPattern.replace(/''/g, "'").toLowerCase();
        return matchLikePattern(val, pattern);
    }

    // [Field] IS NULL
    const isNullMatch = /^\[(\w+)\]\s+IS\s+NULL$/i.exec(clause);
    if (isNullMatch) {
        const [, field] = isNullMatch;
        return row[field] === null || row[field] === undefined;
    }

    // LTRIM(RTRIM([Field])) IN ('a', 'b')
    const trimmedInMatch = /^LTRIM\(RTRIM\(\[(\w+)\]\)\)\s+IN\s+\((.*)\)$/i.exec(clause);
    if (trimmedInMatch) {
        const [, field, rawList] = trimmedInMatch;
        const items = rawList.split(',').map((s) => s.trim().replace(/^'|'$/g, '').replace(/''/g, "'"));
        const actualTrimmed = String(row[field] ?? '').trim();
        return items.some((item) => actualTrimmed === item);
    }

    // [Field] IN ('a', 'b') — exact match (never silently trims non-UUID strings; H6)
    const inMatch = /^\[(\w+)\]\s+IN\s+\((.*)\)$/i.exec(clause);
    if (inMatch) {
        const [, field, rawList] = inMatch;
        const items = rawList.split(',').map((s) => s.trim().replace(/^'|'$/g, '').replace(/''/g, "'"));
        const rawActual = row[field];
        return items.some((item) => {
            if (typeof rawActual === 'string' && IsUUIDString(rawActual) && IsUUIDString(item)) {
                return rawActual.toLowerCase() === item.toLowerCase();
            }
            return String(rawActual ?? '') === item;
        });
    }

    // LOWER(LTRIM(RTRIM([Field]))) = 'val'
    const lowerTrimEq = /^LOWER\(LTRIM\(RTRIM\(\[(\w+)\]\)\)\)\s*=\s*'((?:[^']|'')*)'$/i.exec(clause);
    if (lowerTrimEq) {
        const [, field, rawVal] = lowerTrimEq;
        const expected = rawVal.replace(/''/g, "'").toLowerCase();
        return String(row[field] ?? '').trim().toLowerCase() === expected;
    }

    // LTRIM(RTRIM([Field])) = 'val'
    const trimEq = /^LTRIM\(RTRIM\(\[(\w+)\]\)\)\s*=\s*'((?:[^']|'')*)'$/i.exec(clause);
    if (trimEq) {
        const [, field, rawVal] = trimEq;
        const expected = rawVal.replace(/''/g, "'");
        return String(row[field] ?? '').trim() === expected;
    }

    // [Field] = 'val' or [Field] = 1
    const eqMatch = /^\[(\w+)\]\s*(=|<>)\s*(?:'((?:[^']|'')*)'|(\d+))$/i.exec(clause);
    if (eqMatch) {
        const [, field, op, strVal, numVal] = eqMatch;
        const rawActual = row[field];
        const expected = strVal !== undefined ? strVal.replace(/''/g, "'") : Number(numVal);
        const actual = typeof rawActual === 'boolean' && typeof expected === 'number' ? (rawActual ? 1 : 0) : rawActual;
        const isEqual =
            typeof expected === 'number'
                ? Number(actual) === expected
                : keysMatch(actual, expected);
        return op === '=' ? isEqual : !isEqual;
    }

    throw new Error(`StrictWorld: unrecognized SQL filter clause: ${clause}`);
}

function makeMatch(overrides: Partial<ApolloPersonMatch>): ApolloPersonMatch {
    return {
        ...MapMatch(null, overrides.Key ?? 'k-1', false),
        Matched: true,
        ApolloPersonID: 'ap-default',
        FirstName: 'Jane',
        LastName: 'Doe',
        Title: 'Director of IT',
        Email: 'jane@orga.example.org',
        LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
        ...overrides,
    };
}

function makeOrgPayload(overrides: Partial<Organization>): Organization {
    return {
        id: 'ap-org-1',
        name: 'Org Alpha',
        website_url: 'https://orga.example.org',
        blog_url: '',
        angellist_url: '',
        linkedin_url: '',
        twitter_url: '',
        facebook_url: '',
        primary_phone: { number: '', source: '' },
        languages: [],
        alexa_ranking: 0,
        phone: '',
        linkedin_uid: '',
        founded_year: 2000,
        publicly_traded_symbol: '',
        publicly_traded_exchange: '',
        logo_url: '',
        crunchbase_url: '',
        primary_domain: 'orga.example.org',
        industry: '',
        keywords: [],
        estimated_num_employees: 0,
        snippets_loaded: false,
        industry_tag_id: '',
        retail_location_count: 0,
        raw_address: '',
        street_address: '',
        city: '',
        state: '',
        postal_code: '',
        country: '',
        owned_by_organization_id: '',
        suborganizations: [],
        num_suborganizations: 0,
        seo_description: '',
        short_description: '',
        annual_revenue_printed: '',
        annual_revenue: 0,
        total_funding: 0,
        total_funding_printed: '',
        latest_funding_round_date: '',
        latest_funding_stage: '',
        funding_events: [],
        technology_names: [],
        current_technologies: [],
        account_id: '',
        account: {},
        departmental_head_count: {},
        ...overrides,
    };
}

const FAKE_USER = {} as UserInfo;

// ── Suite 1: JunctionRelationshipStoreAdapter ─────────────────────────────────

describe('ApolloPersonSyncEngine with JunctionRelationshipStoreAdapter', () => {
    let world: TransactionalWorld;
    let engine: InstanceType<typeof ApolloPersonSyncEngine>;

    const EMPLOYEE_TYPE_ID = 'rel-type-employee';
    const EMAIL_TYPE_ID = 'cm-type-email';
    const LINKEDIN_TYPE_ID = 'cm-type-linkedin';
    const ORG_A_ID = '11111111-1111-1111-1111-111111111111';
    const ORG_B_ID = '22222222-2222-2222-2222-222222222222';

    function buildJunctionAdapter(w: TransactionalWorld) {
        return new JunctionRelationshipStoreAdapter({
            Md: w.Provider,
            User: FAKE_USER,
            Person: {
                EntityName: 'People',
                FirstNameField: 'FirstName',
                LastNameField: 'LastName',
                TitleField: 'Title',
                PrimaryEmailField: 'Email',
                PhotoURLField: 'PhotoURL',
                EnrichedAtField: 'EnrichedAt',
                DefaultCreateFields: { Status: 'Active' },
            },
            Relationship: {
                EntityName: 'Relationships',
                PersonIDField: 'FromPersonID',
                OrganizationIDField: 'ToOrganizationID',
                RelationshipTypeIDField: 'RelationshipTypeID',
                EmployeeRelationshipTypeID: EMPLOYEE_TYPE_ID,
                TitleField: 'Title',
                StartDateField: 'StartDate',
                EndDateField: 'EndDate',
                StatusField: 'Status',
                ActiveStatusValue: 'Active',
                FormerStatusValue: 'Former',
                SourceField: 'Source',
                SourceValue: 'Enrichment',
                SourceSystemField: 'SourceSystem',
                SourceSystemValue: 'Apollo',
            },
            ContactMethod: {
                EntityName: 'ContactMethods',
                PersonIDField: 'PersonID',
                ContactTypeIDField: 'ContactTypeID',
                EmailContactTypeID: EMAIL_TYPE_ID,
                LinkedInContactTypeID: LINKEDIN_TYPE_ID,
                ValueField: 'Value',
                IsPrimaryField: 'IsPrimary',
                LabelField: 'Label',
                WorkEmailLabel: 'Work',
                FormerEmailLabel: 'Former Work',
            },
            ExternalIdentity: {
                EntityName: 'PersonExternalIdentities',
                PersonIDField: 'PersonID',
                ExternalIDField: 'ExternalID',
                SourceSystemField: 'SourceSystem',
                SourceSystemValue: 'Apollo',
                MatchStatusField: 'MatchStatus',
                MatchedStatusValue: 'Matched',
                LastEnrichedAtField: 'LastEnrichedAt',
            },
            Organization: {
                EntityName: 'Organizations',
                NameField: 'Name',
                DomainField: 'WebsiteDomain',
                AddressField: 'Address',
                CityField: 'City',
                StateProvinceField: 'State',
                PostalCodeField: 'PostalCode',
                CountryField: 'Country',
                DescriptionField: 'Description',
                PhoneNumberField: 'Phone',
                LinkedInField: 'LinkedInURL',
                LogoURLField: 'LogoURL',
                EnrichedAtField: 'EnrichedAt',
            },
        });
    }

    beforeEach(() => {
        runViewMock.mockReset();
        world = new TransactionalWorld();
        world.Define('People', ['FirstName', 'LastName', 'Title', 'Email', 'PhotoURL', 'EnrichedAt', 'Status'], [
            {
                ID: 'person-jane',
                FirstName: 'Jane',
                LastName: 'Doe',
                Title: 'Director of IT',
                Email: 'jane@orga.example.org',
                PhotoURL: null,
                EnrichedAt: new Date('2026-01-01T00:00:00Z'),
                Status: 'Active',
            },
        ]);
        world.Define('Relationships', ['FromPersonID', 'ToOrganizationID', 'RelationshipTypeID', 'Title', 'StartDate', 'EndDate', 'Status', 'Source', 'SourceSystem'], [
            {
                ID: 'rel-jane-orga',
                FromPersonID: 'person-jane',
                ToOrganizationID: ORG_A_ID,
                RelationshipTypeID: EMPLOYEE_TYPE_ID,
                Title: 'Director of IT',
                StartDate: new Date('2022-03-01T00:00:00Z'),
                EndDate: null,
                Status: 'Active',
                Source: 'Manual',
                SourceSystem: null,
            },
        ]);
        world.Define('ContactMethods', ['PersonID', 'ContactTypeID', 'Value', { Name: 'IsPrimary', NeedsQuotes: false }, 'Label'], [
            {
                ID: 'cm-jane-email-a',
                PersonID: 'person-jane',
                ContactTypeID: EMAIL_TYPE_ID,
                Value: 'jane@orga.example.org',
                IsPrimary: true,
                Label: 'Work',
            },
            {
                ID: 'cm-jane-li',
                PersonID: 'person-jane',
                ContactTypeID: LINKEDIN_TYPE_ID,
                Value: 'https://www.linkedin.com/in/Jane-Doe/',
                IsPrimary: true,
                Label: null,
            },
        ]);
        world.Define('PersonExternalIdentities', ['PersonID', 'ExternalID', 'SourceSystem', 'MatchStatus', 'LastEnrichedAt'], [
            {
                ID: 'ext-jane',
                PersonID: 'person-jane',
                ExternalID: 'ap-jane-1',
                SourceSystem: 'Apollo',
                MatchStatus: 'Matched',
                LastEnrichedAt: new Date('2026-01-01T00:00:00Z'),
            },
        ]);
        world.Define('Organizations', ['Name', 'WebsiteDomain', 'Address', 'City', 'State', 'PostalCode', 'Country', 'Description', 'Phone', 'LinkedInURL', 'LogoURL', 'EnrichedAt'], [
            {
                ID: ORG_A_ID,
                Name: 'Org Alpha',
                WebsiteDomain: 'orga.example.org',
                Address: null,
                City: 'Austin',
                State: 'TX',
                PostalCode: null,
                Country: 'US',
                Description: 'Curated staff summary',
                Phone: null,
                LinkedInURL: null,
                LogoURL: null,
                EnrichedAt: null,
            },
            {
                ID: ORG_B_ID,
                Name: 'Org Beta',
                WebsiteDomain: 'orgb.example.org',
                Address: null,
                City: null,
                State: null,
                PostalCode: null,
                Country: null,
                Description: null,
                Phone: null,
                LinkedInURL: null,
                LogoURL: null,
                EnrichedAt: null,
            },
        ]);
        world.WireRunView();
        engine = new ApolloPersonSyncEngine(buildJunctionAdapter(world));
    });

    it('Done-When #1: mover with brand-new work email keeps ONE Person, ends old Relationship, creates new active Relationship, preserves old email history, and commits atomically', async () => {
        const moveEvents: PersonMoveEvent[] = [];
        const observedAt = new Date('2026-06-15T12:00:00Z');
        const moveMatch = makeMatch({
            ApolloPersonID: 'ap-jane-1',
            FirstName: 'Jane',
            LastName: 'Doe',
            Title: 'VP of Technology',
            Email: 'jane.doe@orgb.example.org',
            LinkedInURL: 'http://uk.linkedin.com/in/jane-doe?trk=search',
            Organization: { ApolloOrganizationID: 'ap-org-b', Name: 'Org Beta', Domain: 'orgb.example.org' },
            Employment: [
                {
                    OrganizationName: 'Org Beta',
                    ApolloOrganizationID: 'ap-org-b',
                    OrganizationDomain: 'orgb.example.org',
                    Title: 'VP of Technology',
                    StartDate: '2026-05-01',
                    EndDate: null,
                    IsCurrent: true,
                },
            ],
        });

        const result = await engine.SyncPerson(
            { Match: moveMatch, TargetOrganizationID: ORG_B_ID, ObservedAt: observedAt },
            { OnMove: (event) => { moveEvents.push(event); } },
        );

        expect(result.MatchOutcome).toBe('Matched');
        expect(result.MatchedBy).toBe('ApolloPersonID');
        expect(result.Action).toBe('MovedOrganization');
        expect(result.PersonID).toBe('person-jane');
        expect(result.NoOp).toBe(false);
        expect(result.Errors).toEqual([]);

        expect(world.Rows('People')).toHaveLength(1);
        expect(world.Rows('People')[0]).toMatchObject({
            ID: 'person-jane',
            Title: 'VP of Technology',
            Email: 'jane.doe@orgb.example.org',
        });

        const rels = world.Rows('Relationships');
        expect(rels).toHaveLength(2);
        const oldRel = rels.find((r) => r.ID === 'rel-jane-orga');
        const newRel = rels.find((r) => r.ID !== 'rel-jane-orga');
        expect(oldRel).toMatchObject({
            ToOrganizationID: ORG_A_ID,
            Status: 'Former',
            EndDate: new Date('2026-05-01T00:00:00Z'),
        });
        expect(newRel).toMatchObject({
            FromPersonID: 'person-jane',
            ToOrganizationID: ORG_B_ID,
            Title: 'VP of Technology',
            Status: 'Active',
            StartDate: new Date('2026-05-01T00:00:00Z'),
            EndDate: null,
            Source: 'Enrichment',
            SourceSystem: 'Apollo',
        });

        const emailMethods = world.Rows('ContactMethods').filter((cm) => cm.ContactTypeID === EMAIL_TYPE_ID);
        expect(emailMethods).toHaveLength(2);
        expect(emailMethods.find((cm) => cm.Value === 'jane@orga.example.org')).toMatchObject({
            IsPrimary: false,
            Label: 'Former Work',
        });
        expect(emailMethods.find((cm) => cm.Value === 'jane.doe@orgb.example.org')).toMatchObject({
            IsPrimary: true,
            Label: 'Work',
        });

        expect(world.TransactionBegins).toBe(1);
        expect(world.TransactionCommits).toBe(1);
        expect(world.TransactionRollbacks).toBe(0);
        expect(moveEvents).toHaveLength(1);
        expect(moveEvents[0]).toMatchObject({
            PersonID: 'person-jane',
            PreviousOrganizationID: ORG_A_ID,
            NewOrganizationID: ORG_B_ID,
            EmailChanged: true,
            EndedRelationshipIDs: ['rel-jane-orga'],
            MatchedBy: 'ApolloPersonID',
        });

        // M2: Historical email replay at the same org matches Jane WITHOUT demoting her newer work email!
        const histResult = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: null,
                LinkedInURL: null,
                Email: 'JANE@ORGA.EXAMPLE.ORG',
                Title: 'VP of Technology',
            }),
            TargetOrganizationID: ORG_B_ID,
            ObservedAt: observedAt,
        });
        expect(histResult.MatchOutcome).toBe('Matched');
        expect(histResult.MatchedBy).toBe('HistoricalEmail');
        expect(histResult.PersonID).toBe('person-jane');
        expect(world.Rows('People')).toHaveLength(1);
        expect(world.Rows('People')[0].Email).toBe('jane.doe@orgb.example.org');
        expect(
            world.Rows('ContactMethods').find((cm) => cm.Value === 'jane.doe@orgb.example.org')?.IsPrimary,
        ).toBe(true);
    });

    it('matches mover across orgs via canonicalized & percent-encoded LinkedInURL when ApolloPersonID is not yet stored (H5)', async () => {
        world.Tables.set('PersonExternalIdentities', []);
        world.Rows('ContactMethods').find((cm) => cm.ID === 'cm-jane-li')!.Value = 'https://www.linkedin.com/in/jane%2Ddoe/';

        const moveMatch = makeMatch({
            ApolloPersonID: 'ap-jane-newly-discovered',
            FirstName: 'Jane',
            LastName: 'Smith',
            Email: 'jane.smith@orgb.example.org',
            Title: 'Chief Information Officer',
            LinkedInURL: 'https://linkedin.com/in/JANE-DOE/?utm_source=apollo',
            Organization: { ApolloOrganizationID: 'ap-org-b', Name: 'Org Beta', Domain: 'orgb.example.org' },
        });

        const result = await engine.SyncPerson({ Match: moveMatch });
        expect(result.MatchOutcome).toBe('Matched');
        expect(result.MatchedBy).toBe('LinkedInURL');
        expect(result.Action).toBe('MovedOrganization');
        expect(result.PersonID).toBe('person-jane');
        expect(world.Rows('People')).toHaveLength(1);
        expect(world.Rows('PersonExternalIdentities')).toHaveLength(1);
        expect(world.Rows('PersonExternalIdentities')[0]).toMatchObject({
            PersonID: 'person-jane',
            ExternalID: 'ap-jane-newly-discovered',
        });
    });

    it('Done-When #2: mover with SAME email keeps ONE Person, transitions Relationships, and does not duplicate email history', async () => {
        const moveEvents: PersonMoveEvent[] = [];
        const moveMatch = makeMatch({
            ApolloPersonID: null,
            LinkedInURL: null,
            Email: 'JANE@ORGA.EXAMPLE.ORG',
            Title: 'Interim CIO',
            Organization: { ApolloOrganizationID: 'ap-org-b', Name: 'Org Beta', Domain: 'orgb.example.org' },
        });

        const result = await engine.SyncPerson(
            { Match: moveMatch, TargetOrganizationID: ORG_B_ID },
            { OnMove: (event) => { moveEvents.push(event); } },
        );

        expect(result.MatchOutcome).toBe('Matched');
        expect(result.MatchedBy).toBe('Email');
        expect(result.Action).toBe('MovedOrganization');
        expect(result.PersonID).toBe('person-jane');
        expect(world.Rows('People')).toHaveLength(1);

        const rels = world.Rows('Relationships');
        expect(rels).toHaveLength(2);
        expect(rels.find((r) => r.ID === 'rel-jane-orga')?.Status).toBe('Former');
        expect(rels.find((r) => r.ID !== 'rel-jane-orga')).toMatchObject({
            ToOrganizationID: ORG_B_ID,
            Status: 'Active',
            Title: 'Interim CIO',
        });

        const emailMethods = world.Rows('ContactMethods').filter((cm) => cm.ContactTypeID === EMAIL_TYPE_ID);
        expect(emailMethods).toHaveLength(1);
        expect(emailMethods[0]).toMatchObject({ Value: 'jane@orga.example.org', IsPrimary: true });
        expect(moveEvents[0].EmailChanged).toBe(false);
    });

    it('Done-When #3 & H11: idempotent re-run produces zero writes even when incoming match carries unmapped vendor fields', async () => {
        const steadyMatch = makeMatch({
            ApolloPersonID: 'ap-jane-1',
            FirstName: 'Jane',
            LastName: 'Doe',
            Title: 'Director of IT',
            Email: 'JANE@ORGA.EXAMPLE.ORG',
            LinkedInURL: 'https://linkedin.com/in/jane-doe?trk=repeat',
            TwitterURL: 'https://twitter.com/unmapped-handle', // unmapped on Person!
            FacebookURL: 'https://facebook.com/unmapped-handle', // unmapped on Person!
        });

        const first = await engine.SyncPerson({ Match: steadyMatch, TargetOrganizationID: ORG_A_ID });
        expect(first.MatchOutcome).toBe('Matched');
        expect(first.Action).toBe('Unchanged');
        expect(first.NoOp).toBe(true);
        expect(first.ChangedFields).toEqual([]);
        expect(world.SaveCallCount).toBe(0);
        expect(world.TransactionBegins).toBe(0);

        const movedMatch = makeMatch({
            ApolloPersonID: 'ap-jane-1',
            Title: 'VP of Technology',
            Email: 'jane@orgb.example.org',
            LinkedInURL: 'https://www.linkedin.com/in/jane-doe/',
            TwitterURL: 'https://twitter.com/unmapped-handle',
        });
        const move1 = await engine.SyncPerson({ Match: movedMatch, TargetOrganizationID: ORG_B_ID });
        expect(move1.Action).toBe('MovedOrganization');
        const savesAfterMove = world.SaveCallCount;
        const txAfterMove = world.TransactionBegins;

        const move2 = await engine.SyncPerson({ Match: movedMatch, TargetOrganizationID: ORG_B_ID });
        expect(move2.MatchOutcome).toBe('Matched');
        expect(move2.Action).toBe('Unchanged');
        expect(move2.NoOp).toBe(true);
        expect(move2.ChangedFields).toEqual([]);
        expect(move2.MoveEvent).toBeNull();
        expect(world.SaveCallCount).toBe(savesAfterMove);
        expect(world.TransactionBegins).toBe(txAfterMove);
    });

    it('Done-When #4 & H6: two different people with the same name (including multi-space normalization) stay separate and emit NeedsReview', async () => {
        world.Rows('People')[0].LastName = 'Van   Der   Berg';
        const otherMatch = makeMatch({
            ApolloPersonID: 'ap-other-person',
            FirstName: 'Jane',
            LastName: 'Van Der Berg',
            Title: 'Marketing Manager',
            Email: 'jane.marketing@orgb.example.org',
            LinkedInURL: 'https://www.linkedin.com/in/jane-vdb-marketing',
        });

        const held = await engine.SyncPerson({ Match: otherMatch, TargetOrganizationID: ORG_B_ID });
        expect(held.MatchOutcome).toBe('NeedsReview');
        expect(held.Action).toBe('HeldForReview');
        expect(held.MatchedBy).toBe('None');
        expect(held.PersonID).toBeNull();
        expect(held.ReviewCandidatePersonIDs).toEqual(['person-jane']);
        expect(held.NoOp).toBe(true);
        expect(world.SaveCallCount).toBe(0);
        expect(world.Rows('People')).toHaveLength(1);

        const created = await engine.SyncPerson(
            { Match: otherMatch, TargetOrganizationID: ORG_B_ID },
            { AmbiguousNamePolicy: 'CreateSeparateAndFlagReview' },
        );
        expect(created.MatchOutcome).toBe('NeedsReview');
        expect(created.Action).toBe('CreatedNeedsReview');
        expect(created.PersonID).not.toBeNull();
        expect(created.PersonID).not.toBe('person-jane');
        expect(created.ReviewCandidatePersonIDs).toEqual(['person-jane']);
        expect(world.Rows('People')).toHaveLength(2);
    });

    // ── Adversarial Regression Tests (Round 1 C1, C2, H1–H18, M1–M3) ─────────

    it('C1 regression: rejects non-transactional moves BEFORE any mutation', async () => {
        world.MockProvider.SupportsEntityTransactions = false;
        world.FailSave = (e) => e.Values.ToOrganizationID === ORG_B_ID;

        const result = await engine.SyncPerson({
            Match: makeMatch({ ApolloPersonID: 'ap-jane-1', Email: 'new@orgb.example.org' }),
            TargetOrganizationID: ORG_B_ID,
        });

        expect(result.Errors.length).toBeGreaterThan(0);
        expect(result.NoOp).toBe(true);
        expect(world.SaveCallCount).toBe(0);
        expect(world.Rows('Relationships')[0].Status).toBe('Active');
        expect(world.Rows('People')[0].Email).toBe('jane@orga.example.org');
    });

    it('C2 regression: SyncMatchedPerson holds a known contact with only name evidence (zero writes)', async () => {
        world.Tables.set('PersonExternalIdentities', []);
        world.Tables.set('ContactMethods', []);
        world.Rows('People')[0].Email = null;

        const result = await engine.SyncMatchedPerson('person-jane', { Match: makeMatch({}) });
        expect(result.MatchOutcome).toBe('NeedsReview');
        expect(result.Action).toBe('HeldForReview');
        expect(result.ReviewCandidatePersonIDs).toEqual(['person-jane']);
        expect(world.SaveCallCount).toBe(0);
    });

    it('H1 regression: concurrent move replays retain exactly one active relationship, and concurrent unseen discoveries create one person', async () => {
        const moveInput = {
            Match: makeMatch({ ApolloPersonID: 'ap-jane-1', Title: 'VP of IT', Email: 'jane@orgb.example.org' }),
            TargetOrganizationID: ORG_B_ID,
        };

        await Promise.all([engine.SyncPerson(moveInput), engine.SyncPerson(moveInput)]);
        const activeRels = world.Rows('Relationships').filter((r) => r.Status === 'Active');
        expect(activeRels).toHaveLength(1);
        expect(activeRels[0].ToOrganizationID).toBe(ORG_B_ID);

        const newPersonInput = {
            Match: makeMatch({
                ApolloPersonID: 'ap-brand-new-concurrent',
                FirstName: 'Marcus',
                LastName: 'Chen',
                Email: 'marcus@orgb.example.org',
                LinkedInURL: 'https://www.linkedin.com/in/marcus-chen',
            }),
            TargetOrganizationID: ORG_B_ID,
        };
        const [r1, r2] = await Promise.all([engine.SyncPerson(newPersonInput), engine.SyncPerson(newPersonInput)]);
        expect(world.Rows('People').filter((p) => p.FirstName === 'Marcus')).toHaveLength(1);
        expect([r1.Action, r2.Action].sort()).toEqual(['Created', 'Unchanged']);
    });

    it('H2 & H3 regression: failed external identity reads throw (never overwrite), and Rejected external identities are ignored', async () => {
        // H3: Rejected status must NOT match by ApolloPersonID.
        world.Rows('PersonExternalIdentities')[0].MatchStatus = 'Rejected';
        const viaRejected = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-jane-1',
                FirstName: 'Different',
                LastName: 'Person',
                Email: 'different@orgb.example.org',
                LinkedInURL: 'https://www.linkedin.com/in/different-person',
            }),
            TargetOrganizationID: ORG_B_ID,
        });
        expect(viaRejected.MatchOutcome).toBe('Created');
        expect(world.Rows('Relationships').find((r) => r.ID === 'rel-jane-orga')?.Status).toBe('Active');

        // H2: Simulated ExternalIdentity read error must propagate instead of silently overwriting Apollo ID.
        world.Rows('PersonExternalIdentities')[0].MatchStatus = 'Matched';
        world.FailQuery = (entityName) => (entityName === 'PersonExternalIdentities' ? 'transient DB error' : null);
        await expect(
            engine.SyncPerson({
                Match: makeMatch({
                    ApolloPersonID: null,
                    Email: 'jane@orga.example.org',
                }),
                TargetOrganizationID: ORG_B_ID,
            }),
        ).rejects.toThrow('transient DB error');
    });

    it('H4 regression: Apollo ID match cannot contaminate another person LinkedIn or email identity', async () => {
        world.Tables.get('People')!.push({
            ID: 'person-bob',
            FirstName: 'Bob',
            LastName: 'Jones',
            Title: 'CFO',
            Email: 'bob@orgb.example.org',
            PhotoURL: null,
            EnrichedAt: null,
            Status: 'Active',
        });
        world.Tables.get('ContactMethods')!.push(
            { ID: 'cm-bob-email', PersonID: 'person-bob', ContactTypeID: EMAIL_TYPE_ID, Value: 'bob@orgb.example.org', IsPrimary: true, Label: 'Work' },
            { ID: 'cm-bob-li', PersonID: 'person-bob', ContactTypeID: LINKEDIN_TYPE_ID, Value: 'https://www.linkedin.com/in/bob-jones', IsPrimary: true, Label: null },
        );

        const contaminated = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-jane-1',
                Email: 'bob@orgb.example.org',
                LinkedInURL: 'https://www.linkedin.com/in/bob-jones',
            }),
            TargetOrganizationID: ORG_B_ID,
        });
        expect(contaminated.MatchOutcome).toBe('NeedsReview');
        expect(contaminated.ReviewCandidatePersonIDs).toEqual(expect.arrayContaining(['person-jane', 'person-bob']));
        expect(world.SaveCallCount).toBe(0);
    });

    it('H7 regression: case-sensitive non-UUID primary keys are NOT collapsed', async () => {
        world.Tables.set('People', [
            { ID: 'PersonA', FirstName: 'Alex', LastName: 'Kim', Title: 'VP', Email: 'alex@orga.example.org', PhotoURL: null, EnrichedAt: null, Status: 'Active' },
            { ID: 'persona', FirstName: 'Alex', LastName: 'Kim', Title: 'VP', Email: 'alex@orga.example.org', PhotoURL: null, EnrichedAt: null, Status: 'Active' },
        ]);
        world.Tables.set('ContactMethods', []);
        world.Tables.set('PersonExternalIdentities', []);
        world.Tables.set('Relationships', []);

        const result = await engine.SyncPerson({
            Match: makeMatch({ ApolloPersonID: null, LinkedInURL: null, FirstName: 'Alex', LastName: 'Kim', Email: 'alex@orga.example.org' }),
            TargetOrganizationID: ORG_B_ID,
        });
        expect(result.MatchOutcome).toBe('NeedsReview');
        expect(result.ReviewCandidatePersonIDs).toEqual(['PersonA', 'persona']);
        expect(world.SaveCallCount).toBe(0);
    });

    it('H8 regression: truncated identity query fails closed instead of accepting an ambiguous match as unique', async () => {
        world.TruncateEntity = (entityName, rows) =>
            entityName === 'PersonExternalIdentities' ? { Rows: rows.slice(0, 1), TotalRowCount: 2 } : null;

        await expect(
            engine.SyncPerson({
                Match: makeMatch({ ApolloPersonID: 'ap-jane-1' }),
                TargetOrganizationID: ORG_B_ID,
            }),
        ).rejects.toThrow(/Truncated query/);
        expect(world.SaveCallCount).toBe(0);
    });

    it('H9 regression: FillEmptyOnly recomputes inside transaction and preserves concurrent manual organization edits', async () => {
        // City starts empty; right before the transaction begins, a concurrent manual edit fills City.
        world.Rows('Organizations').find((o) => o.ID === ORG_B_ID)!.City = null;
        world.OnBeforeBeginTransaction = () => {
            world.Rows('Organizations').find((o) => o.ID === ORG_B_ID)!.City = 'Manual Concurrent City';
        };

        const orgPayload = makeOrgPayload({ city: 'Vendor City', phone: '555-0100', facebook_url: 'https://fb.example.org/unmapped' });
        const result = await engine.SyncOrganization(ORG_B_ID, orgPayload, { FieldMergePolicy: 'FillEmptyOnly' });
        expect(result.Action).toBe('Updated');
        expect(result.ChangedFields).toEqual(['PhoneNumber']);
        expect(world.Rows('Organizations').find((o) => o.ID === ORG_B_ID)).toMatchObject({
            City: 'Manual Concurrent City',
            Phone: '555-0100',
        });

        // Replay with unmapped facebook_url must still be strict zero-write idempotent (H11)!
        const saves = world.SaveCallCount;
        const replay = await engine.SyncOrganization(ORG_B_ID, orgPayload, { FieldMergePolicy: 'FillEmptyOnly' });
        expect(replay.Action).toBe('Unchanged');
        expect(replay.NoOp).toBe(true);
        expect(world.SaveCallCount).toBe(saves);
    });

    it('H10 regression: invalid FieldMergePolicy throws instead of falling through to OverwriteAll', async () => {
        await expect(
            engine.SyncOrganization(ORG_A_ID, makeOrgPayload({ city: 'Dallas' }), {
                FieldMergePolicy: 'fillEmptyOnly' as FieldMergePolicy,
            }),
        ).rejects.toThrow(/Invalid OrganizationSyncOptions\.FieldMergePolicy/);
        expect(world.SaveCallCount).toBe(0);
    });

    it('H14 regression: reconciles missing primary email ContactMethod when scalar Person.Email exists without a primary ContactMethod', async () => {
        world.Tables.set('ContactMethods', [
            { ID: 'cm-jane-li', PersonID: 'person-jane', ContactTypeID: LINKEDIN_TYPE_ID, Value: 'https://www.linkedin.com/in/Jane-Doe/', IsPrimary: true, Label: null },
        ]);

        const res = await engine.SyncPerson({
            Match: makeMatch({ ApolloPersonID: 'ap-jane-1', Email: 'jane@orga.example.org' }),
            TargetOrganizationID: ORG_A_ID,
        });
        expect(res.Action).toBe('Updated');
        const primaryEmails = world
            .Rows('ContactMethods')
            .filter((cm) => cm.ContactTypeID === EMAIL_TYPE_ID && cm.IsPrimary === true);
        expect(primaryEmails).toHaveLength(1);
        expect(primaryEmails[0].Value).toBe('jane@orga.example.org');
    });

    it('H18 regression: unrelated older current employment entry cannot end-date a 2022 relationship in 2018', async () => {
        const observedAt = new Date('2026-08-01T00:00:00Z');
        const result = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-jane-1',
                Title: 'CTO',
                Email: 'jane@orgb.example.org',
                Organization: { ApolloOrganizationID: 'ap-org-b', Name: 'Org Beta', Domain: 'orgb.example.org' },
                Employment: [
                    {
                        OrganizationName: 'Unrelated Advisory Board',
                        ApolloOrganizationID: 'ap-board',
                        OrganizationDomain: null,
                        Title: 'Advisor',
                        StartDate: '2018-01-01',
                        EndDate: null,
                        IsCurrent: true,
                    },
                ],
            }),
            TargetOrganizationID: ORG_B_ID,
            TargetOrganizationName: 'Org Beta',
            ObservedAt: observedAt,
        });

        expect(result.Action).toBe('MovedOrganization');
        expect(world.Rows('Relationships').find((r) => r.ID === 'rel-jane-orga')?.EndDate).toEqual(observedAt);
    });

    it('M1 & M3 regression: throwing OnMove preserves committed move result, and multiple concurrent active employers hold as NeedsReview', async () => {
        const moveResult = await engine.SyncPerson(
            {
                Match: makeMatch({ ApolloPersonID: 'ap-jane-1', Title: 'VP Tech', Email: 'jane@orgb.example.org' }),
                TargetOrganizationID: ORG_B_ID,
            },
            {
                OnMove: () => {
                    throw new Error('webhook timeout');
                },
            },
        );
        expect(moveResult.Action).toBe('MovedOrganization');
        expect(moveResult.NoOp).toBe(false);
        expect(moveResult.MoveEvent).not.toBeNull();
        expect(moveResult.NotificationError).toBe('webhook timeout');
        expect(moveResult.Errors).toEqual([]);

        // M3: Add a second active relationship at Org A so Jane has concurrent active A and B.
        world.Tables.get('Relationships')!.push({
            ID: 'rel-concurrent-a',
            FromPersonID: 'person-jane',
            ToOrganizationID: ORG_A_ID,
            RelationshipTypeID: EMPLOYEE_TYPE_ID,
            Title: 'Advisor',
            StartDate: new Date('2026-01-01T00:00:00Z'),
            EndDate: null,
            Status: 'Active',
            Source: 'Manual',
            SourceSystem: null,
        });
        const multiRes = await engine.SyncPerson({
            Match: makeMatch({ ApolloPersonID: 'ap-jane-1', Title: 'VP Tech', Email: 'jane@orgb.example.org' }),
            TargetOrganizationID: ORG_B_ID,
        });
        expect(multiRes.MatchOutcome).toBe('NeedsReview');
        expect(multiRes.ReviewReason).toContain('multiple concurrent active');
    });

    it('rolls back entire employer move atomically if a mid-move write fails', async () => {
        const moveEvents: PersonMoveEvent[] = [];
        world.FailSave = (entity) =>
            entity.EntityInfo.Name === 'Relationships' && entity.Values.ToOrganizationID === ORG_B_ID;

        const result = await engine.SyncPerson(
            { Match: makeMatch({ ApolloPersonID: 'ap-jane-1', Title: 'VP of Technology', Email: 'jane.new@orgb.example.org' }), TargetOrganizationID: ORG_B_ID },
            { OnMove: (event) => { moveEvents.push(event); } },
        );

        expect(result.Errors.length).toBeGreaterThan(0);
        expect(world.TransactionBegins).toBe(1);
        expect(world.TransactionCommits).toBe(0);
        expect(world.TransactionRollbacks).toBe(1);
        expect(moveEvents).toHaveLength(0);
        expect(world.Rows('People')[0]).toMatchObject({ Title: 'Director of IT', Email: 'jane@orga.example.org' });
        expect(world.Rows('Relationships')[0]).toMatchObject({ ID: 'rel-jane-orga', Status: 'Active', EndDate: null });
    });

    it('FilterDiscoveryCandidates skips recently enriched unchanged people and keeps unseen, stale, moved, or promoted people', async () => {
        const now = new Date('2026-01-15T00:00:00Z');
        const filtered = await engine.FilterDiscoveryCandidates(
            [
                { ApolloPersonID: 'ap-jane-1', OrganizationID: ORG_A_ID, Title: 'Director of IT' },
                { ApolloPersonID: 'ap-brand-new', OrganizationID: ORG_A_ID, Title: 'CFO' },
            ],
            { RefreshMatchedDays: 30, Now: now },
        );
        expect(filtered.map((c) => c.ApolloPersonID)).toEqual(['ap-brand-new']);

        const promoted = await engine.FilterDiscoveryCandidates(
            [{ ApolloPersonID: 'ap-jane-1', OrganizationID: ORG_A_ID, Title: 'VP of IT' }],
            { RefreshMatchedDays: 30, Now: now },
        );
        expect(promoted.map((c) => c.ApolloPersonID)).toEqual(['ap-jane-1']);

        const moved = await engine.FilterDiscoveryCandidates(
            [{ ApolloPersonID: 'ap-jane-1', OrganizationID: ORG_B_ID, Title: 'Director of IT' }],
            { RefreshMatchedDays: 30, Now: now },
        );
        expect(moved.map((c) => c.ApolloPersonID)).toEqual(['ap-jane-1']);

        const stale = await engine.FilterDiscoveryCandidates(
            [{ ApolloPersonID: 'ap-jane-1', OrganizationID: ORG_A_ID, Title: 'Director of IT' }],
            { RefreshMatchedDays: 30, Now: new Date('2026-03-10T00:00:00Z') },
        );
        expect(stale.map((c) => c.ApolloPersonID)).toEqual(['ap-jane-1']);
    });

    // ── Round 2 Regression Tests (C2, H1, H4, H6, H9, H14, H18) ─────────────

    it('C2 R2 regression: revalidates positive identity evidence inside transaction', async () => {
        world.Tables.set('PersonExternalIdentities', []);
        world.Tables.set('ContactMethods', []);
        world.OnBeforeBeginTransaction = () => {
            world.Rows('People')[0].Email = null;
        };

        const result = await engine.SyncMatchedPerson('person-jane', {
            Match: makeMatch({ ApolloPersonID: null, LinkedInURL: null }),
            TargetOrganizationID: ORG_B_ID,
        });
        expect(result.MatchOutcome).toBe('NeedsReview');
        expect(world.SaveCallCount).toBe(0);
    });

    it('H1 & H9 R2 regression: serializes moves and FillEmptyOnly org updates across separate engine instances sharing one provider', async () => {
        const peer = () => new ApolloPersonSyncEngine(buildJunctionAdapter(world));
        const input = { Match: makeMatch({ ApolloPersonID: 'ap-jane-1' }), TargetOrganizationID: ORG_B_ID };
        await Promise.all([engine.SyncPerson(input), peer().SyncPerson(input)]);
        expect(world.Rows('Relationships').filter((r) => r.Status === 'Active')).toHaveLength(1);

        const savesBeforeOrg = world.SaveCallCount;
        await Promise.all([
            engine.SyncOrganization(ORG_B_ID, makeOrgPayload({ city: 'City-0' }), { FieldMergePolicy: 'FillEmptyOnly' }),
            peer().SyncOrganization(ORG_B_ID, makeOrgPayload({ city: 'City-1' }), { FieldMergePolicy: 'FillEmptyOnly' }),
        ]);
        expect(world.SaveCallCount - savesBeforeOrg).toBe(1);
    });

    it('H4 R2 regression: collects ALL conflicting owners across multi-hit branches and checks direct LinkedIn column', async () => {
        world.Rows('People').push(
            { ID: 'person-b', FirstName: 'B', LastName: 'User', Title: 'VP', Email: 'b@example.org', PhotoURL: null, EnrichedAt: null, Status: 'Active' },
            { ID: 'person-c', FirstName: 'C', LastName: 'User', Title: 'VP', Email: 'c@example.org', PhotoURL: null, EnrichedAt: null, Status: 'Active' },
        );
        const ids = world.Rows('PersonExternalIdentities');
        ids.push({ ...ids[0], ID: 'ext-b', PersonID: 'person-b' });

        const result = await engine.SyncPerson({
            Match: makeMatch({ ApolloPersonID: 'ap-jane-1', Email: 'c@example.org' }),
        });
        expect(result.MatchOutcome).toBe('NeedsReview');
        expect(result.ReviewCandidatePersonIDs).toEqual(expect.arrayContaining(['person-jane', 'person-b', 'person-c']));
    });

    it('H6 R2 regression: normalizes batch Apollo ID predicates with LTRIM(RTRIM(...))', async () => {
        runViewMock.mockClear();
        await buildJunctionAdapter(world).FindRecentExternalMatches(['ap-jane-1']);
        expect(runViewMock.mock.calls[0][0].ExtraFilter).toContain('LTRIM(RTRIM([ExternalID])) IN');
    });

    it('H14 R2 regression: missing-primary ContactMethod reconciliation preserves curated scalar email under FillEmptyOnly', async () => {
        world.Tables.set('ContactMethods', [
            { ID: 'cm-jane-li', PersonID: 'person-jane', ContactTypeID: LINKEDIN_TYPE_ID, Value: 'https://www.linkedin.com/in/Jane-Doe/', IsPrimary: true, Label: null },
        ]);
        await engine.SyncPerson(
            { Match: makeMatch({ ApolloPersonID: 'ap-jane-1', Email: 'vendor@orga.example.org' }) },
            { PersonFieldMergePolicy: 'FillEmptyOnly' },
        );
        expect(world.Rows('People')[0].Email).toBe('jane@orga.example.org');
        const primaries = world.Rows('ContactMethods').filter((cm) => cm.ContactTypeID === EMAIL_TYPE_ID && cm.IsPrimary === true);
        expect(primaries).toHaveLength(1);
        expect(primaries[0].Value).toBe('jane@orga.example.org');
    });

    it('H18 R2 regression: never closes prior employment before its StartDate even with an earlier ObservedAt', async () => {
        await engine.SyncPerson({
            Match: makeMatch({ ApolloPersonID: 'ap-jane-1' }),
            TargetOrganizationID: ORG_B_ID,
            ObservedAt: new Date('2021-01-01T00:00:00Z'),
        });
        const oldRel = world.Rows('Relationships').find((r) => r.ID === 'rel-jane-orga');
        expect(oldRel?.EndDate).toBeInstanceOf(Date);
        expect((oldRel?.EndDate as Date).getTime()).toBeGreaterThanOrEqual(new Date('2022-03-01T00:00:00Z').getTime());
    });

    it('C2 R3 regression: rejects stale VerifiedByQueryChannel email value replaced before transaction start', async () => {
        world.Tables.set('PersonExternalIdentities', []);
        world.Tables.set('ContactMethods', []);
        world.OnBeforeBeginTransaction = () => {
            world.Rows('People')[0].Email = 'different@orga.example.org';
        };
        const result = await engine.SyncMatchedPerson('person-jane', {
            Match: makeMatch({ ApolloPersonID: null, LinkedInURL: null, Email: 'new@orgb.example.org', Title: 'CTO' }),
            VerifiedByQueryChannel: 'Email',
            TargetOrganizationID: ORG_B_ID,
        });
        expect(result.MatchOutcome).toBe('NeedsReview');
        expect(world.SaveCallCount).toBe(0);
    });

    it('H1 R3 regression: serializes concurrent moves matching the same person via disjoint Apollo ID and Email channels', async () => {
        const peer = () => new ApolloPersonSyncEngine(buildJunctionAdapter(world));
        await Promise.all([
            engine.SyncPerson({
                Match: makeMatch({ ApolloPersonID: 'ap-jane-1', LinkedInURL: null, Email: 'jane.new@orgb.example.org', Title: 'CTO' }),
                TargetOrganizationID: ORG_B_ID,
            }),
            peer().SyncPerson({
                Match: makeMatch({ ApolloPersonID: null, LinkedInURL: null, Email: 'jane@orga.example.org', Title: 'CTO' }),
                TargetOrganizationID: ORG_B_ID,
            }),
        ]);
        expect(world.Rows('Relationships').filter((r) => r.Status === 'Active')).toHaveLength(1);
    });

    it('H14 R3 regression: duplicate matching primary ContactMethod rows are collapsed to strictly ONE primary row', async () => {
        world.Tables.get('ContactMethods')!.unshift({
            ID: 'cm-dup-primary-b',
            PersonID: 'person-jane',
            ContactTypeID: EMAIL_TYPE_ID,
            Value: 'jane.new@orgb.example.org',
            IsPrimary: true,
            Label: 'Work',
        });
        world.Tables.get('ContactMethods')!.push({
            ID: 'cm-dup-primary-b-2',
            PersonID: 'person-jane',
            ContactTypeID: EMAIL_TYPE_ID,
            Value: 'jane.new@orgb.example.org',
            IsPrimary: true,
            Label: 'Work',
        });
        await engine.SyncPerson({
            Match: makeMatch({ ApolloPersonID: 'ap-jane-1', Email: 'jane.new@orgb.example.org', Title: 'CTO' }),
            TargetOrganizationID: ORG_B_ID,
        });
        const primaries = world.Rows('ContactMethods').filter((cm) => cm.ContactTypeID === EMAIL_TYPE_ID && cm.IsPrimary === true);
        expect(primaries).toHaveLength(1);
    });

    it('H18 R3 regression: explicit TargetOrganizationName takes precedence over response Organization domain when picking move StartDate', async () => {
        const result = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-jane-1',
                Title: 'VP',
                Email: 'jane@orgb.example.org',
                Organization: { ApolloOrganizationID: 'ap-org-a', Name: 'Org Alpha', Domain: 'orga.example.org' },
                Employment: [
                    { OrganizationName: 'Org Alpha', ApolloOrganizationID: 'ap-org-a', OrganizationDomain: 'orga.example.org', Title: 'Dir', StartDate: '2023-02-01', EndDate: null, IsCurrent: true },
                    { OrganizationName: 'Org Beta', ApolloOrganizationID: 'ap-org-b', OrganizationDomain: 'orgb.example.org', Title: 'VP', StartDate: '2026-01-15', EndDate: null, IsCurrent: true },
                ],
            }),
            TargetOrganizationID: ORG_B_ID,
            TargetOrganizationName: 'Org Beta',
            ObservedAt: new Date('2026-06-01T00:00:00Z'),
        });
        expect(result.Action).toBe('MovedOrganization');
        expect(result.MoveEvent?.EffectiveDate).toEqual(new Date('2026-01-15T00:00:00Z'));
    });

    it('emits structured PersonTitleChangeEvent and invokes post-commit OnTitleChange on same-org promotion (even when other fields also update)', async () => {
        const titleEvents: Array<{ PreviousTitle: string | null; NewTitle: string | null; OrganizationID: string | number | null; RelationshipID: string | number | null; MatchedBy: string }> = [];
        const moveEvents: unknown[] = [];
        const observedAt = new Date('2026-08-15T00:00:00Z');

        const promotion = await engine.SyncPerson(
            {
                Match: makeMatch({
                    ApolloPersonID: 'ap-jane-1',
                    FirstName: 'Jane',
                    LastName: 'Doe',
                    Title: 'Chief Executive Officer',
                    Email: 'jane@orga.example.org',
                    LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                    PhotoURL: 'https://cdn.example.org/jane-ceo.jpg',
                }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
                ObservedAt: observedAt,
            },
            {
                OnMove: (ev) => { moveEvents.push(ev); },
                OnTitleChange: (ev) => { titleEvents.push(ev); },
            },
        );

        expect(promotion.MatchOutcome).toBe('Matched');
        expect(promotion.NoOp).toBe(false);
        expect(promotion.MoveEvent).toBeNull();
        expect(moveEvents).toHaveLength(0);
        expect(promotion.TitleChangeEvent).toMatchObject({
            PersonID: 'person-jane',
            OrganizationID: ORG_A_ID,
            OrganizationName: 'Org Alpha',
            RelationshipID: 'rel-jane-orga',
            PreviousTitle: 'Director of IT',
            NewTitle: 'Chief Executive Officer',
            EffectiveDate: observedAt,
            MatchedBy: 'ApolloPersonID',
        });
        expect(titleEvents).toHaveLength(1);
        expect(titleEvents[0]).toMatchObject({
            PreviousTitle: 'Director of IT',
            NewTitle: 'Chief Executive Officer',
            OrganizationID: ORG_A_ID,
            RelationshipID: 'rel-jane-orga',
            MatchedBy: 'ApolloPersonID',
        });

        // Re-running with leading/trailing whitespace produces zero writes and no duplicate TitleChangeEvent.
        const savesBefore = world.SaveCallCount;
        const replay = await engine.SyncPerson(
            {
                Match: makeMatch({
                    ApolloPersonID: 'ap-jane-1',
                    FirstName: 'Jane',
                    LastName: 'Doe',
                    Title: '  Chief Executive Officer  ',
                    Email: 'jane@orga.example.org',
                    LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                    PhotoURL: 'https://cdn.example.org/jane-ceo.jpg',
                }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            {
                OnTitleChange: (ev) => { titleEvents.push(ev); },
            },
        );
        expect(replay.NoOp).toBe(true);
        expect(replay.Action).toBe('Unchanged');
        expect(replay.TitleChangeEvent).toBeNull();
        expect(titleEvents).toHaveLength(1);
        expect(world.SaveCallCount).toBe(savesBefore);

        // Case-only / multi-space normalization tweak must NOT fire a spurious TitleChangeEvent.
        const cosmeticReplay = await engine.SyncPerson(
            {
                Match: makeMatch({
                    ApolloPersonID: 'ap-jane-1',
                    FirstName: 'Jane',
                    LastName: 'Doe',
                    Title: 'chief   executive officer',
                    Email: 'jane@orga.example.org',
                    LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                    PhotoURL: 'https://cdn.example.org/jane-ceo.jpg',
                }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            {
                OnTitleChange: (ev) => { titleEvents.push(ev); },
            },
        );
        expect(cosmeticReplay.TitleChangeEvent).toBeNull();
        expect(titleEvents).toHaveLength(1);
    });

    it('does not double-fire OnTitleChange on cross-org moves and isolates post-commit OnTitleChange errors', async () => {
        const titleEvents: unknown[] = [];
        const moveEvents: unknown[] = [];

        // Cross-org move with a new title emits ONLY MoveEvent / OnMove, never TitleChangeEvent / OnTitleChange.
        const moveRes = await engine.SyncPerson(
            {
                Match: makeMatch({
                    ApolloPersonID: 'ap-jane-1',
                    FirstName: 'Jane',
                    LastName: 'Doe',
                    Title: 'Chief Executive Officer',
                    Email: 'jane@orgb.example.org',
                    LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                }),
                TargetOrganizationID: ORG_B_ID,
                TargetOrganizationName: 'Org Beta',
                ObservedAt: new Date('2026-09-01T00:00:00Z'),
            },
            {
                OnMove: (ev) => { moveEvents.push(ev); },
                OnTitleChange: (ev) => { titleEvents.push(ev); },
            },
        );
        expect(moveRes.Action).toBe('MovedOrganization');
        expect(moveRes.MoveEvent).not.toBeNull();
        expect(moveRes.TitleChangeEvent).toBeNull();
        expect(moveEvents).toHaveLength(1);
        expect(titleEvents).toHaveLength(0);

        // Subsequent same-org title change where OnTitleChange throws preserves the committed title update.
        const throwingTitleChange = await engine.SyncPerson(
            {
                Match: makeMatch({
                    ApolloPersonID: 'ap-jane-1',
                    FirstName: 'Jane',
                    LastName: 'Doe',
                    Title: 'President & CEO',
                    Email: 'jane@orgb.example.org',
                    LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                }),
                TargetOrganizationID: ORG_B_ID,
                TargetOrganizationName: 'Org Beta',
                ObservedAt: new Date('2026-10-01T00:00:00Z'),
            },
            {
                OnTitleChange: () => {
                    throw new Error('downstream alert queue unavailable');
                },
            },
        );
        expect(throwingTitleChange.Action).toBe('ChangedTitle');
        expect(throwingTitleChange.Errors).toEqual([]);
        expect(throwingTitleChange.NotificationError).toContain('downstream alert queue unavailable');
        expect(throwingTitleChange.TitleChangeEvent).toMatchObject({
            PreviousTitle: 'Chief Executive Officer',
            NewTitle: 'President & CEO',
            OrganizationID: ORG_B_ID,
        });
        expect(world.Rows('People').find((p) => p.ID === 'person-jane')?.Title).toBe('President & CEO');
    });

    it('suppresses false TitleChangeEvent when backfilling null Person.Title to match existing Relationship.Title', async () => {
        const jane = world.Rows('People').find((p) => p.ID === 'person-jane');
        if (jane) jane.Title = null;

        const titleEvents: unknown[] = [];
        const res = await engine.SyncPerson(
            {
                Match: makeMatch({
                    ApolloPersonID: 'ap-jane-1',
                    FirstName: 'Jane',
                    LastName: 'Doe',
                    Title: 'Director of IT',
                    Email: 'jane@orga.example.org',
                    LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            {
                OnTitleChange: (ev) => { titleEvents.push(ev); },
            },
        );

        expect(res.NoOp).toBe(false);
        expect(res.TitleChangeEvent).toBeNull();
        expect(titleEvents).toHaveLength(0);
    });

    it('F-1 regression: unresolved new employer with new title does NOT emit a false same-org TitleChangeEvent at the old employer', async () => {
        const titleEvents: unknown[] = [];
        const moveEvents: unknown[] = [];

        const res = await engine.SyncPerson(
            {
                Match: makeMatch({
                    ApolloPersonID: 'ap-jane-1',
                    FirstName: 'Jane',
                    LastName: 'Doe',
                    Title: 'Chief Executive Officer',
                    Email: 'jane@orggamma.example.org',
                    LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                    Organization: { ApolloOrganizationID: 'ap-org-gamma', Name: 'Org Gamma', Domain: 'orggamma.example.org' },
                }),
                TargetOrganizationName: 'Org Gamma',
                TargetOrganizationDomain: 'orggamma.example.org',
                ObservedAt: new Date('2026-09-10T00:00:00Z'),
            },
            {
                OnMove: (ev) => { moveEvents.push(ev); },
                OnTitleChange: (ev) => { titleEvents.push(ev); },
            },
        );

        expect(res.MoveEvent).toBeNull();
        expect(res.TitleChangeEvent).toBeNull();
        expect(moveEvents).toHaveLength(0);
        expect(titleEvents).toHaveLength(0);
    });

    it('F-2 regression: joining an organization with only ended prior relationships does NOT emit a same-org TitleChangeEvent', async () => {
        const rel = world.Rows('Relationships').find((r) => r.ID === 'rel-jane-orga');
        if (rel) {
            rel.Status = 'Former';
            rel.EndDate = new Date('2026-01-15T00:00:00Z');
        }

        const titleEvents: unknown[] = [];
        const res = await engine.SyncPerson(
            {
                Match: makeMatch({
                    ApolloPersonID: 'ap-jane-1',
                    FirstName: 'Jane',
                    LastName: 'Doe',
                    Title: 'Chief Executive Officer',
                    Email: 'jane@orgb.example.org',
                    LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                }),
                TargetOrganizationID: ORG_B_ID,
                TargetOrganizationName: 'Org Beta',
                ObservedAt: new Date('2026-09-12T00:00:00Z'),
            },
            {
                OnTitleChange: (ev) => { titleEvents.push(ev); },
            },
        );

        expect(res.NoOp).toBe(false);
        expect(res.MoveEvent).toBeNull();
        expect(res.TitleChangeEvent).toBeNull();
        expect(titleEvents).toHaveLength(0);
    });

    it('F-3 regression: FillEmptyOnly backfilling null Person.Title when active relationship retains its curated title does NOT emit a false promotion', async () => {
        const jane = world.Rows('People').find((p) => p.ID === 'person-jane');
        if (jane) jane.Title = null;

        const titleEvents: unknown[] = [];
        const res = await engine.SyncPerson(
            {
                Match: makeMatch({
                    ApolloPersonID: 'ap-jane-1',
                    FirstName: 'Jane',
                    LastName: 'Doe',
                    Title: 'Chief Executive Officer',
                    Email: 'jane@orga.example.org',
                    LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            {
                PersonFieldMergePolicy: 'FillEmptyOnly',
                OnTitleChange: (ev) => { titleEvents.push(ev); },
            },
        );

        expect(res.NoOp).toBe(false);
        expect(world.Rows('Relationships').find((r) => r.ID === 'rel-jane-orga')?.Title).toBe('Director of IT');
        expect(res.TitleChangeEvent).toBeNull();
        expect(titleEvents).toHaveLength(0);
    });

    it('F-4 regression: custom adapter omitting UpdateActiveRelationshipTitle fires TitleChangeEvent once and stays zero-write idempotent on replay', async () => {
        const baseAdapter = buildJunctionAdapter(world);
        const adapterWithoutRelTitle: IApolloPersonStoreAdapter = {
            LockScope: baseAdapter.LockScope,
            RunInTransaction: (work) => baseAdapter.RunInTransaction(work),
            FindByApolloPersonID: (id) => baseAdapter.FindByApolloPersonID(id),
            FindByNormalizedLinkedInURL: (url) => baseAdapter.FindByNormalizedLinkedInURL(url),
            FindByEmail: (email) => baseAdapter.FindByEmail(email),
            FindByNormalizedName: (first, last) => baseAdapter.FindByNormalizedName(first, last),
            LoadPersonByID: (id) => baseAdapter.LoadPersonByID(id),
            CreatePerson: (input) => baseAdapter.CreatePerson(input),
            UpdatePersonFields: (id, fields) => baseAdapter.UpdatePersonFields(id, fields),
            RotatePrimaryEmail: (input) => baseAdapter.RotatePrimaryEmail(input),
            EndEmploymentRelationships: (input) => baseAdapter.EndEmploymentRelationships(input),
            CreateEmploymentRelationship: (input) => baseAdapter.CreateEmploymentRelationship(input),
            ResolveOrganizationID: (org) => baseAdapter.ResolveOrganizationID(org),
        };
        const customEngine = new ApolloPersonSyncEngine(adapterWithoutRelTitle);

        const titleEvents: unknown[] = [];
        const match = makeMatch({
            ApolloPersonID: 'ap-jane-1',
            FirstName: 'Jane',
            LastName: 'Doe',
            Title: 'Chief Executive Officer',
            Email: 'jane@orga.example.org',
            LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
            Organization: { ApolloOrganizationID: 'ap-org-a', Name: 'Org Alpha', Domain: 'orga.example.org' },
        });

        // Also exercises F-5 domain-based organization resolution (no explicit TargetOrganizationID).
        const first = await customEngine.SyncPerson(
            { Match: match, ObservedAt: new Date('2026-09-20T00:00:00Z') },
            { OnTitleChange: (ev) => { titleEvents.push(ev); } },
        );
        expect(first.NoOp).toBe(false);
        expect(first.TitleChangeEvent).toMatchObject({
            PersonID: 'person-jane',
            OrganizationID: ORG_A_ID,
            RelationshipID: 'rel-jane-orga',
            PreviousTitle: 'Director of IT',
            NewTitle: 'Chief Executive Officer',
            MatchedBy: 'ApolloPersonID',
        });
        expect(titleEvents).toHaveLength(1);
        expect(titleEvents[0]).toEqual(first.TitleChangeEvent);

        const savesBeforeReplay = world.SaveCallCount;
        const second = await customEngine.SyncPerson(
            { Match: match, ObservedAt: new Date('2026-09-21T00:00:00Z') },
            { OnTitleChange: (ev) => { titleEvents.push(ev); } },
        );
        expect(second.NoOp).toBe(true);
        expect(second.Action).toBe('Unchanged');
        expect(second.TitleChangeEvent).toBeNull();
        expect(titleEvents).toHaveLength(1);
        expect(world.SaveCallCount).toBe(savesBeforeReplay);
    });

    it('Cycle 2 F-1 & F-2 regressions: null-title backfill and FillEmptyOnly symmetry hold both with and without UpdateActiveRelationshipTitle', async () => {
        const makeNoRelTitleEngine = () => {
            const base = buildJunctionAdapter(world);
            const adapter: IApolloPersonStoreAdapter = {
                LockScope: base.LockScope,
                RunInTransaction: (work) => base.RunInTransaction(work),
                FindByApolloPersonID: (id) => base.FindByApolloPersonID(id),
                FindByNormalizedLinkedInURL: (url) => base.FindByNormalizedLinkedInURL(url),
                FindByEmail: (email) => base.FindByEmail(email),
                FindByNormalizedName: (first, last) => base.FindByNormalizedName(first, last),
                LoadPersonByID: (id) => base.LoadPersonByID(id),
                CreatePerson: (input) => base.CreatePerson(input),
                UpdatePersonFields: (id, fields) => base.UpdatePersonFields(id, fields),
                RotatePrimaryEmail: (input) => base.RotatePrimaryEmail(input),
                EndEmploymentRelationships: (input) => base.EndEmploymentRelationships(input),
                CreateEmploymentRelationship: (input) => base.CreateEmploymentRelationship(input),
                ResolveOrganizationID: (org) => base.ResolveOrganizationID(org),
            };
            return new ApolloPersonSyncEngine(adapter);
        };

        const setTitles = (personTitle: string | null, relTitle: string | null): void => {
            const p = world.Rows('People').find((row) => row.ID === 'person-jane');
            const r = world.Rows('Relationships').find((row) => row.ID === 'rel-jane-orga');
            if (p) p.Title = personTitle;
            if (r) r.Title = relTitle;
        };

        // (a) Adapter without UpdateActiveRelationshipTitle: Person.Title=null, rel.Title='CEO', incoming 'CEO' -> no event + zero-write replay
        setTitles(null, 'CEO');
        const eventsA: unknown[] = [];
        const customA = makeNoRelTitleEngine();
        const resA = await customA.SyncPerson(
            {
                Match: makeMatch({ ApolloPersonID: 'ap-jane-1', FirstName: 'Jane', LastName: 'Doe', Title: 'CEO', Email: 'jane@orga.example.org', LinkedInURL: 'https://www.linkedin.com/in/jane-doe' }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            { OnTitleChange: (ev) => { eventsA.push(ev); } },
        );
        expect(resA.TitleChangeEvent).toBeNull();
        expect(eventsA).toHaveLength(0);
        const replayA = await customA.SyncPerson({
            Match: makeMatch({ ApolloPersonID: 'ap-jane-1', FirstName: 'Jane', LastName: 'Doe', Title: 'CEO', Email: 'jane@orga.example.org', LinkedInURL: 'https://www.linkedin.com/in/jane-doe' }),
            TargetOrganizationID: ORG_A_ID,
            TargetOrganizationName: 'Org Alpha',
        });
        expect(replayA.NoOp).toBe(true);

        // (b) Adapter without UpdateActiveRelationshipTitle: Person.Title=null, rel.Title='Director', incoming 'CEO', FillEmptyOnly -> suppressed + zero-write replay
        setTitles(null, 'Director');
        const eventsB: unknown[] = [];
        const resB = await customA.SyncPerson(
            {
                Match: makeMatch({ ApolloPersonID: 'ap-jane-1', FirstName: 'Jane', LastName: 'Doe', Title: 'CEO', Email: 'jane@orga.example.org', LinkedInURL: 'https://www.linkedin.com/in/jane-doe' }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            { PersonFieldMergePolicy: 'FillEmptyOnly', OnTitleChange: (ev) => { eventsB.push(ev); } },
        );
        expect(resB.TitleChangeEvent).toBeNull();
        expect(eventsB).toHaveLength(0);
        const replayB = await customA.SyncPerson(
            {
                Match: makeMatch({ ApolloPersonID: 'ap-jane-1', FirstName: 'Jane', LastName: 'Doe', Title: 'CEO', Email: 'jane@orga.example.org', LinkedInURL: 'https://www.linkedin.com/in/jane-doe' }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            { PersonFieldMergePolicy: 'FillEmptyOnly' },
        );
        expect(replayB.NoOp).toBe(true);

        // (c) Adapter without UpdateActiveRelationshipTitle: Person.Title=null, rel.Title='Director', incoming 'CEO', OverwriteNonEmpty -> emits Director -> CEO once + zero-write replay
        setTitles(null, 'Director');
        const eventsC: unknown[] = [];
        const resC = await customA.SyncPerson(
            {
                Match: makeMatch({ ApolloPersonID: 'ap-jane-1', FirstName: 'Jane', LastName: 'Doe', Title: 'CEO', Email: 'jane@orga.example.org', LinkedInURL: 'https://www.linkedin.com/in/jane-doe' }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            { PersonFieldMergePolicy: 'OverwriteNonEmpty', OnTitleChange: (ev) => { eventsC.push(ev); } },
        );
        expect(resC.TitleChangeEvent).toMatchObject({ PreviousTitle: 'Director', NewTitle: 'CEO', OrganizationID: ORG_A_ID, RelationshipID: 'rel-jane-orga' });
        expect(eventsC).toHaveLength(1);
        const replayC = await customA.SyncPerson(
            {
                Match: makeMatch({ ApolloPersonID: 'ap-jane-1', FirstName: 'Jane', LastName: 'Doe', Title: 'CEO', Email: 'jane@orga.example.org', LinkedInURL: 'https://www.linkedin.com/in/jane-doe' }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            { PersonFieldMergePolicy: 'OverwriteNonEmpty', OnTitleChange: (ev) => { eventsC.push(ev); } },
        );
        expect(replayC.NoOp).toBe(true);
        expect(eventsC).toHaveLength(1);

        // (d) F-2 mirror: Adapter WITH UpdateActiveRelationshipTitle under FillEmptyOnly: Person.Title='Director' (retained), rel.Title=null, incoming 'CEO' -> suppressed
        setTitles('Director', null);
        const eventsD: unknown[] = [];
        const resD = await engine.SyncPerson(
            {
                Match: makeMatch({ ApolloPersonID: 'ap-jane-1', FirstName: 'Jane', LastName: 'Doe', Title: 'CEO', Email: 'jane@orga.example.org', LinkedInURL: 'https://www.linkedin.com/in/jane-doe' }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            { PersonFieldMergePolicy: 'FillEmptyOnly', OnTitleChange: (ev) => { eventsD.push(ev); } },
        );
        expect(resD.TitleChangeEvent).toBeNull();
        expect(eventsD).toHaveLength(0);
    });

    it('Cycle 3 F-1 regression: EndOtherActive bundled with relationship title update still emits TitleChangeEvent (both when Person.Title matches and when Title is excluded from WritableFields)', async () => {
        // Case (a): competing active relationship at Org B + Person.Title already 'CEO', Org A rel still 'Director of IT'.
        world.Rows('Relationships').push({
            ID: 'rel-jane-orgb',
            FromPersonID: 'person-jane',
            ToOrganizationID: ORG_B_ID,
            RelationshipTypeID: EMPLOYEE_TYPE_ID,
            Title: 'Advisor',
            StartDate: new Date('2024-01-01T00:00:00Z'),
            EndDate: null,
            Status: 'Active',
            Source: 'Manual',
            SourceSystem: null,
        });
        const janeA = world.Rows('People').find((p) => p.ID === 'person-jane');
        if (janeA) janeA.Title = 'CEO';

        const eventsA: unknown[] = [];
        const matchA = makeMatch({
            ApolloPersonID: 'ap-jane-1',
            FirstName: 'Jane',
            LastName: 'Doe',
            Title: 'CEO',
            Email: 'jane@orga.example.org',
            LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
        });
        const resA = await engine.SyncPerson(
            { Match: matchA, TargetOrganizationID: ORG_A_ID, TargetOrganizationName: 'Org Alpha', ObservedAt: new Date('2026-09-01T00:00:00Z') },
            { MultipleActiveEmployerPolicy: 'EndOtherActive', OnTitleChange: (ev) => { eventsA.push(ev); } },
        );
        expect(resA.ChangedFields).toContain('EndCompetingRelationships');
        expect(resA.ChangedFields).toContain('RelationshipTitle');
        expect(resA.TitleChangeEvent).toMatchObject({
            PreviousTitle: 'Director of IT',
            NewTitle: 'CEO',
            OrganizationID: ORG_A_ID,
            RelationshipID: 'rel-jane-orga',
        });
        expect(eventsA).toHaveLength(1);

        const replayA = await engine.SyncPerson(
            { Match: matchA, TargetOrganizationID: ORG_A_ID, TargetOrganizationName: 'Org Alpha', ObservedAt: new Date('2026-09-02T00:00:00Z') },
            { MultipleActiveEmployerPolicy: 'EndOtherActive', OnTitleChange: (ev) => { eventsA.push(ev); } },
        );
        expect(replayA.NoOp).toBe(true);
        expect(replayA.TitleChangeEvent).toBeNull();
        expect(eventsA).toHaveLength(1);

        // Case (b): competing active relationship + WritableFields excluding 'Title' still updates RelationshipTitle and emits event.
        const relA = world.Rows('Relationships').find((r) => r.ID === 'rel-jane-orga');
        if (relA) relA.Title = 'Director';
        const janeB = world.Rows('People').find((p) => p.ID === 'person-jane');
        if (janeB) janeB.Title = 'Director';
        world.Rows('Relationships').push({
            ID: 'rel-jane-orgb-2',
            FromPersonID: 'person-jane',
            ToOrganizationID: ORG_B_ID,
            RelationshipTypeID: EMPLOYEE_TYPE_ID,
            Title: 'Board Member',
            StartDate: new Date('2025-01-01T00:00:00Z'),
            EndDate: null,
            Status: 'Active',
            Source: 'Manual',
            SourceSystem: null,
        });

        const eventsB: unknown[] = [];
        const resB = await engine.SyncPerson(
            { Match: matchA, TargetOrganizationID: ORG_A_ID, TargetOrganizationName: 'Org Alpha', ObservedAt: new Date('2026-09-03T00:00:00Z') },
            {
                MultipleActiveEmployerPolicy: 'EndOtherActive',
                WritableFields: ['PhotoURL'],
                OnTitleChange: (ev) => { eventsB.push(ev); },
            },
        );
        expect(resB.TitleChangeEvent).toMatchObject({
            PreviousTitle: 'Director',
            NewTitle: 'CEO',
            OrganizationID: ORG_A_ID,
            RelationshipID: 'rel-jane-orga',
        });
        expect(eventsB).toHaveLength(1);

        const replayB = await engine.SyncPerson(
            { Match: matchA, TargetOrganizationID: ORG_A_ID, TargetOrganizationName: 'Org Alpha', ObservedAt: new Date('2026-09-04T00:00:00Z') },
            {
                MultipleActiveEmployerPolicy: 'EndOtherActive',
                WritableFields: ['PhotoURL'],
                OnTitleChange: (ev) => { eventsB.push(ev); },
            },
        );
        expect(replayB.NoOp).toBe(true);
        expect(replayB.TitleChangeEvent).toBeNull();
        expect(eventsB).toHaveLength(1);
    });

    it('Cycle 3 F-2 regression: TitleChangeEvent.EffectiveDate uses matching new-title StartDate and never backdates to an old position StartDate', async () => {
        const observedAt = new Date('2026-09-01T00:00:00Z');

        // (a) Two current entries at Org Alpha: old title listed first (2018), new title second (2026-08-01) -> uses 2026-08-01.
        const promoWithTwoEntries = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-jane-1',
                FirstName: 'Jane',
                LastName: 'Doe',
                Title: 'CEO',
                Email: 'jane@orga.example.org',
                LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                Organization: { ApolloOrganizationID: 'ap-org-a', Name: 'Org Alpha', Domain: 'orga.example.org' },
                Employment: [
                    { ApolloOrganizationID: 'ap-org-a', OrganizationDomain: 'orga.example.org', OrganizationName: 'Org Alpha', Title: 'Director of IT', StartDate: '2018-01-01T00:00:00Z', EndDate: null, IsCurrent: true },
                    { ApolloOrganizationID: 'ap-org-a', OrganizationDomain: 'orga.example.org', OrganizationName: 'Org Alpha', Title: 'CEO', StartDate: '2026-08-01T00:00:00Z', EndDate: null, IsCurrent: true },
                ],
            }),
            TargetOrganizationID: ORG_A_ID,
            TargetOrganizationName: 'Org Alpha',
            ObservedAt: observedAt,
        });
        expect(promoWithTwoEntries.TitleChangeEvent?.EffectiveDate).toEqual(new Date('2026-08-01T00:00:00Z'));

        // (b) Single current entry still carrying the old title ('CEO' from 2026-08-01) while promoted to 'President & CEO' -> falls back to ObservedAt.
        const promoWithStaleEntry = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-jane-1',
                FirstName: 'Jane',
                LastName: 'Doe',
                Title: 'President & CEO',
                Email: 'jane@orga.example.org',
                LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                Organization: { ApolloOrganizationID: 'ap-org-a', Name: 'Org Alpha', Domain: 'orga.example.org' },
                Employment: [
                    { ApolloOrganizationID: 'ap-org-a', OrganizationDomain: 'orga.example.org', OrganizationName: 'Org Alpha', Title: 'CEO', StartDate: '2026-08-01T00:00:00Z', EndDate: null, IsCurrent: true },
                ],
            }),
            TargetOrganizationID: ORG_A_ID,
            TargetOrganizationName: 'Org Alpha',
            ObservedAt: new Date('2026-10-15T00:00:00Z'),
        });
        expect(promoWithStaleEntry.TitleChangeEvent?.EffectiveDate).toEqual(new Date('2026-10-15T00:00:00Z'));

        // (c) Single current entry matching the new title uses its StartDate.
        const promoWithMatchingEntry = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-jane-1',
                FirstName: 'Jane',
                LastName: 'Doe',
                Title: 'Executive Chair',
                Email: 'jane@orga.example.org',
                LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                Organization: { ApolloOrganizationID: 'ap-org-a', Name: 'Org Alpha', Domain: 'orga.example.org' },
                Employment: [
                    { ApolloOrganizationID: 'ap-org-a', OrganizationDomain: 'orga.example.org', OrganizationName: 'Org Alpha', Title: 'Executive Chair', StartDate: '2026-11-01T00:00:00Z', EndDate: null, IsCurrent: true },
                ],
            }),
            TargetOrganizationID: ORG_A_ID,
            TargetOrganizationName: 'Org Alpha',
            ObservedAt: new Date('2026-11-20T00:00:00Z'),
        });
        expect(promoWithMatchingEntry.TitleChangeEvent?.EffectiveDate).toEqual(new Date('2026-11-01T00:00:00Z'));
    });

    it('Cycle 3 F-3 regression: blank-string Title on Person or Relationship does not emit a false backfill event (with or without UpdateActiveRelationshipTitle)', async () => {
        const makeBlankTitleAdapter = (includeRelUpdate: boolean): IApolloPersonStoreAdapter => {
            const base = buildJunctionAdapter(world);
            const wrapRecord = (rec: StoredPersonRecord): StoredPersonRecord => ({
                ...rec,
                Title: includeRelUpdate ? 'CEO' : '   ',
                ActiveRelationships: rec.ActiveRelationships.map((r) => ({
                    ...r,
                    Title: includeRelUpdate ? '' : 'CEO',
                })),
            });
            const adapter: IApolloPersonStoreAdapter = {
                LockScope: base.LockScope,
                RunInTransaction: (work) => base.RunInTransaction(work),
                FindByApolloPersonID: async (id) => (await base.FindByApolloPersonID(id)).map(wrapRecord),
                FindByNormalizedLinkedInURL: async (url) => (await base.FindByNormalizedLinkedInURL(url)).map(wrapRecord),
                FindByEmail: async (email) => (await base.FindByEmail(email)).map(wrapRecord),
                FindByNormalizedName: async (first, last) => (await base.FindByNormalizedName(first, last)).map(wrapRecord),
                LoadPersonByID: async (id) => {
                    const loaded = await base.LoadPersonByID(id);
                    return loaded ? wrapRecord(loaded) : null;
                },
                CreatePerson: (input) => base.CreatePerson(input),
                UpdatePersonFields: (id, fields) => base.UpdatePersonFields(id, fields),
                RotatePrimaryEmail: (input) => base.RotatePrimaryEmail(input),
                EndEmploymentRelationships: (input) => base.EndEmploymentRelationships(input),
                CreateEmploymentRelationship: (input) => base.CreateEmploymentRelationship(input),
                ResolveOrganizationID: (org) => base.ResolveOrganizationID(org),
                ...(includeRelUpdate ? { UpdateActiveRelationshipTitle: (relId, title) => base.UpdateActiveRelationshipTitle(relId, title) } : {}),
            };
            return adapter;
        };

        const match = makeMatch({
            ApolloPersonID: 'ap-jane-1',
            FirstName: 'Jane',
            LastName: 'Doe',
            Title: 'CEO',
            Email: 'jane@orga.example.org',
            LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
        });

        for (const includeRelUpdate of [true, false]) {
            const events: unknown[] = [];
            const eng = new ApolloPersonSyncEngine(makeBlankTitleAdapter(includeRelUpdate));
            const res = await eng.SyncPerson(
                { Match: match, TargetOrganizationID: ORG_A_ID, TargetOrganizationName: 'Org Alpha' },
                { OnTitleChange: (ev) => { events.push(ev); } },
            );
            expect(res.TitleChangeEvent).toBeNull();
            expect(events).toHaveLength(0);
        }
    });

    it('Cycle 4 F-1 & F-2 regressions: null/blank incoming titles never emit false events on differing Person/Rel titles, and EffectiveDate ignores another employer entry', async () => {
        const setTitles = (personTitle: string | null, relTitle: string | null): void => {
            const p = world.Rows('People').find((row) => row.ID === 'person-jane');
            const r = world.Rows('Relationships').find((row) => row.ID === 'rel-jane-orga');
            if (p) p.Title = personTitle;
            if (r) r.Title = relTitle;
        };

        // F-1(a): OverwriteAll + null incoming title with differing Person ('CTO') and Rel ('Director') -> no TitleChangeEvent
        setTitles('CTO', 'Director');
        const eventsA: unknown[] = [];
        const resA = await engine.SyncPerson(
            {
                Match: makeMatch({ ApolloPersonID: 'ap-jane-1', FirstName: 'Jane', LastName: 'Doe', Title: null, Email: 'jane@orga.example.org', LinkedInURL: 'https://www.linkedin.com/in/jane-doe' }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            { PersonFieldMergePolicy: 'OverwriteAll', OnTitleChange: (ev) => { eventsA.push(ev); } },
        );
        expect(resA.TitleChangeEvent).toBeNull();
        expect(eventsA).toHaveLength(0);

        // F-1(b): OverwriteNonEmpty + null incoming title with stale Person ('Director') and newer Rel ('VP') -> no TitleChangeEvent and Rel stays 'VP'
        setTitles('Director', 'VP');
        const eventsB: unknown[] = [];
        const resB = await engine.SyncPerson(
            {
                Match: makeMatch({ ApolloPersonID: 'ap-jane-1', FirstName: 'Jane', LastName: 'Doe', Title: null, Email: 'jane@orga.example.org', LinkedInURL: 'https://www.linkedin.com/in/jane-doe' }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            { PersonFieldMergePolicy: 'OverwriteNonEmpty', OnTitleChange: (ev) => { eventsB.push(ev); } },
        );
        expect(resB.TitleChangeEvent).toBeNull();
        expect(eventsB).toHaveLength(0);
        expect(world.Rows('Relationships').find((r) => r.ID === 'rel-jane-orga')?.Title).toBe('VP');

        // F-1(c): OverwriteNonEmpty + whitespace-only incoming title -> no TitleChangeEvent and relationship title stays 'VP' (not overwritten or blanked)
        setTitles('Director', 'VP');
        const eventsC: unknown[] = [];
        const resC = await engine.SyncPerson(
            {
                Match: makeMatch({ ApolloPersonID: 'ap-jane-1', FirstName: 'Jane', LastName: 'Doe', Title: '   ', Email: 'jane@orga.example.org', LinkedInURL: 'https://www.linkedin.com/in/jane-doe' }),
                TargetOrganizationID: ORG_A_ID,
                TargetOrganizationName: 'Org Alpha',
            },
            { PersonFieldMergePolicy: 'OverwriteNonEmpty', OnTitleChange: (ev) => { eventsC.push(ev); } },
        );
        expect(resC.TitleChangeEvent).toBeNull();
        expect(eventsC).toHaveLength(0);
        expect(world.Rows('Relationships').find((r) => r.ID === 'rel-jane-orga')?.Title).toBe('VP');

        // F-2: Matching title belongs only to a different employer (Globex) -> EffectiveDate falls back to ObservedAt
        setTitles('Director', 'Director');
        const observedAt = new Date('2026-09-01T00:00:00Z');
        const resD = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-jane-1',
                FirstName: 'Jane',
                LastName: 'Doe',
                Title: 'CEO',
                Email: 'jane@orga.example.org',
                LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                Organization: { ApolloOrganizationID: 'ap-globex', Name: 'Globex', Domain: 'globex.com' },
                Employment: [
                    { ApolloOrganizationID: 'ap-globex', OrganizationDomain: 'globex.com', OrganizationName: 'Globex', Title: 'CEO', StartDate: '2020-01-01T00:00:00Z', EndDate: null, IsCurrent: true },
                ],
            }),
            TargetOrganizationID: ORG_A_ID,
            TargetOrganizationName: 'Org Alpha',
            ObservedAt: observedAt,
        });
        expect(resD.TitleChangeEvent).toMatchObject({
            PreviousTitle: 'Director',
            NewTitle: 'CEO',
            OrganizationID: ORG_A_ID,
            EffectiveDate: observedAt,
        });
    });

    it('Cycle 5 F-1 regression: stored org name variants ("Org Alpha, Inc." vs "Org Alpha") still resolve EffectiveDate via ApolloOrganizationID and matching domain', async () => {
        const orgA = world.Rows('Organizations').find((o) => o.ID === ORG_A_ID);
        if (orgA) orgA.Name = 'Org Alpha, Inc.';

        const setTitles = (t: string): void => {
            const p = world.Rows('People').find((row) => row.ID === 'person-jane');
            const r = world.Rows('Relationships').find((row) => row.ID === 'rel-jane-orga');
            if (p) p.Title = t;
            if (r) r.Title = t;
        };

        // (a) Target organization resolved from Match.Organization with NO caller hints -> ApolloOrganizationID matches even when stored name is 'Org Alpha, Inc.' and entry OrganizationDomain is null.
        setTitles('Director of IT');
        const resFromMatch = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-jane-1',
                FirstName: 'Jane',
                LastName: 'Doe',
                Title: 'CEO',
                Email: 'jane@orga.example.org',
                LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                Organization: { ApolloOrganizationID: 'ap-org-alpha', Name: 'Org Alpha', Domain: 'orga.example.org' },
                Employment: [
                    { ApolloOrganizationID: 'ap-org-alpha', OrganizationDomain: null, OrganizationName: 'Org Alpha', Title: 'CEO', StartDate: '2026-03-01T00:00:00Z', EndDate: null, IsCurrent: true },
                ],
            }),
            ObservedAt: new Date('2026-09-01T00:00:00Z'),
        });
        expect(resFromMatch.TitleChangeEvent?.EffectiveDate).toEqual(new Date('2026-03-01T00:00:00Z'));

        // (b) Explicit TargetOrganizationDomain matches response domain despite name variant -> ApolloOrganizationID matches.
        setTitles('VP of Operations');
        const resWithDomain = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-jane-1',
                FirstName: 'Jane',
                LastName: 'Doe',
                Title: 'President & CEO',
                Email: 'jane@orga.example.org',
                LinkedInURL: 'https://www.linkedin.com/in/jane-doe',
                Organization: { ApolloOrganizationID: 'ap-org-alpha', Name: 'Org Alpha', Domain: 'orga.example.org' },
                Employment: [
                    { ApolloOrganizationID: 'ap-org-alpha', OrganizationDomain: null, OrganizationName: 'Org Alpha', Title: 'President & CEO', StartDate: '2026-06-15T00:00:00Z', EndDate: null, IsCurrent: true },
                ],
            }),
            TargetOrganizationID: ORG_A_ID,
            TargetOrganizationName: 'Org Alpha, Inc.',
            TargetOrganizationDomain: 'orga.example.org',
            ObservedAt: new Date('2026-09-01T00:00:00Z'),
        });
        expect(resWithDomain.TitleChangeEvent?.EffectiveDate).toEqual(new Date('2026-06-15T00:00:00Z'));
    });
});

// ── Suite 2: FlatFKContactStoreAdapter ────────────────────────────────────────

describe('ApolloPersonSyncEngine with FlatFKContactStoreAdapter', () => {
    let world: TransactionalWorld;
    let engine: InstanceType<typeof ApolloPersonSyncEngine>;

    const ACC_A = 'acc-a';
    const ACC_B = 'acc-b';

    beforeEach(() => {
        runViewMock.mockReset();
        world = new TransactionalWorld();
        world.Define('Accounts', ['Domain', 'City', 'Description', 'Phone', 'EnrichedAt'], [
            { ID: ACC_A, Domain: 'orga.example.org', City: 'Denver', Description: 'Manual Org Note', Phone: null, EnrichedAt: null },
            { ID: ACC_B, Domain: 'orgb.example.org', City: null, Description: null, Phone: null, EnrichedAt: null },
        ]);
        world.Define('Contacts', ['AccountID', 'FirstName', 'LastName', 'Title', 'Email', 'ApolloPersonID', 'LinkedInURL', 'EnrichedAt', 'EmailSource', { Name: 'ActivityCount', NeedsQuotes: false }], [
            {
                ID: 'contact-1',
                AccountID: ACC_A,
                FirstName: 'Sam',
                LastName: 'Patel',
                Title: 'IT Manager',
                Email: 'sam@orga.example.org',
                ApolloPersonID: 'ap-sam-1',
                LinkedInURL: 'https://www.linkedin.com/in/sam-patel',
                EnrichedAt: new Date('2026-01-01T00:00:00Z'),
                EmailSource: 'Apollo.io',
                ActivityCount: 0,
            },
        ]);
        world.Define('ContactEmailHistory', ['ContactID', 'Email', { Name: 'IsPrimary', NeedsQuotes: false }, 'RecordedAt'], [
            { ID: 'eh-1', ContactID: 'contact-1', Email: 'sam@orga.example.org', IsPrimary: true, RecordedAt: new Date('2026-01-01T00:00:00Z') },
            { ID: 'eh-stale-primary', ContactID: 'contact-1', Email: 'sam.old@legacy.example.org', IsPrimary: true, RecordedAt: new Date('2024-01-01T00:00:00Z') },
        ]);
        world.Define('ContactEmploymentHistory', ['ContactID', 'Org', 'Title', 'StartDate', 'EndDate', { Name: 'IsCurrent', NeedsQuotes: false }], [
            { ID: 'emp-1', ContactID: 'contact-1', Org: 'Org A', Title: 'IT Manager', StartDate: new Date('2023-01-01T00:00:00Z'), EndDate: null, IsCurrent: true },
        ]);
        world.WireRunView();

        const adapter = new FlatFKContactStoreAdapter({
            Md: world.Provider,
            User: FAKE_USER,
            Contact: {
                EntityName: 'Contacts',
                AccountIDField: 'AccountID',
                FirstNameField: 'FirstName',
                LastNameField: 'LastName',
                TitleField: 'Title',
                EmailField: 'Email',
                ApolloPersonIDField: 'ApolloPersonID',
                LinkedInField: 'LinkedInURL',
                EnrichedAtField: 'EnrichedAt',
                EmailSourceField: 'EmailSource',
                ActivityCountField: 'ActivityCount',
            },
            Account: {
                EntityName: 'Accounts',
                AccountIDField: 'ID',
                DomainField: 'Domain',
                CityField: 'City',
                DescriptionField: 'Description',
                PhoneNumberField: 'Phone',
                EnrichedAtField: 'EnrichedAt',
                Filter: 'EnrichedAt IS NULL',
            },
            EmailHistory: {
                EntityName: 'ContactEmailHistory',
                ContactIDField: 'ContactID',
                EmailField: 'Email',
                IsPrimaryField: 'IsPrimary',
                RecordedAtField: 'RecordedAt',
            },
            EmploymentHistory: {
                EntityName: 'ContactEmploymentHistory',
                ContactIDFieldName: 'ContactID',
                OrganizationFieldName: 'Org',
                TitleFieldName: 'Title',
                StartDateFieldName: 'StartDate',
                EndDateFieldName: 'EndDate',
                IsCurrentFieldName: 'IsCurrent',
            },
        });

        engine = new ApolloPersonSyncEngine(adapter);
    });

    it('moves flat-FK contact A -> B -> A preserving all periods, clearing EndDate on active return, and enforcing exactly ONE primary email (H13, H14)', async () => {
        const moveToB = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-sam-1',
                FirstName: 'Sam',
                LastName: 'Patel',
                Title: 'Director of IT',
                Email: 'sam.patel@orgb.example.org',
                LinkedInURL: 'https://linkedin.com/in/sam-patel',
                Organization: { ApolloOrganizationID: 'ap-org-b', Name: 'Org B', Domain: 'orgb.example.org' },
            }),
            TargetOrganizationID: ACC_B,
            TargetOrganizationName: 'Org B',
            ObservedAt: new Date('2026-07-01T00:00:00Z'),
        });

        expect(moveToB.MatchOutcome).toBe('Matched');
        expect(moveToB.Action).toBe('MovedOrganization');
        expect(world.Rows('Contacts')).toHaveLength(1);
        expect(world.Rows('Contacts')[0]).toMatchObject({ ID: 'contact-1', AccountID: ACC_B, Email: 'sam.patel@orgb.example.org' });

        // H14: ALL prior primary email rows (including stale primary!) demoted -> exactly ONE primary!
        const primaries = world.Rows('ContactEmailHistory').filter((e) => e.IsPrimary === true);
        expect(primaries).toHaveLength(1);
        expect(primaries[0].Email).toBe('sam.patel@orgb.example.org');

        // Idempotent replay produces zero writes!
        const savesBefore = world.SaveCallCount;
        const replay = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-sam-1',
                FirstName: 'Sam',
                LastName: 'Patel',
                Title: 'Director of IT',
                Email: 'sam.patel@orgb.example.org',
                LinkedInURL: 'https://linkedin.com/in/sam-patel',
            }),
            TargetOrganizationID: ACC_B,
            TargetOrganizationName: 'Org B',
        });
        expect(replay.Action).toBe('Unchanged');
        expect(replay.NoOp).toBe(true);
        expect(world.SaveCallCount).toBe(savesBefore);

        // H13: Return move B -> A with same original title 'IT Manager' preserves closed Org A row AND creates a new active Org A row with EndDate: null!
        const returnToA = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-sam-1',
                FirstName: 'Sam',
                LastName: 'Patel',
                Title: 'IT Manager',
                Email: 'sam.return@orga.example.org',
                LinkedInURL: 'https://linkedin.com/in/sam-patel',
            }),
            TargetOrganizationID: ACC_A,
            TargetOrganizationName: 'Org A',
            ObservedAt: new Date('2027-01-15T00:00:00Z'),
        });
        expect(returnToA.Action).toBe('MovedOrganization');
        const empRows = world.Rows('ContactEmploymentHistory');
        expect(empRows).toHaveLength(3);
        expect(empRows.find((e) => e.ID === 'emp-1')).toMatchObject({ Org: 'Org A', IsCurrent: false });
        const activeEmp = empRows.filter((e) => e.IsCurrent === true);
        expect(activeEmp).toHaveLength(1);
        expect(activeEmp[0]).toMatchObject({ Org: 'Org A', Title: 'IT Manager', IsCurrent: true, EndDate: null });
    });

    it('holds name-only flat-FK collisions as NeedsReview without modifying the existing contact', async () => {
        const result = await engine.SyncPerson({
            Match: makeMatch({
                ApolloPersonID: 'ap-sam-other',
                FirstName: 'Sam',
                LastName: 'Patel',
                Title: 'Account Executive',
                Email: 'spatel@orgb.example.org',
                LinkedInURL: 'https://linkedin.com/in/sam-patel-sales',
            }),
            TargetOrganizationID: ACC_B,
        });

        expect(result.MatchOutcome).toBe('NeedsReview');
        expect(result.Action).toBe('HeldForReview');
        expect(result.ReviewCandidatePersonIDs).toEqual(['contact-1']);
        expect(world.Rows('Contacts')).toHaveLength(1);
        expect(world.Rows('Contacts')[0].AccountID).toBe(ACC_A);
        expect(world.SaveCallCount).toBe(0);
    });

    it('preserves manual Account overrides under FillEmptyOnly and stays idempotent on re-run', async () => {
        const orgData = makeOrgPayload({
            city: 'Seattle',
            short_description: 'Vendor text',
            phone: '303-555-0199',
        });

        const first = await engine.SyncOrganization(ACC_A, orgData, { FieldMergePolicy: 'FillEmptyOnly' });
        expect(first.Action).toBe('Updated');
        expect(first.ChangedFields).toEqual(['PhoneNumber']);
        expect(world.Rows('Accounts').find((a) => a.ID === ACC_A)).toMatchObject({
            City: 'Denver',
            Description: 'Manual Org Note',
            Phone: '303-555-0199',
        });

        const saves = world.SaveCallCount;
        const second = await engine.SyncOrganization(ACC_A, orgData, { FieldMergePolicy: 'FillEmptyOnly' });
        expect(second.Action).toBe('Unchanged');
        expect(second.NoOp).toBe(true);
        expect(world.SaveCallCount).toBe(saves);
    });

    it('H11 R2 regression: flat-FK adapter without AccountIDField ignores organization affiliation on replay (strict zero-write no-op)', async () => {
        const noAccountFkAdapter = new FlatFKContactStoreAdapter({
            Md: world.Provider,
            User: FAKE_USER,
            Contact: {
                EntityName: 'Contacts',
                FirstNameField: 'FirstName',
                LastNameField: 'LastName',
                TitleField: 'Title',
                EmailField: 'Email',
                ApolloPersonIDField: 'ApolloPersonID',
                EnrichedAtField: 'EnrichedAt',
            },
            Account: {
                EntityName: 'Accounts',
                AccountIDField: 'ID',
                DomainField: 'Domain',
                EnrichedAtField: 'EnrichedAt',
                Filter: 'EnrichedAt IS NULL',
            },
        });
        const localEngine = new ApolloPersonSyncEngine(noAccountFkAdapter);
        const samMatch = makeMatch({
            FirstName: 'Sam',
            LastName: 'Patel',
            Title: 'IT Manager',
            ApolloPersonID: 'ap-sam-1',
            Email: 'sam@orga.example.org',
            LinkedInURL: null,
            Organization: { Name: 'Org A', Domain: 'orga.example.org', ApolloOrganizationID: null },
        });
        await localEngine.SyncPerson({ Match: samMatch });
        const saves = world.SaveCallCount;
        const replay = await localEngine.SyncPerson({ Match: samMatch });
        expect(replay.Action).toBe('Unchanged');
        expect(replay.NoOp).toBe(true);
        expect(world.SaveCallCount).toBe(saves);
    });

    it('H13 R2 regression: EndDate-only employment history mapping preserves closed periods across A -> B -> A', async () => {
        const endDateOnlyAdapter = new FlatFKContactStoreAdapter({
            Md: world.Provider,
            User: FAKE_USER,
            Contact: {
                EntityName: 'Contacts',
                AccountIDField: 'AccountID',
                FirstNameField: 'FirstName',
                LastNameField: 'LastName',
                TitleField: 'Title',
                EmailField: 'Email',
                ApolloPersonIDField: 'ApolloPersonID',
                EnrichedAtField: 'EnrichedAt',
            },
            EmploymentHistory: {
                EntityName: 'ContactEmploymentHistory',
                ContactIDFieldName: 'ContactID',
                OrganizationFieldName: 'Org',
                TitleFieldName: 'Title',
                StartDateFieldName: 'StartDate',
                EndDateFieldName: 'EndDate',
            },
        });
        const localEngine = new ApolloPersonSyncEngine(endDateOnlyAdapter);
        const sam = (Title: string) =>
            makeMatch({ FirstName: 'Sam', LastName: 'Patel', Title, ApolloPersonID: 'ap-sam-1', Email: 'sam@orga.example.org', LinkedInURL: null });

        await localEngine.SyncPerson({ Match: sam('CTO'), TargetOrganizationID: ACC_B, TargetOrganizationName: 'Org B', ObservedAt: new Date('2026-06-01T00:00:00Z') });
        await localEngine.SyncPerson({ Match: sam('IT Manager'), TargetOrganizationID: ACC_A, TargetOrganizationName: 'Org A', ObservedAt: new Date('2026-12-01T00:00:00Z') });
        expect(world.Rows('ContactEmploymentHistory')).toHaveLength(3);
    });

    it('emits TitleChangeEvent and invokes OnTitleChange on same-account promotion in flat-FK store', async () => {
        const titleEvents: unknown[] = [];
        // First promotion happens alongside stale-primary email reconciliation (Action = 'Updated'), yet TitleChangeEvent still fires.
        const firstPromo = await engine.SyncPerson(
            {
                Match: makeMatch({
                    ApolloPersonID: 'ap-sam-1',
                    FirstName: 'Sam',
                    LastName: 'Patel',
                    Title: 'Chief Information Officer',
                    Email: 'sam@orga.example.org',
                    LinkedInURL: 'https://www.linkedin.com/in/sam-patel',
                }),
                TargetOrganizationID: ACC_A,
                TargetOrganizationName: 'Org A',
                ObservedAt: new Date('2026-09-15T00:00:00Z'),
            },
            {
                OnTitleChange: (ev) => { titleEvents.push(ev); },
            },
        );

        expect(firstPromo.MoveEvent).toBeNull();
        expect(firstPromo.TitleChangeEvent).toMatchObject({
            PersonID: 'contact-1',
            OrganizationID: ACC_A,
            OrganizationName: 'Org A',
            RelationshipID: 'contact-1',
            PreviousTitle: 'IT Manager',
            NewTitle: 'Chief Information Officer',
            MatchedBy: 'ApolloPersonID',
        });
        expect(titleEvents).toHaveLength(1);
        expect(titleEvents[0]).toEqual(firstPromo.TitleChangeEvent);

        // Subsequent pure title promotion emits Action = 'ChangedTitle' and a second TitleChangeEvent.
        const secondPromo = await engine.SyncPerson(
            {
                Match: makeMatch({
                    ApolloPersonID: 'ap-sam-1',
                    FirstName: 'Sam',
                    LastName: 'Patel',
                    Title: 'Chief Executive Officer',
                    Email: 'sam@orga.example.org',
                    LinkedInURL: 'https://www.linkedin.com/in/sam-patel',
                }),
                TargetOrganizationID: ACC_A,
                TargetOrganizationName: 'Org A',
                ObservedAt: new Date('2026-10-15T00:00:00Z'),
            },
            {
                OnTitleChange: (ev) => { titleEvents.push(ev); },
            },
        );

        expect(secondPromo.Action).toBe('ChangedTitle');
        expect(secondPromo.MoveEvent).toBeNull();
        expect(secondPromo.TitleChangeEvent).toMatchObject({
            PersonID: 'contact-1',
            OrganizationID: ACC_A,
            OrganizationName: 'Org A',
            RelationshipID: 'contact-1',
            PreviousTitle: 'Chief Information Officer',
            NewTitle: 'Chief Executive Officer',
            MatchedBy: 'ApolloPersonID',
        });
        expect(titleEvents).toHaveLength(2);
        expect(titleEvents[1]).toEqual(secondPromo.TitleChangeEvent);

        // Cycle 3 F-4 regression: OverwriteAll with a null incoming title clears Title without emitting a TitleChangeEvent.
        const cleared = await engine.SyncPerson(
            {
                Match: makeMatch({
                    ApolloPersonID: 'ap-sam-1',
                    FirstName: 'Sam',
                    LastName: 'Patel',
                    Title: null,
                    Email: 'sam@orga.example.org',
                    LinkedInURL: 'https://www.linkedin.com/in/sam-patel',
                }),
                TargetOrganizationID: ACC_A,
                TargetOrganizationName: 'Org A',
                ObservedAt: new Date('2026-11-01T00:00:00Z'),
            },
            {
                PersonFieldMergePolicy: 'OverwriteAll',
                OnTitleChange: (ev) => { titleEvents.push(ev); },
            },
        );
        expect(cleared.TitleChangeEvent).toBeNull();
        expect(titleEvents).toHaveLength(2);
    });
});
