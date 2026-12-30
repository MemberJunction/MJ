import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { TemplateEngineServer } from '@memberjunction/templates';
import { EntityDocumentTemplateParserBase } from '../generic/EntityDocumenTemplateParserBase.js';

const ENTITY_ID = '11111111-1111-1111-1111-111111111111';

class TestParser extends EntityDocumentTemplateParserBase {
    public relationshipCalls: Array<{ name: string; maxRows: number | undefined; docName: string | undefined }> = [];

    protected override get ProviderToUse(): IMetadataProvider {
        return {
            Entities: [
                {
                    ID: ENTITY_ID,
                    Name: 'TestEntity',
                    PrimaryKeys: [{ Name: 'ID' }],
                    RelatedEntities: [],
                },
            ],
        } as unknown as IMetadataProvider;
    }

    protected override async Relationship(
        _entityID: string,
        _record: Record<string, unknown>,
        _user: UserInfo,
        relationshipName: string,
        maxRows?: number,
        documentName?: string
    ): Promise<string> {
        this.relationshipCalls.push({ name: relationshipName, maxRows, docName: documentName });
        return `REL(${relationshipName},${maxRows ?? ''},${documentName ?? ''})`;
    }
}

describe('EntityDocumentTemplateParserBase single-plan security', () => {
    const userA = { ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', Email: 'a@example.com' } as UserInfo;
    const userB = { ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', Email: 'b@example.com' } as UserInfo;

    beforeEach(() => {
        EntityDocumentTemplateParserBase.ClearCache();
        vi.restoreAllMocks();
    });

    it('does not evaluate ${...} expressions injected through field data during Nunjucks rendering', async () => {
        const parser = new TestParser();
        vi.spyOn(TemplateEngineServer.Instance, 'Config').mockResolvedValue();

        const record = {
            ID: '1',
            Title: '${Relationship("Secrets", 10, "All")}',
            Safe: 'ok',
        };
        const out = await parser.Parse('{{ Title }} | ${Safe}', ENTITY_ID, record, userA);
        expect(parser.relationshipCalls).toHaveLength(0);
        expect(out).toContain('ok');
        expect(out).not.toContain('REL(');
    });

    it('refuses arbitrary method calls outside Relationship()', async () => {
        const parser = new TestParser();
        await expect(
            parser.Parse('${toString()}', ENTITY_ID, { ID: '1' }, userA)
        ).rejects.toThrow(/Unsupported document function/);
    });

    it('does not walk inherited prototype properties on record lookup', async () => {
        const parser = new TestParser();
        const out = await parser.Parse('${constructor}|${__proto__}|${toString}', ENTITY_ID, { ID: '1' }, userA);
        expect(out).toBe('||');
    });

    it('isolates cached placeholder values per user and record content hash', async () => {
        const parser = new TestParser();
        const resA = await parser.Parse('${Relationship("Items", 5, "Doc")}', ENTITY_ID, { ID: '1', Name: 'A' }, userA);
        const resB = await parser.Parse('${Relationship("Items", 5, "Doc")}', ENTITY_ID, { ID: '1', Name: 'A' }, userB);
        expect(resA).toBe('REL(Items,5,Doc)');
        expect(resB).toBe('REL(Items,5,Doc)');
        expect(parser.relationshipCalls).toHaveLength(2);
    });
});

describe('CreateCacheKey 6.1 compatibility and user scoping', () => {
    it('preserves 3-arg string return, tuple parameters, legacy _cache, and interface Parse compatibility while isolating user-scoped cache', () => {
        const legacyArgs: Parameters<typeof EntityDocumentTemplateParserBase.CreateCacheKey> = ['entity-1', 'pk-1', 'Name'];
        const legacyKey: string = EntityDocumentTemplateParserBase.CreateCacheKey(...legacyArgs);
        expect(legacyKey).toBe('entity-1___pk-1___Name');
        expect(EntityDocumentTemplateParserBase.CreateUserScopedCacheKey('entity-1', 'pk-1', 'Name', undefined)).toBeNull();
        expect(EntityDocumentTemplateParserBase.CreateUserScopedCacheKey('entity-1', 'pk-1', 'Name', '  ')).toBeNull();
        const userA = EntityDocumentTemplateParserBase.CreateUserScopedCacheKey('entity-1', 'pk-1', 'Name', 'user-a');
        const userB = EntityDocumentTemplateParserBase.CreateUserScopedCacheKey('entity-1', 'pk-1', 'Name', 'user-b');
        expect(userA).not.toBeNull();
        expect(userB).not.toBeNull();
        expect(userA).not.toBe(userB);
        expect(userA).not.toBe(legacyKey);
    });
});
