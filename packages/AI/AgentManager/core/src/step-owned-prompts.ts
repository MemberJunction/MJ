import type { AgentStep, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJAIAgentStepEntity, MJAIPromptEntity, MJTemplateContentEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';

/** A private marker on the *persisted* step. A shared reference or a prompt's display name never confers ownership. */
interface OwnedPrompt {
    AgentID: string;
    StepID: string;
    PromptID: string;
    TemplateID: string;
}

type StoredConfiguration = { workflowOwnedPrompt?: OwnedPrompt };

/** A clone or a form edit can leave an obsolete marker. Only the original binding grants ownership. */
export function ReadOwnedPrompt(step: MJAIAgentStepEntity): OwnedPrompt | undefined {
    const binding = SafeJSONParse<StoredConfiguration>(step.Configuration ?? '')?.workflowOwnedPrompt;
    if (!binding) return undefined;
    const ids = [binding.AgentID, binding.StepID, binding.PromptID, binding.TemplateID];
    if (!ids.every(id => typeof id === 'string' && IsValidUUID(id))) return undefined;
    if (!UUIDsEqual(binding.AgentID, step.AgentID) || !UUIDsEqual(binding.StepID, step.ID) ||
        !UUIDsEqual(binding.PromptID, step.PromptID)) {
        return undefined;
    }
    return binding;
}

/** Strip even stale markers on projection. Only a verified inline prompt gets a fresh marker on save. */
export function StepConfigurationForSpec(configuration: string | null): string | undefined {
    const config = SafeJSONParse<StoredConfiguration>(configuration ?? '');
    if (!config || !Object.hasOwn(config, 'workflowOwnedPrompt')) return configuration || undefined;
    delete config.workflowOwnedPrompt;
    return Object.keys(config).length ? JSON.stringify(config) : undefined;
}

/** Only the publisher writes ownership, from the identities the provider actually assigned. */
export function BindOwnedPrompt(step: MJAIAgentStepEntity, prompt: MJAIPromptEntityExtended): void {
    const config: StoredConfiguration = JSON.parse(step.Configuration || '{}');
    config.workflowOwnedPrompt = {
        AgentID: step.AgentID,
        StepID: step.ID,
        PromptID: prompt.ID,
        TemplateID: prompt.TemplateID,
    };
    step.Configuration = JSON.stringify(config);
    step.PromptID = prompt.ID;
}

/** Never accept the persisted marker from the incoming spec, even outside the draft operation. */
export function CheckPromptConfiguration(configuration: string | null): void {
    const config = SafeJSONParse<StoredConfiguration>(configuration ?? '');
    if (config && Object.hasOwn(config, 'workflowOwnedPrompt')) throw new Error('Prompt ownership is managed by the server.');
}

function idList(ids: string[]): string {
    return [...new UUIDSet(ids)].map(id => "'" + EscapeSQLString(id) + "'").join(',');
}

/**
 * The virtual TemplateText getter is backed by the engine cache. Read the actual linked contents
 * in the publishing transaction, as the caller, so an immediate receipt sees this very write.
 */
export async function LoadOwnedPromptText(
    steps: MJAIAgentStepEntity[], specSteps: AgentStep[], provider: IMetadataProvider, user?: UserInfo
): Promise<void> {
    const bindings = steps.map(ReadOwnedPrompt).filter((binding): binding is OwnedPrompt => !!binding);
    if (!bindings.length) return;
    type Prompt = Pick<MJAIPromptEntity, 'ID' | 'TemplateID'>;
    type Content = Pick<MJTemplateContentEntity, 'TemplateID' | 'TemplateText'>;
    const [prompts, contents] = await RunView.FromMetadataProvider(provider).RunViews<Prompt | Content>([
        {
            EntityName: 'MJ: AI Prompts', Fields: ['ID', 'TemplateID'], ResultType: 'simple', BypassCache: true,
            ExtraFilter: 'ID IN (' + idList(bindings.map(b => b.PromptID)) + ')',
        },
        {
            EntityName: 'MJ: Template Contents', Fields: ['TemplateID', 'TemplateText'], ResultType: 'simple', BypassCache: true,
            ExtraFilter: 'TemplateID IN (' + idList(bindings.map(b => b.TemplateID)) + ')', OrderBy: '__mj_CreatedAt ASC',
        }
    ], user);
    if (!prompts.Success || !contents.Success) throw new Error('Cannot read inline workflow instructions.');
    const templates = Object.fromEntries((prompts.Results as Prompt[]).map(p => [NormalizeUUID(p.ID), p.TemplateID]));
    // The prompt server writes the oldest content row of each template.
    const texts = Object.fromEntries([...(contents.Results as Content[])].reverse().map(c => [NormalizeUUID(c.TemplateID), c.TemplateText]));
    const byStep = Object.fromEntries(specSteps.map(step => [NormalizeUUID(step.ID), step]));
    for (const binding of bindings) {
        const templateID = templates[NormalizeUUID(binding.PromptID)];
        const text = texts[NormalizeUUID(templateID)];
        if (!UUIDsEqual(templateID, binding.TemplateID) || !text?.trim()) throw new Error('Missing or inaccessible inline workflow instructions.');
        const step = byStep[NormalizeUUID(binding.StepID)];
        step.OwnedPromptID = binding.PromptID;
        step.PromptText = text;
        delete step.PromptID;
    }
}
