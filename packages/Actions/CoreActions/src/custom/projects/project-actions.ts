import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
  MJProjectEntity,
  ProjectHubEngine,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseProjectAction } from './base-project.action';

/**
 * List and search Projects accessible to the caller, honoring both
 * `MJ: Resource Permissions` and the active agent's `AIAgentUserPolicy` ProjectScopeMode.
 */
@RegisterClass(BaseAction, 'List Projects')
export class ListProjectsAction extends BaseProjectAction {
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) {
      return { Success: false, ResultCode: 'UNAUTHORIZED', Message: 'Authenticated ContextUser is required.' };
    }

    const md = this.ResolveProvider(params);
    const query = this.GetStringParam(params, 'Query');
    const parentId = this.GetStringParam(params, 'ParentID');
    const includeArchived = this.GetBooleanParam(params, 'IncludeArchived', false);
    const agentIds = this.GetActiveAgentIds();

    const projects = await ProjectHubEngine.Instance.LoadAccessibleProjects(
      {
        IncludeArchived: includeArchived,
        AgentIDs: agentIds,
        Query: query,
      },
      params.ContextUser,
      md,
    );

    const filtered = parentId
      ? projects.filter((p) => p.ParentID && UUIDsEqual(p.ParentID, parentId))
      : projects;

    const payload = filtered.map((p) => ({
      ID: p.ID,
      ParentID: p.ParentID,
      Name: p.Name,
      Description: p.Description,
      Instructions: p.Instructions,
      Color: p.Color,
      Icon: p.Icon,
      IsArchived: p.IsArchived,
      OwnerUserID: p.OwnerUserID,
    }));

    this.SetOutputParam(params, 'Projects', payload);
    this.SetOutputParam(params, 'Count', payload.length);

    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: JSON.stringify({ Count: payload.length, Projects: payload }),
    };
  }
}

/**
 * Load a Project's instructions, sub-projects, and all linked records (direct FKs +
 * polymorphic `MJ: Project Record Links`) grouped by core section and `MJ: Applications`.
 */
@RegisterClass(BaseAction, 'Get Project Contents')
export class GetProjectContentsAction extends BaseProjectAction {
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) {
      return { Success: false, ResultCode: 'UNAUTHORIZED', Message: 'Authenticated ContextUser is required.' };
    }

    const projectId = this.GetStringParam(params, 'ProjectID');
    if (!projectId) {
      return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: 'ProjectID is required.' };
    }

    const scopeDenial = await this.AssertProjectWithinAgentScope(params, projectId);
    if (scopeDenial) {
      return scopeDenial;
    }

    const md = this.ResolveProvider(params);
    const entityNames = this.GetStringArrayParam(params, 'EntityNames');
    const contents = await ProjectHubEngine.Instance.GetProjectContents(
      projectId,
      {
        AgentIDs: this.GetActiveAgentIds(),
        EntityNames: entityNames,
      },
      params.ContextUser,
      md,
    );

    if (!contents) {
      return {
        Success: false,
        ResultCode: 'NOT_FOUND',
        Message: `Project '${projectId}' was not found or is not accessible.`,
      };
    }

    const resultPayload = {
      Project: {
        ID: contents.Project.ID,
        ParentID: contents.Project.ParentID,
        Name: contents.Project.Name,
        Description: contents.Project.Description,
        Instructions: contents.Project.Instructions,
        Color: contents.Project.Color,
        Icon: contents.Project.Icon,
        IsArchived: contents.Project.IsArchived,
        Visibility: contents.Visibility,
        EffectivePermission: contents.EffectivePermission,
      },
      SubProjects: contents.SubProjects.map((sp) => ({
        ID: sp.ID,
        Name: sp.Name,
        Description: sp.Description,
        Color: sp.Color,
        Icon: sp.Icon,
      })),
      ItemCount: contents.Items.length,
      Items: contents.Items,
      OtherByApplication: contents.OtherByApplication,
    };

    this.SetOutputParam(params, 'ProjectContents', resultPayload);

    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: JSON.stringify(resultPayload),
    };
  }
}

/**
 * Create a new Cross-App Project or nested Sub-Project (`ParentID`).
 */
@RegisterClass(BaseAction, 'Create Project')
export class CreateProjectAction extends BaseProjectAction {
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) {
      return { Success: false, ResultCode: 'UNAUTHORIZED', Message: 'Authenticated ContextUser is required.' };
    }

    const name = this.GetStringParam(params, 'Name');
    if (!name) {
      return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: 'Name is required.' };
    }

    const parentId = this.GetStringParam(params, 'ParentID');
    if (parentId) {
      const scopeDenial = await this.AssertProjectWithinAgentScope(params, parentId);
      if (scopeDenial) {
        return scopeDenial;
      }
    }

    const md = this.ResolveProvider(params);
    const project = await md.GetEntityObject<MJProjectEntity>('MJ: Projects', params.ContextUser);
    project.NewRecord();
    project.Name = name;
    project.OwnerUserID = params.ContextUser.ID;

    const description = this.GetStringParam(params, 'Description');
    if (description) {
      project.Description = description;
    }
    const instructions = this.GetStringParam(params, 'Instructions');
    if (instructions) {
      project.Instructions = instructions;
    }
    if (parentId) {
      project.ParentID = parentId;
    }
    const color = this.GetStringParam(params, 'Color');
    if (color) {
      project.Color = color;
    }
    const icon = this.GetStringParam(params, 'Icon');
    if (icon) {
      project.Icon = icon;
    }

    const saved = await project.Save();
    if (!saved) {
      return {
        Success: false,
        ResultCode: 'SAVE_FAILED',
        Message: project.LatestResult?.CompleteMessage || 'Failed to create Project.',
      };
    }

    const created = {
      ID: project.ID,
      ParentID: project.ParentID,
      Name: project.Name,
      Description: project.Description,
      Instructions: project.Instructions,
      Color: project.Color,
      Icon: project.Icon,
    };
    this.SetOutputParam(params, 'ProjectID', project.ID);
    this.SetOutputParam(params, 'Project', created);

    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: JSON.stringify(created),
    };
  }
}

/**
 * Link any MJ Core or BizApp record (Doc/Artifact, Conversation, User View, Query,
 * Inbox Thread, Meeting, Notetaker Session, Task, Deal, etc.) to a Project via
 * `MJ: Project Record Links`.
 */
@RegisterClass(BaseAction, 'Link Record to Project')
export class LinkRecordToProjectAction extends BaseProjectAction {
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) {
      return { Success: false, ResultCode: 'UNAUTHORIZED', Message: 'Authenticated ContextUser is required.' };
    }

    const projectId = this.GetStringParam(params, 'ProjectID');
    const entityName = this.GetStringParam(params, 'EntityName') ?? this.GetStringParam(params, 'EntityID');
    const recordId = this.GetStringParam(params, 'RecordID');

    if (!projectId || !entityName || !recordId) {
      return {
        Success: false,
        ResultCode: 'MISSING_PARAMETER',
        Message: 'ProjectID, EntityName (or EntityID), and RecordID are required.',
      };
    }

    const scopeDenial = await this.AssertProjectWithinAgentScope(params, projectId);
    if (scopeDenial) {
      return scopeDenial;
    }

    const md = this.ResolveProvider(params);
    const linkTypeName = this.GetStringParam(params, 'LinkTypeName') ?? this.GetStringParam(params, 'ProjectLinkTypeName');
    const linkTypeId = this.GetStringParam(params, 'ProjectLinkTypeID');
    const displayLabel = this.GetStringParam(params, 'DisplayLabel');
    const isPinned = this.GetBooleanParam(params, 'IsPinned', false);
    const sortOrder = this.GetNumberParam(params, 'SortOrder') ?? undefined;
    const notes = this.GetStringParam(params, 'Notes');

    const result = await ProjectHubEngine.Instance.LinkRecordToProject(
      {
        ProjectID: projectId,
        EntityNameOrID: entityName,
        RecordID: recordId,
        ProjectLinkTypeID: linkTypeId ?? undefined,
        ProjectLinkTypeName: linkTypeName ?? 'Member',
        DisplayLabel: displayLabel ?? undefined,
        IsPinned: isPinned,
        SortOrder: sortOrder,
        Notes: notes ?? undefined,
      },
      params.ContextUser,
      md,
    );

    if (!result.Success || !result.Link) {
      return {
        Success: false,
        ResultCode: 'SAVE_FAILED',
        Message: result.ErrorMessage || 'Failed to link record to Project.',
      };
    }

    this.SetOutputParam(params, 'LinkID', result.Link.ID);

    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: JSON.stringify({
        LinkID: result.Link.ID,
        ProjectID: result.Link.ProjectID,
        EntityID: result.Link.EntityID,
        RecordID: result.Link.RecordID,
        IsPinned: result.Link.IsPinned,
      }),
    };
  }
}

/**
 * Unlink a record from a Project by deleting its `MJ: Project Record Links` entry.
 */
@RegisterClass(BaseAction, 'Unlink Record from Project')
export class UnlinkRecordFromProjectAction extends BaseProjectAction {
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) {
      return { Success: false, ResultCode: 'UNAUTHORIZED', Message: 'Authenticated ContextUser is required.' };
    }

    const projectId = this.GetStringParam(params, 'ProjectID');
    const entityName = this.GetStringParam(params, 'EntityName') ?? this.GetStringParam(params, 'EntityID');
    const recordId = this.GetStringParam(params, 'RecordID');

    if (!projectId || !entityName || !recordId) {
      return {
        Success: false,
        ResultCode: 'MISSING_PARAMETER',
        Message: 'ProjectID, EntityName (or EntityID), and RecordID are required.',
      };
    }

    const scopeDenial = await this.AssertProjectWithinAgentScope(params, projectId);
    if (scopeDenial) {
      return scopeDenial;
    }

    const md = this.ResolveProvider(params);
    const result = await ProjectHubEngine.Instance.UnlinkRecordFromProject(
      {
        ProjectID: projectId,
        EntityNameOrID: entityName,
        RecordID: recordId,
      },
      params.ContextUser,
      md,
    );

    if (!result.Success) {
      return {
        Success: false,
        ResultCode: 'DELETE_FAILED',
        Message: result.ErrorMessage || 'Failed to unlink record from Project.',
      };
    }

    this.SetOutputParam(params, 'Removed', result.Removed);

    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: JSON.stringify({ ProjectID: projectId, RecordID: recordId, Removed: result.Removed }),
    };
  }
}

/**
 * Update persistent AI & workspace instructions (`Project.Instructions`) on a Project.
 */
@RegisterClass(BaseAction, 'Update Project Instructions')
export class UpdateProjectInstructionsAction extends BaseProjectAction {
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) {
      return { Success: false, ResultCode: 'UNAUTHORIZED', Message: 'Authenticated ContextUser is required.' };
    }

    const projectId = this.GetStringParam(params, 'ProjectID');
    const instructions = this.GetStringParam(params, 'Instructions');
    const mode = (this.GetStringParam(params, 'Mode') ?? 'replace').toLowerCase();

    if (!projectId) {
      return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: 'ProjectID is required.' };
    }

    const scopeDenial = await this.AssertProjectWithinAgentScope(params, projectId);
    if (scopeDenial) {
      return scopeDenial;
    }

    const md = this.ResolveProvider(params);
    const project = await md.GetEntityObject<MJProjectEntity>('MJ: Projects', params.ContextUser);
    const loaded = await project.Load(projectId);
    if (!loaded) {
      return {
        Success: false,
        ResultCode: 'NOT_FOUND',
        Message: `Project '${projectId}' was not found or is not accessible.`,
      };
    }

    if (mode === 'append' && project.Instructions?.trim() && instructions) {
      project.Instructions = `${project.Instructions.trim()}\n\n${instructions}`;
    } else {
      project.Instructions = instructions;
    }

    const saved = await project.Save();
    if (!saved) {
      return {
        Success: false,
        ResultCode: 'SAVE_FAILED',
        Message: project.LatestResult?.CompleteMessage || 'Failed to update Project instructions.',
      };
    }

    this.SetOutputParam(params, 'Instructions', project.Instructions);

    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: JSON.stringify({ ProjectID: project.ID, Name: project.Name, Instructions: project.Instructions }),
    };
  }
}
