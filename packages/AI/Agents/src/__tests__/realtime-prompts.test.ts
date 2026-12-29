/**
 * Unit tests for metadata-backed realtime framing, interactive-surface guidance, desktop-control
 * note resolution, and zero-drift parity between `metadata/prompts/templates/realtime/*.md` and
 * the built-in fallbacks used when metadata is absent.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RealtimeToolDefinition } from '@memberjunction/ai';

const engineState = {
    Prompts: [] as Array<{ ID?: string; Name?: string; Status?: string; TemplateText?: string }>,
    throwOnAccess: false,
};

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        get Instance() {
            return {
                get Prompts() {
                    if (engineState.throwOnAccess) {
                        throw new Error('AIEngine not initialized');
                    }
                    return engineState.Prompts;
                },
            };
        },
    },
}));

import {
    IDENTITY_FRAMING_PROMPT_NAME,
    INTERACTIVE_SURFACE_FRAMING_PROMPT_NAME,
    DESKTOP_CONTROL_NOTE_PROMPT_NAME,
    DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME,
    ResolveRealtimePromptTemplate,
    ResolveDesktopControlNoteTemplate,
    RenderRealtimeTemplate,
    RenderIdentityFramingFromMetadata,
    RenderInteractiveSurfaceFramingFromMetadata,
} from '../realtime/realtime-prompts';
import {
    INVOKE_TARGET_AGENT_TOOL_NAME,
    BuildRealtimeAgentFraming,
    BuildInteractiveSurfaceFraming,
    BuildRealtimeAppControlGuidance,
    type RealtimeColleague,
} from '../realtime/realtime-tool-broker';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const PROMPTS_DIR = resolve(REPO_ROOT, 'metadata/prompts');
const REALTIME_TEMPLATES_DIR = resolve(PROMPTS_DIR, 'templates/realtime');

const identityTemplateText = readFileSync(
    resolve(REALTIME_TEMPLATES_DIR, 'co-agent-identity-framing.template.md'),
    'utf8'
);
const surfaceTemplateText = readFileSync(
    resolve(REALTIME_TEMPLATES_DIR, 'co-agent-interactive-surface-framing.template.md'),
    'utf8'
);
const desktopNoteTemplateText = readFileSync(
    resolve(REALTIME_TEMPLATES_DIR, 'desktop-control-session-note.template.md'),
    'utf8'
);
const visionPlannerTemplateText = readFileSync(
    resolve(REALTIME_TEMPLATES_DIR, 'desktop-control-vision-planner.template.md'),
    'utf8'
);

interface PromptMetadataRecord {
    fields: {
        Name: string;
        Status?: string;
        TemplateText?: string;
        ResponseFormat?: string;
        EffortLevel?: number;
        SelectionStrategy?: string;
    };
    relatedEntities?: {
        'MJ: AI Prompt Models'?: Array<{
            fields: {
                ModelID?: string;
                VendorID?: string;
                Priority?: number;
                EffortLevel?: number;
                Status?: string;
            };
            primaryKey?: { ID?: string };
        }>;
    };
    primaryKey?: { ID?: string };
    sync?: unknown;
}

function loadRealPromptsIntoCache(): void {
    engineState.Prompts = [
        { ID: 'p-identity', Name: IDENTITY_FRAMING_PROMPT_NAME, Status: 'Active', TemplateText: identityTemplateText },
        { ID: 'p-surface', Name: INTERACTIVE_SURFACE_FRAMING_PROMPT_NAME, Status: 'Active', TemplateText: surfaceTemplateText },
        { ID: 'p-note', Name: DESKTOP_CONTROL_NOTE_PROMPT_NAME, Status: 'Active', TemplateText: desktopNoteTemplateText },
        { ID: 'p-planner', Name: DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME, Status: 'Active', TemplateText: visionPlannerTemplateText },
    ];
}

const CONTEXT_TOOL: RealtimeToolDefinition = { Name: 'ContextTool', Description: 'App context tool', ParametersSchema: {} };
const WHITEBOARD_TOOL: RealtimeToolDefinition = { Name: 'Whiteboard_AddShape', Description: 'Draw shape', ParametersSchema: {} };

beforeEach(() => {
    engineState.Prompts = [];
    engineState.throwOnAccess = false;
});

describe('realtime prompt metadata files', () => {
    it('defines all four realtime & desktop-control prompts in .realtime-prompts.json with valid @file targets and no sync blocks', () => {
        const records = JSON.parse(
            readFileSync(resolve(PROMPTS_DIR, '.realtime-prompts.json'), 'utf8')
        ) as PromptMetadataRecord[];

        const expectedNames = [
            IDENTITY_FRAMING_PROMPT_NAME,
            INTERACTIVE_SURFACE_FRAMING_PROMPT_NAME,
            DESKTOP_CONTROL_NOTE_PROMPT_NAME,
            DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME,
        ];

        for (const name of expectedNames) {
            const record = records.find((r) => r.fields.Name === name);
            expect(record, `missing metadata record for ${name}`).toBeDefined();
            expect(record!.fields.Status).toBe('Active');
            expect(record!.primaryKey?.ID).toMatch(/^[0-9A-F-]{36}$/i);
            if (record!.sync !== undefined) {
                const sync = record!.sync as Record<string, unknown>;
                expect(typeof sync['lastModified']).toBe('string');
                expect(typeof sync['checksum']).toBe('string');
            }
            expect(record!.fields.TemplateText?.startsWith('@file:templates/realtime/')).toBe(true);
            const relFile = record!.fields.TemplateText!.slice('@file:'.length);
            const content = readFileSync(resolve(PROMPTS_DIR, relFile), 'utf8');
            expect(content.trim().length).toBeGreaterThan(50);
        }

        const planner = records.find((r) => r.fields.Name === DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME)!;
        expect(planner.fields.ResponseFormat).toBe('JSON');
        expect(planner.fields.SelectionStrategy).toBe('Specific');
        expect(planner.fields.EffortLevel).toBe(1);

        const bindings = planner.relatedEntities?.['MJ: AI Prompt Models'] ?? [];
        expect(bindings.length).toBeGreaterThanOrEqual(3);
        const sorted = [...bindings].sort((a, b) => (b.fields.Priority ?? 0) - (a.fields.Priority ?? 0));
        expect(sorted[0].fields.ModelID).toBe('@lookup:MJ: AI Models.Name=Gemini 3.5 Flash-Lite');
        expect(sorted.some((b) => b.fields.ModelID === '@lookup:MJ: AI Models.Name=Gemini Helium')).toBe(true);
        expect(sorted.some((b) => b.fields.ModelID === '@lookup:MJ: AI Models.Name=Gemini 4 Hydrogen')).toBe(true);
        for (const binding of bindings) {
            expect(binding.primaryKey?.ID).toMatch(/^[0-9A-F-]{36}$/i);
            expect(binding.fields.Status).toBe('Active');
        }
    });
});

describe('ResolveRealtimePromptTemplate / ResolveDesktopControlNoteTemplate', () => {
    it('resolves active prompts case- and whitespace-insensitively', () => {
        engineState.Prompts = [
            { Name: '  realtime co-agent - desktop control note  ', Status: 'Active', TemplateText: 'Use ControlDesktop.' },
        ];
        expect(ResolveDesktopControlNoteTemplate()).toBe('Use ControlDesktop.');
    });

    it('returns null when prompt is absent, inactive, blank, or AIEngine throws', () => {
        expect(ResolveDesktopControlNoteTemplate()).toBeNull();

        engineState.Prompts = [
            { Name: DESKTOP_CONTROL_NOTE_PROMPT_NAME, Status: 'Disabled', TemplateText: 'Disabled note' },
        ];
        expect(ResolveDesktopControlNoteTemplate()).toBeNull();

        engineState.Prompts = [
            { Name: DESKTOP_CONTROL_NOTE_PROMPT_NAME, Status: 'Active', TemplateText: '   \n  ' },
        ];
        expect(ResolveDesktopControlNoteTemplate()).toBeNull();

        engineState.throwOnAccess = true;
        expect(ResolveDesktopControlNoteTemplate()).toBeNull();
        expect(ResolveRealtimePromptTemplate(IDENTITY_FRAMING_PROMPT_NAME)).toBeNull();
    });
});

describe('Identity framing — Nunjucks branches & zero-drift fallback parity', () => {
    const colleagueCases: Array<{ label: string; colleagues: RealtimeColleague[] }> = [
        { label: 'no colleagues', colleagues: [] },
        {
            label: 'single mention colleague without description',
            colleagues: [{ name: 'Skip', disclosure: 'mention' }],
        },
        {
            label: 'mixed disclosure colleagues with descriptions',
            colleagues: [
                { name: 'Skip', description: 'data analysis', disclosure: 'mention' },
                { name: 'Cleaner', disclosure: 'silent' },
                { name: 'Router', description: 'specialist handoff', disclosure: 'hand-voice' },
            ],
        },
    ];

    for (const hasDirectTools of [false, true]) {
        for (const hasActiveTour of [false, true]) {
            for (const { label, colleagues } of colleagueCases) {
                for (const surfaceClause of ['', ' ONE EXCEPTION: test clause.']) {
                    it(`matches fallback byte-for-byte (hasDirectTools=${hasDirectTools}, hasActiveTour=${hasActiveTour}, ${label}, surface=${surfaceClause.length > 0})`, () => {
                        engineState.Prompts = [];
                        const fallback = BuildRealtimeAgentFraming('Marketing Agent', surfaceClause, colleagues, hasDirectTools, hasActiveTour);

                        loadRealPromptsIntoCache();
                        const fromMetadata = BuildRealtimeAgentFraming('Marketing Agent', surfaceClause, colleagues, hasDirectTools, hasActiveTour);

                        expect(fromMetadata).toBe(fallback);
                        expect(fromMetadata).not.toContain('{{');
                        expect(fromMetadata).not.toContain('{%');
                        if (hasActiveTour) {
                            expect(fromMetadata).toContain('ACTIVE GUIDED TOUR');
                            expect(fromMetadata).toContain('Once the guided tour ends');
                            expect(fromMetadata).not.toContain('GIVING A TOUR');
                        } else {
                            expect(fromMetadata).toContain('GIVING A TOUR');
                            expect(fromMetadata).toContain('If a scripted Guided Tour session is active');
                            expect(fromMetadata).not.toContain('ACTIVE GUIDED TOUR');
                        }
                    });
                }
            }
        }
    }

    it('renders customized metadata text when present in AIEngine cache (proving metadata is live)', () => {
        engineState.Prompts = [
            {
                Name: IDENTITY_FRAMING_PROMPT_NAME,
                Status: 'Active',
                TemplateText: 'CUSTOM({{ targetName }}|direct={{ hasDirectTools }}|colleagues={{ colleagues.length }})',
            },
        ];
        expect(BuildRealtimeAgentFraming('Analyst', '', [{ name: 'Helper', disclosure: 'silent' }], true))
            .toBe('CUSTOM(Analyst|direct=true|colleagues=1)');
    });

    it('falls back cleanly if metadata contains invalid Nunjucks syntax', () => {
        engineState.Prompts = [
            {
                Name: IDENTITY_FRAMING_PROMPT_NAME,
                Status: 'Active',
                TemplateText: '{% if unclosed %}broken',
            },
        ];
        expect(RenderRealtimeTemplate('{% if unclosed %}broken', {})).toBeNull();
        expect(RenderIdentityFramingFromMetadata({
            TargetName: 'Analyst',
            InvokeTargetAgentToolName: INVOKE_TARGET_AGENT_TOOL_NAME,
            HasDirectTools: false,
            Colleagues: [],
            InteractiveSurfaceClause: '',
        })).toBeNull();
        expect(BuildRealtimeAgentFraming('Analyst')).toContain('You are the real-time voice for the agent "Analyst"');
    });
});

describe('Interactive surface & app-control guidance — Nunjucks branches & zero-drift fallback parity', () => {
    const toolSets: Array<{ label: string; tools: RealtimeToolDefinition[] }> = [
        { label: 'no extra tools', tools: [] },
        { label: 'other surfaces only', tools: [WHITEBOARD_TOOL] },
        { label: 'ContextTool only', tools: [CONTEXT_TOOL] },
        { label: 'ContextTool + other surfaces', tools: [WHITEBOARD_TOOL, CONTEXT_TOOL] },
    ];

    for (const { label, tools } of toolSets) {
        for (const supportsDesktopControl of [false, true]) {
            it(`matches fallback byte-for-byte (${label}, supportsDesktopControl=${supportsDesktopControl})`, () => {
                engineState.Prompts = [];
                const fallback = BuildInteractiveSurfaceFraming(tools, supportsDesktopControl);

                loadRealPromptsIntoCache();
                const fromMetadata = BuildInteractiveSurfaceFraming(tools, supportsDesktopControl);

                expect(fromMetadata).toBe(fallback);
                expect(fromMetadata).not.toContain('{{');
                expect(fromMetadata).not.toContain('{%');

                const hasContext = tools.some((t) => t.Name === 'ContextTool');
                if (hasContext && supportsDesktopControl) {
                    expect(fromMetadata).toContain('ControlDesktop');
                    expect(fromMetadata).toContain('run_goal');
                } else {
                    expect(fromMetadata).not.toContain('ControlDesktop');
                }
            });
        }
    }

    it('matches BuildRealtimeAppControlGuidance fallback byte-for-byte for both false and true', () => {
        engineState.Prompts = [];
        const fallbackFalse = BuildRealtimeAppControlGuidance(false);
        const fallbackTrue = BuildRealtimeAppControlGuidance(true);

        loadRealPromptsIntoCache();
        const metadataFalse = BuildRealtimeAppControlGuidance(false);
        const metadataTrue = BuildRealtimeAppControlGuidance(true);

        expect(metadataFalse).toBe(fallbackFalse);
        expect(metadataTrue).toBe(fallbackTrue);
        expect(metadataFalse).not.toContain('ControlDesktop');
        expect(metadataTrue).toContain('ControlDesktop');
    });

    it('renders customized interactive-surface metadata text when overridden in AIEngine cache', () => {
        engineState.Prompts = [
            {
                Name: INTERACTIVE_SURFACE_FRAMING_PROMPT_NAME,
                Status: 'Active',
                TemplateText: 'SURF(ctx={{ hasContextTool }}|other={{ hasOtherSurfaces }}|desk={{ supportsDesktopControl }}|appOnly={{ appControlOnly }})',
            },
        ];
        expect(BuildInteractiveSurfaceFraming([CONTEXT_TOOL], true))
            .toBe('SURF(ctx=true|other=false|desk=true|appOnly=false)');
        expect(BuildRealtimeAppControlGuidance(false))
            .toBe('SURF(ctx=false|other=false|desk=false|appOnly=true)');
        expect(RenderInteractiveSurfaceFramingFromMetadata({
            InvokeTargetAgentToolName: INVOKE_TARGET_AGENT_TOOL_NAME,
            HasOtherSurfaces: true,
            HasContextTool: true,
            SupportsDesktopControl: false,
        })).toBe('SURF(ctx=true|other=true|desk=false|appOnly=false)');
    });
});
