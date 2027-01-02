import { describe, it, expect } from 'vitest';
import {
  ClassifyProjectEntitySection,
  IntersectProjectPolicyScopes,
  IsProjectAllowedByPolicyScope,
  ProjectPolicyScope,
} from '../engines/projects';

describe('ProjectHubEngine policy scope & classification helpers', () => {
  it('classifies first-class entities to their core sections and unknown entities to other', () => {
    expect(ClassifyProjectEntitySection('MJ: Artifacts')).toBe('docs');
    expect(ClassifyProjectEntitySection('MJ: Conversations')).toBe('chats');
    expect(ClassifyProjectEntitySection('MJ: User Views')).toBe('views-queries');
    expect(ClassifyProjectEntitySection('MJ: Queries')).toBe('views-queries');
    expect(ClassifyProjectEntitySection('MJ: Inbox Threads')).toBe('inbox');
    expect(ClassifyProjectEntitySection('MJ: Meetings')).toBe('meetings');
    expect(ClassifyProjectEntitySection('MJ: Notetaker Sessions')).toBe('meetings');
    expect(ClassifyProjectEntitySection('MJ_BizApps_Tasks: Tasks')).toBe('other');
    expect(ClassifyProjectEntitySection('CRM: Deals')).toBe('other');
  });

  it('evaluates All, Include, and Exclude scopes case-insensitively on UUIDs', () => {
    const p1 = 'A1111111-1111-4111-8111-111111111111';
    const p2 = 'B2222222-2222-4222-8222-222222222222';
    const p3 = 'C3333333-3333-4333-8333-333333333333';

    expect(IsProjectAllowedByPolicyScope({ Mode: 'All', ProjectIDs: [] }, p1)).toBe(true);
    expect(IsProjectAllowedByPolicyScope({ Mode: 'Include', ProjectIDs: [p1.toLowerCase()] }, p1)).toBe(true);
    expect(IsProjectAllowedByPolicyScope({ Mode: 'Include', ProjectIDs: [p1] }, p2)).toBe(false);
    expect(IsProjectAllowedByPolicyScope({ Mode: 'Exclude', ProjectIDs: [p2.toLowerCase()] }, p2)).toBe(false);
    expect(IsProjectAllowedByPolicyScope({ Mode: 'Exclude', ProjectIDs: [p2] }, p3)).toBe(true);
  });

  it('intersects ancestor and child agent project scopes via strictest lattice meet', () => {
    const p1 = 'A1111111-1111-4111-8111-111111111111';
    const p2 = 'B2222222-2222-4222-8222-222222222222';
    const p3 = 'C3333333-3333-4333-8333-333333333333';

    const allScope: ProjectPolicyScope = { Mode: 'All', ProjectIDs: [] };
    const inc12: ProjectPolicyScope = { Mode: 'Include', ProjectIDs: [p1, p2] };
    const inc23: ProjectPolicyScope = { Mode: 'Include', ProjectIDs: [p2.toLowerCase(), p3] };
    const exc2: ProjectPolicyScope = { Mode: 'Exclude', ProjectIDs: [p2] };
    const exc3: ProjectPolicyScope = { Mode: 'Exclude', ProjectIDs: [p3] };

    expect(IntersectProjectPolicyScopes([allScope, inc12]).Mode).toBe('Include');
    expect(IntersectProjectPolicyScopes([allScope, inc12]).ProjectIDs).toHaveLength(2);

    const incMeet = IntersectProjectPolicyScopes([inc12, inc23]);
    expect(incMeet.Mode).toBe('Include');
    expect(incMeet.ProjectIDs).toHaveLength(1);
    expect(IsProjectAllowedByPolicyScope(incMeet, p2)).toBe(true);
    expect(IsProjectAllowedByPolicyScope(incMeet, p1)).toBe(false);

    const excMeet = IntersectProjectPolicyScopes([exc2, exc3]);
    expect(excMeet.Mode).toBe('Exclude');
    expect(IsProjectAllowedByPolicyScope(excMeet, p1)).toBe(true);
    expect(IsProjectAllowedByPolicyScope(excMeet, p2)).toBe(false);
    expect(IsProjectAllowedByPolicyScope(excMeet, p3)).toBe(false);

    const mixedMeet = IntersectProjectPolicyScopes([inc12, exc2]);
    expect(mixedMeet.Mode).toBe('Include');
    expect(IsProjectAllowedByPolicyScope(mixedMeet, p1)).toBe(true);
    expect(IsProjectAllowedByPolicyScope(mixedMeet, p2)).toBe(false);
  });

  it('fails closed on invalid or unknown ProjectScopeMode values', () => {
    const p1 = 'A1111111-1111-4111-8111-111111111111';
    const bogus = { Mode: 'UnknownMode' as unknown as ProjectPolicyScope['Mode'], ProjectIDs: [p1] };
    expect(IsProjectAllowedByPolicyScope(bogus, p1)).toBe(false);
    const intersected = IntersectProjectPolicyScopes([{ Mode: 'All', ProjectIDs: [] }, bogus]);
    expect(intersected).toEqual({ Mode: 'Include', ProjectIDs: [] });
  });
});
