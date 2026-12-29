import type { ClientToolInvocationContext } from '@memberjunction/ai-agent-client';
import type { AgentArguments, AgentComponentRequest, AgentComponentRegistry } from '@memberjunction/ui-primitives-core/core';

type ComponentDispatcher = Pick<AgentComponentRegistry, 'Dispatch'>;

function validParameters(value: unknown): value is AgentArguments {
    return !!value && typeof value === 'object' && !Array.isArray(value) &&
        Object.values(value).every(v => typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v));
}

function parse(input: Record<string, unknown>): AgentComponentRequest | null {
    const { operation, offset, component, action, parameters } = input;
    const only = (...keys: string[]) => Object.keys(input).every(key => key === 'operation' || keys.includes(key));
    if (operation === 'describe' && only('offset')) {
        if (offset === undefined) return { operation };
        return typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0 ? { operation, offset } : null;
    }
    if (typeof component !== 'string' || !component) return null;
    if ((operation === 'inspect' || operation === 'capabilities') && only('component')) return { operation, component };
    if (operation !== 'execute' || !only('component', 'action', 'parameters')) return null;
    if (typeof action !== 'string' || !action || (parameters !== undefined && !validParameters(parameters))) return null;
    return { operation, component, action, parameters };
}

/**
 * One fixed signature shared by the async client and realtime ContextTool. A view with many grids
 * adds no schemas to the system prompt. Capability and state reads are scoped to one live instance.
 */
export function BuildComponentUITool(directory: ComponentDispatcher) {
    return {
        Name: 'ComponentUI',
        Description: 'Use before screen clicks. describe lists active widgets. Use their ID as component for inspect (state) or capabilities (actions). Then execute with action and parameters. Describe again after navigation.',
        ParameterSchema: {
            type: 'object',
            properties: {
                operation: { type: 'string', enum: ['describe', 'inspect', 'capabilities', 'execute'] },
                offset: { type: 'integer', minimum: 0, description: 'NextOffset from describe' },
                component: { type: 'string', description: 'ID from describe' },
                action: { type: 'string', description: 'Name from capabilities' },
                parameters: { type: 'object', description: 'Arguments defined by the selected action' },
            },
            required: ['operation'],
            additionalProperties: false,
        },
        Handler: async (params: Record<string, unknown>, context?: ClientToolInvocationContext) => {
            const request = params && parse(params);
            if (!request) return { Success: false, ErrorMessage: 'Invalid ComponentUI request. Start with operation describe.' };
            const result = await directory.Dispatch(request, context?.ReadOnly === true);
            if (!result.Success) return { Success: false, ErrorMessage: result.Message ?? 'Component request failed.' };
            return { Success: true, Data: { ...result.Data, ...(result.Message ? { Message: result.Message } : {}) } };
        },
    };
}
