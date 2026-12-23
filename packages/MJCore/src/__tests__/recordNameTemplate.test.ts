import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ClearAllDataHooks,
    ClearEntitySingleRecordReadCheckers,
    ClearPostRunViewProtectedEntities,
    RegisterEntitySingleRecordReadChecker,
    RegisterPostRunViewProtectedEntity,
} from '../generic/dataHooks';
import { EntityInfo, FieldPermissionAccess } from '../generic/entityInfo';
import {
    ENTITY_RECORD_NAME_ERROR_STATUS,
    EntityRecordNameResult,
    type IMetadataProvider,
} from '../generic/interfaces';
import { RegisterLogSink } from '../generic/logging';
import {
    RecordNameTemplate,
    RecordNameTemplateParseError,
    RecordNameTemplateValidationError,
} from '../generic/recordNameTemplate';
import { UserInfo, UserRoleInfo } from '../generic/securityInfo';

const ADMIN_ROLE = '10000000-0000-0000-0000-000000000001';
const VIEWER_ROLE = '10000000-0000-0000-0000-000000000002';
const RESTRICTED_ROLE = '10000000-0000-0000-0000-000000000003';
const ALL_ROLES = [ADMIN_ROLE, VIEWER_ROLE, RESTRICTED_ROLE];

interface FieldFixture {
    ID?: string;
    Name: string;
    CodeName?: string;
    Type?: string;
    Sequence?: number;
    IsPrimaryKey?: boolean;
    IsNameField?: boolean;
    IsVirtual?: boolean;
    IsComputed?: boolean;
    RelatedEntityID?: string | null;
    RelatedEntityNameFieldMap?: string | null;
    EntityFieldPermissions?: Array<Record<string, unknown>>;
}

interface EntityFixture {
    ID: string;
    Name: string;
    BaseTable?: string;
    BaseView?: string;
    VirtualEntity?: boolean;
    BaseViewGenerated?: boolean | null;
    EnableFieldLevelSecurity?: boolean;
    RecordNameTemplate?: string | null;
    ParentID?: string | null;
    Permissions?: Array<Record<string, unknown>>;
    Fields: FieldFixture[];
}

function buildPermissions(
    fieldID: string,
    accessByRole: Record<string, FieldPermissionAccess>
): Array<Record<string, unknown>> {
    return Object.entries(accessByRole).map(([roleID, readAccess], index) => ({
        ID: `${fieldID}-perm-${index}`,
        EntityFieldID: fieldID,
        RoleID: roleID,
        ReadAccess: readAccess,
        UpdateAccess: FieldPermissionAccess.NoAccess,
        CreateAccess: FieldPermissionAccess.NoAccess,
    }));
}

function buildUser(roleIDs: string[], id: string): UserInfo {
    const user = new UserInfo();
    user.ID = id;
    user.Name = id;
    user.Email = `${id}@example.com`;
    user.IsActive = true;
    (user as unknown as Record<string, unknown>)['_UserRoles'] = roleIDs.map(
        (roleID) => new UserRoleInfo({ UserID: id, RoleID: roleID, Role: `Role-${roleID}` })
    );
    return user;
}

function makeProvider(entities: EntityInfo[]): IMetadataProvider {
    const byID = new Map<string, EntityInfo>();
    const byName = new Map<string, EntityInfo>();
    for (const e of entities) {
        byID.set(e.ID.toLowerCase(), e);
        byName.set(e.Name.trim().toLowerCase(), e);
    }
    const provider = {
        Entities: entities,
        EntityByID: (id: string) => (id ? byID.get(id.trim().toLowerCase()) : undefined),
        EntityByName: (name: string) => (name ? byName.get(name.trim().toLowerCase()) : undefined),
        RowLevelSecurityFilters: [],
    } as unknown as IMetadataProvider;
    for (const e of entities) {
        e.SetOwningProvider(provider);
    }
    return provider;
}

function makeEntity(fixture: EntityFixture): EntityInfo {
    const sanitized = fixture.Name.replace(/[^A-Za-z0-9]/g, '');
    return new EntityInfo({
        ID: fixture.ID,
        Name: fixture.Name,
        SchemaName: '__mj',
        BaseTable: fixture.BaseTable ?? sanitized,
        BaseView: fixture.BaseView ?? `vw${sanitized}`,
        VirtualEntity: fixture.VirtualEntity ?? false,
        BaseViewGenerated: fixture.BaseViewGenerated === undefined ? true : fixture.BaseViewGenerated,
        EnableFieldLevelSecurity: fixture.EnableFieldLevelSecurity ?? false,
        RecordNameTemplate: fixture.RecordNameTemplate ?? null,
        ParentID: fixture.ParentID ?? null,
        Permissions:
            fixture.Permissions ??
            ALL_ROLES.map((r) => ({
                EntityID: fixture.ID,
                RoleID: r,
                CanRead: true,
                CanCreate: false,
                CanUpdate: false,
                CanDelete: false,
            })),
        Fields: fixture.Fields.map((f, idx) => ({
            ID: f.ID ?? `${fixture.ID}-f-${idx}`,
            EntityID: fixture.ID,
            Entity: fixture.Name,
            Name: f.Name,
            CodeName: f.CodeName ?? f.Name.replace(/[^A-Za-z0-9_]/g, '_'),
            Type: f.Type ?? 'nvarchar',
            Sequence: f.Sequence ?? idx + 1,
            IsPrimaryKey: f.IsPrimaryKey ?? f.Name === 'ID',
            IsNameField: f.IsNameField ?? false,
            IsVirtual: f.IsVirtual ?? false,
            IsComputed: f.IsComputed ?? false,
            RelatedEntityID: f.RelatedEntityID ?? null,
            RelatedEntityNameFieldMap: f.RelatedEntityNameFieldMap ?? null,
            EntityFieldPermissions: f.EntityFieldPermissions ?? [],
        })),
    });
}

describe('RecordNameTemplate.Parse', () => {
    it('parses single and multi-part templates with all path forms', () => {
        const single = RecordNameTemplate.Parse('{Code}');
        expect(single.LeadingLiteral).toBe('');
        expect(single.TrailingLiteral).toBe('');
        expect(single.Separators).toEqual([]);
        expect(single.Parts).toEqual([{ Path: 'Code', Segments: ['Code'], Index: 0 }]);

        const multi = RecordNameTemplate.Parse('[{PersonID.FirstLast} · {RoleID} · {OrgID.ParentID.Code}]');
        expect(multi.LeadingLiteral).toBe('[');
        expect(multi.TrailingLiteral).toBe(']');
        expect(multi.Separators).toEqual([' · ', ' · ']);
        expect(multi.Parts.map((p) => p.Segments)).toEqual([
            ['PersonID', 'FirstLast'],
            ['RoleID'],
            ['OrgID', 'ParentID', 'Code'],
        ]);
    });

    it('trims whitespace around segments inside placeholders', () => {
        const parsed = RecordNameTemplate.Parse('{  RoleID . Name  }');
        expect(parsed.Parts[0]).toEqual({ Path: 'RoleID.Name', Segments: ['RoleID', 'Name'], Index: 0 });
    });

    it('unescapes {{ and }} in literals', () => {
        const parsed = RecordNameTemplate.Parse('{{id: {ID}}} — {{{Name}}}');
        expect(parsed.LeadingLiteral).toBe('{id: ');
        expect(parsed.Separators).toEqual(['} — {']);
        expect(parsed.TrailingLiteral).toBe('}');
        expect(parsed.Parts.map((p) => p.Path)).toEqual(['ID', 'Name']);
    });

    it('allows templates up to MaxRecordNameTemplateLength (1000 chars) and refuses longer ones', () => {
        const okText = `{${'A'.repeat(998)}}`;
        expect(okText.length).toBe(1000);
        expect(RecordNameTemplate.Parse(okText).Parts).toHaveLength(1);

        const tooLong = `{${'A'.repeat(999)}}`;
        expect(tooLong.length).toBe(1001);
        let caught: unknown;
        try {
            RecordNameTemplate.Parse(tooLong);
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(RecordNameTemplateParseError);
        expect((caught as RecordNameTemplateParseError).Index).toBe(1000);
    });

    it('refuses literal-only, empty, and whitespace templates with Index 0', () => {
        for (const text of ['', '   ', 'plain literal', '{{escaped braces only}}']) {
            let caught: unknown;
            try {
                RecordNameTemplate.Parse(text);
            } catch (err) {
                caught = err;
            }
            expect(caught).toBeInstanceOf(RecordNameTemplateParseError);
            expect((caught as RecordNameTemplateParseError).Index).toBe(0);
        }
    });

    it('reports exact character Index for syntax errors', () => {
        const cases: Array<{ text: string; expectedIndex: number }> = [
            { text: 'abc {unclosed', expectedIndex: 4 },
            { text: 'abc } stray', expectedIndex: 4 },
            { text: '{A{B}}', expectedIndex: 2 },
            { text: 'pre {}', expectedIndex: 5 },
            { text: 'pre {  }', expectedIndex: 5 },
            { text: '{.Name}', expectedIndex: 1 },
            { text: '{Name.}', expectedIndex: 6 },
            { text: '{A..B}', expectedIndex: 3 },
            { text: '{A. .B}', expectedIndex: 3 },
        ];
        for (const c of cases) {
            let caught: unknown;
            try {
                RecordNameTemplate.Parse(c.text);
            } catch (err) {
                caught = err;
            }
            expect(caught, `expected parse error for "${c.text}"`).toBeInstanceOf(RecordNameTemplateParseError);
            expect((caught as RecordNameTemplateParseError).Index, `index for "${c.text}"`).toBe(c.expectedIndex);
        }
    });
});

describe('RecordNameTemplate.Resolve and FindCycles', () => {
    const ENTITIES_ID = 'e0000000-0000-0000-0000-000000000001';
    const ROLES_ID = 'e0000000-0000-0000-0000-000000000002';
    const APPS_ID = 'e0000000-0000-0000-0000-000000000003';
    const APP_ROLES_ID = 'e0000000-0000-0000-0000-000000000004';
    const NO_NAME_ID = 'e0000000-0000-0000-0000-000000000005';
    const EMPLOYEES_ID = 'e0000000-0000-0000-0000-000000000006';

    it('resolves column, FK NameFields, FK Template, and multi-hop paths', () => {
        const apps = makeEntity({
            ID: APPS_ID,
            Name: 'MJ: Applications',
            Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }],
        });
        const roles = makeEntity({
            ID: ROLES_ID,
            Name: 'MJ: Roles',
            Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }],
        });
        const appRoles = makeEntity({
            ID: APP_ROLES_ID,
            Name: 'MJ: Application Roles',
            RecordNameTemplate: '{ApplicationID} · {RoleID.Name}',
            Fields: [
                { Name: 'ID' },
                { Name: 'ApplicationID', RelatedEntityID: APPS_ID },
                { Name: 'RoleID', RelatedEntityID: ROLES_ID },
            ],
        });
        const consumer = makeEntity({
            ID: ENTITIES_ID,
            Name: 'Consumers',
            RecordNameTemplate: '{AppRoleID} · {AppRoleID.RoleID}',
            Fields: [{ Name: 'ID' }, { Name: 'AppRoleID', RelatedEntityID: APP_ROLES_ID }],
        });
        const lookup = RecordNameTemplate.CreateLookup([apps, roles, appRoles, consumer]);
        const resolved = RecordNameTemplate.Resolve(consumer, lookup);

        expect(resolved.Parts).toHaveLength(2);
        expect(resolved.Parts[0].Hops.map((h) => h.Target.Name)).toEqual(['MJ: Application Roles']);
        expect(resolved.Parts[0].Terminal.Kind).toBe('RecordName');
        if (resolved.Parts[0].Terminal.Kind === 'RecordName') {
            expect(resolved.Parts[0].Terminal.Via).toBe('Template');
            expect(resolved.Parts[0].Terminal.InlinedTemplate?.Parts).toHaveLength(2);
        }
        expect(resolved.Parts[1].Hops.map((h) => h.Target.Name)).toEqual(['MJ: Application Roles', 'MJ: Roles']);
        expect(resolved.Parts[1].Terminal).toMatchObject({ Kind: 'RecordName', Via: 'NameFields' });
        expect(resolved.ExpandedPartCount).toBe(3);
        expect(resolved.MaxTemplateDepth).toBe(2);
    });

    it('refuses unknown fields, non-FK hops (including polymorphic RecordID), unknown targets, and targets with no name', () => {
        const noName = makeEntity({
            ID: NO_NAME_ID,
            Name: 'Nameless',
            Fields: [{ Name: 'ID' }, { Name: 'Code' }],
        });
        const base = makeEntity({
            ID: APPS_ID,
            Name: 'Source',
            Fields: [
                { Name: 'ID' },
                { Name: 'RecordID', Type: 'nvarchar' },
                { Name: 'NoNameID', RelatedEntityID: NO_NAME_ID },
                { Name: 'DanglingID', RelatedEntityID: '99999999-9999-9999-9999-999999999999' },
            ],
        });
        const lookup = RecordNameTemplate.CreateLookup([noName, base]);

        const expectReason = (template: string | null, expectedReason: string, expectedPath: string) => {
            base.RecordNameTemplate = template;
            let caught: unknown;
            try {
                RecordNameTemplate.Resolve(base, lookup);
            } catch (err) {
                caught = err;
            }
            expect(caught).toBeInstanceOf(RecordNameTemplateValidationError);
            const vErr = caught as RecordNameTemplateValidationError;
            expect(vErr.EntityName).toBe('Source');
            expect(vErr.Path).toBe(expectedPath);
            expect(vErr.Reason).toBe(expectedReason);
        };

        expectReason(null, 'EmptyTemplate', '');
        expectReason('{MissingField}', 'UnknownField', 'MissingField');
        expectReason('{RecordID.Name}', 'NonForeignKeyHop', 'RecordID.Name');
        expectReason('{DanglingID}', 'UnknownRelatedEntity', 'DanglingID');
        expectReason('{NoNameID}', 'TargetHasNoName', 'NoNameID');
    });

    describe('column types', () => {
        /** `Source`, with a column of `type` of its own and one behind a foreign key, resolved with `template`. */
        function resolveWithColumnType(template: string, type: string) {
            const target = makeEntity({ ID: NO_NAME_ID, Name: 'Files', Fields: [{ Name: 'ID' }, { Name: 'Payload', Type: type, IsNameField: true }] });
            const source = makeEntity({
                ID: APPS_ID,
                Name: 'Source',
                RecordNameTemplate: template,
                Fields: [{ Name: 'ID' }, { Name: 'Payload', Type: type }, { Name: 'FileID', RelatedEntityID: NO_NAME_ID }],
            });
            return RecordNameTemplate.Resolve(source, RecordNameTemplate.CreateLookup([target, source]));
        }

        for (const type of ['image', 'binary', 'varbinary', 'bytea', 'timestamp', 'rowversion']) {
            for (const path of ['Payload', 'FileID.Payload', 'FileID']) {
                it(`refuses a ${type} column read through {${path}}`, () => {
                    let caught: unknown;
                    try {
                        resolveWithColumnType(`{${path}}`, type);
                    } catch (err) {
                        caught = err;
                    }
                    expect(caught).toBeInstanceOf(RecordNameTemplateValidationError);
                    const error = caught as RecordNameTemplateValidationError;
                    expect(error.Reason).toBe('UnsupportedColumnType');
                    expect(error.Path).toBe(path);
                    expect(error.message).toContain(type);
                });
            }
        }

        it('accepts a column whose metadata records no type', () => {
            const source = makeEntity({
                ID: APPS_ID,
                Name: 'Source',
                RecordNameTemplate: '{Payload}',
                Fields: [{ Name: 'ID' }, { Name: 'Payload' }],
            });
            source.Fields[1].Type = null;
            expect(RecordNameTemplate.Resolve(source, RecordNameTemplate.CreateLookup([source])).Parts).toHaveLength(1);
        });

        for (const type of ['nvarchar', 'ntext', 'text', 'xml', 'datetime', 'datetimeoffset', 'uniqueidentifier', 'bit', 'money']) {
            it(`accepts a ${type} column`, () => {
                expect(resolveWithColumnType('{Payload}', type).Parts).toHaveLength(1);
            });
        }
    });

    it('reads a target\'s name fields through the lookup\'s NameFieldsOf when it supplies one', () => {
        const target = makeEntity({
            ID: NO_NAME_ID,
            Name: 'Targets',
            Fields: [{ Name: 'ID' }, { Name: 'Code', IsNameField: true }, { Name: 'Label', IsNameField: true }],
        });
        const source = makeEntity({
            ID: APPS_ID,
            Name: 'Source',
            RecordNameTemplate: '{TargetID}',
            Fields: [{ Name: 'ID' }, { Name: 'TargetID', RelatedEntityID: NO_NAME_ID }],
        });
        const plain = RecordNameTemplate.CreateLookup([target, source]);
        const terminalOf = (lookup: typeof plain) => RecordNameTemplate.Resolve(source, lookup).Parts[0].Terminal;

        expect(terminalOf(plain)).toMatchObject({ Kind: 'RecordName', Via: 'NameFields' });
        const plainTerminal = terminalOf(plain);
        expect(plainTerminal.Kind === 'RecordName' ? plainTerminal.NameFields?.map((f) => f.Name) : []).toEqual(['Code', 'Label']);

        const narrowed = { ...plain, NameFieldsOf: (e: EntityInfo) => e.Fields.filter((f) => f.Name === 'Label') };
        const narrowedTerminal = terminalOf(narrowed);
        expect(narrowedTerminal.Kind === 'RecordName' ? narrowedTerminal.NameFields?.map((f) => f.Name) : []).toEqual(['Label']);

        const empty = { ...plain, NameFieldsOf: () => [] };
        expect(() => RecordNameTemplate.Resolve(source, empty)).toThrow(/neither a RecordNameTemplate nor a name field/);
    });

    it('handles self-FK rules: allows base/computed column, refuses record-name and view-only virtual self-hop', () => {
        const employees = makeEntity({
            ID: EMPLOYEES_ID,
            Name: 'Employees',
            RecordNameTemplate: '{LastName} ({SupervisorID.LastName})',
            Fields: [
                { Name: 'ID' },
                { Name: 'LastName', IsNameField: true },
                { Name: 'SupervisorID', RelatedEntityID: EMPLOYEES_ID },
                { Name: 'ComputedFull', IsVirtual: true, IsComputed: true },
                { Name: 'VirtualFull', IsVirtual: true, IsComputed: false },
            ],
        });
        const lookup = RecordNameTemplate.CreateLookup([employees]);

        expect(RecordNameTemplate.Resolve(employees, lookup).ExpandedPartCount).toBe(2);

        employees.RecordNameTemplate = '{SupervisorID.ComputedFull}';
        expect(RecordNameTemplate.Resolve(employees, lookup).ExpandedPartCount).toBe(1);

        employees.RecordNameTemplate = '{SupervisorID}';
        expect(() => RecordNameTemplate.Resolve(employees, lookup)).toThrowError(RecordNameTemplateValidationError);
        try {
            RecordNameTemplate.Resolve(employees, lookup);
        } catch (err) {
            expect((err as RecordNameTemplateValidationError).Reason).toBe('SelfReference');
        }

        employees.RecordNameTemplate = '{SupervisorID.VirtualFull}';
        try {
            RecordNameTemplate.Resolve(employees, lookup);
            expect.unreachable('should refuse self-hop to virtual column');
        } catch (err) {
            expect((err as RecordNameTemplateValidationError).Reason).toBe('SelfReferenceVirtualColumn');
        }
    });

    it('detects 2-entity and 3-entity template cycles while allowing plain column reads inside a cycle', () => {
        const A_ID = 'c0000000-0000-0000-0000-000000000001';
        const B_ID = 'c0000000-0000-0000-0000-000000000002';
        const C_ID = 'c0000000-0000-0000-0000-000000000003';

        const a = makeEntity({
            ID: A_ID,
            Name: 'EntityA',
            RecordNameTemplate: '{BID}',
            Fields: [{ Name: 'ID' }, { Name: 'Code' }, { Name: 'BID', RelatedEntityID: B_ID }],
        });
        const b = makeEntity({
            ID: B_ID,
            Name: 'EntityB',
            RecordNameTemplate: '{AID}',
            Fields: [{ Name: 'ID' }, { Name: 'AID', RelatedEntityID: A_ID }, { Name: 'CID', RelatedEntityID: C_ID }],
        });

        // 2-entity cycle
        const lookup2 = RecordNameTemplate.CreateLookup([a, b]);
        try {
            RecordNameTemplate.Resolve(a, lookup2);
            expect.unreachable('expected 2-entity cycle error');
        } catch (err) {
            expect(err).toBeInstanceOf(RecordNameTemplateValidationError);
            expect((err as RecordNameTemplateValidationError).Reason).toBe('Cycle');
        }
        const cycles2 = RecordNameTemplate.FindCycles([a, b]);
        expect(cycles2).toHaveLength(1);
        expect(cycles2[0].EntityNames).toContain('EntityA');
        expect(cycles2[0].EntityNames).toContain('EntityB');

        // 3-entity cycle
        b.RecordNameTemplate = '{CID}';
        const c = makeEntity({
            ID: C_ID,
            Name: 'EntityC',
            RecordNameTemplate: '{AID}',
            Fields: [{ Name: 'ID' }, { Name: 'AID', RelatedEntityID: A_ID }],
        });
        const lookup3 = RecordNameTemplate.CreateLookup([a, b, c]);
        try {
            RecordNameTemplate.Resolve(a, lookup3);
            expect.unreachable('expected 3-entity cycle error');
        } catch (err) {
            expect((err as RecordNameTemplateValidationError).Reason).toBe('Cycle');
        }
        const cycles3 = RecordNameTemplate.FindCycles([a, b, c]);
        expect(cycles3).toHaveLength(1);
        expect(cycles3[0].EntityNames).toHaveLength(4);

        // Plain column read inside a cycle is allowed
        b.RecordNameTemplate = '{AID.Code}';
        const lookupAllowed = RecordNameTemplate.CreateLookup([a, b]);
        expect(RecordNameTemplate.FindCycles([a, b])).toEqual([]);
        const resolved = RecordNameTemplate.Resolve(a, lookupAllowed);
        expect(resolved.MaxTemplateDepth).toBe(2);
    });

    it('enforces MaxRecordNameTemplateDepth (3) and MaxRecordNameTemplateParts (12)', () => {
        expect(RecordNameTemplate.MaxRecordNameTemplateDepth).toBe(3);
        expect(RecordNameTemplate.MaxRecordNameTemplateParts).toBe(12);

        const ids = [1, 2, 3, 4, 5].map((n) => `d0000000-0000-0000-0000-00000000000${n}`);
        const e1 = makeEntity({
            ID: ids[0],
            Name: 'Level1',
            RecordNameTemplate: '{Label}',
            Fields: [{ Name: 'ID' }, { Name: 'Label' }],
        });
        const e2 = makeEntity({
            ID: ids[1],
            Name: 'Level2',
            RecordNameTemplate: '{E1ID}',
            Fields: [{ Name: 'ID' }, { Name: 'E1ID', RelatedEntityID: ids[0] }],
        });
        const e3 = makeEntity({
            ID: ids[2],
            Name: 'Level3',
            RecordNameTemplate: '{E2ID}',
            Fields: [{ Name: 'ID' }, { Name: 'E2ID', RelatedEntityID: ids[1] }],
        });
        const e4 = makeEntity({
            ID: ids[3],
            Name: 'Level4',
            RecordNameTemplate: '{E3ID}',
            Fields: [{ Name: 'ID' }, { Name: 'E3ID', RelatedEntityID: ids[2] }],
        });

        const lookup = RecordNameTemplate.CreateLookup([e1, e2, e3, e4]);
        expect(RecordNameTemplate.Resolve(e3, lookup).MaxTemplateDepth).toBe(3);
        try {
            RecordNameTemplate.Resolve(e4, lookup);
            expect.unreachable('depth 4 should be refused');
        } catch (err) {
            expect((err as RecordNameTemplateValidationError).Reason).toBe('MaxDepthExceeded');
        }

        // 4-hop plain column path is depth 1 and allowed
        const e5 = makeEntity({
            ID: ids[4],
            Name: 'MultiHopCol',
            RecordNameTemplate: '{E4ID.E3ID.E2ID.E1ID.Label}',
            Fields: [{ Name: 'ID' }, { Name: 'E4ID', RelatedEntityID: ids[3] }],
        });
        expect(RecordNameTemplate.Resolve(e5, RecordNameTemplate.CreateLookup([e1, e2, e3, e4, e5])).MaxTemplateDepth).toBe(1);

        // Parts limit: 4 parts * 3 inlined parts = 12 allowed; adding 1 more => 13 refused
        const threeParts = makeEntity({
            ID: 'f0000000-0000-0000-0000-000000000001',
            Name: 'ThreeParts',
            RecordNameTemplate: '{A}-{B}-{C}',
            Fields: [{ Name: 'ID' }, { Name: 'A' }, { Name: 'B' }, { Name: 'C' }],
        });
        const twelveOwner = makeEntity({
            ID: 'f0000000-0000-0000-0000-000000000002',
            Name: 'TwelveOwner',
            RecordNameTemplate: '{P1} {P2} {P3} {P4}',
            Fields: [
                { Name: 'ID' },
                { Name: 'Extra' },
                { Name: 'P1', RelatedEntityID: threeParts.ID },
                { Name: 'P2', RelatedEntityID: threeParts.ID },
                { Name: 'P3', RelatedEntityID: threeParts.ID },
                { Name: 'P4', RelatedEntityID: threeParts.ID },
            ],
        });
        const partLookup = RecordNameTemplate.CreateLookup([threeParts, twelveOwner]);
        expect(RecordNameTemplate.Resolve(twelveOwner, partLookup).ExpandedPartCount).toBe(12);

        twelveOwner.RecordNameTemplate = '{P1} {P2} {P3} {P4} {Extra}';
        try {
            RecordNameTemplate.Resolve(twelveOwner, partLookup);
            expect.unreachable('13 expanded parts should be refused');
        } catch (err) {
            expect((err as RecordNameTemplateValidationError).Reason).toBe('MaxPartsExceeded');
        }
    });

    it('refuses reading a template column via column path while allowing non-virtual RecordName', () => {
        const targetWithVirtual = makeEntity({
            ID: ROLES_ID,
            Name: 'TargetVirtual',
            RecordNameTemplate: '{Title}',
            Fields: [
                { Name: 'ID' },
                { Name: 'Title' },
                { Name: 'RecordName', IsVirtual: true },
            ],
        });
        const targetWithPhysical = makeEntity({
            ID: APPS_ID,
            Name: 'TargetPhysical',
            RecordNameTemplate: '{Title}',
            Fields: [
                { Name: 'ID' },
                { Name: 'Title' },
                { Name: 'RecordName', IsVirtual: false },
                { Name: 'RecordName_Virtual', IsVirtual: true },
            ],
        });
        const owner = makeEntity({
            ID: APP_ROLES_ID,
            Name: 'Owner',
            RecordNameTemplate: '{V_ID.RecordName}',
            Fields: [
                { Name: 'ID' },
                { Name: 'V_ID', RelatedEntityID: ROLES_ID },
                { Name: 'P_ID', RelatedEntityID: APPS_ID },
            ],
        });
        const lookup = RecordNameTemplate.CreateLookup([targetWithVirtual, targetWithPhysical, owner]);

        try {
            RecordNameTemplate.Resolve(owner, lookup);
            expect.unreachable('reading target virtual template column should fail');
        } catch (err) {
            expect((err as RecordNameTemplateValidationError).Reason).toBe('ReadsTemplateColumn');
        }

        // Physical RecordName on target is allowed when template column is RecordName_Virtual
        owner.RecordNameTemplate = '{P_ID.RecordName}';
        expect(RecordNameTemplate.Resolve(owner, lookup).ExpandedPartCount).toBe(1);

        // Reading RecordName_Virtual is refused
        owner.RecordNameTemplate = '{P_ID.RecordName_Virtual}';
        try {
            RecordNameTemplate.Resolve(owner, lookup);
            expect.unreachable('reading RecordName_Virtual template column should fail');
        } catch (err) {
            expect((err as RecordNameTemplateValidationError).Reason).toBe('ReadsTemplateColumn');
        }
    });
});

describe('RecordNameTemplate.ColumnNameFor (D-8)', () => {
    it('ignores virtual fields except FK name aliases and detects non-virtual RecordName', () => {
        const clean = makeEntity({
            ID: '1',
            Name: 'Clean',
            RecordNameTemplate: '{Code}',
            Fields: [{ Name: 'ID' }, { Name: 'Code' }, { Name: 'RecordName', IsVirtual: true }],
        });
        expect(RecordNameTemplate.ColumnNameFor(clean)).toBe('RecordName');

        const physicalCollision = makeEntity({
            ID: '2',
            Name: 'Physical',
            RecordNameTemplate: '{Code}',
            Fields: [{ Name: 'ID' }, { Name: 'Code' }, { Name: 'RecordName', IsVirtual: false }],
        });
        expect(RecordNameTemplate.ColumnNameFor(physicalCollision)).toBe('RecordName_Virtual');

        const fkAliasCollision = makeEntity({
            ID: '3',
            Name: 'FKAlias',
            RecordNameTemplate: '{Code}',
            Fields: [
                { Name: 'ID' },
                { Name: 'Code' },
                { Name: 'RefID', RelatedEntityID: '9', RelatedEntityNameFieldMap: 'RecordName' },
                { Name: 'RecordName', IsVirtual: true },
            ],
        });
        expect(RecordNameTemplate.ColumnNameFor(fkAliasCollision)).toBe('RecordName_Virtual');
    });
});

describe('RecordNameTemplate.IsWithheldFor, EntityInfo wrappers, and D-11 security', () => {
    const ENTITIES_ID = 'e1000000-0000-0000-0000-000000000001';
    const ENTITY_FIELDS_ID = 'e1000000-0000-0000-0000-000000000002';
    const EFP_ID = 'e1000000-0000-0000-0000-000000000003';
    const ROLES_ID = 'e1000000-0000-0000-0000-000000000004';
    const REFERRER_ID = 'e1000000-0000-0000-0000-000000000005';

    let admin: UserInfo;
    let restricted: UserInfo;

    beforeEach(() => {
        admin = buildUser([ADMIN_ROLE], 'admin');
        restricted = buildUser([RESTRICTED_ROLE], 'restricted');
    });

    afterEach(() => {
        ClearAllDataHooks();
        ClearPostRunViewProtectedEntities();
        ClearEntitySingleRecordReadCheckers();
        vi.restoreAllMocks();
    });

    it('withholds for every D-11 cause including read permission, row filter, PostRunView, field denied, invalid template, and provenance edge', () => {
        const roles = makeEntity({
            ID: ROLES_ID,
            Name: 'MJ: Roles',
            EnableFieldLevelSecurity: true,
            Permissions: [
                { EntityID: ROLES_ID, RoleID: ADMIN_ROLE, CanRead: true },
                { EntityID: ROLES_ID, RoleID: RESTRICTED_ROLE, CanRead: true },
            ],
            Fields: [
                { Name: 'ID', EntityFieldPermissions: buildPermissions('r-id', { [ADMIN_ROLE]: FieldPermissionAccess.Allow, [RESTRICTED_ROLE]: FieldPermissionAccess.Allow }) },
                { Name: 'Name', IsNameField: true, EntityFieldPermissions: buildPermissions('r-name', { [ADMIN_ROLE]: FieldPermissionAccess.Allow, [RESTRICTED_ROLE]: FieldPermissionAccess.Allow }) },
            ],
        });
        const entities = makeEntity({
            ID: ENTITIES_ID,
            Name: 'MJ: Entities',
            Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }],
        });
        const entityFields = makeEntity({
            ID: ENTITY_FIELDS_ID,
            Name: 'MJ: Entity Fields',
            Fields: [
                { Name: 'ID' },
                { Name: 'Name', IsNameField: true },
                { Name: 'EntityID', RelatedEntityID: ENTITIES_ID, RelatedEntityNameFieldMap: 'Entity' },
                { Name: 'Entity', IsVirtual: true },
            ],
        });
        const efp = makeEntity({
            ID: EFP_ID,
            Name: 'MJ: Entity Field Permissions',
            RecordNameTemplate: '{EntityFieldID.Entity}.{EntityFieldID.Name} · {RoleID}',
            EnableFieldLevelSecurity: true,
            Fields: [
                { Name: 'ID' },
                { Name: 'EntityFieldID', RelatedEntityID: ENTITY_FIELDS_ID, EntityFieldPermissions: buildPermissions('efp-ef', { [ADMIN_ROLE]: FieldPermissionAccess.Allow, [RESTRICTED_ROLE]: FieldPermissionAccess.Allow }) },
                { Name: 'RoleID', RelatedEntityID: ROLES_ID, EntityFieldPermissions: buildPermissions('efp-role', { [ADMIN_ROLE]: FieldPermissionAccess.Allow, [RESTRICTED_ROLE]: FieldPermissionAccess.Allow }) },
            ],
        });
        const provider = makeProvider([roles, entities, entityFields, efp]);

        // Baseline: admin and restricted can read everything -> not withheld
        expect(RecordNameTemplate.IsWithheldFor(efp, admin, provider)).toBe(false);
        expect(RecordNameTemplate.IsWithheldFor(efp, restricted, provider)).toBe(false);
        // SourceEntities includes provenance edge MJ: Entities
        expect(efp.RecordNameTemplateSourceEntities.map((e) => e.Name).sort()).toEqual([
            'MJ: Entities',
            'MJ: Entity Fields',
            'MJ: Roles',
        ]);
        expect(entities.RecordNameTemplateDependents.map((e) => e.Name)).toEqual(['MJ: Entity Field Permissions']);

        // 1. Missing user fails closed
        expect(RecordNameTemplate.IsWithheldFor(efp, null, provider)).toBe(true);

        // 2. Read permission denied on provenance edge target (MJ: Entities)
        const entitiesReadSpy = vi.spyOn(entities, 'GetUserPermisions').mockImplementation((u) => ({
            CanRead: u === admin,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        } as ReturnType<EntityInfo['GetUserPermisions']>));
        expect(RecordNameTemplate.IsWithheldFor(efp, restricted, provider)).toBe(true);
        expect(RecordNameTemplate.IsWithheldFor(efp, admin, provider)).toBe(false);
        entitiesReadSpy.mockRestore();

        // 3. Row filter on hop target (MJ: Roles)
        const rlsSpy = vi.spyOn(roles, 'GetEffectiveRowFilterWhereClause').mockImplementation((u) =>
            u === restricted ? "ID = 'x'" : ''
        );
        expect(RecordNameTemplate.IsWithheldFor(efp, restricted, provider)).toBe(true);
        expect(RecordNameTemplate.IsWithheldFor(efp, admin, provider)).toBe(false);
        rlsSpy.mockRestore();

        // 4. PostRunView-protected hop target
        RegisterPostRunViewProtectedEntity('MJ: Roles');
        expect(RecordNameTemplate.IsWithheldFor(efp, restricted, provider)).toBe(true);
        ClearPostRunViewProtectedEntities();

        // 5. Single-record checker on hop target
        RegisterEntitySingleRecordReadChecker('MJ: Roles', async () => true);
        expect(RecordNameTemplate.IsWithheldFor(efp, restricted, provider)).toBe(true);
        ClearEntitySingleRecordReadCheckers();

        // 6. Field denied on target (Teams.Name denied to restricted; note MJ: Roles is unrestrictable by design)
        const TEAMS_ID = 'e1000000-0000-0000-0000-000000000009';
        const teams = makeEntity({
            ID: TEAMS_ID,
            Name: 'Teams',
            EnableFieldLevelSecurity: true,
            Fields: [
                { Name: 'ID', EntityFieldPermissions: buildPermissions('tm-id', { [ADMIN_ROLE]: FieldPermissionAccess.Allow, [RESTRICTED_ROLE]: FieldPermissionAccess.Allow }) },
                { Name: 'Name', IsNameField: true, EntityFieldPermissions: buildPermissions('tm-name', { [ADMIN_ROLE]: FieldPermissionAccess.Allow, [RESTRICTED_ROLE]: FieldPermissionAccess.Deny }) },
            ],
        });
        const teamLink = makeEntity({
            ID: 'e1000000-0000-0000-0000-000000000010',
            Name: 'TeamMembers',
            RecordNameTemplate: '{TeamID}',
            EnableFieldLevelSecurity: true,
            Fields: [
                { Name: 'ID', EntityFieldPermissions: buildPermissions('tml-id', { [ADMIN_ROLE]: FieldPermissionAccess.Allow, [RESTRICTED_ROLE]: FieldPermissionAccess.Allow }) },
                { Name: 'TeamID', RelatedEntityID: TEAMS_ID, EntityFieldPermissions: buildPermissions('tml-team', { [ADMIN_ROLE]: FieldPermissionAccess.Allow, [RESTRICTED_ROLE]: FieldPermissionAccess.Allow }) },
            ],
        });
        const providerDeniedTarget = makeProvider([teams, teamLink, entities, entityFields, roles, efp]);
        expect(RecordNameTemplate.IsWithheldFor(teamLink, admin, providerDeniedTarget)).toBe(false);
        expect(RecordNameTemplate.IsWithheldFor(teamLink, restricted, providerDeniedTarget)).toBe(true);

        // 6b. Source FK field denied on the template entity itself (TeamMembers.TeamID denied)
        const teamLinkDeniedFK = makeEntity({
            ID: 'e1000000-0000-0000-0000-000000000011',
            Name: 'TeamMembersDeniedFK',
            RecordNameTemplate: '{TeamID}',
            EnableFieldLevelSecurity: true,
            Fields: [
                { Name: 'ID', EntityFieldPermissions: buildPermissions('tml2-id', { [ADMIN_ROLE]: FieldPermissionAccess.Allow, [RESTRICTED_ROLE]: FieldPermissionAccess.Allow }) },
                { Name: 'TeamID', RelatedEntityID: TEAMS_ID, EntityFieldPermissions: buildPermissions('tml2-team', { [ADMIN_ROLE]: FieldPermissionAccess.Allow, [RESTRICTED_ROLE]: FieldPermissionAccess.Deny }) },
            ],
        });
        const openTeams = makeEntity({
            ID: TEAMS_ID,
            Name: 'Teams',
            Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }],
        });
        const providerDeniedFK = makeProvider([openTeams, teamLinkDeniedFK]);
        expect(RecordNameTemplate.IsWithheldFor(teamLinkDeniedFK, admin, providerDeniedFK)).toBe(false);
        expect(RecordNameTemplate.IsWithheldFor(teamLinkDeniedFK, restricted, providerDeniedFK)).toBe(true);

        // 6c. Hardcoded row-restricted entity (MJ: Artifacts) as hop target
        const artifacts = makeEntity({
            ID: 'e1000000-0000-0000-0000-000000000012',
            Name: 'MJ: Artifacts',
            Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }],
        });
        const artifactRefs = makeEntity({
            ID: 'e1000000-0000-0000-0000-000000000013',
            Name: 'ArtifactRefs',
            RecordNameTemplate: '{ArtifactID}',
            Fields: [{ Name: 'ID' }, { Name: 'ArtifactID', RelatedEntityID: artifacts.ID }],
        });
        const providerHardcoded = makeProvider([artifacts, artifactRefs]);
        expect(RecordNameTemplate.IsWithheldFor(artifactRefs, restricted, providerHardcoded)).toBe(true);

        // 6d. Transitive via inlined template (Outer -> TeamMembers -> Teams.Name denied)
        const outerTeam = makeEntity({
            ID: 'e1000000-0000-0000-0000-000000000014',
            Name: 'OuterTeams',
            RecordNameTemplate: '{MemberID}',
            Fields: [{ Name: 'ID' }, { Name: 'MemberID', RelatedEntityID: teamLink.ID }],
        });
        makeProvider([teams, teamLink, outerTeam]);
        expect(RecordNameTemplate.IsWithheldFor(outerTeam, admin, makeProvider([teams, teamLink, outerTeam]))).toBe(false);
        expect(RecordNameTemplate.IsWithheldFor(outerTeam, restricted, makeProvider([teams, teamLink, outerTeam]))).toBe(true);
        // Transitive Dependents check: Teams -> TeamMembers -> OuterTeams
        expect(teams.RecordNameTemplateDependents.map((e) => e.Name).sort()).toEqual(['OuterTeams', 'TeamMembers']);

        // 7. Invalid template fails closed
        const broken = makeEntity({
            ID: 'b0000000-0000-0000-0000-000000000001',
            Name: 'Broken',
            RecordNameTemplate: '{DoesNotExist}',
            Fields: [{ Name: 'ID' }],
        });
        expect(RecordNameTemplate.IsWithheldFor(broken, admin, providerDeniedTarget)).toBe(true);
    });

    it('computes GetRecordNameWithheldFields for (a) own column and (b) referrer FK name column, memoized by generation', () => {
        const target = makeEntity({
            ID: ROLES_ID,
            Name: 'MJ: Entity Actions',
            RecordNameTemplate: '{ActionID}',
            Fields: [
                { Name: 'ID' },
                { Name: 'ActionID', RelatedEntityID: ENTITIES_ID },
            ],
        });
        const actions = makeEntity({
            ID: ENTITIES_ID,
            Name: 'MJ: Actions',
            EnableFieldLevelSecurity: true,
            Fields: [
                { Name: 'ID', EntityFieldPermissions: buildPermissions('act-id', { [ADMIN_ROLE]: FieldPermissionAccess.Allow, [RESTRICTED_ROLE]: FieldPermissionAccess.Allow }) },
                { Name: 'Name', IsNameField: true, EntityFieldPermissions: buildPermissions('act-name', { [ADMIN_ROLE]: FieldPermissionAccess.Allow, [RESTRICTED_ROLE]: FieldPermissionAccess.Deny }) },
            ],
        });
        const referrer = makeEntity({
            ID: REFERRER_ID,
            Name: 'MJ: Entity Action Params',
            Fields: [
                { Name: 'ID' },
                {
                    Name: 'EntityActionID',
                    RelatedEntityID: ROLES_ID,
                    RelatedEntityNameFieldMap: 'Entity Action',
                },
                { Name: 'Entity Action', CodeName: 'Entity_Action', IsVirtual: true },
            ],
        });

        makeProvider([actions, target, referrer]);

        expect(target.HasRecordNameWithheldFieldsSurface).toBe(true);
        expect(referrer.HasRecordNameWithheldFieldsSurface).toBe(true);
        expect(actions.HasRecordNameWithheldFieldsSurface).toBe(false);

        // Admin sees both; restricted has (a) recordname on target and (b) entity action + entity_action on referrer
        expect([...target.GetRecordNameWithheldFields(admin)]).toEqual([]);
        expect([...target.GetRecordNameWithheldFields(restricted)]).toEqual(['recordname']);
        expect([...referrer.GetRecordNameWithheldFields(admin)]).toEqual([]);
        expect([...referrer.GetRecordNameWithheldFields(restricted)].sort()).toEqual([
            'entity action',
            'entity_action',
        ]);

        // Memoization returns same Set instance on repeated call
        const firstSet = referrer.GetRecordNameWithheldFields(restricted);
        expect(referrer.GetRecordNameWithheldFields(restricted)).toBe(firstSet);

        // Invalidating field security cache recomputes a fresh Set
        referrer.InvalidateFieldSecurityCache();
        expect(referrer.GetRecordNameWithheldFields(restricted)).not.toBe(firstSet);

        // D-16 entity gets no RecordNameTemplateColumnName
        const virtualTemplateEntity = makeEntity({
            ID: 'v0000000-0000-0000-0000-000000000001',
            Name: 'VirtualTemplate',
            VirtualEntity: true,
            RecordNameTemplate: '{ID}',
            Fields: [{ Name: 'ID' }],
        });
        expect(virtualTemplateEntity.HasRecordNameTemplate).toBe(true);
        expect(virtualTemplateEntity.RecordNameTemplateColumnName).toBeNull();
        expect(virtualTemplateEntity.HasRecordNameWithheldFieldsSurface).toBe(false);
    });

    it('EntityInfo getters never throw on invalid templates and log once per entity per generation', () => {
        const loggedMessages: string[] = [];
        const unregister = RegisterLogSink((entry) => {
            if (entry.severity === 'error') {
                loggedMessages.push(entry.message);
            }
        });
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        try {
            const badSyntax = makeEntity({
                ID: 'bad-1',
                Name: 'BadSyntax',
                RecordNameTemplate: '{Unclosed',
                Fields: [{ Name: 'ID' }],
            });
            const badPath = makeEntity({
                ID: 'bad-2',
                Name: 'BadPath',
                RecordNameTemplate: '{Nope}',
                Fields: [{ Name: 'ID' }],
            });
            makeProvider([badSyntax, badPath]);

            expect(badSyntax.HasRecordNameTemplate).toBe(true);
            expect(badSyntax.RecordNameTemplateParsed).toBeNull();
            expect(badSyntax.RecordNameTemplateError).toBeInstanceOf(RecordNameTemplateParseError);
            expect(badSyntax.RecordNameTemplateSourceEntities).toEqual([]);
            expect(badSyntax.RecordNameTemplateSubjectField).toBeNull();
            expect(badSyntax.RecordNameTemplateColumnName).toBe('RecordName');

            expect(badPath.RecordNameTemplateParsed).not.toBeNull();
            expect(badPath.RecordNameTemplateError).toBeInstanceOf(RecordNameTemplateValidationError);
            expect(badPath.RecordNameTemplateSourceEntities).toEqual([]);
            expect(badPath.RecordNameTemplateSubjectField).toBeNull();

            // Repeated reads do not emit additional LogError calls in the same generation
            expect(loggedMessages).toHaveLength(2);
            void badSyntax.RecordNameTemplateParsed;
            void badSyntax.RecordNameTemplateError;
            void badPath.RecordNameTemplateError;
            void badPath.RecordNameTemplateSourceEntities;
            expect(loggedMessages).toHaveLength(2);

            // Advancing field-security generation allows logging once again
            badSyntax.InvalidateFieldSecurityCache();
            void badSyntax.RecordNameTemplateError;
            expect(loggedMessages).toHaveLength(3);
            consoleSpy.mockRestore();
        } finally {
            unregister();
        }
    });

    it('resolves RecordNameTemplateSubjectField to the first FK part even after plain column parts', () => {
        const roles = makeEntity({
            ID: ROLES_ID,
            Name: 'MJ: Roles',
            Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }],
        });
        const mixed = makeEntity({
            ID: 'mix-1',
            Name: 'Mixed',
            RecordNameTemplate: '{Code} · {RoleID}',
            Fields: [{ Name: 'ID' }, { Name: 'Code' }, { Name: 'RoleID', RelatedEntityID: ROLES_ID }],
        });
        const plainOnly = makeEntity({
            ID: 'plain-1',
            Name: 'PlainOnly',
            RecordNameTemplate: '{First} {Last}',
            Fields: [{ Name: 'ID' }, { Name: 'First' }, { Name: 'Last' }],
        });
        makeProvider([roles, mixed, plainOnly]);

        expect(mixed.RecordNameTemplateSubjectField?.Name).toBe('RoleID');
        expect(plainOnly.RecordNameTemplateSubjectField).toBeNull();
    });
});

describe('EntityRecordNameResult lookup failure predicate (D-14)', () => {
    it('distinguishes failed lookups (Success=false, Status="Error") from all other outcomes', () => {
        expect(ENTITY_RECORD_NAME_ERROR_STATUS).toBe('Error');
        expect(EntityRecordNameResult.ErrorStatus).toBe('Error');

        expect(EntityRecordNameResult.IsLookupFailure({ Success: false, Status: 'Error' })).toBe(true);
        expect(EntityRecordNameResult.IsLookupFailure({ Success: false, Status: 'Not Found' })).toBe(false);
        expect(EntityRecordNameResult.IsLookupFailure({ Success: false, Status: 'Withheld' })).toBe(false);
        expect(EntityRecordNameResult.IsLookupFailure({ Success: false, Status: '' })).toBe(false);
        expect(EntityRecordNameResult.IsLookupFailure({ Success: true, Status: 'Error' })).toBe(false);
        expect(EntityRecordNameResult.IsLookupFailure({ Success: true, Status: 'Success' })).toBe(false);
        expect(EntityRecordNameResult.IsLookupFailure(null)).toBe(false);
        expect(EntityRecordNameResult.IsLookupFailure(undefined)).toBe(false);
    });
});

describe('RecordNameTemplate.ResolveTemplate on a template not yet saved', () => {
    it('detects a cycle back to an entity whose stored template is still blank', () => {
        const A_ID = 'd0000000-0000-0000-0000-000000000001';
        const B_ID = 'd0000000-0000-0000-0000-000000000002';
        const a = makeEntity({
            ID: A_ID,
            Name: 'Alphas',
            Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }, { Name: 'BID', RelatedEntityID: B_ID }],
        });
        const b = makeEntity({
            ID: B_ID,
            Name: 'Betas',
            RecordNameTemplate: '{AID}',
            Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }, { Name: 'AID', RelatedEntityID: A_ID }],
        });
        const lookup = RecordNameTemplate.CreateLookup([a, b]);

        let caught: unknown;
        try {
            RecordNameTemplate.Parse('{BID}').ResolveTemplate(a, lookup);
        } catch (err) {
            caught = err;
        }

        expect(caught).toBeInstanceOf(RecordNameTemplateValidationError);
        expect((caught as RecordNameTemplateValidationError).Reason).toBe('Cycle');
    });
});
