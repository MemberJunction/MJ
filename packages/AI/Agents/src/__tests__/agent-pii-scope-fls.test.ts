import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, FieldSecurityError, UserInfo } from '@memberjunction/core';
import { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AgentPromptExecutionScope, AgentPromptPIIScope, DelegatedPIIScope } from '../helpers/AgentPIIScope.js';

function createRestrictedAgent(id: string, redactionModeId: string | null): MJAIAgentEntityExtended {
    const entityInfo = new EntityInfo({
        ID: 'cdb135cc-6d3c-480b-90ae-25b7805f82c1',
        Name: 'MJ: AI Agents',
        EnableFieldLevelSecurity: true,
        Fields: [
            { ID: 'f-id', EntityID: 'cdb135cc-6d3c-480b-90ae-25b7805f82c1', Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: [] },
            { ID: 'f-name', EntityID: 'cdb135cc-6d3c-480b-90ae-25b7805f82c1', Sequence: 2, Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, EntityFieldPermissions: [{ RoleID: 'role-ui', ReadAccess: 'Allow', UpdateAccess: 'Allow', CreateAccess: 'Allow' }] },
            // RedactionModeID intentionally has no EntityFieldPermission rows — denied on FLS-enabled entity.
            { ID: 'f-rm', EntityID: 'cdb135cc-6d3c-480b-90ae-25b7805f82c1', Sequence: 113, Name: 'RedactionModeID', Type: 'uniqueidentifier', IsPrimaryKey: false, EntityFieldPermissions: [] },
        ],
    });
    const user = new UserInfo(undefined, {
        ID: 'user-restricted',
        Name: 'Claire Dubois',
        UserRoles: [{ UserID: 'user-restricted', RoleID: 'role-ui', Role: 'UI' }],
    });
    const entity = new MJAIAgentEntityExtended(entityInfo);
    entity.ContextCurrentUser = user;
    // Populate backing raw row as if loaded prior to FLS narrowing
    Reflect.set(entity, '_raw', { ID: id, Name: 'Sage', RedactionModeID: redactionModeId });
    return entity;
}

describe('AgentPIIScope Field-Level Security handling', () => {
    afterEach(() => vi.restoreAllMocks());

    it('does not throw FieldSecurityError when RedactionModeID is FLS-denied on an agent entity', () => {
        const agent = createRestrictedAgent('agent-sage', 'mode-strict');
        // Reproduce the exact FieldSecurityError when reading RedactionModeID directly
        expect(() => agent.RedactionModeID).toThrow(FieldSecurityError);

        vi.spyOn(AIEngine.Instance, 'GetEffectiveAgentPrompts').mockReturnValue([]);
        vi.spyOn(AIEngine.Instance, 'GetAgentByID').mockReturnValue(undefined);

        const scope = AgentPromptPIIScope({ agent }, 'run-1');
        expect(scope.agentId).toBe('agent-sage');
        expect(scope.agent).toEqual({ RedactionModeID: undefined });

        const execScope = AgentPromptExecutionScope({ agent, conversationMessages: [] }, 'run-1');
        expect(execScope.agent).toEqual({ RedactionModeID: undefined });

        const child = createRestrictedAgent('agent-child', null);
        expect(() => DelegatedPIIScope({ agent }, child, undefined, 'run-1')).not.toThrow();
    });

    it('falls back to the server-readable AIEngine agent record when the passed agent denies RedactionModeID', () => {
        const restrictedAgent = createRestrictedAgent('agent-sage', 'mode-strict');
        expect(() => restrictedAgent.RedactionModeID).toThrow(FieldSecurityError);

        const serverAgent = { ID: 'agent-sage', RedactionModeID: 'mode-strict' } as MJAIAgentEntityExtended;
        vi.spyOn(AIEngine.Instance, 'GetEffectiveAgentPrompts').mockReturnValue([]);
        vi.spyOn(AIEngine.Instance, 'GetAgentByID').mockImplementation((id: string) =>
            id === 'agent-sage' ? serverAgent : undefined
        );

        const scope = AgentPromptPIIScope({ agent: restrictedAgent }, 'run-1');
        expect(scope.agent).toEqual({ RedactionModeID: 'mode-strict' });

        const child = createRestrictedAgent('agent-child', null);
        const delegated = DelegatedPIIScope({ agent: restrictedAgent }, child, undefined, 'run-1');
        expect(delegated.piiPolicy).toEqual({ RedactionModeID: 'mode-strict' });
    });
});
