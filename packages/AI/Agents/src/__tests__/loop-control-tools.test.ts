import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { ActionableCommand, AutomaticCommand } from '@memberjunction/ai-core-plus';
import type { MJActionEntityExtended } from '@memberjunction/actions-base';
import { BuildActionToolSet, SanitizeToolName } from '../native-tools/action-tool-builder';
import type { AgentToolContext, AgentToolDefinition } from '../native-tools/agent-tools';
import {
    BuildCompleteTaskTool,
    BuildNativeToolSet,
    COMPLETE_TASK_TOOL,
    NATIVE_CONTROL_TOOL_NAMES,
} from '../native-tools/control-tools';
import { FRAMEWORK_TOOL_NAMES } from '../native-tools/framework-tools';
import {
    ACTIVATE_SKILL_TOOL,
    BuildEmitUICommandsTool,
    BuildLoopControlTools,
    EMIT_UI_COMMANDS_TOOL,
    EXPAND_MESSAGE_TOOL,
    HANDOFF_CONVERSATION_TOOL,
    LOOP_CONTROL_TOOL_NAMES,
    LOOP_STEP_TOOL_NAMES,
    RUN_CLIENT_TOOLS_TOOL,
    RUN_FOREACH_TOOL,
    RUN_PIPELINE_TOOL,
    RUN_WHILE_TOOL,
    SUBMIT_PLAN_TOOL,
    SUBMIT_TASK_GRAPH_TOOL,
    type LoopControlToolAvailability,
} from '../native-tools/loop-control-tools';
import { DEFAULT_NATIVE_CONTROL_CONFIG } from '../native-tools/native-control-config';

const allEnabled: LoopControlToolAvailability = {
    ActivateSkill: true,
    ForEach: true,
    While: true,
    Pipeline: true,
    Tasks: true,
    Handoff: true,
    Plan: true,
    ClientTools: true,
    ExpandMessage: true,
    Commands: true,
};

const noneEnabled: LoopControlToolAvailability = {
    ActivateSkill: false,
    ForEach: false,
    While: false,
    Pipeline: false,
    Tasks: false,
    Handoff: false,
    Plan: false,
    ClientTools: false,
    ExpandMessage: false,
    Commands: false,
};

const __dirname_ = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname_, '../../../../..');

function collectJsonFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
            out.push(...collectJsonFiles(full));
        } else if (entry.endsWith('.json') && !entry.startsWith('.')) {
            out.push(full);
        }
    }
    return out;
}

describe('BuildLoopControlTools', () => {
    it('declares all 9 step-transition tools in a deterministic cache-safe order when enabled', () => {
        const entries = BuildLoopControlTools(allEnabled);
        expect(entries.map((e) => e.Tool.name)).toEqual([
            ACTIVATE_SKILL_TOOL,
            RUN_FOREACH_TOOL,
            RUN_WHILE_TOOL,
            RUN_PIPELINE_TOOL,
            SUBMIT_TASK_GRAPH_TOOL,
            HANDOFF_CONVERSATION_TOOL,
            SUBMIT_PLAN_TOOL,
            RUN_CLIENT_TOOLS_TOOL,
            EXPAND_MESSAGE_TOOL,
        ]);
        expect(entries.map((e) => e.Tool.name)).toEqual([...LOOP_STEP_TOOL_NAMES]);
    });

    it('declares nothing when every capability is disabled and only enabled ones selectively', () => {
        expect(BuildLoopControlTools(noneEnabled)).toEqual([]);
        expect(BuildLoopControlTools({ ...noneEnabled, ForEach: true, Tasks: true }).map((e) => e.Tool.name)).toEqual([
            RUN_FOREACH_TOOL,
            SUBMIT_TASK_GRAPH_TOOL,
        ]);
    });
});

describe('BuildCompleteTaskTool optional command and artifactDirective parameters', () => {
    it('omits actionableCommands and automaticCommands by default and includes them when IncludeCommands=true', () => {
        const baseProps = Object.keys(BuildCompleteTaskTool().inputSchema.properties as Record<string, unknown>);
        expect(baseProps).not.toContain('actionableCommands');
        expect(baseProps).not.toContain('automaticCommands');

        const withCmds = Object.keys(
            BuildCompleteTaskTool({ IncludeCommands: true, IncludeArtifactDirective: true }).inputSchema.properties as Record<
                string,
                unknown
            >
        );
        expect(withCmds).toContain('actionableCommands');
        expect(withCmds).toContain('automaticCommands');
        expect(withCmds).toContain('artifactDirective');
    });
});

describe('BuildEmitUICommandsTool', () => {
    const dummyCtx = { CurrentPayload: {} } as unknown as AgentToolContext;

    it('queues valid actionable and automatic commands without tripping a circuit breaker', async () => {
        const queuedActionable: ActionableCommand[] = [];
        const queuedAutomatic: AutomaticCommand[] = [];
        const tool = BuildEmitUICommandsTool((act, auto) => {
            queuedActionable.push(...act);
            queuedAutomatic.push(...auto);
            return `Queued ${act.length}/${auto.length}`;
        });

        expect(tool.UsesCircuitBreaker).toBe(false);
        const ok = await tool.Execute(
            {
                actionableCommands: [{ type: 'open:resource', label: 'Open', resourceType: 'Record', entityName: 'Tasks', resourceId: 't1' }],
                automaticCommands: [{ type: 'notification', message: 'Saved', severity: 'success' }],
            },
            dummyCtx
        );
        expect(ok).toEqual({ Content: 'Queued 1/1', IsError: false });
        expect(queuedActionable).toHaveLength(1);
        expect(queuedAutomatic).toHaveLength(1);

        const okStringified = await tool.Execute(
            {
                automaticCommands: JSON.stringify([{ type: 'refresh:data', scope: 'cache', cacheName: 'AI' }]),
            },
            dummyCtx
        );
        expect(okStringified.IsError).toBe(false);
        expect(queuedAutomatic).toHaveLength(2);
    });

    it('rejects empty calls, malformed JSON, non-arrays, and entries without a string type', async () => {
        const queueFn = vi.fn(() => 'ok');
        const tool = BuildEmitUICommandsTool(queueFn);

        expect((await tool.Execute({}, dummyCtx)).IsError).toBe(true);
        expect((await tool.Execute({ actionableCommands: '{not json' }, dummyCtx)).IsError).toBe(true);
        expect((await tool.Execute({ actionableCommands: { type: 'open:url' } }, dummyCtx)).IsError).toBe(true);
        expect((await tool.Execute({ automaticCommands: [{ message: 'missing type' }] }, dummyCtx)).IsError).toBe(true);
        expect(queueFn).not.toHaveBeenCalled();
    });
});

describe('Loop control tools in BuildNativeToolSet and shipped action collision check', () => {
    const action = (Name: string) => ({ ID: Name, Name, Description: 'd', Params: { Items: [] } } as unknown as MJActionEntityExtended);

    it('registers Loop control tools + emit_ui_commands as controlFlowToolNames and rejects collisions', () => {
        const loopEntries = BuildLoopControlTools(allEnabled);
        const emitTool = BuildEmitUICommandsTool(() => 'ok');
        const set = BuildNativeToolSet(
            BuildActionToolSet([], new Map()),
            [],
            DEFAULT_NATIVE_CONTROL_CONFIG,
            [],
            [],
            undefined,
            { IncludeCommands: true, InlineControlTools: [emitTool], LoopControlTools: loopEntries }
        );

        for (const name of [...LOOP_CONTROL_TOOL_NAMES, COMPLETE_TASK_TOOL]) {
            expect(set.controlToolNames).toContain(name);
            expect(set.byToolName.has(name)).toBe(true);
        }

        const conflictingAction = BuildActionToolSet([action('Run Foreach')], new Map([['Run Foreach', []]]));
        expect(() =>
            BuildNativeToolSet(conflictingAction, [], DEFAULT_NATIVE_CONTROL_CONFIG, [], [], undefined, {
                LoopControlTools: loopEntries,
            })
        ).toThrow(/Action 'Run Foreach' sanitizes to 'run_foreach', the Loop control tool/);

        const conflictingAgentTool: AgentToolDefinition = {
            Name: SUBMIT_TASK_GRAPH_TOOL,
            Description: 'd',
            InputSchema: {},
            Execute: async () => ({ Content: '', IsError: false }),
        };
        expect(() =>
            BuildNativeToolSet(BuildActionToolSet([], new Map()), [], DEFAULT_NATIVE_CONTROL_CONFIG, [conflictingAgentTool])
        ).toThrow(/reserved/);
    });

    it('has ZERO sanitized name collisions with any shipped Action in metadata/actions/', () => {
        const actionsDir = join(REPO_ROOT, 'metadata/actions');
        const reserved = new Set<string>([
            ...NATIVE_CONTROL_TOOL_NAMES,
            ...FRAMEWORK_TOOL_NAMES,
            ...LOOP_CONTROL_TOOL_NAMES,
        ]);
        const collisions: Array<{ name: string; sanitized: string }> = [];

        for (const file of collectJsonFiles(actionsDir)) {
            const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
            const records = Array.isArray(parsed) ? parsed : [parsed];
            for (const rec of records) {
                if (rec && typeof rec === 'object' && 'fields' in rec) {
                    const fields = (rec as { fields?: Record<string, unknown> }).fields;
                    const name = typeof fields?.Name === 'string' ? fields.Name : '';
                    if (name) {
                        const sanitized = SanitizeToolName(name);
                        if (reserved.has(sanitized)) {
                            collisions.push({ name, sanitized });
                        }
                    }
                }
            }
        }
        expect(collisions).toEqual([]);
    });
});
