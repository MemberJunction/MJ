import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `GetActiveEntityDocuments` is what the daily `Entity Vector Sync` job vectorizes. It used to keep
 * one document per entity — whichever the cache listed first — and drop the rest without a word, so
 * `MJ Entities Search` was never refreshed while another Active Search document sat on the same
 * entity (#7923).
 */

interface DocumentRow { ID: string; Name: string; EntityID: string; Entity: string; Type: string; Status: string }

const engine = vi.hoisted(() => ({ Config: vi.fn(), EntityDocuments: [] as DocumentRow[] }));
const logStatus = vi.hoisted(() => vi.fn());

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        RegisterClass: () => (_target: unknown) => {},
        RequiresSubclass: () => (_target: unknown) => {},
        OptionalKeyedSpecialization: () => (_target: unknown) => {},
        MJGlobal: { Instance: { ClassFactory: { GetRegistration: vi.fn() } } },
    };
});
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, LogError: vi.fn(), LogStatus: logStatus, LogStatusEx: vi.fn() };
});
vi.mock('@memberjunction/core-entities', () => ({ KnowledgeHubMetadataEngine: { Instance: engine } }));
vi.mock('@memberjunction/ai', () => ({}));
vi.mock('@memberjunction/ai-prompts', () => ({ AIEmbeddingRunner: class {}, EmbeddingCarrierPrompts: {} }));
vi.mock('@memberjunction/ai-vectordb', () => ({ VectorDBBase: class {} }));
vi.mock('@memberjunction/ai-vectors', () => ({ VectorBase: class { CurrentUser: unknown; } }));
vi.mock('@memberjunction/aiengine', () => ({ AIEngine: { Instance: { Config: vi.fn() } } }));
vi.mock('@memberjunction/templates', () => ({ TemplateEngineServer: { Instance: { Config: vi.fn() } } }));
vi.mock('@memberjunction/templates-base-types', () => ({}));

import { EntityVectorSyncer } from '../models/entityVectorSync';

const row = (Name: string, Entity: string, overrides: Partial<DocumentRow> = {}): DocumentRow =>
    ({ ID: `id-${Name}`, Name, Entity, EntityID: `entity-${Entity}`, Type: 'Search', Status: 'Active', ...overrides });

const namesFor = async (entityNames?: string[], type = 'Search') =>
    (await new EntityVectorSyncer().GetActiveEntityDocuments(entityNames, type)).map((d) => d.Name);

describe('EntityVectorSyncer.GetActiveEntityDocuments', () => {
    beforeEach(() => {
        engine.EntityDocuments = [];
        logStatus.mockClear();
    });

    it('returns every Active document of the type, including a second one for the same entity', async () => {
        const first = row('Entities Search', 'MJ: Entities'), second = row('Entities Search (long form)', 'MJ: Entities');
        for (const rows of [[first, second], [second, first]]) {
            engine.EntityDocuments = rows;
            expect((await namesFor()).sort()).toEqual(['Entities Search', 'Entities Search (long form)']);
        }
    });

    it('leaves out documents of another type and documents that are not Active', async () => {
        engine.EntityDocuments = [
            row('Entities Search', 'MJ: Entities'),
            row('Canon Grounding — Entities', 'MJ: Entities', { Type: 'Canon' }),
            row('Old Search', 'MJ: Entities', { Status: 'Inactive' }),
        ];
        expect(await namesFor()).toEqual(['Entities Search']);
    });

    it('matches the type and the entity names without regard to case or padding', async () => {
        engine.EntityDocuments = [row('Entities Search', 'MJ: Entities'), row('Actions Search', 'MJ: Actions')];
        expect(await namesFor([' mj: actions '], ' search ')).toEqual(['Actions Search']);
    });

    it('returns an empty list when nothing matches, and says so when no document has the type', async () => {
        engine.EntityDocuments = [row('Entities Search', 'MJ: Entities')];
        expect(await namesFor(['MJ: Users'])).toEqual([]);
        expect(logStatus).not.toHaveBeenCalled();
        expect(await namesFor(undefined, 'Serch')).toEqual([]);
        expect(logStatus).toHaveBeenCalledTimes(1);
    });
});
