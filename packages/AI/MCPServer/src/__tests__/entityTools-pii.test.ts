import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, FieldPermissionAccess, UserInfo, UserRoleInfo } from '@memberjunction/core';
import {
    AnchorVerbatimSpans, PIIPolicyConfigurationError, PIIProtectionEngine, type IPIIDecisionModel,
} from '@memberjunction/pii-protection';
import type { ConfigInfo } from '../config.js';
import type { ToolConfig } from '../Server.js';
import {
    AddEntityCreateTool, AddEntityDeleteTool, AddEntityGetTool, AddEntityRunViewTool, AddEntityUpdateTool,
} from '../tools/entityTools.js';

type Settings = Pick<NonNullable<ConfigInfo['mcpServerSettings']>, 'piiScrubbing'>;
const settings = vi.hoisted((): Settings => ({}));
vi.mock('../config.js', () => ({ McpServerSettings: settings }));
vi.mock('@memberjunction/core', async importOriginal => ({
    ...await importOriginal<typeof import('@memberjunction/core')>(),
    Metadata: class {
        get Entities() { return [entity]; }
        async GetEntityObject() { return record; }
    },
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

describe('MCP semantic PII protection', () => {
    it.each([
        { profile: 'EnterpriseNER' },
        { profile: 'HIPAA_SafeHarbor' },
        { entityTypes: ['PERSON', 'EMAIL_ADDRESS'] },
    ] satisfies NonNullable<Settings['piiScrubbing']>[])('rejects %j before writes', async policy => {
        settings.piiScrubbing = { enabled: true, ...policy };
        for (const register of [AddEntityCreateTool, AddEntityUpdateTool, AddEntityDeleteTool]) {
            const tools: ToolConfig[] = [];
            register(tool => tools.push(tool), entity);
            const [tool] = tools;
            await expect(tool.execute({ ID: row.ID }, { user: caller(hrRole), authMethod: 'apiKey' }))
                .rejects.toThrow(PIIPolicyConfigurationError);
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
        await expect(read('Get')).rejects.toThrow('PII Stage 2 failed closed');
    });
});

async function read(tool: 'Get' | 'RunView', role = internRole): Promise<string> {
    const captured: ToolConfig[] = [];
    const register = tool === 'Get' ? AddEntityGetTool : AddEntityRunViewTool;
    register(config => captured.push(config), entity);
    return captured[0].execute({ ID: row.ID }, { user: caller(role), authMethod: 'apiKey' });
}

describe.each(['Get', 'RunView'] as const)('MCP %s PII scrubbing', tool => {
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
        await expect(read(tool)).rejects.toThrow();
    });
});
