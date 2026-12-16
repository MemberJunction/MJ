import { describe, expect, it } from 'vitest';
import {
  BuildMeetAgentCatalog,
  FilterMeetAgentOptions,
  IsAgentModelOverrideAllowed,
  ResolveAgentDefaultModelId,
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
      { ID: 'a', Name: 'Alpha', Description: null, AllowModelOverride: true, DefaultModelId: null },
      { ID: 'z', Name: 'Zeta', Description: 'Last one', AllowModelOverride: true, DefaultModelId: null },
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

describe('AllowModelOverride', () => {
  const OFF = JSON.stringify({ realtime: { allowUserModelOverride: false } });
  const ON = JSON.stringify({ realtime: { allowUserModelOverride: true } });

  it('defaults to allowed when no layer declares a policy', () => {
    expect(IsAgentModelOverrideAllowed(null, undefined, '')).toBe(true);
    expect(IsAgentModelOverrideAllowed('{}', '{"realtime":{}}', '{"other":1}')).toBe(true);
  });

  it('treats malformed JSON and non-boolean values as no policy', () => {
    expect(IsAgentModelOverrideAllowed('{not json', null, null)).toBe(true);
    expect(IsAgentModelOverrideAllowed(null, '{"realtime":{"allowUserModelOverride":"false"}}', null)).toBe(true);
    expect(IsAgentModelOverrideAllowed(null, '{"realtime":[1]}', '[]')).toBe(true);
  });

  it('turns the picker off when any layer says false and no higher layer turns it back on', () => {
    expect(IsAgentModelOverrideAllowed(OFF, null, null)).toBe(false);
    expect(IsAgentModelOverrideAllowed(null, OFF, null)).toBe(false);
    expect(IsAgentModelOverrideAllowed(null, null, OFF)).toBe(false);
    expect(IsAgentModelOverrideAllowed(ON, null, OFF)).toBe(false);
  });

  it('lets a higher layer re-allow what a lower layer turned off (server merge precedence)', () => {
    expect(IsAgentModelOverrideAllowed(OFF, null, ON)).toBe(true);
    expect(IsAgentModelOverrideAllowed(OFF, ON, null)).toBe(true);
  });

  it('populates each target from the Realtime type default, the co-agent and the target layers', () => {
    const catalog = BuildMeetAgentCatalog(
      [
        agent('co-1', 'Realtime Co-Agent', { TypeID: 'TYPE-REALTIME', TypeConfiguration: null }),
        agent('locked', 'Locked', { TypeConfiguration: OFF }),
        agent('open', 'Open'),
      ],
      TYPES,
    );
    expect(catalog.Targets.find((t) => t.ID === 'locked')?.AllowModelOverride).toBe(false);
    expect(catalog.Targets.find((t) => t.ID === 'open')?.AllowModelOverride).toBe(true);

    const typeLocked = BuildMeetAgentCatalog(
      [agent('co-1', 'Realtime Co-Agent', { TypeID: 'TYPE-REALTIME' }), agent('open', 'Open'), agent('reopened', 'Reopened', { TypeConfiguration: ON })],
      [{ ID: 'TYPE-REALTIME', Name: 'Realtime', DefaultConfiguration: OFF }],
    );
    expect(typeLocked.Targets.find((t) => t.ID === 'open')?.AllowModelOverride).toBe(false);
    expect(typeLocked.Targets.find((t) => t.ID === 'reopened')?.AllowModelOverride).toBe(true);

    const coAgentLocked = BuildMeetAgentCatalog([agent('co-1', 'Co', { TypeID: 'TYPE-REALTIME', TypeConfiguration: OFF }), agent('open', 'Open')], TYPES);
    expect(coAgentLocked.Targets[0].AllowModelOverride).toBe(false);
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

describe('ResolveAgentDefaultModelId', () => {
  it('is null when no layer declares a Realtime model (absent, blank or malformed JSON)', () => {
    expect(ResolveAgentDefaultModelId(null, undefined, '')).toBeNull();
    expect(ResolveAgentDefaultModelId('{not json', '{"realtime":{}}', '{"realtime":{"modelID":"  "}}')).toBeNull();
  });

  it('reads realtime.modelID, else realtime.modelPreference, and lets a later layer win', () => {
    expect(ResolveAgentDefaultModelId('{"realtime":{"modelPreference":"Type Model"}}', null, null)).toBe('Type Model');
    expect(ResolveAgentDefaultModelId('{"realtime":{"modelPreference":"Type Model"}}', '{"realtime":{"modelID":"co-model"}}', null)).toBe('co-model');
    expect(ResolveAgentDefaultModelId(null, '{"realtime":{"modelID":"co-model"}}', '{"realtime":{"modelID":" target-model "}}')).toBe('target-model');
  });

  it("sets each catalog target's DefaultModelId from the merged layers", () => {
    const catalog = BuildMeetAgentCatalog(
      [agent('co-1', 'Realtime Co-Agent', { TypeID: 'TYPE-REALTIME' }), agent('a', 'Alpha', { TypeConfiguration: '{"realtime":{"modelID":"model-a"}}' })],
      TYPES,
    );
    expect(catalog.Targets[0].DefaultModelId).toBe('model-a');
  });
});
