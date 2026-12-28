import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, FieldPermissionAccess, type IMetadataProvider, UserInfo, UserRoleInfo } from '@memberjunction/core';
import {
    AnchorVerbatimSpans, PIIProtectionEngine, type IPIIDecisionModel,
} from '@memberjunction/pii-protection';
import type { ConfigInfo } from '../config.js';
import { EntityOperations } from '../EntityOperations.js';

type Settings = Pick<NonNullable<ConfigInfo['a2aServerSettings']>, 'piiScrubbing'>;
const settings = vi.hoisted((): Settings => ({}));
vi.mock('../config.js', () => ({ a2aServerSettings: settings }));
vi.mock('@memberjunction/core', async importOriginal => ({
    ...await importOriginal<typeof import('@memberjunction/core')>(),
    RunView: class {
        async RunView() { return { Success: true, Results: [{ ...row }, { ...row }], RowCount: 2 }; }
    },
}));

const entityID = 'b0000000-0000-4000-8000-000000000001';
const internRole = 'a0000000-0000-4000-8000-000000000001';
const hrRole = 'a0000000-0000-4000-8000-000000000002';
const row = { ID: '12345678-1234-4321-8234-123456789012', Email: 'ada@example.org', Salary: 251234 };

function employeeField(name: string, sequence: number, roles: string[]) {
    return {
        ID: name, Name: name, EntityID: entityID, Entity: 'Employees', Type: 'nvarchar', Sequence: sequence,
        EntityFieldPermissions: roles.map(role => ({
            ID: name + role, RoleID: role, EntityFieldID: name, ReadAccess: FieldPermissionAccess.Allow,
        })),
    };
}

// Simulate a full-width provider row. Only HR can read Salary.
const entity = new EntityInfo({
    ID: entityID, Name: 'Employees', ClassName: 'Employees', BaseTable: 'Employee', BaseView: 'vwEmployees',
    SchemaName: 'dbo', EnableFieldLevelSecurity: true,
    Fields: [
        { ...employeeField('ID', 1, []), Type: 'uniqueidentifier', IsPrimaryKey: true },
        employeeField('Email', 2, [internRole, hrRole]),
        employeeField('Salary', 3, [hrRole]),
    ],
});

function caller(role: string): UserInfo {
    return new UserInfo(null, {
        ID: role, Name: 'Caller', IsActive: true,
        UserRoles: [new UserRoleInfo({ UserID: role, RoleID: role, Role: role })],
    });
}

const record = {
    SetMany: vi.fn(),
    Save: vi.fn(async () => true),
    Delete: vi.fn(async () => true),
    EntityInfo: entity,
    InnerLoad: async () => true,
    GetDataObject: async () => ({ ...row }),
};

afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    delete settings.piiScrubbing;
});

const nameModel: IPIIDecisionModel = {
    Name: 'Local test model', TrustTier: 'Local', SupportsCandidateVerification: false, SupportsSpanExtraction: true,
    ExtractSpans: async ({ Texts }) => Texts.map(text => AnchorVerbatimSpans(text, [
        { EntityType: 'PERSON', Value: 'Ada Lovelace', Score: 1 }, // Certain match in this fixture.
    ])),
};

describe('A2A semantic PII protection', () => {
    it.each([
        { profile: 'EnterpriseNER' },
        { profile: 'HIPAA_SafeHarbor' },
        { entityTypes: ['PERSON', 'EMAIL_ADDRESS'] },
    ] satisfies NonNullable<Settings['piiScrubbing']>[])('rejects %j before writes', async policy => {
        settings.piiScrubbing = { enabled: true, ...policy };
        const provider = { Entities: [entity], GetEntityObject: async () => record } as Partial<IMetadataProvider>;
        const operations = new EntityOperations(provider as IMetadataProvider, caller(hrRole));
        for (const operation of ['create', 'update', 'delete']) {
            const result = await operations.ProcessOperation(operation, entity.Name, { ID: row.ID });
            expect(result.success).toBe(false);
            expect(result.errorMessage).toContain('Stage-2');
        }
        expect(record.SetMany).not.toHaveBeenCalled();
        expect(record.Save).not.toHaveBeenCalled();
        expect(record.Delete).not.toHaveBeenCalled();
    });

    it('uses the configured model to redact names after projecting for the caller', async () => {
        settings.piiScrubbing = { enabled: true, profile: 'EnterpriseNER', stage2Model: nameModel };
        vi.spyOn(record, 'GetDataObject').mockResolvedValueOnce({ ...row, Email: 'Ada Lovelace' });
        const text = await read('Get');
        expect(text).toContain('[REDACTED_PERSON]');
        expect(text).not.toContain('Ada Lovelace');
        expect(text).not.toContain(String(row.Salary));
    });

    it('withholds the response when an injected engine returns a degraded result', async () => {
        const engine = new PIIProtectionEngine({ Stage2Model: nameModel });
        const fallback = await new PIIProtectionEngine().ScrubStructured(row, { EntityTypes: ['PERSON'] });
        expect(fallback.Stage2Degraded).toBe(true);
        vi.spyOn(engine, 'ScrubStructured').mockResolvedValueOnce(fallback);
        settings.piiScrubbing = { enabled: true, profile: 'EnterpriseNER', engine };
        const text = await read('Get');
        expect(text).toContain('"success":false');
        expect(text).toContain('PII Stage 2 failed closed');
        expect(text).not.toContain(row.Email);
    });
});

async function read(tool: 'Get' | 'Query', role = internRole): Promise<string> {
    const provider = { Entities: [entity], GetEntityObject: async () => record } as Partial<IMetadataProvider>;
    const operations = new EntityOperations(provider as IMetadataProvider, caller(role));
    const response = tool === 'Get'
        ? await operations.GetEntity(entity.Name, { ID: row.ID })
        : await operations.QueryEntity(entity.Name, {});
    return JSON.stringify(response);
}

describe.each(['Get', 'Query'] as const)('A2A %s PII scrubbing', tool => {
    it('passes only the fields projected for the caller into one structured scrub', async () => {
        const scrub = vi.spyOn(PIIProtectionEngine.prototype, 'ScrubStructured');
        settings.piiScrubbing = { enabled: true, profile: 'StructuredPII', mode: 'replace', entityTypes: ['EMAIL_ADDRESS'] };
        const text = await read(tool);
        const visible = { ID: row.ID, Email: row.Email };
        expect(scrub).toHaveBeenCalledTimes(1);
        expect(scrub.mock.calls[0][0]).toEqual(tool === 'Get' ? visible : [visible, visible]);
        expect(text).toContain('<EMAIL_ADDRESS>');
        expect(text).toContain(row.ID);
        expect(text).not.toContain(row.Email);
        expect(text).not.toContain(String(row.Salary));
    });

    it('preserves readable values by default while still enforcing field access', async () => {
        const scrub = vi.spyOn(PIIProtectionEngine.prototype, 'ScrubStructured');
        const text = await read(tool);
        expect(text).toContain(row.Email);
        expect(text).not.toContain(String(row.Salary));
        settings.piiScrubbing = { enabled: false };
        expect(await read(tool, hrRole)).toContain(String(row.Salary));
        expect(scrub).not.toHaveBeenCalled();
    });

    it('applies path exceptions only within fields the caller may read', async () => {
        settings.piiScrubbing = { enabled: true, allowPaths: ['**.Email', '**.Salary'], forceRedactPaths: ['**.Salary'] };
        const hrText = await read(tool, hrRole);
        expect(hrText).toContain(row.Email);
        expect(hrText).toContain('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(hrText).not.toContain(String(row.Salary));
        expect(await read(tool)).not.toContain('Salary');
    });

    it('does not return unsanitized values on scrub failure', async () => {
        settings.piiScrubbing = { enabled: true };
        vi.spyOn(PIIProtectionEngine.prototype, 'ScrubStructured').mockRejectedValueOnce(new Error('unavailable'));
        const text = await read(tool);
        expect(text).toContain('"success":false');
        expect(text).not.toContain(row.Email);
        expect(text).not.toContain(String(row.Salary));
    });
});
