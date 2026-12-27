import { describe, expect, it } from 'vitest';
import {
    CreateCustomActionableCommand,
    ExtractActionableCommandsFromAgentResult,
    FindActionableCommand,
    GetActionableCommandsByType,
    IsBuiltInActionableCommand,
    IsCustomActionableCommand,
    IsRequestBindingCommand,
    ParseActionableCommands,
    SerializeActionableCommands,
    type ActionableCommand,
    type CustomActionableCommand,
    type RequestBindingCommand,
} from '../ui-commands';

describe('ui-commands pluggable actionable command helpers', () => {
    const bindingCmd: RequestBindingCommand = {
        type: 'request:binding',
        label: 'Allow Pepper to access Microsoft 365',
        provider: 'microsoft365',
        requiredScopes: ['Mail.Read', 'Calendars.Read'],
        reason: 'Check your inbox and today calendar events.',
        onSuccessPrompt: 'Access approved — check my inbox and calendar.',
    };

    const pluginCmd: CustomActionableCommand = CreateCustomActionableCommand({
        type: 'fpna:approve-scenario',
        label: 'Approve Q4 Forecast Scenario',
        icon: 'fa-solid fa-chart-line',
        payload: { scenarioId: 'scen-42', deltaUsd: 125000 },
        metadata: { version: 1 },
    });

    it('identifies built-in request:binding and custom plugin commands via type guards', () => {
        expect(IsRequestBindingCommand(bindingCmd)).toBe(true);
        expect(IsBuiltInActionableCommand(bindingCmd)).toBe(true);
        expect(IsCustomActionableCommand(bindingCmd)).toBe(false);

        expect(IsRequestBindingCommand(pluginCmd)).toBe(false);
        expect(IsBuiltInActionableCommand(pluginCmd)).toBe(false);
        expect(IsCustomActionableCommand(pluginCmd)).toBe(true);
    });

    it('parses, filters, finds, and serializes commands safely', () => {
        const serialized = SerializeActionableCommands([bindingCmd, pluginCmd]);
        expect(serialized).toBeTruthy();

        const parsed = ParseActionableCommands(serialized);
        expect(parsed).toHaveLength(2);

        const bindings = GetActionableCommandsByType<RequestBindingCommand>(serialized, 'request:binding');
        expect(bindings).toHaveLength(1);
        expect(bindings[0]?.provider).toBe('microsoft365');

        const custom = FindActionableCommand<CustomActionableCommand>(parsed, 'fpna:approve-scenario');
        expect(custom?.payload).toEqual({ scenarioId: 'scen-42', deltaUsd: 125000 });

        expect(ParseActionableCommands('not-json')).toEqual([]);
        expect(ParseActionableCommands(JSON.stringify([{ bad: true }, bindingCmd]))).toEqual([bindingCmd]);
        expect(SerializeActionableCommands([])).toBeNull();
    });

    it('extracts actionable commands from ExecuteAgentResult, GraphQL AIAgentRunResult, and raw JSON strings', () => {
        const commands: ActionableCommand[] = [bindingCmd, pluginCmd];
        expect(ExtractActionableCommandsFromAgentResult({ actionableCommands: commands })).toEqual(commands);
        expect(
            ExtractActionableCommandsFromAgentResult({
                actionableCommandsJSON: JSON.stringify(commands),
            })
        ).toEqual(commands);
        expect(
            ExtractActionableCommandsFromAgentResult({
                result: JSON.stringify({ success: true, actionableCommands: commands }),
            })
        ).toEqual(commands);
        expect(ExtractActionableCommandsFromAgentResult(JSON.stringify(commands))).toEqual(commands);
        expect(ExtractActionableCommandsFromAgentResult(null)).toEqual([]);
    });
});
