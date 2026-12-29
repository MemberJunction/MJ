/**
 * Execute Code Action
 *
 * Thin wrapper action that exposes code execution capabilities to AI agents and workflows.
 * Delegates all logic to CodeExecutionService following MJ's pattern of Actions as boundaries.
 *
 * @module @memberjunction/core-actions
 */

import { ActionEngineServer, BaseAction } from '@memberjunction/actions';
import { IndexByUUID, IsValidUUID, MJGlobal, RegisterClass } from '@memberjunction/global';
import { RunActionParams, ActionResultSimple, RuntimeActionBridgeBuilder } from '@memberjunction/actions-base';
import {
    BridgeHandlerMap,
    CodeExecutionParams,
    CodeExecutionResult
} from '@memberjunction/code-execution';
import { MJActionEntity_IRuntimeActionConfiguration } from '@memberjunction/core-entities';
import { LogError } from '@memberjunction/core';
import { ExecuteCodeServiceProvider } from './execute-code-service-provider';

/**
 * Action for executing JavaScript code in a sandboxed environment
 *
 * This is a THIN WRAPPER - all core logic lives in CodeExecutionService.
 * The action's job is simply to:
 * 1. Extract parameters from the action interface
 * 2. Delegate to CodeExecutionService
 * 3. Map results back to ActionResultSimple
 *
 * Security is enforced entirely by CodeExecutionService.
 *
 * @example Agent usage:
 * ```json
 * {
 *   "type": "Action",
 *   "action": {
 *     "name": "Execute Code",
 *     "params": {
 *       "code": "const sum = input.values.reduce((a,b) => a+b, 0); output = sum;",
 *       "language": "javascript",
 *       "inputData": "{\"values\": [1,2,3,4,5]}"
 *     }
 *   }
 * }
 * ```
 */
@RegisterClass(BaseAction, "__ExecuteCode")
export class ExecuteCodeAction extends BaseAction {
    /**
     * Execute the action by delegating to CodeExecutionService
     *
     * @param params - Action parameters including code, language, inputData
     * @returns ActionResultSimple with execution results or errors
     */
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            // 1. Extract parameters (this is all the action does besides delegation)
            const code = this.getStringParam(params, "code");
            const rawLanguage = (this.getStringParam(params, "language", "javascript") || "javascript").trim().toLowerCase();
            const inputDataStr = this.getStringParam(params, "inputData");
            const timeout = this.getNumericParam(params, "timeout", 30);
            const memoryLimit = this.getNumericParam(params, "memoryLimit", 128);
            const enableBridge = this.getBooleanParam(params, "enableBridge", false);
            const maxBridgeCalls = Math.min(100, Math.max(1, Math.floor(this.getNumericParam(params, "maxBridgeCalls", 50))));
            const allowedEntities = this.getStringListParam(params, "allowedEntities");
            const allowedActions = this.getStringListParam(params, "allowedActions");

            // Validate required parameters and explicit language/bridge combinations
            if (!code) {
                return {
                    Success: false,
                    ResultCode: "MISSING_CODE",
                    Message: "Parameter 'code' is required"
                };
            }

            if (rawLanguage !== "javascript") {
                if (enableBridge) {
                    return {
                        Success: false,
                        ResultCode: "UNSUPPORTED_BRIDGE_LANGUAGE",
                        Message: `Parameter 'enableBridge=true' is only supported for 'javascript' executions (received '${rawLanguage}').`
                    };
                }
                return {
                    Success: false,
                    ResultCode: "UNSUPPORTED_LANGUAGE",
                    Message: `Unsupported language '${rawLanguage}'. Supported languages: 'javascript'.`
                };
            }
            const language: 'javascript' = 'javascript';

            // Parse input data if provided
            let inputData: unknown = undefined;
            if (inputDataStr) {
                try {
                    inputData = JSON.parse(inputDataStr);
                } catch (parseError) {
                    return {
                        Success: false,
                        ResultCode: "INVALID_INPUT_DATA",
                        Message: `Failed to parse inputData as JSON: ${parseError instanceof Error ? parseError.message : String(parseError)}`
                    };
                }
            }

            // Optional governed RuntimeActionBridge wiring (Lean Loop Phase 3):
            // Exposes `utilities.rv.RunView`, `utilities.rq.RunQuery`, `utilities.md.*`, etc.
            // strictly under `params.ContextUser` so RLS, entity/field security, and action
            // permissions apply identically to typed actions.
            let bridgeHandlers: BridgeHandlerMap | undefined;
            let codeToRun = code;
            if (enableBridge) {
                if (!params.ContextUser) {
                    return {
                        Success: false,
                        ResultCode: "MISSING_CONTEXT_USER",
                        Message: "Parameter 'enableBridge=true' requires an authenticated ContextUser."
                    };
                }
                const builder = MJGlobal.Instance.ClassFactory.CreateInstance<RuntimeActionBridgeBuilder>(
                    RuntimeActionBridgeBuilder
                );
                if (!builder) {
                    return {
                        Success: false,
                        ResultCode: "BRIDGE_UNAVAILABLE",
                        Message: "RuntimeActionBridgeBuilder is not registered in this host process."
                    };
                }
                const resolvedAllowedActions = await this.resolveAllowedActionReferences(
                    allowedActions,
                    params.ContextUser,
                );
                if ('ResultCode' in resolvedAllowedActions) {
                    return {
                        Success: false,
                        ResultCode: resolvedAllowedActions.ResultCode,
                        Message: resolvedAllowedActions.Message,
                    };
                }
                const bridgeConfig: MJActionEntity_IRuntimeActionConfiguration = {
                    permissions: {
                        allowedEntities: allowedEntities.map((name) => ({ id: name, name })),
                        allowedActions: resolvedAllowedActions.References,
                        allowedAgents: [],
                        allowAnyEntity: allowedEntities.length === 0,
                    },
                    limits: {
                        maxBridgeCalls,
                    },
                };
                bridgeHandlers = builder.BuildHandlers({
                    action: params.Action,
                    config: bridgeConfig,
                    contextUser: params.ContextUser,
                    abortSignal: params.AbortSignal,
                    provider: params.Provider,
                    runScope: params.RunScope,
                    audience: params.Audience,
                });
                const preamble = builder.GetPreamble();
                if (preamble) {
                    codeToRun = `${preamble}\n${code}`;
                }
            }

            // 2. Delegate to service (DIRECT IMPORT - not another action!)
            // Reuse the shared, process-lifetime CodeExecutionService instead of
            // `new CodeExecutionService()` per call — that used to fork a fresh
            // worker-process pool on every invocation and never shut it down.
            const executionService = ExecuteCodeServiceProvider.Instance.GetService();

            const executionParams: CodeExecutionParams = {
                code: codeToRun,
                language,
                inputData,
                timeoutSeconds: timeout,
                memoryLimitMB: memoryLimit,
                abortSignal: params.AbortSignal,
                ...(bridgeHandlers ? { bridgeHandlers, maxBridgeCalls } : {}),
            };

            const result: CodeExecutionResult = await executionService.execute(executionParams);

            // 3. Map results to action format
            if (!result.success) {
                return {
                    Success: false,
                    ResultCode: result.errorType || "EXECUTION_FAILED",
                    Message: result.error || "Code execution failed"
                };
            }

            // Add output parameters for agents to use
            if (result.output !== undefined) {
                this.addOutputParam(params, "output", result.output);
            }
            if (result.logs && result.logs.length > 0) {
                this.addOutputParam(params, "logs", result.logs);
            }
            if (result.executionTimeMs !== undefined) {
                this.addOutputParam(params, "executionTimeMs", result.executionTimeMs);
            }

            return {
                Success: true,
                ResultCode: "SUCCESS",
                Message: JSON.stringify({
                    output: result.output,
                    logs: result.logs,
                    executionTimeMs: result.executionTimeMs
                })
            };

        } catch (error) {
            LogError(`Error in ExecuteCodeAction: ${error}`);
            return {
                Success: false,
                ResultCode: "UNEXPECTED_ERROR",
                Message: error instanceof Error ? error.message : String(error)
            };
        }
    }

    /**
     * Helper to get string parameter from action params
     * @private
     */
    private getStringParam(params: RunActionParams, name: string, defaultValue?: string): string | undefined {
        const param = params.Params.find(p => p.Name.trim().toLowerCase() === name.toLowerCase());
        if (!param || param.Value === undefined || param.Value === null) {
            return defaultValue;
        }
        const value = String(param.Value).trim();
        return value.length > 0 ? value : defaultValue;
    }

    /**
     * Helper to get numeric parameter from action params
     * @private
     */
    private getNumericParam(params: RunActionParams, name: string, defaultValue: number): number {
        const param = params.Params.find(p => p.Name.trim().toLowerCase() === name.toLowerCase());
        if (!param || param.Value === undefined || param.Value === null) {
            return defaultValue;
        }
        const parsed = Number(param.Value);
        return isNaN(parsed) ? defaultValue : parsed;
    }

    private getBooleanParam(params: RunActionParams, name: string, defaultValue: boolean): boolean {
        const param = params.Params.find(p => p.Name.trim().toLowerCase() === name.toLowerCase());
        if (!param || param.Value === undefined || param.Value === null) {
            return defaultValue;
        }
        if (typeof param.Value === 'boolean') {
            return param.Value;
        }
        const normalized = String(param.Value).trim().toLowerCase();
        if (normalized === 'true' || normalized === '1') return true;
        if (normalized === 'false' || normalized === '0') return false;
        return defaultValue;
    }

    private getStringListParam(params: RunActionParams, name: string): string[] {
        const param = params.Params.find(p => p.Name.trim().toLowerCase() === name.toLowerCase());
        if (!param || param.Value === undefined || param.Value === null) {
            return [];
        }
        if (Array.isArray(param.Value)) {
            return param.Value.map(v => String(v).trim()).filter(Boolean);
        }
        const raw = String(param.Value).trim();
        if (!raw) return [];
        if (raw.startsWith('[')) {
            try {
                const parsed = JSON.parse(raw) as unknown;
                if (Array.isArray(parsed)) {
                    return parsed.map(v => String(v).trim()).filter(Boolean);
                }
            } catch {
                // Fall through to comma-separated split
            }
        }
        return raw.split(',').map(v => v.trim()).filter(Boolean);
    }

    /**
     * Helper to add output parameter to action results
     * @private
     */
    private addOutputParam(params: RunActionParams, name: string, value: unknown): void {
        params.Params.push({
            Name: name,
            Type: "Output",
            Value: value
        });
    }

    /**
     * Resolves caller-supplied `allowedActions` entries (action names or canonical UUIDs) into
     * canonical `{ id, name }` references backed by `ActionEngineServer.Instance.Actions` so
     * `RuntimeActionBridge`'s UUID lookup matches registered actions cleanly.
     */
    private async resolveAllowedActionReferences(
        tokens: string[],
        contextUser: RunActionParams['ContextUser'],
    ): Promise<
        | { Success: true; References: Array<{ id: string; name: string }> }
        | { Success: false; ResultCode: 'INVALID_ALLOWED_ACTION' | 'AMBIGUOUS_ALLOWED_ACTION'; Message: string }
    > {
        if (tokens.length === 0) {
            return { Success: true, References: [] };
        }
        const engine = ActionEngineServer.Instance;
        if (!engine.Actions || engine.Actions.length === 0) {
            await engine.Config(false, contextUser);
        }
        const availableActions = engine.Actions ?? [];
        const actionsById = IndexByUUID(availableActions, (a) => a.ID);
        const references: Array<{ id: string; name: string }> = [];

        for (const rawToken of tokens) {
            const token = rawToken.trim();
            if (!token) {
                continue;
            }
            if (IsValidUUID(token)) {
                const byId = actionsById.Get(token);
                if (!byId) {
                    return {
                        Success: false,
                        ResultCode: 'INVALID_ALLOWED_ACTION',
                        Message: `Allowed action ID '${token}' was not found in ActionEngineServer.`,
                    };
                }
                references.push({ id: byId.ID, name: byId.Name });
                continue;
            }

            const normalized = token.toLowerCase();
            const matches = availableActions.filter(
                (a) => typeof a.Name === 'string' && a.Name.trim().toLowerCase() === normalized,
            );
            if (matches.length === 0) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_ALLOWED_ACTION',
                    Message: `Allowed action '${token}' was not found in ActionEngineServer.`,
                };
            }
            if (matches.length > 1) {
                return {
                    Success: false,
                    ResultCode: 'AMBIGUOUS_ALLOWED_ACTION',
                    Message: `Allowed action '${token}' matched ${matches.length} actions; specify the canonical Action ID instead.`,
                };
            }
            references.push({ id: matches[0].ID, name: matches[0].Name });
        }

        return { Success: true, References: references };
    }
}
