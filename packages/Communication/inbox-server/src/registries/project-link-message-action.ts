import { RegisterClass, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import { ProjectHubEngine } from '@memberjunction/core-entities';
import {
  BaseInboxMessageAction,
  type InboxActionInputFieldOption,
  type InboxMessageActionContext,
  type InboxMessageActionOffer,
  type InboxMessageActionResult,
} from './base-message-action.js';

const MAX_PROJECTS_IN_PICKER = 50; // bounds picker options for fast popover rendering
const LINK_TO_PROJECT_OFFER_ID = 'link-thread-to-project';

const PROJECT_LINK_TYPE_OPTIONS: ReadonlyArray<InboxActionInputFieldOption> = [
  { Value: 'Reference', Label: 'Reference', Subtitle: 'Supporting context or discussion thread' },
  { Value: 'Member', Label: 'Member', Subtitle: 'Part of this project' },
  { Value: 'Source', Label: 'Source', Subtitle: 'Originating input or request' },
  { Value: 'Deliverable', Label: 'Deliverable', Subtitle: 'Key deliverable or approval' },
  { Value: 'Output', Label: 'Output', Subtitle: 'Produced update or outcome' },
];

/**
 * Axis 5 Inbox Message Action allowing users (and agents) to link any Inbox Thread directly
 * into a Cross-App Project (`MJ: Project Record Links`) in one click from the thread pane.
 */
@RegisterClass(BaseInboxMessageAction, 'Core.LinkThreadToProject')
export class LinkThreadToProjectMessageAction extends BaseInboxMessageAction {
  public readonly ActionKey = 'Core.LinkThreadToProject';
  public readonly AppName = 'Projects';

  public override async Evaluate(
    ctx: InboxMessageActionContext,
  ): Promise<ReadonlyArray<InboxMessageActionOffer>> {
    const [projects, linkedProjectsMap] = await Promise.all([
      ProjectHubEngine.Instance.LoadAccessibleProjects(
        { IncludeArchived: false },
        ctx.ContextUser,
        ctx.Provider,
      ),
      ProjectHubEngine.Instance.GetProjectsForRecords(
        'MJ: Inbox Threads',
        [ctx.Thread.ID],
        ctx.ContextUser,
        ctx.Provider,
      ),
    ]);

    const alreadyLinkedIds = new UUIDSet(
      (linkedProjectsMap.Get(ctx.Thread.ID) ?? []).map((p) => p.ProjectID),
    );
    const unlinkedProjects = projects.filter((p) => !alreadyLinkedIds.Has(p.ID));
    const permissions = await Promise.all(
      unlinkedProjects.map((p) =>
        ProjectHubEngine.Instance.GetEffectiveProjectPermission(p, ctx.ContextUser, ctx.Provider),
      ),
    );
    const availableProjects = unlinkedProjects
      .filter((_, idx) => permissions[idx] === 'Owner' || permissions[idx] === 'Edit')
      .slice(0, MAX_PROJECTS_IN_PICKER);
    if (availableProjects.length === 0) {
      return [];
    }

    const projectOptions: InboxActionInputFieldOption[] = availableProjects.map((p) => ({
      Value: p.ID,
      Label: p.Name,
      ...(p.Description ? { Subtitle: p.Description.slice(0, 80) } : {}),
    }));

    return [
      {
        OfferID: LINK_TO_PROJECT_OFFER_ID,
        ActionKey: this.ActionKey,
        Label: 'Link to Project',
        Subtitle: 'Attach this thread to a Cross-App Project hub',
        IconClass: 'fa-solid fa-folder-plus',
        Group: 'Link',
        Priority: 15,
        AppName: this.AppName,
        InputFields: [
          {
            Name: 'ProjectID',
            Label: 'Project',
            Type: 'select',
            Required: true,
            Options: projectOptions,
          },
          {
            Name: 'LinkTypeName',
            Label: 'Relationship',
            Type: 'select',
            Required: false,
            DefaultValue: 'Reference',
            Options: PROJECT_LINK_TYPE_OPTIONS,
          },
          {
            Name: 'Notes',
            Label: 'Notes',
            Type: 'text',
            Required: false,
            Placeholder: 'Optional context for why this thread belongs to the project',
          },
        ],
      },
    ];
  }

  public override async Execute(
    ctx: InboxMessageActionContext,
    offerID: string,
    inputs?: Record<string, unknown>,
  ): Promise<InboxMessageActionResult> {
    if (offerID !== LINK_TO_PROJECT_OFFER_ID) {
      return { Success: false, ErrorMessage: `Unknown offer '${offerID}'.` };
    }
    const projectId = typeof inputs?.['ProjectID'] === 'string' ? inputs['ProjectID'].trim() : '';
    if (!projectId) {
      return { Success: false, ErrorMessage: 'ProjectID is required.' };
    }
    const linkTypeName =
      typeof inputs?.['LinkTypeName'] === 'string' && inputs['LinkTypeName'].trim()
        ? inputs['LinkTypeName'].trim()
        : 'Reference';
    const notes = typeof inputs?.['Notes'] === 'string' ? inputs['Notes'].trim() || null : null;

    // Intentionally omit DisplayLabel so private mailbox subjects are never copied into
    // shared MJ: Project Record Links rows; the Project Hub resolves live titles only for
    // viewers authorized to read the underlying MJ: Inbox Threads record.
    const linkResult = await ProjectHubEngine.Instance.LinkRecordToProject(
      {
        ProjectID: projectId,
        EntityNameOrID: 'MJ: Inbox Threads',
        RecordID: ctx.Thread.ID,
        ProjectLinkTypeName: linkTypeName,
        Notes: notes,
      },
      ctx.ContextUser,
      ctx.Provider,
    );

    if (!linkResult.Success) {
      return {
        Success: false,
        ErrorMessage: linkResult.ErrorMessage || 'Failed to link thread to project.',
      };
    }

    const createdLinks = [];
    if (ctx.CreateConfirmedLink) {
      try {
        const projects = await ProjectHubEngine.Instance.LoadAccessibleProjects(
          { IncludeArchived: true },
          ctx.ContextUser,
          ctx.Provider,
        );
        const matched = projects.find((p) => UUIDsEqual(p.ID, projectId));
        const confirmed = await ctx.CreateConfirmedLink({
          EntityName: 'MJ: Projects',
          RecordID: projectId,
          DisplayName: matched?.Name ?? 'Project',
          MessageID: ctx.Message?.ID ?? null,
        });
        createdLinks.push(confirmed);
      } catch {
        // Non-fatal: canonical MJ: Project Record Links row already succeeded.
      }
    }

    return {
      Success: true,
      Message: 'Thread linked to project.',
      RefreshConnectedRecords: true,
      ...(createdLinks.length > 0 ? { CreatedLinks: createdLinks } : {}),
    };
  }
}
