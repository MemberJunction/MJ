import { describe, expect, it } from 'vitest';
import {
  BuildMeetAgentCatalog,
  FilterMeetAgentOptions,
  type MeetAgentCatalogAgent,
  type MeetAgentCatalogAgentType,
} from '../lib/meetings/meet-agent-catalog';

const TYPES: MeetAgentCatalogAgentType[] = [
  { ID: 'TYPE-REALTIME', Name: 'Realtime' },
  { ID: 'type-loop', Name: 'Loop' },
];

const agent = (ID: string, Name: string, over: Partial<MeetAgentCatalogAgent> = {}): MeetAgentCatalogAgent => ({
  ID,
  Name,
  Description: null,
  Status: 'Active',
  TypeID: 'type-loop',
  ...over,
});

describe('BuildMeetAgentCatalog', () => {
  it('picks the active Realtime agent as the co-agent (the AgentID every room start needs), matching type ids case-insensitively', () => {
    const catalog = BuildMeetAgentCatalog(
      [agent('co-1', 'Realtime Co-Agent', { TypeID: 'type-realtime' }), agent('sage', 'Sage')],
      TYPES,
    );
    expect(catalog.CoAgentID).toBe('co-1');
  });

  it('offers every active non-Realtime agent as a target, sorted by name, with its description', () => {
    const catalog = BuildMeetAgentCatalog(
      [
        agent('co-1', 'Realtime Co-Agent', { TypeID: 'TYPE-REALTIME' }),
        agent('z', 'Zeta', { Description: 'Last one' }),
        agent('a', 'Alpha'),
        agent('off', 'Disabled one', { Status: 'Disabled' }),
      ],
      TYPES,
    );
    expect(catalog.Targets).toEqual([
      { ID: 'a', Name: 'Alpha', Description: null },
      { ID: 'z', Name: 'Zeta', Description: 'Last one' },
    ]);
  });

  it('ignores an inactive Realtime agent and reports no co-agent when none is active', () => {
    const catalog = BuildMeetAgentCatalog([agent('co-1', 'Realtime', { TypeID: 'TYPE-REALTIME', Status: 'Disabled' })], TYPES);
    expect(catalog.CoAgentID).toBeNull();
    expect(catalog.Targets).toEqual([]);
  });

  it('treats every agent as a target when no Realtime agent type exists', () => {
    const catalog = BuildMeetAgentCatalog([agent('a', 'Alpha')], [{ ID: 'type-loop', Name: 'Loop' }]);
    expect(catalog.CoAgentID).toBeNull();
    expect(catalog.Targets.map((t) => t.ID)).toEqual(['a']);
  });
});

describe('FilterMeetAgentOptions', () => {
  const options = [
    { ID: '1', Name: 'Sage', Description: 'General assistant' },
    { ID: '2', Name: 'Writing Coach', Description: 'Helps with prose' },
    { ID: '3', Name: 'Data Analyst', Description: null },
  ];

  it('returns every option for a blank query', () => {
    expect(FilterMeetAgentOptions(options, '  ')).toHaveLength(3);
    expect(FilterMeetAgentOptions(options, null)).toHaveLength(3);
  });

  it('matches the name or the description, case-insensitively', () => {
    expect(FilterMeetAgentOptions(options, 'COACH').map((o) => o.ID)).toEqual(['2']);
    expect(FilterMeetAgentOptions(options, 'assistant').map((o) => o.ID)).toEqual(['1']);
    expect(FilterMeetAgentOptions(options, 'nothing like it')).toEqual([]);
  });
});
