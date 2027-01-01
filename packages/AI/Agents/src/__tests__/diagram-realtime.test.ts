import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BaseRealtimeChannelServer } from '@memberjunction/ai';
import { MJGlobal } from '@memberjunction/global';
import {
    ExtractDiagramPresenceTargets,
    IsDiagramPresenceStale,
    IsServerOwnedPresenceClientId,
    SERVER_AGENT_PRESENCE_MIN_CLIENT_ID,
    type CollaboratorPresence,
} from '@memberjunction/artifacts-core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { ExecuteAgentResult } from '@memberjunction/ai-core-plus';
import { ArtifactWorkspaceChannelServer, LoadArtifactWorkspaceChannelServer } from '../realtime/artifact-workspace-channel-server.js';
import {
    CollectDelegatedRunArtifacts,
    CollectDelegatedRunArtifactsSafely,
    ExtractDirectActionArtifacts,
} from '../realtime/realtime-artifact-helpers.js';
import { BuildInteractiveSurfaceFraming } from '../realtime/realtime-tool-broker.js';

LoadArtifactWorkspaceChannelServer();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

describe('PR1-S41 Diagram Builder skill, channel registration, realtime attribution & presence (§4.4)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('installs the Diagram Builder skill metadata with permanent UUID, template instructions, and Agent Manager routing', () => {
        const skillPath = path.join(REPO_ROOT, 'metadata/ai-skills/.diagram-builder-skill.json');
        const templatePath = path.join(REPO_ROOT, 'metadata/ai-skills/templates/diagram-builder.skill.md');
        expect(fs.existsSync(skillPath)).toBe(true);
        expect(fs.existsSync(templatePath)).toBe(true);

        const skillRecords = JSON.parse(fs.readFileSync(skillPath, 'utf8')) as Array<{
            fields: Record<string, unknown>;
            primaryKey: { ID: string };
            sync?: unknown;
        }>;
        expect(skillRecords).toHaveLength(1);
        const skill = skillRecords[0]!;
        expect(skill.fields.Name).toBe('Diagram Builder');
        expect(skill.fields.Status).toBe('Active');
        expect(skill.fields.ActivationMode).toBe('Auto');
        expect(skill.fields.Category).toBe('Documents');
        expect(skill.fields.IconClass).toBe('fa-solid fa-shapes');
        expect(skill.fields.CreatedByUserID).toBe('@lookup:MJ: Users.Name=System');
        expect(skill.fields.Instructions).toBe('@file:templates/diagram-builder.skill.md');
        expect(skill.primaryKey.ID).toMatch(/^[0-9A-F-]{36}$/i);
        // `sync` is populated by `mj sync push` writeback during release preparation.
        if (skill.sync !== undefined) {
            expect(skill.sync).toEqual(expect.objectContaining({ checksum: expect.any(String), lastModified: expect.any(String) }));
        }

        const instructions = fs.readFileSync(templatePath, 'utf8');
        expect(instructions).toContain('get_diagram_summary');
        expect(instructions).toContain('apply_brand_kit');
        expect(instructions).toContain('batch');
        expect(instructions).toContain('PNG_BROWSER_ONLY');
        expect(instructions).toContain('Agent Manager');
    });

    it('verifies ArtifactWorkspace channel registration and realtime interactive framing includes Diagram & Workflow anchors', () => {
        const channelMetaPath = path.join(REPO_ROOT, 'metadata/ai-agent-channels/.ai-agent-channels.json');
        const channelMeta = fs.readFileSync(channelMetaPath, 'utf8');
        expect(channelMeta).toContain('ArtifactWorkspace');
        expect(channelMeta).toContain('ArtifactWorkspaceChannelServer');
        expect(channelMeta).toContain('RealtimeArtifactWorkspaceChannel');

        const registered = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseRealtimeChannelServer);
        expect(registered.some((r) => r.Key === 'ArtifactWorkspaceChannelServer')).toBe(true);

        const interactiveClause = BuildInteractiveSurfaceFraming([
            { Name: 'ContextTool', Description: 'App control', Parameters: {} },
        ]);
        expect(interactiveClause).toContain('Diagram');
        expect(interactiveClause).toContain('Workflow');
        expect(interactiveClause).toContain('pageId');
        expect(interactiveClause).toContain('elementKind');

        const templateInteractive = fs.readFileSync(
            path.join(REPO_ROOT, 'metadata/prompts/templates/realtime/co-agent-interactive-surface-framing.template.md'),
            'utf8',
        );
        const templateConv = fs.readFileSync(
            path.join(REPO_ROOT, 'metadata/prompts/templates/realtime/co-agent-conversation-artifacts-framing.template.md'),
            'utf8',
        );
        expect(templateInteractive).toContain('Diagram');
        expect(templateInteractive).toContain('pageId');
        expect(templateConv).toContain('Diagram');
        expect(templateConv).toContain('Workflow');
        expect(templateConv).toContain('pageId');
    });

    it('attributes direct voice/Loop actions and delegated runs for Diagram and Workflow with fallback DriverClass', async () => {
        const directDiagram = ExtractDirectActionArtifacts('Create Governed Artifact', true, [
            { Name: 'ArtifactID', Value: '11111111-1111-4111-8111-111111111111', Type: 'Output' },
            { Name: 'VersionID', Value: '22222222-2222-4222-8222-222222222222', Type: 'Output' },
            { Name: 'ArtifactName', Value: 'ICF Cup Judging Architecture', Type: 'Output' },
            { Name: 'ArtifactTypeName', Value: 'Diagram', Type: 'Output' },
        ]);
        expect(directDiagram).toEqual([
            {
                ArtifactID: '11111111-1111-4111-8111-111111111111',
                ArtifactVersionID: '22222222-2222-4222-8222-222222222222',
                Name: 'ICF Cup Judging Architecture',
                ArtifactTypeName: 'Diagram',
                DriverClass: 'DiagramArtifactViewerPlugin',
            },
        ]);

        // Read-only inspection action never emits workspace adoption artifacts
        expect(
            ExtractDirectActionArtifacts('Inspect Governed Artifact', true, [
                { Name: 'ArtifactID', Value: '11111111-1111-4111-8111-111111111111', Type: 'Output' },
                { Name: 'ArtifactTypeName', Value: 'Diagram', Type: 'Output' },
            ]),
        ).toBeUndefined();

        const delegatedResult = {
            success: true,
            touchedArtifacts: [
                {
                    ArtifactID: '33333333-3333-4333-8333-333333333333',
                    ArtifactVersionID: '44444444-4444-4444-8444-444444444444',
                    Name: 'ICF Member Renewal Flow',
                    ArtifactTypeName: 'Workflow',
                },
            ],
        } as unknown as ExecuteAgentResult;

        const delegated = await CollectDelegatedRunArtifacts({
            Result: delegatedResult,
            ContextUser: { ID: 'user-1', Name: 'Claire Dubois' } as UserInfo,
            Provider: {} as IMetadataProvider,
        });
        expect(delegated).toEqual([
            {
                ArtifactID: '33333333-3333-4333-8333-333333333333',
                ArtifactVersionID: '44444444-4444-4444-8444-444444444444',
                Name: 'ICF Member Renewal Flow',
                ArtifactTypeName: 'Workflow',
                DriverClass: 'WorkflowArtifactViewerPlugin',
            },
        ]);

        // Failed delegated run still surfaces touchedArtifacts safely via CollectDelegatedRunArtifactsSafely
        const failedDelegated = await CollectDelegatedRunArtifactsSafely({
            Result: { ...delegatedResult, success: false } as unknown as ExecuteAgentResult,
            ContextUser: { ID: 'user-1', Name: 'Claire Dubois' } as UserInfo,
            Provider: {} as IMetadataProvider,
            logLabel: 'diagram-test',
        });
        expect(failedDelegated).toHaveLength(1);
        expect(failedDelegated![0].DriverClass).toBe('WorkflowArtifactViewerPlugin');
    });

    it('tracks server-owned agent presence phases (enter -> working -> settled -> exit) and expires stale cursors on cleanup', () => {
        const now = 1_700_000_000_000;
        const agentClientId = SERVER_AGENT_PRESENCE_MIN_CLIENT_ID + 7;
        expect(IsServerOwnedPresenceClientId(agentClientId)).toBe(true);
        expect(IsServerOwnedPresenceClientId(42)).toBe(false);

        const workingEntry: CollaboratorPresence = {
            ClientID: agentClientId,
            UserID: 'agent-sage',
            Name: 'Sage',
            Color: '#0284c7',
            CanEdit: true,
            IsAgent: true,
            AgentName: 'Sage',
            ActingForUserName: 'Claire Dubois',
            AgentPhase: 'working',
            ToolName: 'add_node',
            ActionSummary: 'Adding Jury Calibration step',
            AgentLocation: { Domain: 'diagram', PageID: 'page-1', ElementID: 'node-2' },
            DiagramPreview: { PageID: 'page-1', Cursor: { X: 240, Y: 180 }, TimestampMs: now - 1000 },
        };
        const exitedEntry: CollaboratorPresence = {
            ...workingEntry,
            ClientID: agentClientId + 1,
            AgentPhase: 'exit',
        };
        const staleEntry: CollaboratorPresence = {
            ...workingEntry,
            ClientID: agentClientId + 2,
            DiagramPreview: { PageID: 'page-1', Cursor: { X: 240, Y: 180 }, TimestampMs: now - 120_000 },
        };

        expect(IsDiagramPresenceStale(workingEntry, now)).toBe(false);
        expect(IsDiagramPresenceStale(exitedEntry, now)).toBe(true);
        expect(IsDiagramPresenceStale(staleEntry, now)).toBe(true);

        const activeTargets = ExtractDiagramPresenceTargets([workingEntry, exitedEntry, staleEntry], {
            ActivePageID: 'page-1',
            NowMs: now,
        });
        expect(activeTargets).toHaveLength(1);
        expect(activeTargets[0].DisplayName).toBe('Sage');
        expect(activeTargets[0].ActingForUserName).toBe('Claire Dubois');
        expect(activeTargets[0].ElementID).toBe('node-2');
    });
});
