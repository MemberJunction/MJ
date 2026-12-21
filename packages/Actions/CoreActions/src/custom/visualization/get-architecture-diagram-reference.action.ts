import { ActionResultSimple, RunActionParams } from "@memberjunction/actions-base";
import { BaseAction } from "@memberjunction/actions";
import type { UserInfo } from "@memberjunction/core";
import { RegisterClass } from "@memberjunction/global";
import { GetDiagramReference } from "@memberjunction/ai-diagrams";
import { TemplateEngineServer } from "@memberjunction/templates";

/** Seeded `MJ: Templates` names keyed by diagram kind. */
export const DIAGRAM_SPEC_TEMPLATE_NAMES: Record<'workflow' | 'lifecycle' | 'sequence' | 'dataflow', string> = {
    workflow: 'Diagram Spec Reference - Workflow',
    lifecycle: 'Diagram Spec Reference - Lifecycle',
    sequence: 'Diagram Spec Reference - Sequence',
    dataflow: 'Diagram Spec Reference - Dataflow',
};

const DIAGRAM_LIMITS_LINE =
    '- **Limits**: Max 40 nodes/lanes/participants, 80 edges/messages/phases, 8 cards. IDs: max 128 chars, no spaces. Labels and titles: max 300 chars.';

const DIAGRAM_KINDS: ReadonlyArray<'workflow' | 'lifecycle' | 'sequence' | 'dataflow'> = [
    'workflow',
    'lifecycle',
    'sequence',
    'dataflow',
];

/**
 * Returns authoring reference material for MJ Interactive Diagrams (`workflow`, `lifecycle`,
 * `sequence`, `dataflow`), resolving from seeded `MJ: Templates` metadata when available and
 * falling back to `@memberjunction/ai-diagrams`.
 */
@RegisterClass(BaseAction, "__GetArchitectureDiagramReference")
export class GetArchitectureDiagramReferenceAction extends BaseAction {

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const diagramType = this.stringParam(params, 'DiagramType');
        const fromTemplate = await this.resolveFromMetadata(diagramType, params.ContextUser);
        if (fromTemplate !== null) {
            return { Success: true, ResultCode: 'SUCCESS', Message: fromTemplate };
        }
        const result = GetDiagramReference(diagramType);
        if (result.Success === false) {
            return { Success: false, ResultCode: result.ErrorCode, Message: result.Message };
        }
        return { Success: true, ResultCode: 'SUCCESS', Message: result.Content };
    }

    private async resolveFromMetadata(diagramType: string | undefined, contextUser?: UserInfo): Promise<string | null> {
        const normalized = diagramType?.trim().toLowerCase();
        if (!normalized || normalized === 'all') {
            const parts: string[] = [];
            for (const kind of DIAGRAM_KINDS) {
                const rendered = await this.renderSingleTemplate(kind, contextUser);
                if (rendered === null) {
                    return null;
                }
                parts.push(rendered);
            }
            return parts.join('\n\n---\n\n');
        }
        if (!DIAGRAM_KINDS.includes(normalized as 'workflow' | 'lifecycle' | 'sequence' | 'dataflow')) {
            return null;
        }
        return this.renderSingleTemplate(normalized as 'workflow' | 'lifecycle' | 'sequence' | 'dataflow', contextUser);
    }

    private async renderSingleTemplate(
        kind: 'workflow' | 'lifecycle' | 'sequence' | 'dataflow',
        contextUser?: UserInfo
    ): Promise<string | null> {
        try {
            const engine = TemplateEngineServer.Instance;
            const template = engine.FindTemplate(DIAGRAM_SPEC_TEMPLATE_NAMES[kind]);
            if (!template || template.IsActive === false) {
                return null;
            }
            const content = template.GetHighestPriorityContent();
            if (!content || content.IsActive === false || !content.TemplateText || content.TemplateText.trim().length === 0) {
                return null;
            }
            const result = await engine.RenderTemplate(
                template,
                content,
                { limitsLine: DIAGRAM_LIMITS_LINE },
                true,
                true,
                { autoescape: false, ContextUser: contextUser }
            );
            return result.Success && result.Output !== null && result.Output !== undefined
                ? result.Output
                : null;
        } catch {
            return null;
        }
    }

    private stringParam(params: RunActionParams, name: string): string | undefined {
        const value = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase())?.Value;
        const text = value === null || value === undefined ? '' : String(value).trim();
        return text.length > 0 ? text : undefined;
    }
}
