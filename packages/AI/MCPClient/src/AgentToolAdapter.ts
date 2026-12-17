/**
 * @fileoverview Agent Tool Adapter for MCP Client
 *
 * Provides utilities for AI agents to discover and use MCP tools.
 * This adapter converts MCP tool definitions to formats suitable for
 * various AI providers (OpenAI, Anthropic, etc.) and provides
 * convenient methods for tool execution.
 *
 * @module AgentToolAdapter
 */

import { UserInfo } from '@memberjunction/core';
import { MCPClientManager } from './MCPClientManager.js';
import { MCPToolDefinition, MCPToolInfo, MCPToolCallResult, MCPContentBlock } from './types.js';

/**
 * OpenAI-compatible function definition
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface OpenAIFunctionDefinition {
    type: 'function';
    function: {
        name: string;
        description: string;
        parameters: Record<string, unknown>;
    };
}

/**
 * Anthropic-compatible tool definition
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AnthropicToolDefinition {
    name: string;
    description: string;
    input_schema: Record<string, unknown>;
}

/**
 * Generic tool definition that works across providers
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AgentToolDefinition {
    /** Unique identifier for the tool (includes connection context) */
    id: string;
    /** Tool name as defined by the MCP server */
    name: string;
    /** Human-readable title */
    title: string;
    /** Detailed description of what the tool does */
    description: string;
    /** JSON Schema for input parameters */
    inputSchema: Record<string, unknown>;
    /** Connection ID this tool belongs to */
    connectionId: string;
    /** Tool annotations/hints */
    annotations?: {
        readOnly?: boolean;
        destructive?: boolean;
        idempotent?: boolean;
    };
}

/**
 * Result from executing a tool through the adapter
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AgentToolResult {
    /** Whether the execution was successful */
    success: boolean;
    /** The tool that was executed */
    toolName: string;
    /** Connection used for execution */
    connectionId: string;
    /** Result content from the tool */
    content: MCPContentBlock[];
    /** Execution time in milliseconds */
    durationMs: number;
    /** Error message if execution failed */
    error?: string;
    /** Whether the result indicates an error from the tool itself */
    isError?: boolean;
}

/**
 * Options for tool discovery
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ToolDiscoveryOptions {
    /** Filter to specific connection IDs */
    connectionIds?: string[];
    /** Filter tools by name pattern (regex) */
    namePattern?: string;
    /** Include only read-only tools */
    readOnlyOnly?: boolean;
    /** Exclude destructive tools */
    excludeDestructive?: boolean;
    /** Maximum number of tools to return */
    limit?: number;
}

/**
 * Agent Tool Adapter
 *
 * Provides a high-level interface for AI agents to discover and use MCP tools.
 * Handles connection management, tool format conversion, and execution.
 *
 * @example
 * ```typescript
 * const adapter = new AgentToolAdapter(contextUser);
 *
 * // Get all available tools in OpenAI format
 * const openAITools = await adapter.getToolsForOpenAI();
 *
 * // Execute a tool by name
 * const result = await adapter.executeTool('github_create_issue', {
 *     title: 'Bug report',
 *     body: 'Description of the bug'
 * });
 * ```
 */
export class AgentToolAdapter {
    private contextUser: UserInfo;
    private mcpManager: MCPClientManager;
    private toolCache: Map<string, AgentToolDefinition> = new Map();
    private lastCacheRefresh = 0;
    private cacheValidityMs = 60000; // 1 minute cache

    constructor(contextUser: UserInfo) {
        this.contextUser = contextUser;
        this.mcpManager = MCPClientManager.Instance;
    }

    /**
     * Discovers all available tools across all active connections
     *
     * @param options - Discovery options for filtering tools
     * @returns Array of tool definitions
     */
    async DiscoverTools(options?: ToolDiscoveryOptions): Promise<AgentToolDefinition[]> {
        await this.refreshToolCache();

        let tools = Array.from(this.toolCache.values());

        // Apply filters
        if (options?.connectionIds?.length) {
            tools = tools.filter(t => options.connectionIds!.includes(t.connectionId));
        }

        if (options?.namePattern) {
            const regex = new RegExp(options.namePattern, 'i');
            tools = tools.filter(t => regex.test(t.name) || regex.test(t.title));
        }

        if (options?.readOnlyOnly) {
            tools = tools.filter(t => t.annotations?.readOnly === true);
        }

        if (options?.excludeDestructive) {
            tools = tools.filter(t => t.annotations?.destructive !== true);
        }

        // Sort by name alphabetically
        tools.sort((a, b) => a.name.localeCompare(b.name));

        if (options?.limit) {
            tools = tools.slice(0, options.limit);
        }

        return tools;
    }

    /** @deprecated Use {@link DiscoverTools}. */
    async discoverTools(options?: ToolDiscoveryOptions): Promise<AgentToolDefinition[]> {
        return this.DiscoverTools(options);
    }

    /**
     * Gets tools formatted for OpenAI's function calling API
     *
     * @param options - Discovery options
     * @returns Array of OpenAI function definitions
     */
    async GetToolsForOpenAI(options?: ToolDiscoveryOptions): Promise<OpenAIFunctionDefinition[]> {
        const tools = await this.DiscoverTools(options);

        return tools.map(tool => ({
            type: 'function' as const,
            function: {
                name: tool.id, // Use full ID to include connection context
                description: this.formatDescription(tool),
                parameters: tool.inputSchema
            }
        }));
    }

    /** @deprecated Use {@link GetToolsForOpenAI}. */
    async getToolsForOpenAI(options?: ToolDiscoveryOptions): Promise<OpenAIFunctionDefinition[]> {
        return this.GetToolsForOpenAI(options);
    }

    /**
     * Gets tools formatted for Anthropic's tool use API
     *
     * @param options - Discovery options
     * @returns Array of Anthropic tool definitions
     */
    async GetToolsForAnthropic(options?: ToolDiscoveryOptions): Promise<AnthropicToolDefinition[]> {
        const tools = await this.DiscoverTools(options);

        return tools.map(tool => ({
            name: tool.id,
            description: this.formatDescription(tool),
            input_schema: tool.inputSchema
        }));
    }

    /** @deprecated Use {@link GetToolsForAnthropic}. */
    async getToolsForAnthropic(options?: ToolDiscoveryOptions): Promise<AnthropicToolDefinition[]> {
        return this.GetToolsForAnthropic(options);
    }

    /**
     * Executes a tool by its ID or name
     *
     * @param toolIdOrName - Tool ID (with connection prefix) or just the tool name
     * @param args - Arguments to pass to the tool
     * @param connectionId - Optional connection ID (required if using tool name only)
     * @returns Tool execution result
     */
    async ExecuteTool(
        toolIdOrName: string,
        args: Record<string, unknown>,
        connectionId?: string
    ): Promise<AgentToolResult> {
        const startTime = Date.now();

        try {
            // Resolve tool and connection
            const resolved = await this.resolveToolAndConnection(toolIdOrName, connectionId);
            if (!resolved) {
                return {
                    success: false,
                    toolName: toolIdOrName,
                    connectionId: connectionId || 'unknown',
                    content: [],
                    durationMs: Date.now() - startTime,
                    error: `Tool not found: ${toolIdOrName}`
                };
            }

            // Execute the tool
            const result = await this.mcpManager.callTool(
                resolved.connectionId,
                resolved.toolName,
                { arguments: args },
                { contextUser: this.contextUser }
            );

            return {
                success: !result.isToolError,
                toolName: resolved.toolName,
                connectionId: resolved.connectionId,
                content: result.content,
                durationMs: Date.now() - startTime,
                isError: result.isToolError,
                error: result.isToolError ? this.extractErrorMessage(result) : undefined
            };
        } catch (error) {
            return {
                success: false,
                toolName: toolIdOrName,
                connectionId: connectionId || 'unknown',
                content: [],
                durationMs: Date.now() - startTime,
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }

    /** @deprecated Use {@link ExecuteTool}. */
    async executeTool(
        toolIdOrName: string,
        args: Record<string, unknown>,
        connectionId?: string
    ): Promise<AgentToolResult> {
        return this.ExecuteTool(toolIdOrName, args, connectionId);
    }

    /**
     * Gets a tool by its ID or name
     *
     * @param toolIdOrName - Tool ID or name
     * @returns Tool definition or undefined
     */
    async GetTool(toolIdOrName: string): Promise<AgentToolDefinition | undefined> {
        await this.refreshToolCache();

        // Try direct ID lookup first
        if (this.toolCache.has(toolIdOrName)) {
            return this.toolCache.get(toolIdOrName);
        }

        // Try name-based lookup
        for (const tool of this.toolCache.values()) {
            if (tool.name === toolIdOrName) {
                return tool;
            }
        }

        return undefined;
    }

    /** @deprecated Use {@link GetTool}. */
    async getTool(toolIdOrName: string): Promise<AgentToolDefinition | undefined> {
        return this.GetTool(toolIdOrName);
    }

    /**
     * Checks if a specific tool is available
     *
     * @param toolIdOrName - Tool ID or name
     * @returns True if the tool is available
     */
    async HasToolAvailable(toolIdOrName: string): Promise<boolean> {
        const tool = await this.GetTool(toolIdOrName);
        return tool !== undefined;
    }

    /** @deprecated Use {@link HasToolAvailable}. */
    async hasToolAvailable(toolIdOrName: string): Promise<boolean> {
        return this.HasToolAvailable(toolIdOrName);
    }

    /**
     * Forces a refresh of the tool cache
     */
    async RefreshCache(): Promise<void> {
        this.lastCacheRefresh = 0;
        await this.refreshToolCache();
    }

    /** @deprecated Use {@link RefreshCache}. */
    async refreshCache(): Promise<void> {
        return this.RefreshCache();
    }

    // ========================================
    // Private Methods
    // ========================================

    private async refreshToolCache(): Promise<void> {
        const now = Date.now();
        if (now - this.lastCacheRefresh < this.cacheValidityMs) {
            return; // Cache is still valid
        }

        this.toolCache.clear();

        // Get all active connection IDs
        const connectionIds = this.mcpManager.getActiveConnections();

        // Load tools from each connection
        for (const connectionId of connectionIds) {
            try {
                const result = await this.mcpManager.listTools(connectionId, {
                    contextUser: this.contextUser
                });

                if (result.success) {
                    for (const tool of result.tools) {
                        const agentTool = this.convertToAgentTool(tool, connectionId);
                        this.toolCache.set(agentTool.id, agentTool);
                    }
                }
            } catch (error) {
                // Log but continue with other connections
                console.warn(`Failed to load tools from connection ${connectionId}:`, error);
            }
        }

        this.lastCacheRefresh = now;
    }

    private convertToAgentTool(
        tool: MCPToolInfo,
        connectionId: string
    ): AgentToolDefinition {
        // Create a unique ID that includes connection context
        const id = `${connectionId}__${tool.name}`;

        return {
            id,
            name: tool.name,
            title: tool.annotations?.title || tool.name,
            description: tool.description || '',
            inputSchema: tool.inputSchema || { type: 'object', properties: {} },
            connectionId,
            annotations: tool.annotations ? {
                readOnly: tool.annotations.readOnlyHint,
                destructive: tool.annotations.destructiveHint,
                idempotent: tool.annotations.idempotentHint
            } : undefined
        };
    }

    private formatDescription(tool: AgentToolDefinition): string {
        let desc = tool.description;

        // Add warnings for destructive tools
        if (tool.annotations?.destructive) {
            desc = `⚠️ DESTRUCTIVE: ${desc}`;
        }

        return desc;
    }

    private async resolveToolAndConnection(
        toolIdOrName: string,
        connectionId?: string
    ): Promise<{ toolName: string; connectionId: string } | null> {
        await this.refreshToolCache();

        // If it looks like a full ID (contains __), parse it
        if (toolIdOrName.includes('__')) {
            const [connId, ...nameParts] = toolIdOrName.split('__');
            const toolName = nameParts.join('__');
            return { toolName, connectionId: connId };
        }

        // If connection ID is provided, use it directly
        if (connectionId) {
            return { toolName: toolIdOrName, connectionId };
        }

        // Find the first matching tool by name
        for (const tool of this.toolCache.values()) {
            if (tool.name === toolIdOrName) {
                return { toolName: tool.name, connectionId: tool.connectionId };
            }
        }

        return null;
    }

    private extractErrorMessage(result: MCPToolCallResult): string {
        for (const block of result.content) {
            if (block.type === 'text' && typeof block.text === 'string') {
                return block.text;
            }
        }
        return 'Unknown error';
    }
}

/**
 * Creates an AgentToolAdapter instance
 *
 * @param contextUser - User context for permissions
 * @returns New AgentToolAdapter instance
 */
export function CreateAgentToolAdapter(contextUser: UserInfo): AgentToolAdapter {
    return new AgentToolAdapter(contextUser);
}

/** @deprecated Use {@link CreateAgentToolAdapter}. */
export function createAgentToolAdapter(contextUser: UserInfo): AgentToolAdapter {
    return CreateAgentToolAdapter(contextUser);
}

