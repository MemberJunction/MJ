import { describe, it, expect } from 'vitest';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import {
  BuildPolicyDraftFromEntity,
  CreateDefaultPolicyDraft,
} from '../chief-of-staff-agent-context';

describe('My Agents Governance Policy Draft — ProjectScopeMode', () => {
  it('defaults ProjectScopeMode to All and ProjectScopeProjectIDs to empty array for any agent', () => {
    const draft = CreateDefaultPolicyDraft('Sage');
    expect(draft.ProjectScopeMode).toBe('All');
    expect(draft.ProjectScopeProjectIDs).toEqual([]);
  });

  it('preserves entity ProjectScopeMode (Include / Exclude / All) when building a draft', () => {
    const entity = {
      DisplayNameOverride: 'My Sage',
      Status: 'Active',
      OnboardingStatus: 'Completed',
      CoordinationMode: 'Coordinator',
      DefaultDataAccessMode: 'UserCeiling',
      EmailChannelMode: 'DraftOnly',
      CalendarChannelMode: 'ProposeWithApproval',
      PhoneChannelMode: 'Disabled',
      MessagingChannelMode: 'Enabled',
      AllowInterAgentCoordination: true,
      RequireApprovalForExternalComms: true,
      RequireApprovalForFinancials: true,
      RequireApprovalForDestructiveActions: true,
      AutoApproveAmountThreshold: 0,
      InstructionsOverride: 'Focus on Q1 priorities.',
      ProjectScopeMode: 'Include',
      Settings: null,
      SettingsObject: null,
    } as unknown as MJAIAgentUserPolicyEntity;

    const draft = BuildPolicyDraftFromEntity(entity, 'Sage');
    expect(draft.ProjectScopeMode).toBe('Include');
    expect(draft.DisplayNameOverride).toBe('My Sage');
  });
});
