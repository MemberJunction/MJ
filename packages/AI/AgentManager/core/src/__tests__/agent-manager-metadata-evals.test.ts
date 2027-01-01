import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { ParseLookupPairs, SplitLookupReference } from '../../../../../MetadataSync/src/lib/lookup-reference';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import { UserInfo } from '@memberjunction/core';
import type { MJAIAgentPermissionEntity } from '@memberjunction/core-entities';
import { IsValidUUID, UUIDSet } from '@memberjunction/global';

const REPO_ROOT = path.resolve(__dirname, '../../../../../..');

function readJson<T>(relPath: string): T {
    const abs = path.join(REPO_ROOT, relPath);
    return JSON.parse(fs.readFileSync(abs, 'utf8')) as T;
}

function collectPrimaryKeys(node: unknown, out: string[] = []): string[] {
    if (Array.isArray(node)) {
        for (const item of node) collectPrimaryKeys(item, out);
        return out;
    }
    if (node && typeof node === 'object') {
        const rec = node as Record<string, unknown>;
        const pk = rec['primaryKey'] as Record<string, unknown> | undefined;
        if (pk && typeof pk['ID'] === 'string') {
            out.push(pk['ID']);
        }
        for (const [k, v] of Object.entries(rec)) {
            if (k !== 'primaryKey') collectPrimaryKeys(v, out);
        }
    }
    return out;
}

function lookup(value: string) {
    const split = SplitLookupReference(value.slice('@lookup:'.length));
    const pairs = split && ParseLookupPairs(split.CriteriaText);
    if (!value.startsWith('@lookup:') || !split || !pairs) throw new Error(`Malformed lookup ${value}`);
    return { Entity: split.EntityName, Fields: Object.fromEntries(pairs.map(pair => [pair.Name, pair.Value])) };
}

describe('Agent Manager metadata, prompt examples, rubric, and MJ Testing Framework evals', () => {
    it('applies MetadataSync predicate splitting before resolving test names', () => {
        expect(() => lookup('@lookup:MJ: Tests.Name=ICF & review')).toThrow('Malformed lookup');
        expect(lookup('@lookup:MJ: Tests.Name=ICF&Status=Active?allowDefer').Fields).toEqual({ Name: 'ICF', Status: 'Active' });
    });

    it('ships an instantiable root Flow template with no template-level instance cap', () => {
        type GrantRecord = { primaryKey: { ID: string }; fields: Record<string, string | boolean | null> };
        const [template] = readJson<Array<{
            primaryKey: { ID: string }; fields: Record<string, string>; sync?: unknown;
            relatedEntities?: Record<string, GrantRecord[]>;
        }>>('metadata/agents/.flow-workflow-base-template.json');
        expect(IsValidUUID(template.primaryKey.ID)).toBe(true);
        if (template.sync !== undefined) {
            const sync = template.sync as Record<string, unknown>;
            expect(typeof sync['lastModified']).toBe('string');
            expect(typeof sync['checksum']).toBe('string');
        }
        expect(template.fields).toMatchObject({
            Name: 'Flow Workflow Base Template', TypeID: '@lookup:MJ: AI Agent Types.Name=Flow',
            Status: 'Active', InstantiationMode: 'Required', ExposeAsAction: false,
        });
        expect(JSON.stringify(template)).not.toContain('maxInstancesPerUser');
        // Its only related records are one Everyone grant: with no permission rows only its owner
        // could instantiate it.
        expect(Object.keys(template.relatedEntities ?? {})).toEqual(['MJ: AI Agent Permissions']);
        const grants = template.relatedEntities?.['MJ: AI Agent Permissions'] ?? [];
        expect(grants).toHaveLength(1);
        expect(grants[0].fields).toMatchObject({ Type: 'Everyone', CanRun: true, CanInstantiate: true, CanEdit: false, CanDelete: false });

        const agent = { ID: template.primaryKey.ID, BaseAgentID: null, OwnerUserID: null };
        const permission = {
            AgentID: agent.ID, Type: 'Everyone' as const, UserID: null, RoleID: null,
            CanView: grants[0].fields['CanView'] === true, CanRun: grants[0].fields['CanRun'] === true,
            CanEdit: grants[0].fields['CanEdit'] === true, CanDelete: grants[0].fields['CanDelete'] === true,
            CanInstantiate: grants[0].fields['CanInstantiate'] === true,
        } as MJAIAgentPermissionEntity;
        const user = Object.assign(new UserInfo(), { ID: '00000000-0000-4000-8000-000000000032' });
        expect(AIAgentPermissionHelper.ComputeEffectivePermissionsSync(agent, [agent], [permission], user)).toMatchObject({
            canRun: true, canInstantiate: true, canEdit: false,
        });
        // Without that grant a signed-in user who does not own it can do nothing with it.
        expect(AIAgentPermissionHelper.ComputeEffectivePermissionsSync(agent, [agent], [], user)).toMatchObject({
            canRun: false, canInstantiate: false, canEdit: false,
        });
    });

    it('routes all four prompts through active Neon, Helium and Astra vendors in order', () => {
        type ModelRow = { fields: { ModelID: string; VendorID: string; Status: string }; primaryKey: { ID: string }; sync?: unknown };
        const prompts = readJson<Array<{ fields: { Name: string }; relatedEntities: { 'MJ: AI Prompt Models': ModelRow[] } }>>(
            'metadata/prompts/.agent-manager-prompts.json');
        expect(prompts.map(p => p.fields.Name)).toEqual(['Agent Manager', 'Requirements Analyst Agent',
            'Planning Designer Agent', 'Architect Agent'].map(name => name + ' - Main Prompt'));
        const models = readJson<Array<{ fields: { Name: string }; relatedEntities: { 'MJ: AI Model Vendors': ModelRow[] } }>>(
            'metadata/ai-models/.ai-models.json');
        const route = (model: string, vendor: string, Priority: number, effort?: number) => ({
            PromptID: '@parent:ID', ModelID: '@lookup:MJ: AI Models.Name=' + model,
            VendorID: '@lookup:MJ: AI Vendors.Name=' + vendor, Priority, Status: 'Active',
            ...(effort ? { EffortLevel: effort } : {}),
        });
        for (const prompt of prompts) {
            expect(prompt.fields).toHaveProperty('EffortLevel', null);
            const rows = prompt.relatedEntities['MJ: AI Prompt Models'];
            expect(rows.map(row => row.fields)).toEqual([
                route('Gemini 4 Neon', 'Google', 20, 50), route('Gemini 4 Neon', 'Vertex AI', 19, 50),
                route('Gemini Helium', 'Google', 18), route('Gemini Helium', 'Vertex AI', 17),
                route('GPT-6.3 Astra', 'OpenAI', 16, 50),
            ]);
            for (const row of rows) {
                if (row.sync !== undefined) {
                    const sync = row.sync as Record<string, unknown>;
                    expect(typeof sync['lastModified']).toBe('string');
                    expect(typeof sync['checksum']).toBe('string');
                }
                expect(IsValidUUID(row.primaryKey.ID)).toBe(true);
                const model = models.find(m => m.fields.Name === lookup(row.fields.ModelID).Fields.Name);
                expect(model?.relatedEntities['MJ: AI Model Vendors'].some(v =>
                    v.fields.VendorID === row.fields.VendorID && v.fields.Status === 'Active')).toBe(true);
            }
        }
        const ids = collectPrimaryKeys(prompts);
        expect(new UUIDSet(ids).Size).toBe(ids.length);
    });

    it('wires grounded data sources, enableBindingRequests, and Agent Manager Quality rubric in .agent-manager.json', () => {
        const agents = readJson<Array<{ fields: Record<string, unknown>; relatedEntities: Record<string, unknown[]> }>>(
            'metadata/agents/.agent-manager.json',
        );
        const manager = agents[0];
        expect(manager.fields['Name']).toBe('Agent Manager');
        expect((manager.fields['AgentTypePromptParams'] as Record<string, unknown>)?.['enableBindingRequests']).toBe(true);

        const dataSourceNames = (manager.relatedEntities['MJ: AI Agent Data Sources'] as Array<{ fields: Record<string, unknown> }>).map(
            (ds) => ds.fields['Name'],
        );
        expect(dataSourceNames).toEqual(
            expect.arrayContaining(['ARTIFACT_TYPES', 'CONNECTED_ACCOUNT_TYPES', 'AGENT_CATEGORIES', 'AGENT_TYPES']),
        );

        const rubrics = manager.relatedEntities['MJ: AI Agent Rubrics'] as Array<{ fields: Record<string, unknown> }>;
        expect(rubrics.some((r) => r.fields['RubricID'] === '@lookup:MJ: Rubrics.Name=Agent Manager Quality')).toBe(true);
    });

    it('removes stale Agent Spec Loader sub-agent usage from agent-manager.example.json and includes entityName on Record open:resource', () => {
        const raw = fs.readFileSync(
            path.join(REPO_ROOT, 'metadata/prompts/output/agent-manager/agent-manager.example.json'),
            'utf8',
        );
        const parsed = JSON.parse(raw) as Record<string, Record<string, unknown>>;
        expect(parsed['example_11_modification_loading_agent_spec']['nextStep']).toMatchObject({
            type: 'Actions',
            actions: [{ name: 'Load Agent Spec' }],
        });
        expect(raw).not.toContain('"name": "Agent Spec Loader"');

        const successExample = parsed['example_8_reporting_success'];
        const cmds = successExample['actionableCommands'] as Array<Record<string, unknown>>;
        expect(cmds[0]['entityName']).toBe('MJ: AI Agents');
    });

    it('ships a valid Agent Manager Quality rubric and Rubric Judge prompt with gate criteria', () => {
        const rubric = readJson<{
            fields: Record<string, unknown>;
            primaryKey: { ID: string };
            relatedEntities: {
                'MJ: Rubric Versions': Array<{
                    relatedEntities: {
                        'MJ: Rubric Criteria': Array<{ fields: Record<string, unknown> }>;
                    };
                }>;
            };
        }>('metadata/rubrics/.agent-manager-quality.json');

        expect(rubric.fields['Name']).toBe('Agent Manager Quality');
        expect(IsValidUUID(rubric.primaryKey.ID)).toBe(true);
        const criteria = rubric.relatedEntities['MJ: Rubric Versions'][0].relatedEntities['MJ: Rubric Criteria'];
        expect(criteria).toHaveLength(4);
        const gateKeys = criteria.filter((c) => c.fields['IsGate'] === true).map((c) => c.fields['Key']);
        expect(gateKeys).toEqual(['grounding-no-hallucination', 'least-privilege-and-bindings']);

        const judgeTemplatePath = path.join(
            REPO_ROOT,
            'metadata/prompts/templates/rubrics/judges/agent-manager.template.md',
        );
        expect(fs.existsSync(judgeTemplatePath)).toBe(true);
    });

    it('validates all 7 Agent Manager eval tests + Core Agent Rubric test + Suite memberships and UUID uniqueness', () => {
        const evalDir = path.join(REPO_ROOT, 'metadata/tests/agent-manager');
        const evalFiles = fs.readdirSync(evalDir).filter((f) => f.endsWith('.json')).sort();
        expect(evalFiles).toHaveLength(7);

        const knownOracles = new Set(['trace-no-errors', 'trace-validate-sub-agents', 'schema-validate', 'llm-judge', 'rubric', 'exact-match']);
        const testNames = new Set<string>();
        const allUuids: string[] = [];

        for (const file of evalFiles) {
            const testDoc = readJson<{
                fields: {
                    TypeID: string;
                    Name: string;
                    Status: string;
                    InputDefinition: { userMessage?: string; turns?: unknown[] };
                    Configuration: {
                        agentId: string;
                        oracles: Array<{ type: string; weight: number }>;
                        scoringWeights: Record<string, number>;
                    };
                };
                primaryKey: { ID: string };
                sync?: unknown;
            }>(`metadata/tests/agent-manager/${file}`);

            if (testDoc.sync !== undefined) {
                const sync = testDoc.sync as Record<string, unknown>;
                expect(typeof sync['lastModified']).toBe('string');
                expect(typeof sync['checksum']).toBe('string');
            }
            expect(testDoc.fields.TypeID).toBe('@lookup:MJ: Test Types.Name=Agent Eval');
            expect(testDoc.fields.Configuration.agentId).toBe('@lookup:MJ: AI Agents.Name=Agent Manager');
            expect(testDoc.fields.Status).toBe('Active');
            expect(Boolean(testDoc.fields.InputDefinition.userMessage || testDoc.fields.InputDefinition.turns?.length)).toBe(true);
            expect(testDoc.fields.Configuration.oracles.length).toBeGreaterThanOrEqual(2);

            for (const oracle of testDoc.fields.Configuration.oracles) {
                expect(knownOracles.has(oracle.type)).toBe(true);
            }
            const weightSum = Object.values(testDoc.fields.Configuration.scoringWeights).reduce((s, w) => s + w, 0);
            expect(Math.abs(weightSum - 1.0)).toBeLessThan(0.001);

            testNames.add(testDoc.fields.Name);
            allUuids.push(...collectPrimaryKeys(testDoc));
        }

        const suite = readJson<{
            fields: { Name: string; RubricID: string };
            relatedEntities: {
                'MJ: Test Suite Tests': Array<{ fields: { TestID: string; Sequence: number } }>;
            };
            sync?: unknown;
        }>('metadata/test-suites/.agent-manager-evaluation-suite.json');

        if (suite.sync !== undefined) {
            const sync = suite.sync as Record<string, unknown>;
            expect(typeof sync['lastModified']).toBe('string');
            expect(typeof sync['checksum']).toBe('string');
        }
        expect(suite.fields.Name).toBe('Agent Manager Evaluation Suite');
        expect(suite.fields.RubricID).toBe('@lookup:MJ: Rubrics.Name=Agent Manager Quality');
        const members = suite.relatedEntities['MJ: Test Suite Tests'];
        expect(members).toHaveLength(7);

        for (const member of members) {
            const target = lookup(member.fields.TestID);
            expect(target.Entity).toBe('MJ: Tests');
            expect(testNames.delete(target.Fields.Name)).toBe(true);
        }
        allUuids.push(...collectPrimaryKeys(suite));

        const coreRubricTest = readJson<{ fields: { Name: string }; primaryKey: { ID: string }; sync?: unknown }>(
            'metadata/tests/core-agent-rubrics/.agent-manager.json',
        );
        if (coreRubricTest.sync !== undefined) {
            const sync = coreRubricTest.sync as Record<string, unknown>;
            expect(typeof sync['lastModified']).toBe('string');
            expect(typeof sync['checksum']).toBe('string');
        }
        expect(coreRubricTest.fields.Name).toBe('Core agent rubrics - Agent Manager');
        allUuids.push(...collectPrimaryKeys(coreRubricTest));

        // Verify every single new primaryKey is a valid unique UUID
        for (const id of allUuids) {
            expect(IsValidUUID(id)).toBe(true);
        }
        expect(new UUIDSet(allUuids).Size).toBe(allUuids.length);
    });

    it('verifies every @file: reference and key @lookup: target in touched Agent Manager metadata files resolves locally', () => {
        const metadataFiles = [
            'metadata/agents/.agent-manager.json',
            'metadata/agents/.flow-workflow-base-template.json',
            'metadata/prompts/.agent-manager-prompts.json',
            'metadata/prompts/.rubric-judge-prompts.json',
            'metadata/rubrics/.agent-manager-quality.json',
            'metadata/test-suites/.agent-manager-evaluation-suite.json',
            'metadata/test-suites/.core-agent-rubrics.json',
            'metadata/tests/core-agent-rubrics/.agent-manager.json',
            ...fs
                .readdirSync(path.join(REPO_ROOT, 'metadata/tests/agent-manager'))
                .filter((f) => f.endsWith('.json'))
                .map((f) => `metadata/tests/agent-manager/${f}`),
        ];

        const checkFileRefs = (node: unknown, dir: string): void => {
            if (typeof node === 'string' && node.startsWith('@lookup:')) lookup(node);
            if (typeof node === 'string' && node.startsWith('@file:')) {
                const target = path.resolve(dir, node.slice('@file:'.length));
                expect(fs.existsSync(target), `Missing @file target: ${node} from ${dir}`).toBe(true);
                return;
            }
            if (Array.isArray(node)) {
                for (const item of node) checkFileRefs(item, dir);
                return;
            }
            if (node && typeof node === 'object') {
                for (const v of Object.values(node)) checkFileRefs(v, dir);
            }
        };

        for (const rel of metadataFiles) {
            const abs = path.join(REPO_ROOT, rel);
            const parsed = JSON.parse(fs.readFileSync(abs, 'utf8')) as unknown;
            checkFileRefs(parsed, path.dirname(abs));
        }

        // Verify Rubric Judge prompt name referenced by .agent-manager.json exists in .rubric-judge-prompts.json
        const judgePrompts = readJson<Array<{ fields: { Name: string } }>>('metadata/prompts/.rubric-judge-prompts.json');
        expect(judgePrompts.some((p) => p.fields.Name === 'Rubric Judge - Agent Manager')).toBe(true);

        // Verify Meets / Partial / Miss scale level IDs referenced in .agent-manager-quality.json exist in .meets.json
        const meetsScale = readJson<{ relatedEntities: { 'MJ: Rubric Scale Levels': Array<{ primaryKey: { ID: string } }> } }>(
            'metadata/rubric-scales/.meets.json',
        );
        const validLevelIds = new UUIDSet(meetsScale.relatedEntities['MJ: Rubric Scale Levels'].map((l) => l.primaryKey.ID));
        const qualityRaw = fs.readFileSync(path.join(REPO_ROOT, 'metadata/rubrics/.agent-manager-quality.json'), 'utf8');
        for (const match of qualityRaw.matchAll(/"ScaleLevelID":\s*"([^"]+)"/g)) {
            expect(validLevelIds.Has(match[1]), `Unknown ScaleLevelID ${match[1]}`).toBe(true);
        }
    });
});
