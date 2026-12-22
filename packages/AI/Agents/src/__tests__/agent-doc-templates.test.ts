/**
 * Byte-for-byte parity tests verifying that every agent tool-documentation and skill-note template
 * stored under `metadata/templates/templates/` renders identically through the REAL
 * TemplateEngineServer renderer to its built-in fallback wording.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import {
    PIPELINE_TOOL_DOCS_TEMPLATE_NAME,
    CONVERSATION_TOOL_DOCS_TEMPLATE_NAME,
    ARTIFACT_TOOL_DOCS_TEMPLATE_NAME,
    MEMORY_TOOL_DOCS_TEMPLATE_NAME,
    SKILL_ACTIVATION_REFUSED_TEMPLATE_NAME,
} from '../helpers/agent-doc-templates';
import { BuildPipelineToolDocs, BuildPipelineToolDocsAsync } from '../pipeline/pipeline-docs';
import { ConversationToolManager } from '../ConversationToolManager';
import { ArtifactToolManager } from '../ArtifactToolManager';
import { MemoryToolManager } from '../MemoryToolManager';
import { AgentSkillsHelper } from '../helpers/skills/AgentSkillsHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';
import type { ExecuteAgentParams, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import type { UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';

const TEMPLATES_DIR = resolve(process.cwd(), '../../../metadata/templates/templates');

function loadTemplateFile(filename: string): string {
    return readFileSync(resolve(TEMPLATES_DIR, filename), 'utf8');
}

function makeStoredTemplate(id: string, name: string, templateText: string): MJTemplateEntityExtended {
    const content = {
        ID: `${id}-content`,
        TemplateID: id,
        TypeID: 'text-type-id',
        Type: 'Text',
        TemplateText: templateText,
        Priority: 100,
        IsActive: true,
    } as unknown as MJTemplateContentEntity;

    return {
        ID: id,
        Name: name,
        IsActive: true,
        Content: [content],
        Params: [],
        GetHighestPriorityContent: () => content,
        GetParametersForContent: () => [],
        ValidateTemplateInput: () => ({ Success: true, Errors: [] }),
    } as unknown as MJTemplateEntityExtended;
}

describe('Agent tool-doc & skill-note metadata templates (byte-for-byte parity)', () => {
    let findTemplateSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        TemplateEngineServer.Instance.SetupNunjucks();
    });

    afterEach(() => {
        findTemplateSpy?.mockRestore();
        vi.restoreAllMocks();
    });

    function stubTemplate(id: string, name: string, filename: string): void {
        const stored = makeStoredTemplate(id, name, loadTemplateFile(filename));
        findTemplateSpy = vi.spyOn(TemplateEngineServer.Instance, 'FindTemplate').mockImplementation((wanted) => {
            return wanted.trim().toLowerCase() === name.trim().toLowerCase() ? stored : (undefined as unknown as MJTemplateEntityExtended);
        });
    }

    it('renders Pipelines docs byte-for-byte identically for standard and nativeTools modes', async () => {
        stubTemplate('tpl-pipelines', PIPELINE_TOOL_DOCS_TEMPLATE_NAME, 'agent-tool-docs-pipelines.template.md');
        const sources = ['Run View', 'Send Email'];

        expect(await BuildPipelineToolDocsAsync(sources, { nativeTools: false }))
            .toBe(BuildPipelineToolDocs(sources, { nativeTools: false }));
        expect(await BuildPipelineToolDocsAsync(sources, { nativeTools: true }))
            .toBe(BuildPipelineToolDocs(sources, { nativeTools: true }));
        expect(await BuildPipelineToolDocsAsync([])).toBe('');
    });

    it('renders Conversation History docs byte-for-byte identically across nativeTools and history floor combinations', async () => {
        stubTemplate('tpl-conv', CONVERSATION_TOOL_DOCS_TEMPLATE_NAME, 'agent-tool-docs-conversation.template.md');
        const user = { ID: 'u-1', Name: 'Pat' } as UserInfo;

        const mgrNoFloor = new ConversationToolManager();
        mgrNoFloor.Initialize('conv-1', user);
        expect(await mgrNoFloor.GetToolDocumentationAsync(false)).toBe(mgrNoFloor.GetToolDocumentation(false));
        expect(await mgrNoFloor.GetToolDocumentationAsync(true)).toBe(mgrNoFloor.GetToolDocumentation(true));

        const mgrWithFloor = new ConversationToolManager();
        mgrWithFloor.Initialize('conv-1', user, new Date('2026-09-01T12:00:00.000Z'));
        expect(await mgrWithFloor.GetToolDocumentationAsync(false)).toBe(mgrWithFloor.GetToolDocumentation(false));
        expect(await mgrWithFloor.GetToolDocumentationAsync(true)).toBe(mgrWithFloor.GetToolDocumentation(true));
    });

    it('renders Artifact Workspace docs byte-for-byte identically when workspace is enabled', async () => {
        stubTemplate('tpl-artifact', ARTIFACT_TOOL_DOCS_TEMPLATE_NAME, 'agent-tool-docs-artifact-workspace.template.md');
        const mgr = new ArtifactToolManager();
        mgr.Initialize([], { workspaceEnabled: true, contextUser: { ID: 'u-1' } as UserInfo });

        expect(await mgr.GetToolDocumentationAsync()).toBe(mgr.GetToolDocumentation());

        const disabled = new ArtifactToolManager();
        expect(await disabled.GetToolDocumentationAsync()).toBe('');
    });

    it('renders Memory Tools docs byte-for-byte identically when available', async () => {
        stubTemplate('tpl-memory', MEMORY_TOOL_DOCS_TEMPLATE_NAME, 'agent-tool-docs-memory.template.md');
        const mgr = new MemoryToolManager();
        expect(await mgr.GetToolDocumentationAsync()).toBe('');

        mgr.Initialize({
            Enabled: true,
            AgentId: 'agent-1',
            ContextUser: { ID: 'u-1' } as UserInfo,
            Provider: {} as never,
        });
        expect(await mgr.GetToolDocumentationAsync()).toBe(mgr.GetToolDocumentation());
    });

    it('renders dropped skill-activation refused note from metadata template and preserves fallback', async () => {
        const helper = new AgentSkillsHelper();
        const skillId = '55555555-5555-4555-8555-555555555555';
        vi.spyOn(AIEngine.Instance, 'Skills', 'get').mockReturnValue([
            { ID: skillId, Name: 'AdminOps', Status: 'Active' } as never,
        ]);
        const customText = 'CUSTOM REFUSAL: {{ skillNames }} blocked because {{ reason }}.';
        const stored = makeStoredTemplate('tpl-skill-refused', SKILL_ACTIVATION_REFUSED_TEMPLATE_NAME, customText);
        findTemplateSpy = vi.spyOn(TemplateEngineServer.Instance, 'FindTemplate').mockReturnValue(stored);

        const ctx = CreateMockAgentRunContext({
            Depth: 0,
            PromptTurnCount: 2,
            Hooks: {
                LoadConversationSkillIDs: vi.fn(async () => []),
                MergeSkillIDs: (e, p) => helper.MergeSkillIDs(ctx, e, p),
                AvailableSkills: vi.fn(async () => []),
                NotifyDroppedSkillRequests: (ids, p) => helper.NotifyDroppedSkillRequests(ctx, ids, p),
                ActivateRequestedSkills: vi.fn(async () => undefined),
                EnsureTemplateEngineConfigured: vi.fn(async () => undefined),
            },
        });
        const params = {
            agent: { ID: 'a-1', Name: 'LockedBot', AcceptsSkills: 'None' } as MJAIAgentEntityExtended,
            contextUser: { ID: 'u-1' } as UserInfo,
            requestedSkillIDs: [skillId],
            conversationMessages: [],
        } as unknown as ExecuteAgentParams;

        await helper.PreActivateRequestedSkills(ctx, params);

        expect(params.conversationMessages).toHaveLength(1);
        expect(params.conversationMessages![0].content).toBe(
            "CUSTOM REFUSAL: AdminOps blocked because agent 'LockedBot' does not accept skills (AcceptsSkills='None')."
        );
    });

    it('renders the shipped activation-refused template file byte-for-byte identically to the sync fallback', async () => {
        stubTemplate('tpl-skill-refused', SKILL_ACTIVATION_REFUSED_TEMPLATE_NAME, 'agent-skills-activation-refused.template.md');
        const helper = new AgentSkillsHelper();
        const skillId = '66666666-6666-4666-8666-666666666666';
        vi.spyOn(AIEngine.Instance, 'Skills', 'get').mockReturnValue([
            { ID: skillId, Name: 'FinanceOps', Status: 'Active' } as never,
        ]);

        const makeParams = () => ({
            agent: { ID: 'a-1', Name: 'LockedBot', AcceptsSkills: 'None' } as MJAIAgentEntityExtended,
            contextUser: { ID: 'u-1' } as UserInfo,
            requestedSkillIDs: [skillId],
            conversationMessages: [],
        }) as unknown as ExecuteAgentParams;

        const syncParams = makeParams();
        const syncCtx = CreateMockAgentRunContext({ PromptTurnCount: 1 });
        helper.NotifyDroppedSkillRequests(syncCtx, [skillId], syncParams);

        const asyncParams = makeParams();
        const asyncCtx = CreateMockAgentRunContext({
            Depth: 0,
            PromptTurnCount: 1,
            Hooks: {
                LoadConversationSkillIDs: vi.fn(async () => []),
                MergeSkillIDs: (e, p) => helper.MergeSkillIDs(asyncCtx, e, p),
                AvailableSkills: vi.fn(async () => []),
                NotifyDroppedSkillRequests: (ids, p) => helper.NotifyDroppedSkillRequests(asyncCtx, ids, p),
                ActivateRequestedSkills: vi.fn(async () => undefined),
                EnsureTemplateEngineConfigured: vi.fn(async () => undefined),
            },
        });
        await helper.PreActivateRequestedSkills(asyncCtx, asyncParams);

        expect(asyncParams.conversationMessages![0].content).toBe(syncParams.conversationMessages![0].content);
    });

    it('falls back cleanly to built-in wording when TemplateEngineServer has no matching template', async () => {
        findTemplateSpy = vi.spyOn(TemplateEngineServer.Instance, 'FindTemplate').mockReturnValue(undefined as unknown as MJTemplateEntityExtended);
        const sources = ['Run View'];

        expect(await BuildPipelineToolDocsAsync(sources)).toBe(BuildPipelineToolDocs(sources));
    });
});
