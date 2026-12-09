import { describe, expect, it } from 'vitest';
import { SelectManifestAgents, type TeamsManifestAgentRow } from '../main-bot-agents.js';

function agent(overrides: Partial<TeamsManifestAgentRow> & Pick<TeamsManifestAgentRow, 'ID' | 'Name'>): TeamsManifestAgentRow {
    return { Description: null, InvocationMode: 'Any', ParentID: null, InstantiationMode: 'None', ...overrides };
}

const sage = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000001', Name: 'Sage' });
const queryBuilder = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000002', Name: 'Query Builder' });
const subAgent = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000003', Name: 'Helper', InvocationMode: 'Sub-Agent' });
const child = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000004', Name: 'Child', ParentID: sage.ID });
const template = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000005', Name: 'Template', InstantiationMode: 'Required' });

describe('SelectManifestAgents', () => {
    const all = [sage, queryBuilder, subAgent, child, template];

    it('keeps only directly discoverable agents', () => {
        expect(SelectManifestAgents(all, undefined, []).map((a) => a.Name)).toEqual(['Sage', 'Query Builder']);
    });

    it('applies the AllowedAgentIDs list, comparing IDs without case', () => {
        expect(SelectManifestAgents(all, [queryBuilder.ID.toLowerCase()], []).map((a) => a.Name)).toEqual(['Query Builder']);
        expect(SelectManifestAgents(all, [], [])).toEqual([]);
    });

    it('leaves out excluded agents by name, without case', () => {
        expect(SelectManifestAgents(all, undefined, ['  sage ']).map((a) => a.Name)).toEqual(['Query Builder']);
    });

    it('fails when an excluded name matches no agent the bot can run', () => {
        expect(() => SelectManifestAgents(all, undefined, ['Helper'])).toThrow(/"Helper"/);
    });
});
