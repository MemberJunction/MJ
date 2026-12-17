import type { ClientToolDefinition, AgentClientSession } from '@memberjunction/ai-agent-client';
import type { ClientToolMetadata } from '@memberjunction/ai-core-plus';
import type { RealtimeSessionService } from '@memberjunction/ng-conversations';

type Client = Pick<AgentClientSession, 'RegisterTool' | 'UnregisterTool' | 'GetRegisteredTools' | 'InvokeClientTool'>;
type Voice = Pick<RealtimeSessionService, 'RegisterAppClientTools' | 'UnregisterAppClientTools' | 'ActiveToolPolicy'>;
const globals = 'explorer.global';
const surface = 'explorer.surface';

/**
 * Explorer declares each browser tool once on the agent client. The WebSocket subscription and
 * local ContextTool calls converge in AgentClientSession. Only transport-specific details (correlation,
 * source policy and media encoding) differ. This class owns the lifetime of Explorer registrations.
 */
export class ExplorerClientTools {
    private permanent: readonly ClientToolDefinition[] = [];
    private current: readonly ClientToolDefinition[] = [];

    constructor(private readonly client: Client, private readonly voice: Voice) {}

    public get Manifest(): ClientToolMetadata[] {
        return this.client.GetRegisteredTools()
            .filter(tool => this.permanent.includes(tool) || this.current.includes(tool))
            .map(metadata);
    }

    public Install(tools: readonly ClientToolDefinition[]): void {
        this.Dispose();
        this.permanent = tools;
        this.publish(tools, globals);
    }

    public ReplaceSurface(tools: readonly ClientToolDefinition[]): void {
        this.remove(this.current);
        // Restore a global definition shadowed by the outgoing surface.
        for (const global of this.permanent) {
            if (this.current.some(t => t.Name === global.Name) && !tools.some(t => t.Name === global.Name)) {
                this.client.RegisterTool(global);
            }
        }
        this.current = tools;
        this.publish(tools, surface);
    }

    public Dispose(): void {
        this.remove([...this.permanent, ...this.current]);
        this.permanent = this.current = [];
        this.voice.UnregisterAppClientTools(surface);
        this.voice.UnregisterAppClientTools(globals);
    }

    private remove(tools: readonly ClientToolDefinition[]): void {
        const registered = this.client.GetRegisteredTools();
        for (const tool of tools) {
            if (registered.includes(tool)) this.client.UnregisterTool(tool.Name);
        }
    }

    private publish(tools: readonly ClientToolDefinition[], owner: string): void {
        for (const tool of tools) this.client.RegisterTool(tool);
        this.voice.RegisterAppClientTools(tools.map(tool => ({
            ...metadata(tool),
            Handler: async (params: Record<string, unknown>) => WithoutMedia(await this.client.InvokeClientTool(
                tool, params, { ReadOnly: this.voice.ActiveToolPolicy === 'read-only' },
            )),
        })), owner);
    }
}

function metadata(tool: ClientToolDefinition): ClientToolMetadata {
    return { Name: tool.Name, Description: tool.Description, InputSchema: tool.ParameterSchema };
}

/** Voice models receive images through video. Keep the original async result intact. */
export function WithoutMedia(result: unknown): unknown {
    if (typeof result !== 'object' || result === null || Array.isArray(result) || !Object.hasOwn(result, 'Media')) {
        return result;
    }
    return Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'Media'));
}
