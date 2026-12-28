import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { CanonicalWorkflowJSON, type WorkflowObject } from '../index.js';

interface Seed {
    primaryKey: { ID: string };
    fields: WorkflowObject;
    relatedEntities?: Record<string, Seed[]>;
}

// Keep every primary key, relationship, lookup, array order and execution field.
// Ignore sync bookkeeping and only the visual fields allowed to change in §5.4.
function executionSeed(row: Seed, entity: string): object {
    const fields = { ...row.fields };
    if (entity === 'MJ: AI Agent Steps') {
        for (const key of ['PositionX', 'PositionY', 'Width', 'Height']) delete fields[key];
    }
    if (entity === 'MJ: AI Agent Step Paths') delete fields.PathPoints;
    if (entity === 'MJ: AI Agents' && fields.TypeConfiguration) {
        const value = fields.TypeConfiguration;
        if (typeof value !== 'string' && (typeof value !== 'object' || Array.isArray(value))) throw new Error('Invalid configuration');
        const config: WorkflowObject = typeof value === 'string'
            ? JSON.parse(value) : { ...value };
        delete config.diagram;
        if (Object.keys(config).length) fields.TypeConfiguration = config;
        else delete fields.TypeConfiguration;
    }
    const children = Object.entries(row.relatedEntities ?? {}).map(([name, rows]) =>
        [name, rows.map(child => executionSeed(child, name))]);
    return { primaryKey: row.primaryKey, fields, relatedEntities: Object.fromEntries(children) };
}

it.each([
    ['workflow-demo-agents', 'da3cc5a8e27bb6872840b926ba208832186ede1113a63e4868e5ecdf0a92c075'],
    ['user-onboarding-agent', '838f0d5ac5e2f894290bd732d8388c07cc8c09ff4225b640fac00d637b6b5ecd'],
])('preserves all nonvisual seed data in .%s.json', (file, digest) => {
    const url = new URL(`../../../../../metadata/agents/.${file}.json`, import.meta.url);
    const agents: Seed[] = JSON.parse(readFileSync(url, 'utf8'));
    const baseline = agents.map(agent => executionSeed(agent, 'MJ: AI Agents'));
    expect(createHash('sha256').update(CanonicalWorkflowJSON(baseline)).digest('hex')).toBe(digest);
});
