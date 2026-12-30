import { TemplateEngineServer } from '@memberjunction/templates';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { EntityDocumentTemplateParserBase } from '../generic/EntityDocumenTemplateParserBase';
import { EntityDocumentTemplateParser } from '../generic/EntityDocumentTemplateParser';
import { EntityDocumentCache } from '../models/EntityDocumentCache';
import type { MJEntityDocumentEntity } from '@memberjunction/core-entities';

const ENTITY_ID = '11111111-1111-1111-1111-111111111111';
const CHILD_ENTITY_ID = '22222222-2222-2222-2222-222222222222';

class TestParser extends EntityDocumentTemplateParserBase {
  protected override get ProviderToUse(): IMetadataProvider {
    return {
      Entities: [
        { ID: ENTITY_ID, PrimaryKeys: [{ Name: 'ID' }] },
        { ID: CHILD_ENTITY_ID, PrimaryKeys: [{ Name: 'ID' }] },
      ],
    } as unknown as IMetadataProvider;
  }
}

describe('EntityDocumentTemplateParserBase', () => {
  beforeEach(() => {
    EntityDocumentTemplateParserBase.ClearCache();
    vi.spyOn(TemplateEngineServer.Instance, 'Config').mockResolvedValue(undefined);
  });

  it('never evaluates record values as source even when they match a later slot', async () => {
    const parser = new TestParser();
    const record = { ID: '1', Name: '${Title} {{ Title }} ${Relationship(Notes)}', Title: 'actual' };
    const result = await parser.Parse('{{ Name }}|${Name}|${Title}', ENTITY_ID, record, { ID: 'reader' } as UserInfo);
    expect(result).toBe(record.Name + '|' + record.Name + '|actual');
    expect(await parser.Parse('${Name}|${Title}', ENTITY_ID, record, { ID: 'reader' } as UserInfo)).toBe(record.Name + '|actual');
  });

  it('preserves control flow, literal document data and interpolation escaping', async () => {
    const source = '{% if false %}${Relationship(Notes)}{% endif %}{# ${Name} #}' +
      '{% raw %}${Name}{% endraw %}{% for x in items %}{{ x }}:${Name};{% endfor %}{{ Name }}';
    const result = await new TestParser().Parse(source, ENTITY_ID, { ID: '1', Name: 'A&B', items: [1, 2] }, { ID: 'reader' } as UserInfo);
    expect(result).toBe('${Name}1:A&B;2:A&B;A&amp;B');
  });

  it('preserves valid empty output and propagates compilation and slot failures', async () => {
    const parser = new TestParser();
    const parse = (source: string) => parser.Parse(source, ENTITY_ID, { ID: '1' }, { ID: 'reader' } as UserInfo);
    await expect(parse('{% if false %}${Name}{% endif %}')).resolves.toBe('');
    await expect(parse('{% if %}${Name}')).rejects.toThrow();
    await expect(parse('{{ ID }}${Relationship(Notes)}')).rejects.toThrow(/unavailable/);
    await expect(parse('${toString}')).resolves.toBe('');
  });

  it('resolves direct entity fields via ${FieldName}', async () => {
    const parser = new TestParser();
    const result = await parser.Parse(
      'Hello ${FirstName} ${LastName}, welcome to ${City}!',
      ENTITY_ID,
      { ID: '1', FirstName: 'Alice', LastName: 'Smith', City: 'Chicago' },
      {} as UserInfo
    );
    expect(result).toBe('Hello Alice Smith, welcome to Chicago!');
  });

  it('resolves __Parent context chaining via dot notation (${__Parent.Field})', async () => {
    const parser = new TestParser();
    const parentRecord = { ID: 'p-1', CompanyName: 'Acme Corp', Industry: 'Tech' };
    const childRecord = {
      ID: 'c-1',
      Title: 'Quarterly Review',
      __Parent: parentRecord,
    };

    const result = await parser.Parse(
      'Report: ${Title} for Company: ${__Parent.CompanyName} (${__Parent.Industry})',
      CHILD_ENTITY_ID,
      childRecord,
      {} as UserInfo
    );
    expect(result).toBe('Report: Quarterly Review for Company: Acme Corp (Tech)');
  });

  it('resolves arbitrary depth __Parent chaining (__Parent.__Parent)', async () => {
    const parser = new TestParser();
    const grandParent = { ID: 'gp-1', Region: 'North America' };
    const parent = { ID: 'p-1', Country: 'USA', __Parent: grandParent };
    const child = { ID: 'c-1', State: 'Illinois', __Parent: parent };

    const result = await parser.Parse(
      'Location: ${State}, ${__Parent.Country} [${__Parent.__Parent.Region}]',
      ENTITY_ID,
      child,
      {} as UserInfo
    );
    expect(result).toBe('Location: Illinois, USA [North America]');
  });

  it('pre-renders Nunjucks expressions and conditionals with __Parent', async () => {
    const parser = new TestParser();
    const parentRecord = { ID: 'p-1', Tier: 'Gold' };
    const childRecord = {
      ID: 'c-1',
      Score: 95,
      __Parent: parentRecord,
    };

    const template = '{% if __Parent.Tier == "Gold" %}VIP Customer: {% endif %}{{ Score }} points';
    const result = await parser.Parse(template, ENTITY_ID, childRecord, {} as UserInfo);
    expect(result).toBe('VIP Customer: 95 points');
  });

  it('safely handles $ in resolved values without expanding regex splices (#3171)', async () => {
    const parser = new TestParser();
    const hostileValues = ['a$$b', 'a$&b', 'a$`b', "a$'b", 'a$1b', 'x$&$`$\'$$y'];

    for (const val of hostileValues) {
      EntityDocumentTemplateParserBase.ClearCache();
      const result = await parser.Parse(
        'prefix ${Value} suffix',
        ENTITY_ID,
        { ID: '1', Value: val },
        {} as UserInfo
      );
      expect(result).toBe(`prefix ${val} suffix`);
    }
  });

  it('anchors function call parsing to prevent false function matches on property paths', async () => {
    const parser = new TestParser();
    // Record with a property name that has parentheses or trailing text
    const record = {
      ID: '1',
      'foo(bar)baz': 'non-function-value',
      SimpleField: 'hello',
    };

    const result = await parser.Parse(
      'Value: ${foo(bar)baz}',
      ENTITY_ID,
      record,
      {} as UserInfo
    );
    // Because foo(bar)baz has trailing "baz", it should not be treated as a function call,
    // but resolved as a property lookup
    expect(result).toBe('Value: non-function-value');
  });
});

describe('EntityDocumentTemplateParserBase per-parse relationship freshness', () => {
    it('does not serve stale relationship results across separate Parse calls', async () => {
        let version = 0;
        class DynamicRelParser extends EntityDocumentTemplateParserBase {
            protected override get ProviderToUse() { return md; }
            protected override async Relationship(): Promise<string> {
                version += 1;
                return `v${version}`;
            }
        }
        const entity = {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'Accounts',
            PrimaryKeys: [{ Name: 'ID' }],
            Fields: [{ Name: 'ID' }, { Name: 'Name' }],
        };
        const md = { Entities: [entity] } as unknown as import('@memberjunction/core').IMetadataProvider;
        const parser = new DynamicRelParser();
        const user = { ID: '22222222-2222-4222-8222-222222222222' } as import('@memberjunction/core').UserInfo;
        const first = await parser.Parse('${Relationship("Notes")} / ${Relationship("Notes")}', entity.ID, { ID: 'a1', Name: 'Acme' }, user);
        const second = await parser.Parse('${Relationship("Notes")}', entity.ID, { ID: 'a1', Name: 'Acme' }, user);
        expect(first).toBe('v1 / v1');
        expect(second).toBe('v2');
    });
});

describe('EntityDocumentTemplateParserBase 5.x source compatibility', () => {
    interface PlainAccountRow {
        ID: string;
        Name: string;
    }

    class LegacySubclass extends EntityDocumentTemplateParserBase {
        public static GetLegacyCacheKeys(): string[] {
            return Object.keys(EntityDocumentTemplateParserBase.__cache);
        }
    }

    it('accepts interface-typed records in Parse and exposes protected static __cache', async () => {
        const parser = new LegacySubclass();
        const entity = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Accounts' };
        parser.ProviderOverride = { Entities: [entity] } as never;
        const row: PlainAccountRow = { ID: 'a1', Name: 'Acme' };
        const user = { ID: '22222222-2222-4222-8222-222222222222', IsActive: true } as unknown as Parameters<EntityDocumentTemplateParserBase['Parse']>[3];
        const out = await parser.Parse('Account: ${Name}', entity.ID, row, user);
        expect(out).toBe('Account: Acme');
        expect(Array.isArray(LegacySubclass.GetLegacyCacheKeys())).toBe(true);
    });
});
