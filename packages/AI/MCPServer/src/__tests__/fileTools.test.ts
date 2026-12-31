/**
 * The file MCP tools: which files a caller is shown, that nothing is read from storage before the
 * row, category and storage checks pass, and how text is returned.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import { GetOrCreateReadLimits, ReadLimits } from '@memberjunction/generic-database-provider';
import type { MCPServerFileToolInfo } from '../config.js';
import type { MCPSessionContext, ToolConfig } from '../Server.js';

const ROLE = 'C0000000-0000-4000-8000-000000000001';
const FILE_ID = 'F0000000-0000-4000-8000-000000000001';
const RECORD_ID = 'A0000000-0000-4000-8000-000000000001';

interface FakeFile { ID: string; Name: string; Description: string | null; Category: string | null; ContentType: string | null; Status: string; ProviderKey?: string }
interface ViewCall { EntityName: string; ExtraFilter: string; Fields: string[]; IgnoreMaxRows?: boolean; BypassCache?: boolean; user?: UserInfo; limits?: ReadLimits }

const { state, StorageAccountAccessDeniedError, TrackedFileAccessDeniedError } = vi.hoisted(() => ({
    state: {
        entities: [] as EntityInfo[],
        /** Records the caller can load, by entity name then ID. */
        records: {} as Record<string, Record<string, object>>,
        links: [] as { FileID: string }[],
        files: [] as FakeFile[],
        views: [] as ViewCall[],
        viewError: null as string | null,
        loadUsers: [] as (UserInfo | undefined)[],
        resolve: vi.fn(),
        getObject: vi.fn(),
        parseSpreadsheet: vi.fn(),
        size: 100,
        storedType: 'text/plain',
    },
    StorageAccountAccessDeniedError: class extends Error {},
    TrackedFileAccessDeniedError: class extends Error {},
}));

vi.mock('@memberjunction/server', () => ({}));

vi.mock('@memberjunction/storage', () => ({
    FileStorageEngine: { Instance: { ResolveFileObject: state.resolve } },
    StorageAccountAccessDeniedError,
    TrackedFileAccessDeniedError,
}));

vi.mock('@memberjunction/document-parsing', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/document-parsing')>()),
    ParseSpreadsheet: state.parseSpreadsheet,
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        Metadata: class {
            get Entities() { return state.entities; }
            EntityByName(name: string) { return state.entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()); }
            EntityByID(id: string) { return state.entities.find((e) => e.ID === id); }
            async GetEntityObject(name: string, user?: UserInfo) {
                state.loadUsers.push(user);
                const record = {
                    EntityInfo: state.entities.find((e) => e.Name === name),
                    async InnerLoad(key: { KeyValuePairs: { Value: string }[] }) {
                        const row = state.records[name]?.[key.KeyValuePairs[0].Value];
                        if (row) Object.assign(record, row);
                        return !!row;
                    },
                };
                return record;
            }
        },
        RunView: class {
            async RunView(params: ViewCall, user?: UserInfo) {
                state.views.push({ ...params, user, limits: GetOrCreateReadLimits() });
                if (state.viewError) return { Success: false, Results: [], ErrorMessage: state.viewError };
                return { Success: true, Results: params.EntityName === 'MJ: Files' ? state.files : state.links };
            }
        },
    };
});

import { AddFileTools, FILE_TOOL_NAMES } from '../tools/fileTools.js';

function entity(id: string, name: string, fields: string[], canRead = true): EntityInfo {
    return new EntityInfo({
        ID: id, Name: name, SchemaName: 'dbo', BaseTable: name, BaseView: `vw${name}`,
        Fields: fields.map((f, i) => ({ ID: `${id}-${f}`, EntityID: id, Sequence: i + 1, Name: f, Entity: name, Type: f === 'ID' ? 'uniqueidentifier' : 'nvarchar', IsPrimaryKey: f === 'ID' })),
        Permissions: [{ ID: `${id}-p`, EntityID: id, RoleID: ROLE, Role: 'Reader', CanRead: canRead, CanCreate: false, CanUpdate: false, CanDelete: false, Type: 'Allow' }],
    });
}

const FILE_FIELDS = ['ID', 'Name', 'Description', 'Category', 'ContentType', 'Status'];
const caller = new UserInfo(null, {
    ID: '11111111-1111-4111-8111-111111111111', Name: 'Caller', Email: 'c@example.com', IsActive: true,
    UserRoles: [{ UserID: '11111111-1111-4111-8111-111111111111', RoleID: ROLE, Role: 'Reader' }],
});
const session: MCPSessionContext = { user: caller, authMethod: 'oauth' };

function settings(over: Partial<MCPServerFileToolInfo> = {}): MCPServerFileToolInfo {
    return { enabled: true, maxCharactersPerCall: 1000, maxFileBytes: 1000, ...over };
}

function tools(config?: MCPServerFileToolInfo): Map<string, ToolConfig> {
    const found = new Map<string, ToolConfig>();
    AddFileTools((tool) => { found.set(tool.name, tool); }, config);
    return found;
}

async function run(name: string, props: Record<string, unknown>, config = settings()) {
    const tool = tools(config).get(name);
    if (!tool) throw new Error(`${name} was not registered`);
    return JSON.parse(await tool.execute(props, session));
}

const read = (props: Record<string, unknown> = {}, config?: MCPServerFileToolInfo) => run('Get_File_Text', { fileID: FILE_ID, ...props }, config);
const list = (props: Record<string, unknown> = {}, config?: MCPServerFileToolInfo) => run('List_Record_Files', { entityName: 'Contracts', recordID: RECORD_ID, ...props }, config);

/** A one-page PDF whose page draws `text`, or draws nothing (as a scan's text layer) when it is empty. */
function pdf(text: string): Buffer {
    const content = text ? `BT /F1 12 Tf 72 700 Td (${text}) Tj ET` : '';
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let out = '%PDF-1.4\n';
    const offsets = objects.map((body, i) => {
        const at = out.length;
        out += `${i + 1} 0 obj\n${body}\nendobj\n`;
        return at;
    });
    const xref = out.length;
    out += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    return Buffer.from(`${out}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`, 'latin1');
}

beforeEach(() => {
    const file: FakeFile = { ID: FILE_ID, Name: 'signed.txt', Description: null, Category: 'Executed Agreement', ContentType: 'text/plain', Status: 'Uploaded' };
    state.entities = [
        entity('E0000000-0000-4000-8000-000000000001', 'MJ: Files', FILE_FIELDS),
        entity('E0000000-0000-4000-8000-000000000002', 'Contracts', ['ID', 'Name']),
        entity('E0000000-0000-4000-8000-000000000003', 'Payroll', ['ID', 'Name'], false),
    ];
    state.records = { 'MJ: Files': { [FILE_ID]: { ...file, ProviderKey: 'secret/key.txt' } }, Contracts: { [RECORD_ID]: { ID: RECORD_ID } }, Payroll: { [RECORD_ID]: { ID: RECORD_ID } } };
    state.links = [{ FileID: FILE_ID }];
    state.files = [file];
    state.views = [];
    state.viewError = null;
    state.loadUsers = [];
    state.size = 100;
    state.storedType = 'text/plain';
    state.getObject.mockReset().mockResolvedValue(Buffer.from('The term is one year.'));
    state.resolve.mockReset().mockImplementation(async () => ({
        ObjectKey: 'secret/key.txt',
        Driver: { GetObjectMetadata: async () => ({ size: state.size, contentType: state.storedType }), GetObject: state.getObject },
    }));
});

describe('registration', () => {
    it('registers nothing unless enabled', () => {
        expect(tools(undefined).size).toBe(0);
        expect(tools(settings({ enabled: false })).size).toBe(0);
    });

    it('registers exactly the listed names', () => {
        expect([...tools(settings()).keys()]).toEqual([...FILE_TOOL_NAMES]);
    });

    it('needs entity read on MJ: Files, and for a listing on the entity of the record too', () => {
        const scopes = (name: string, props: Record<string, unknown>) => {
            const scopeInfo = tools(settings()).get(name)?.scopeInfo;
            return typeof scopeInfo === 'function' ? scopeInfo(props) : scopeInfo;
        };
        const files = { scopePath: 'entity:read', resource: 'MJ: Files' };
        expect(scopes('Get_File_Text', { fileID: FILE_ID })).toEqual(files);
        expect(scopes('List_Record_Files', { entityName: 'Contracts' })).toEqual([{ scopePath: 'entity:read', resource: 'Contracts' }, files]);
        // The name the lookup resolves to, so a key's deny rule for the entity cannot be missed by spelling.
        expect(scopes('List_Record_Files', { entityName: ' payroll ' })).toEqual([{ scopePath: 'entity:read', resource: 'Payroll' }, files]);
        expect(scopes('List_Record_Files', { entityName: 'No Such Entity' })).toEqual([{ scopePath: 'entity:read', resource: 'No Such Entity' }, files]);
    });
});

describe('List_Record_Files', () => {
    it('does not throw on a blank entity name while working out the scopes', () => {
        const scopeInfo = tools(settings()).get('List_Record_Files')?.scopeInfo;
        expect(() => typeof scopeInfo === 'function' && scopeInfo({ entityName: '' })).not.toThrow();
    });

    it('lists the files linked to the record, read as the caller, without storage details', async () => {
        const result = await list();
        expect(result.success).toBe(true);
        expect(result.files).toHaveLength(1);
        expect(result.files[0]).toMatchObject({ ID: FILE_ID, Name: 'signed.txt', Category: 'Executed Agreement' });
        expect(JSON.stringify(result)).not.toContain('secret/key');
        expect(state.views.map((v) => v.user)).toEqual([caller, caller]);
        expect(state.views.every((v) => v.IgnoreMaxRows)).toBe(true);
        expect(state.views.every((v) => v.BypassCache)).toBe(true);
        expect(state.views.every((v) => v.limits !== ReadLimits.Unbounded)).toBe(true);
        expect(state.views[0].limits).toBe(state.views[1].limits);
        expect(state.loadUsers).toEqual([caller]);
    });

    it('finds links stored with either form of the key', async () => {
        await list();
        expect(state.views[0].ExtraFilter).toContain(`'ID|${RECORD_ID}'`);
        expect(state.views[0].ExtraFilter).toContain(`'${RECORD_ID}'`);
    });

    it('answers a record that does not exist, one the caller cannot load and an unreadable entity alike, without reading links', async () => {
        const answers = [
            await list({ recordID: 'A0000000-0000-4000-8000-00000000000F' }),
            await list({ entityName: 'Payroll' }),
            await list({ entityName: 'No Such Entity' }),
        ];
        answers.push(await list({ entityName: ' ' }));
        for (const result of answers) expect(result).toEqual({ success: false, errorMessage: 'Record not found' });
        expect(state.views).toHaveLength(0);
    });

    it('asks for each linked file once', async () => {
        state.links = [{ FileID: FILE_ID }, { FileID: FILE_ID }];
        await list();
        expect(state.views[1].ExtraFilter.split(FILE_ID)).toHaveLength(2);
    });

    it('escapes a quote in the record ID', async () => {
        state.records.Contracts["x' OR '1'='1"] = { ID: 'x' };
        await list({ recordID: "x' OR '1'='1" });
        expect(state.views[0].ExtraFilter).toContain("'x'' OR ''1''=''1'");
    });

    it('drops files outside the allowed categories, and files with none', async () => {
        state.files = [state.files[0], { ...state.files[0], Name: 'hr.txt', Category: 'HR' }, { ...state.files[0], Name: 'none.txt', Category: null }];
        expect((await list({}, settings({ allowedCategories: ['executed agreement'] }))).files.map((f: FakeFile) => f.Name)).toEqual(['signed.txt']);
        expect((await list({}, settings({ allowedCategories: [] }))).files).toEqual([]);
        expect((await list()).files).toHaveLength(3);
    });

    it('reports a failed read as a failure, not as an empty list, and hides the database error', async () => {
        state.viewError = 'Invalid object name dbo.Secret';
        const result = await list();
        expect(result.success).toBe(false);
        expect(result.errorMessage).not.toContain('Secret');
    });
});

describe('Get_File_Text', () => {
    it('returns the text, resolving storage as the caller', async () => {
        const result = await read();
        expect(result).toMatchObject({ success: true, name: 'signed.txt', text: 'The term is one year.', totalCharacters: 21, nextOffset: null });
        expect(state.resolve.mock.calls[0][1]).toBe(caller);
        expect(state.resolve.mock.calls[0][2]).toBe('Read');
        expect(JSON.stringify(result)).not.toContain('secret/key');
    });

    it('returns long text in parts that join to the whole', async () => {
        const config = settings({ maxCharactersPerCall: 8 });
        let text = '';
        let offset: number | null = 0;
        while (offset !== null) {
            const part: { text: string; nextOffset: number | null } = await read({ offset }, config);
            text += part.text;
            offset = part.nextOffset;
        }
        expect(text).toBe('The term is one year.');
        expect(await read({ offset: 500 }, config)).toMatchObject({ text: '', nextOffset: null, totalCharacters: 21 });
    });

    it('answers every file the caller may not have alike, before touching storage', async () => {
        const row = state.records['MJ: Files'][FILE_ID];
        const refused = { success: false, errorMessage: 'File not found' };
        expect(await read({ fileID: 'F0000000-0000-4000-8000-00000000000F' })).toEqual(refused);
        expect(await read({ fileID: "x' OR 1=1" })).toEqual(refused);
        expect(await read({}, settings({ allowedCategories: ['HR'] }))).toEqual(refused);
        state.records['MJ: Files'][FILE_ID] = { ...row, Status: 'Pending' };
        expect(await read()).toEqual(refused);
        state.records['MJ: Files'][FILE_ID] = { ...row, Category: null };
        expect(await read({}, settings({ allowedCategories: ['Executed Agreement'] }))).toEqual(refused);
        expect(state.resolve).not.toHaveBeenCalled();
    });

    it.each([['account', StorageAccountAccessDeniedError], ['tracked file', TrackedFileAccessDeniedError]])('answers a %s refusal as a missing file', async (_name, Denied) => {
        state.resolve.mockRejectedValue(new Denied('denied'));
        expect(await read()).toEqual({ success: false, errorMessage: 'File not found' });
        expect(state.getObject).not.toHaveBeenCalled();
    });

    it('hides a storage error', async () => {
        state.getObject.mockRejectedValue(new Error('NoSuchKey bucket-name/secret'));
        const result = await read();
        expect(result.success).toBe(false);
        expect(result.errorMessage).not.toContain('bucket-name');
    });

    it('refuses a file over the size limit without downloading it', async () => {
        state.size = 1001;
        expect((await read()).errorMessage).toContain('up to 1000 bytes');
        expect(state.getObject).not.toHaveBeenCalled();
    });

    it.each([0, NaN])('refuses a file over the size limit after download when storage reports its size as %s', async (size) => {
        state.size = size;
        state.getObject.mockResolvedValue(Buffer.alloc(1001, 'a'));
        expect((await read()).errorMessage).toContain('up to 1000 bytes');
    });

    it.each([null, 'application/octet-stream', 'binary/octet-stream'])('reads a PDF by its stored content type when the row says %s', async (ContentType) => {
        Object.assign(state.records['MJ: Files'][FILE_ID], { ContentType });
        state.storedType = 'application/pdf';
        state.getObject.mockResolvedValue(pdf('Net thirty days'));
        expect(await read()).toMatchObject({ success: true, contentType: 'application/pdf', pages: 1, text: 'Net thirty days' });
    });

    it('warns when a PDF has no text layer', async () => {
        Object.assign(state.records['MJ: Files'][FILE_ID], { ContentType: 'application/pdf' });
        state.getObject.mockResolvedValue(pdf(''));
        const result = await read();
        expect(result).toMatchObject({ success: true, text: '', totalCharacters: 0 });
        expect(result.warning).toContain('scan');
    });

    it('says so when the type has no text', async () => {
        Object.assign(state.records['MJ: Files'][FILE_ID], { ContentType: 'image/png' });
        expect((await read()).errorMessage).toContain("type 'image/png'");
        expect(state.getObject).not.toHaveBeenCalled();
    });

    it('says so when a spreadsheet is not an .xlsx workbook, whatever its type claims', async () => {
        const oldWorkbook = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(100)]);
        state.getObject.mockResolvedValue(oldWorkbook);
        for (const ContentType of ['application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']) {
            Object.assign(state.records['MJ: Files'][FILE_ID], { ContentType });
            expect((await read()).errorMessage).toContain('not an .xlsx workbook');
        }
    });

    it('reads an .xlsx workbook labelled with the old Excel type', async () => {
        const workbook = Buffer.from('PK\x03\x04rest of the zip', 'latin1');
        state.getObject.mockResolvedValue(workbook);
        state.parseSpreadsheet.mockResolvedValue([]);
        Object.assign(state.records['MJ: Files'][FILE_ID], { ContentType: 'application/vnd.ms-excel' });
        expect((await read()).success).toBe(true);
        expect(state.parseSpreadsheet).toHaveBeenCalledWith(workbook);
    });
});
