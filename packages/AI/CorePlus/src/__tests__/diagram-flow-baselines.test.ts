import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CanonicalWorkflowJSON, ValidateWorkflowDraftStructure, type WorkflowObject } from '@memberjunction/workflow-studio-core';
import type { AgentSpec, AgentStep, AgentStepPath } from '../agent-spec';
import { CompileFlowToTaskGraph, type IFlowAgentTypeConfiguration } from '../task-graph/flow-graph-compiler';
import { CompileWorkflowSpec, WorkflowCompilerStep } from '../workflow-draft/compile-workflow';
import { AgentSpecToWorkflowDraft } from '../workflow-draft/workflow-draft-adapter';

type Row<T> = { primaryKey: { ID: string }; fields: T };
type Paths = { 'MJ: AI Agent Step Paths'?: Row<Omit<AgentStepPath, 'ID' | 'Condition'> & { Condition: string | null }>[] };
type Step = Row<Omit<AgentStep, 'ID' | 'StartingStep'> & { StartingStep: boolean | number }> & { relatedEntities?: Paths };
type Agent = Row<{ Name: string; TypeConfiguration?: IFlowAgentTypeConfiguration }> & {
    relatedEntities: Paths & { 'MJ: AI Agent Steps': Step[] };
};

function readAgents<T = Agent>(file: string): T[] {
    return JSON.parse(readFileSync(new URL(`../../../../../metadata/agents/.${file}.json`, import.meta.url), 'utf8'));
}

function graph(agent: Agent) {
    const rows = agent.relatedEntities['MJ: AI Agent Steps'];
    const Steps = rows.map(({ fields, primaryKey }) => ({ ...fields, ...primaryKey, StartingStep: Boolean(fields.StartingStep) }));
    const ids = new Map(Steps.map(step => [step.Name, step.ID]));
    function resolve(ref: string, parent?: string): string {
        if (ref === '@parent:ID' && parent) return parent;
        const name = /^@lookup:MJ: AI Agent Steps\.Name=(.+)&AgentID=@parent:(?:AgentID|ID)$/.exec(ref)?.[1];
        const id = name && ids.get(name);
        if (!id) throw new Error('Unresolved step reference ' + ref);
        return id;
    }
    function paths(source?: Paths, parent?: string): AgentStepPath[] {
        return (source?.['MJ: AI Agent Step Paths'] ?? []).map(({ fields, primaryKey }) => ({
            ...fields, ...primaryKey, Condition: fields.Condition ?? undefined,
            OriginStepID: resolve(fields.OriginStepID, parent), DestinationStepID: resolve(fields.DestinationStepID),
        }));
    }
    const Paths = [...rows.flatMap(row => paths(row.relatedEntities, row.primaryKey.ID)), ...paths(agent.relatedEntities)];
    return {
        ...agent.primaryKey, Name: agent.fields.Name, StartingPayloadValidationMode: 'Fail',
        TypeConfiguration: JSON.stringify(agent.fields.TypeConfiguration), Steps, Paths,
    } satisfies AgentSpec;
}

// Use metadata lookup names without resolving live actions or running the workflow.
const lookup = (ref: string) => ref.split('.Name=').pop()!;
const names = { ResolveActionName: lookup, ResolvePromptName: lookup, ResolveAgentName: lookup };
const denied = 'CB7B4615-1CCB-403F-B406-25F51130D703';
const agents = [...readAgents('workflow-demo-agents'), ...readAgents('user-onboarding-agent')];

describe.each([
    { name: 'Schema Documentation Sweep', steps: 3, paths: 2, digest: '6667f8eaa74a46d12f224d7acbd7511ce17eb0a6b2d3ea78cf3aafb51392ed89' },
    { name: 'Content Pipeline', steps: 6, paths: 5, digest: '8952463a6651ee97f1f4c870a86f5bba9dfad66a705e85f3a84b193757f5931f' },
    { name: 'User Onboarding Flow Agent', steps: 14, paths: 13, digest: '95a4aa1ae80bb81b4c91407ab4618b90e3cc9b50ec5375d600bab24b9f1924b4' },
])('$name', ({ name, steps, paths, digest }) => {
    const agent = agents.find(row => row.fields.Name === name)!;
    const spec = graph(agent);
    const onboarding = name === 'User Onboarding Flow Agent';

    it('retains the shipped routing decisions', () => {
        const labels = new Map(spec.Steps.map(step => [step.ID, step.Name]));
        const routes = spec.Paths.map(path => [labels.get(path.OriginStepID), labels.get(path.DestinationStepID), path.Condition]);
        if (onboarding) {
            expect(labels.get(denied)).toBe('Permission Denied - Employees');
            expect(routes.filter(([from]) => from === 'Check Employees Permission')).toEqual([
                ['Check Employees Permission', 'Collect User Information', 'true'],
            ]);
            expect(routes.some(([, to]) => to === 'Permission Denied - Employees')).toBe(false);
        } else if (name === 'Content Pipeline') {
            expect(spec.Steps[3]).toMatchObject({ StepType: 'While', Configuration: { maxIterations: 3 } });
            expect(routes).toEqual([
                ['Research: broad', 'Research: focused', undefined],
                ['Research: focused', 'Draft the piece', undefined],
                ['Draft the piece', 'Review against brand rules', undefined],
                ['Review against brand rules', 'Close out: approved', 'payload.brandOK === true'],
                ['Review against brand rules', 'Close out: gave up', 'payload.brandOK !== true'],
            ]);
        } else {
            expect(spec.Steps.map(step => step.StepType)).toEqual(['Action', 'ForEach', 'Human']);
            expect(routes).toEqual([
                ['Find undocumented fields', 'Propose a description for each field', undefined],
                ['Propose a description for each field', 'Approve the proposed descriptions', undefined],
            ]);
        }
    });

    it('preserves draft diagnostics and compiler exclusions', () => {
        expect(spec.Steps).toHaveLength(steps);
        expect(spec.Paths).toHaveLength(paths);
        const draft = AgentSpecToWorkflowDraft(spec);
        expect(ValidateWorkflowDraftStructure(draft)).toEqual(onboarding ? [{
            Key: denied.toLowerCase(), Code: 'Unreachable', Severity: 'error', Message: 'Step cannot be reached from the start.',
        }] : []);
        const compiled = CompileFlowToTaskGraph(spec.Steps.map(step => WorkflowCompilerStep(step)), spec.Paths, {
            ...names, WorkflowName: name, TypeConfiguration: agent.fields.TypeConfiguration,
        });
        expect(compiled.Errors).toEqual([]);
        expect(compiled.Excluded).toEqual(onboarding ? [{ StepID: denied, Reason: 'Unreachable' }] : []);
        expect(compiled.Success).toBe(true);
    });

    it('pins preview execution and strict publication behavior', () => {
        const preview = CompileWorkflowSpec(spec, names, true);
        // Only mirrored geometry may change. Retain dependency order and every execution option.
        const tasks = preview.tasks.map(({ layout, dependsOn, ...task }) => ({
            ...task,
            dependsOn: dependsOn.map(dep => {
                if (typeof dep === 'string') return dep;
                const { pathPoints, ...edge } = dep;
                return edge;
            }),
        }));
        const execution = { ...preview, tasks };
        if (onboarding) {
            expect(() => CompileWorkflowSpec(spec, names)).toThrow(new Error('Unreachable active step: ' + denied));
        } else {
            expect(CompileWorkflowSpec(spec, names)).toEqual(preview);
        }
        expect(createHash('sha256').update(CanonicalWorkflowJSON(execution)).digest('hex')).toBe(digest);
    });
});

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
    ['workflow-demo-agents', 'bd5cfd4b81bae9a4f70c6483e390e3f92c401f20a9a400a72f0b9cc2a24b2b45'],
    ['user-onboarding-agent', '57083cf0df42aa440db4e7b1a1dee5657345c7755060ad080c7e3a94cac36666'],
])('preserves all nonvisual seed data in .%s.json', (file, digest) => {
    const agents = readAgents<Seed>(file);
    const baseline = agents.map(agent => executionSeed(agent, 'MJ: AI Agents'));
    expect(createHash('sha256').update(CanonicalWorkflowJSON(baseline)).digest('hex')).toBe(digest);
});
