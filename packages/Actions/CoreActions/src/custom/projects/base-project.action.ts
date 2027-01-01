import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { IMetadataProvider, Metadata } from '@memberjunction/core';
import {
  IsProjectAllowedByPolicyScope,
  ProjectHubEngine,
  ProjectPolicyScope,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';

/**
 * Shared base class for all Cross-App Project actions.
 *
 * Centralizes parameter extraction, provider resolution, and strict enforcement
 * of the active executing agent's `MJ: AI Agent User Policies` (`ProjectScopeMode`
 * + `MJ: AI Agent User Policy Projects`) ceiling.
 */
export abstract class BaseProjectAction extends BaseAction {
  public static override readonly AuthorizesCaller: boolean = true;

  protected ResolveProvider(params: RunActionParams): IMetadataProvider {
    return params.Provider ?? Metadata.Provider;
  }

  protected GetStringParam(params: RunActionParams, name: string): string | null {
    const param = params.Params.find((p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase());
    if (!param || param.Value === null || param.Value === undefined) {
      return null;
    }
    const text = String(param.Value).trim();
    return text.length > 0 ? text : null;
  }

  protected GetBooleanParam(params: RunActionParams, name: string, fallback: boolean = false): boolean {
    const param = params.Params.find((p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase());
    if (!param || param.Value === null || param.Value === undefined) {
      return fallback;
    }
    if (typeof param.Value === 'boolean') {
      return param.Value;
    }
    const str = String(param.Value).trim().toLowerCase();
    return str === 'true' || str === '1' || str === 'yes';
  }

  protected GetNumberParam(params: RunActionParams, name: string): number | null {
    const param = params.Params.find((p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase());
    if (!param || param.Value === null || param.Value === undefined || param.Value === '') {
      return null;
    }
    const num = Number(param.Value);
    return Number.isFinite(num) ? num : null;
  }

  protected GetStringArrayParam(params: RunActionParams, name: string): string[] | undefined {
    const param = params.Params.find((p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase());
    if (!param || param.Value === null || param.Value === undefined) {
      return undefined;
    }
    if (Array.isArray(param.Value)) {
      return param.Value.map((v) => String(v).trim()).filter(Boolean);
    }
    if (typeof param.Value === 'string') {
      const trimmed = param.Value.trim();
      if (!trimmed) {
        return undefined;
      }
      if (trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          if (Array.isArray(parsed)) {
            return parsed.map((v) => String(v).trim()).filter(Boolean);
          }
        } catch {
          // Fall through to comma split
        }
      }
      return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
    }
    return undefined;
  }

  /** Collect all active executing agent IDs (current agent + policy ceiling ancestors). */
  protected GetActiveAgentIds(): string[] {
    const ids: string[] = [];
    const activeId = AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
    if (activeId) {
      ids.push(activeId);
    }
    const ceilingIds = AgentUserPolicyEngine.Instance.GetActivePolicyCeilingAgentIDs();
    for (const id of ceilingIds) {
      if (id && !ids.includes(id)) {
        ids.push(id);
      }
    }
    return ids;
  }

  /** Resolve the active executing agent's effective ProjectPolicyScope for the caller. */
  protected async ResolveActiveAgentProjectScope(params: RunActionParams): Promise<ProjectPolicyScope> {
    const agentIds = this.GetActiveAgentIds();
    if (agentIds.length === 0 || !params.ContextUser?.ID) {
      return { Mode: 'All', ProjectIDs: [] };
    }
    return ProjectHubEngine.Instance.ResolveEffectiveAgentProjectScope(
      params.ContextUser.ID,
      agentIds,
      params.ContextUser,
      this.ResolveProvider(params),
    );
  }

  /** Verify a target ProjectID is allowed under the active agent's user policy scope. */
  protected async AssertProjectWithinAgentScope(
    params: RunActionParams,
    projectId: string,
  ): Promise<ActionResultSimple | null> {
    const scope = await this.ResolveActiveAgentProjectScope(params);
    if (!IsProjectAllowedByPolicyScope(scope, projectId)) {
      return {
        Success: false,
        ResultCode: 'PROJECT_SCOPE_DENIED',
        Message: `Access to Project '${projectId}' is restricted by the user's AI Agent User Policy (ProjectScopeMode='${scope.Mode}').`,
      };
    }
    return null;
  }

  protected SetOutputParam(params: RunActionParams, name: string, value: unknown): void {
    const existing = params.Params.find((p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase());
    if (existing) {
      existing.Value = value;
    } else {
      params.Params.push({ Name: name, Type: 'Output', Value: value });
    }
  }
}
