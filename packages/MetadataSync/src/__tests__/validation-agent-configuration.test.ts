/**
 * An agent setting can live both in a column and in `Configuration`. The agent's save keeps the two in
 * step, so a record that gives them different values loses one of them without a word. Validation warns.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { EntityInfo } from '@memberjunction/core';

const column = (Name: string, Type: string) => ({ ID: `f-${Name}`, Name, Type, AllowsNull: true, AllowUpdateAPI: true, Status: 'Active' });

function entityWithAgentColumns(Name: string): EntityInfo {
  return new EntityInfo({
    ID: 'eeeeeeee-0000-4000-8000-000000000001',
    Name,
    BaseTable: 'AIAgent',
    BaseView: 'vwAIAgents',
    Status: 'Active',
    Fields: [
      { ID: 'f-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Status: 'Active' },
      column('Name', 'nvarchar'),
      column('Configuration', 'nvarchar'),
      column('AllowMemoryWrite', 'bit'),
      column('MaxNotesToInject', 'int'),
      column('PayloadDownstreamPaths', 'nvarchar'),
      column('RerankerConfiguration', 'nvarchar'),
      column('ConversationSummaryPromptID', 'uniqueidentifier'),
    ],
  });
}

const entities = new Map(['MJ: AI Agents', 'Test: Widgets'].map((name) => [name, entityWithAgentColumns(name)]));

vi.mock('@memberjunction/core', async () => {
  const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
  class MockMetadata {
    public EntityByName(name: string): EntityInfo | null {
      return entities.get(name) ?? null;
    }
    public async GetEntityObject(): Promise<never> {
      throw new Error('no entity objects in this test');
    }
  }
  return { ...actual, Metadata: MockMetadata };
});

import { ValidationService } from '../services/ValidationService';

describe('ValidationService — agent columns and Configuration', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-validate-agent-config-'));
  });

  afterEach(async () => {
    await fs.remove(root);
  });

  async function validate(fields: Record<string, unknown>, entity = 'MJ: AI Agents') {
    await fs.writeJson(path.join(root, '.mj-sync.json'), { entity, filePattern: '**/.*.json' });
    await fs.writeJson(path.join(root, '.agents.json'), [{ primaryKey: { ID: 'a-1' }, fields }]);
    return new ValidationService().ValidateDirectory(root);
  }

  /** The fields that validation warns about, with the message for each. */
  async function conflicts(fields: Record<string, unknown>, entity?: string): Promise<Array<[string | undefined, string]>> {
    const { warnings } = await validate(fields, entity);
    return warnings.filter((w) => w.message.includes('same setting')).map((w) => [w.field, w.message]);
  }

  const conflictFields = async (fields: Record<string, unknown>, entity?: string) => (await conflicts(fields, entity)).map(([field]) => field);

  it('warns when the two values differ, names both, and does not fail validation', async () => {
    const fields = { AllowMemoryWrite: false, Configuration: { memory: { allowMemoryWrite: true } } };

    expect(await conflicts(fields)).toEqual([
      [
        'AllowMemoryWrite',
        'Field "AllowMemoryWrite" is false, but "memory.allowMemoryWrite" in "Configuration" is true. ' +
          'They are the same setting, so push stores only one of the two values',
      ],
    ]);
    expect((await validate(fields)).isValid).toBe(true);
  });

  it('warns once for each setting that differs', async () => {
    const fields = {
      AllowMemoryWrite: false,
      MaxNotesToInject: 5,
      PayloadDownstreamPaths: '["*"]',
      Configuration: { memory: { allowMemoryWrite: true, maxNotesToInject: 5 }, payload: { downstreamPaths: ['a.*'] } },
    };

    expect(await conflictFields(fields)).toEqual(['AllowMemoryWrite', 'PayloadDownstreamPaths']);
  });

  it('counts a null on one side as a difference', async () => {
    expect(await conflictFields({ MaxNotesToInject: null, Configuration: { memory: { maxNotesToInject: 5 } } })).toEqual(['MaxNotesToInject']);
  });

  it('matches field names without regard to case', async () => {
    expect(await conflictFields({ allowmemorywrite: false, configuration: { memory: { allowMemoryWrite: true } } })).toEqual(['allowmemorywrite']);
  });

  it('reads a Configuration given as a JSON string or in a file', async () => {
    const configuration = { memory: { allowMemoryWrite: true } };
    await fs.outputJson(path.join(root, 'config', 'agent.json'), configuration);

    expect(await conflictFields({ AllowMemoryWrite: false, Configuration: JSON.stringify(configuration) })).toEqual(['AllowMemoryWrite']);
    expect(await conflictFields({ AllowMemoryWrite: false, Configuration: '@file:config/agent.json' })).toEqual(['AllowMemoryWrite']);
  });

  it.each<[string, Record<string, unknown>]>([
    ['equal values', { AllowMemoryWrite: true, Configuration: { memory: { allowMemoryWrite: true } } }],
    ['a column with no key in Configuration', { AllowMemoryWrite: false, Configuration: { memory: { injectNotes: true } } }],
    ['a null section', { AllowMemoryWrite: false, Configuration: { memory: null } }],
    ['a null Configuration', { AllowMemoryWrite: false, Configuration: null }],
    ['no Configuration', { AllowMemoryWrite: false }],
    ['JSON text that matches the object', { RerankerConfiguration: '{"a":1,"b":2}', Configuration: { memory: { reranker: { b: 2, a: 1 } } } }],
    ['an object that matches the object', { RerankerConfiguration: { a: 1 }, Configuration: { memory: { reranker: { a: 1 } } } }],
    [
      'the same ID in another case',
      {
        ConversationSummaryPromptID: 'ABCDEF00-0000-4000-8000-000000000001',
        Configuration: { contextWindow: { summaryPromptID: 'abcdef00-0000-4000-8000-000000000001' } },
      },
    ],
    [
      'a reference, whose value only a push knows',
      { ConversationSummaryPromptID: '@lookup:MJ: AI Prompts.Name=Summary', Configuration: { contextWindow: { summaryPromptID: 'abcdef00-0000-4000-8000-000000000001' } } },
    ],
    ['a path list that is not a list', { PayloadDownstreamPaths: 7, Configuration: { payload: { downstreamPaths: ['*'] } } }],
  ])('does not warn about %s', async (_case, fields) => {
    expect(await conflictFields(fields)).toEqual([]);
  });

  it('does not warn about another entity that has the same field names', async () => {
    expect(await conflictFields({ AllowMemoryWrite: false, Configuration: { memory: { allowMemoryWrite: true } } }, 'Test: Widgets')).toEqual([]);
  });
});
