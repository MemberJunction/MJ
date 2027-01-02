import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { RunActionParams } from '@memberjunction/actions-base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The real BaseAction brings the whole actions engine; only Run → InternalRunAction matters here.
vi.mock('@memberjunction/actions', () => ({
    BaseAction: class {
        public Run(params: unknown): Promise<unknown> {
            return (this as unknown as { InternalRunAction(p: unknown): Promise<unknown> }).InternalRunAction(params);
        }
    },
}));
vi.mock('@memberjunction/global', () => ({ RegisterClass: () => (target: unknown) => target }));
vi.mock('@memberjunction/core', () => ({ LogError: vi.fn() }));

import * as actions from '../index';

const fetchMock = vi.fn();
const answer = (body: unknown, status = 200) => fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));
const sent = () => {
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    return { url, init, body: JSON.parse(String(init.body)) };
};
const run = async (action: { Run(p: RunActionParams): Promise<unknown> }, inputs: Record<string, unknown>) => {
    const params = { Params: Object.entries(inputs).map(([Name, Value]) => ({ Name, Value, Type: 'Input' })) } as unknown as RunActionParams;
    const result = (await action.Run(params)) as { Success: boolean; ResultCode: string; Message: string };
    const output = (name: string) => params.Params.find((p) => p.Name === name && p.Type === 'Output')?.Value;
    return { result, output };
};

beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('FSOME_API_KEY', 'test-key');
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

describe('FSOME search actions', () => {
    it('searches contacts and returns the page', async () => {
        answer({ data: [{ id: 1, name: 'Jane Doe', logo_url: 'x' }], has_more: true, next_cursor: 'c' });
        const { result, output } = await run(new actions.FsomeSearchContactsAction(), { filters: '{"levels":["vp"],"name":""}', Limit: '5' });
        expect(result).toMatchObject({ Success: true, ResultCode: 'SUCCESS' });
        expect(output('Results')).toEqual([{ id: 1, name: 'Jane Doe' }]);
        expect(output('NextCursor')).toBe('c');
        expect(sent().url).toBe('https://fsome.com/api/v2/contacts/search');
        expect(sent().body).toEqual({ filters: { levels: ['vp'] }, limit: 5 });
        expect(new Headers(sent().init.headers).get('authorization')).toBe('Bearer test-key');
    });

    it.each([
        [new actions.FsomeSearchCompaniesAction(), 'companies'],
        [new actions.FsomeSearchFundingRoundsAction(), 'funding_rounds'],
    ])('uses the right table', async (action, table) => {
        answer({ data: [], has_more: false });
        await run(action, { Filters: { company_name: 'Example' } });
        expect(sent().url).toContain(`/${table}/search`);
        expect(sent().body.limit).toBe(10);
    });

    it.each([[{}], [{ Filters: '{}' }], [{ Filters: 'not json' }], [{ Filters: { levels: ['vp'] }, Limit: 500 }]])(
        'refuses %j before any request',
        async (inputs) => {
            const { result } = await run(new actions.FsomeSearchContactsAction(), inputs);
            expect(result.ResultCode).toBe('VALIDATION_ERROR');
            expect(fetchMock).not.toHaveBeenCalled();
        },
    );
});

describe('FSOME enrich actions', () => {
    it('finds a person by name and domain', async () => {
        answer({ found: true, name: 'Jane Doe' });
        const { output } = await run(new actions.FsomeEnrichContactAction(), { Name: 'Jane Doe', Domain: 'example.com' });
        expect(output('Found')).toBe(true);
        expect(output('Contact')).toMatchObject({ name: 'Jane Doe' });
        expect(sent().body).toEqual({ name: 'Jane Doe', domain: 'example.com', allow_empty: true });
    });

    it('says NOT_FOUND without failing', async () => {
        answer({ found: false });
        const { result, output } = await run(new actions.FsomeEnrichCompanyAction(), { Domain: 'example.com' });
        expect(result).toMatchObject({ Success: true, ResultCode: 'NOT_FOUND' });
        expect(output('Company')).toBeNull();
    });

    it('needs a complete match key', async () => {
        const { result } = await run(new actions.FsomeEnrichContactAction(), { Name: 'Jane Doe' });
        expect(result.ResultCode).toBe('VALIDATION_ERROR');
    });
});

describe('failures', () => {
    it('says so when no key is set', async () => {
        vi.stubEnv('FSOME_API_KEY', '');
        const { result } = await run(new actions.FsomeEnrichCompanyAction(), { Domain: 'example.com' });
        expect(result.ResultCode).toBe('CREDENTIALS_NOT_FOUND');
    });

    it('explains an API error without the key', async () => {
        answer({ detail: 'Unknown key' }, 401);
        const { result } = await run(new actions.FsomeEnrichCompanyAction(), { Domain: 'example.com' });
        expect(result).toMatchObject({ Success: false, ResultCode: 'ERROR', Message: 'FSOME answered 401: Unknown key' });
        expect(JSON.stringify(result)).not.toContain('test-key');
    });
});

it('has a class for every action in the metadata', () => {
    const file = fileURLToPath(new URL('../../../../../metadata/actions/.fsome.json', import.meta.url));
    const metadata = JSON.parse(readFileSync(file, 'utf8')) as { fields: { DriverClass: string } }[];
    expect(metadata).toHaveLength(5);
    for (const { fields } of metadata) expect(actions).toHaveProperty(fields.DriverClass);
});
