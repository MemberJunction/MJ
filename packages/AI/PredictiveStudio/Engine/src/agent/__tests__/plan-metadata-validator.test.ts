/**
 * A3 attacks 1 and 7: `PlanMetadataValidator.Validate` resolves every name a plan presents against the passed provider's
 * metadata, and the control path never presents a plan with an unresolved name — after two failed repairs the session
 * ends `decline-unresolved-reference`, listing the names.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EntityInfo, QueryInfo, UserInfo } from '@memberjunction/core';
import { EntitiesOnlyProvider } from '@memberjunction/unit-testing';
import type { ModelingPlanSpec, UnresolvedReference } from '@memberjunction/predictive-studio-core';

import { PlanMetadataValidator } from '../plan-metadata-validator';
import { AgentControlPath, type AgentControlFacts } from '../control-path';

/** The W1-signal membership-year entity, as the truth suite loads it (the names a real plan uses). */
const YEARS_ENTITY = new EntityInfo({
  ID: '6A1D2E3F-0000-4000-8000-0000000A3001', Name: 'PS Truth W1 Membership Years', SchemaName: 'pstruth', BaseTable: 'W1_MembershipYear',
  BaseView: 'vwW1_MembershipYears', Description: 'One row per person and membership year.',
  Fields: [
    { ID: '6A1D2E3F-0000-4000-8000-0000000A3101', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
    { ID: '6A1D2E3F-0000-4000-8000-0000000A3102', Name: 'PersonID', Type: 'uniqueidentifier', Sequence: 2 },
    { ID: '6A1D2E3F-0000-4000-8000-0000000A3103', Name: 'StartDate', Type: 'date', Sequence: 3 },
    { ID: '6A1D2E3F-0000-4000-8000-0000000A3104', Name: 'EventsAttended', Type: 'int', Sequence: 4 },
    { ID: '6A1D2E3F-0000-4000-8000-0000000A3105', Name: 'Region', Type: 'nvarchar', Length: 100, Sequence: 5 },
    { ID: '6A1D2E3F-0000-4000-8000-0000000A3106', Name: 'Renewed', Type: 'bit', Sequence: 6 },
  ],
});

/** A real query the plan may name as a source. */
const QUERY = new QueryInfo({ ID: '6A1D2E3F-0000-4000-8000-0000000A3201', Name: 'PS Truth: Events per Year', Status: 'Approved' });

/** A provider that knows only the entity and the query above. */
function ValidatorProvider(): EntitiesOnlyProvider {
  const provider = new EntitiesOnlyProvider([YEARS_ENTITY], new UserInfo(null, { ID: '6A1D2E3F-0000-4000-8000-0000000A3301', Name: 'tester', Type: 'Owner' }));
  Object.defineProperty(provider, 'Queries', { get: () => [QUERY] });
  return provider;
}

/** A plan of real names: every entity, field and query resolves. */
function RealPlan(): ModelingPlanSpec {
  return {
    Goal: 'Predict who renews',
    TargetDefinition: { EntityName: 'PS Truth W1 Membership Years', TargetVariable: 'Renewed', ProblemType: 'classification', SuccessMetric: 'AUC' },
    CandidateSources: [
      { Kind: 'Entity', Ref: 'PS Truth W1 Membership Years', Why: 'the rows' },
      { Kind: 'Query', Ref: 'PS Truth: Events per Year', Why: 'events' },
    ],
    CandidateFeatures: [
      { Name: 'EventsAttended', SourceRef: 'PS Truth W1 Membership Years', Kind: 'numeric', Why: 'engagement' },
      { Name: 'Region', SourceRef: 'PS Truth W1 Membership Years', Kind: 'categorical', Why: 'region' },
    ],
    LeakageNotes: [{ Field: 'PersonID', Risk: 'identifier', Action: 'exclude' }],
    ProposedExperiments: [{ Label: 'lr', AlgorithmName: 'logistic_regression', FeatureSet: ['EventsAttended', 'Region'], Rationale: 'r', Priority: 1 }],
    ValidationStrategy: { Strategy: 'holdout', LockedHoldoutFraction: 0.2 },
    ProposedBudget: {},
  };
}

/** The assessment's invented plan: an entity and three columns that do not exist. */
function InventedPlan(): ModelingPlanSpec {
  return {
    Goal: 'Predict lapse',
    TargetDefinition: { EntityName: 'Members', TargetVariable: 'LapsedInSubsequentYear', ProblemType: 'classification', SuccessMetric: 'AUC' },
    CandidateSources: [],
    CandidateFeatures: [
      { Name: 'TenureYears', SourceRef: 'Members', Kind: 'numeric', Why: 'tenure' },
      { Name: 'PlanTier', SourceRef: 'Members', Kind: 'categorical', Why: 'tier' },
    ],
    LeakageNotes: [],
    ProposedExperiments: [{ Label: 'lr', AlgorithmName: 'logistic_regression', FeatureSet: ['TenureYears', 'PlanTier'], Rationale: 'r', Priority: 1 }],
    ValidationStrategy: { Strategy: 'holdout', LockedHoldoutFraction: 0.2 },
    ProposedBudget: {},
  };
}

describe('A3 attack 1: PlanMetadataValidator.Validate resolves every name against the passed provider', () => {
  it("the assessment's invented names → four UnresolvedReferences (Members, LapsedInSubsequentYear, TenureYears, PlanTier)", () => {
    const refs = PlanMetadataValidator.Validate(InventedPlan(), ValidatorProvider());
    expect(refs.map((r) => [r.kind, r.name])).toEqual([
      ['entity', 'Members'],
      ['field', 'LapsedInSubsequentYear'],
      ['field', 'TenureYears'],
      ['field', 'PlanTier'],
    ]);
    expect(refs.map((r) => r.path)).toEqual(['TargetDefinition.EntityName', 'TargetDefinition.TargetVariable', 'CandidateFeatures[0].Name', 'CandidateFeatures[1].Name']);
  });

  it('a plan of real names → []', () => {
    expect(PlanMetadataValidator.Validate(RealPlan(), ValidatorProvider())).toEqual([]);
  });

  it('an unknown query, a leakage field and an experiment feature not in the plan are each unresolved', () => {
    const plan = RealPlan();
    plan.CandidateSources.push({ Kind: 'Query', Ref: 'No Such Query', Why: 'x' });
    plan.LeakageNotes.push({ Field: 'CancelledFlag', Risk: 'leak', Action: 'exclude' });
    plan.ProposedExperiments[0].FeatureSet.push('NotAFeature');
    const refs: UnresolvedReference[] = PlanMetadataValidator.Validate(plan, ValidatorProvider());
    expect(refs.map((r) => [r.kind, r.name, r.path])).toEqual([
      ['query', 'No Such Query', 'CandidateSources[2].Ref'],
      ['field', 'CancelledFlag', 'LeakageNotes[1].Field'],
      ['field', 'NotAFeature', 'ProposedExperiments[0].FeatureSet[2]'],
    ]);
  });

  it('a qualified Entity.Field leakage note resolves when its entity has the field (found at runtime, 2026-11-27)', () => {
    const plan = RealPlan();
    plan.LeakageNotes.push({ Field: 'PS Truth W1 Membership Years.Region', Risk: 'r', Action: 'exclude' }, { Field: 'PS Truth W1 Membership Years.NoSuchColumn', Risk: 'r', Action: 'exclude' });
    expect(PlanMetadataValidator.Validate(plan, ValidatorProvider()).map((r) => r.name)).toEqual(['PS Truth W1 Membership Years.NoSuchColumn']);
  });

  it("a unit draft's grain entity and columns are resolved too", () => {
    const plan: ModelingPlanSpec = {
      ...RealPlan(),
      UnitDraft: {
        Name: 'u', Description: null,
        UnitRows: { kind: 'grain', grainEntity: 'PS Truth W1 Membership Years', decisionDate: { kind: 'column', column: 'RenewalDate' }, filter: [] },
        LabelRule: { kind: 'column', column: 'Renewed' }, LabelWindowDays: 30, LabelGapDays: 0,
        TaskType: { kind: 'binary', classOrder: ['0', '1'], adverseIndex: 0 },
        Censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'now' } },
        ChangeHistoryPolicy: { onUncoveredRow: 'exclude-and-count', externalSourceRows: 'ineligible' },
        GroupKey: null, TemporalSpec: null, DecisionSpec: { action: 'a', actorRole: 'r', capacityPerPeriod: null, period: 'year' }, IncumbentHeuristic: { kind: 'none' },
      },
    };
    expect(PlanMetadataValidator.Validate(plan, ValidatorProvider()).map((r) => [r.kind, r.name, r.path])).toEqual([
      ['field', 'RenewalDate', 'UnitDraft.UnitRows.decisionDate.column'],
    ]);
  });

  it('Task 14b: a column-is-set / column-equals label names its column, checked like a column label', () => {
    const base = RealPlan();
    for (const rule of [{ kind: 'column-is-set', column: 'NoSuchColumn' }, { kind: 'column-equals', column: 'NoSuchColumn', values: ['x'] }] as const) {
      const plan: ModelingPlanSpec = {
        ...base,
        UnitDraft: {
          Name: 'u', Description: null,
          UnitRows: { kind: 'grain', grainEntity: 'PS Truth W1 Membership Years', decisionDate: { kind: 'fixed', date: '2026-01-01' }, filter: [] },
          LabelRule: rule, LabelWindowDays: 1, LabelGapDays: 0,
          TaskType: { kind: 'binary', classOrder: ['0', '1'], adverseIndex: 1 },
          Censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'now' } },
          ChangeHistoryPolicy: { onUncoveredRow: 'exclude-and-count', externalSourceRows: 'ineligible' },
          GroupKey: null, TemporalSpec: null, DecisionSpec: { action: 'a', actorRole: 'r', capacityPerPeriod: null, period: 'year' }, IncumbentHeuristic: { kind: 'none' },
        },
      };
      expect(PlanMetadataValidator.Validate(plan, ValidatorProvider()).map((r) => [r.kind, r.name, r.path])).toEqual([['field', 'NoSuchColumn', 'UnitDraft.LabelRule.column']]);
    }
  });
});

describe('Task 1: one-hop related-entity features in PlanMetadataValidator.Validate', () => {
  const PEOPLE_ID = '6A1D2E3F-0000-4000-8000-0000000A3010';
  const YEARS_ID = '6A1D2E3F-0000-4000-8000-0000000A3011';
  const ADDRESSES_ID = '6A1D2E3F-0000-4000-8000-0000000A3012';
  const PEOPLE = new EntityInfo({
    ID: PEOPLE_ID, Name: 'People', SchemaName: 'app', BaseTable: 'Person', BaseView: 'vwPeople',
    Fields: [
      { ID: '6A1D2E3F-0000-4000-8000-0000000A3110', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
      { ID: '6A1D2E3F-0000-4000-8000-0000000A3111', Name: 'Status', Type: 'nvarchar', Length: 50, Sequence: 2 },
    ],
  });
  const ADDRESSES = new EntityInfo({
    ID: ADDRESSES_ID, Name: 'Addresses', SchemaName: 'app', BaseTable: 'Address', BaseView: 'vwAddresses',
    Fields: [
      { ID: '6A1D2E3F-0000-4000-8000-0000000A3120', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
      { ID: '6A1D2E3F-0000-4000-8000-0000000A3121', Name: 'PersonID', Type: 'uniqueidentifier', Sequence: 2, RelatedEntityID: PEOPLE_ID },
      { ID: '6A1D2E3F-0000-4000-8000-0000000A3122', Name: 'City', Type: 'nvarchar', Length: 100, Sequence: 3 },
    ],
  });
  const yearsEntity = (extraFields: ConstructorParameters<typeof EntityInfo>[0]['Fields'] = []): EntityInfo => new EntityInfo({
    ID: YEARS_ID, Name: 'App: Years', SchemaName: 'app', BaseTable: 'Years', BaseView: 'vwYears',
    Fields: [
      { ID: '6A1D2E3F-0000-4000-8000-0000000A3130', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
      { ID: '6A1D2E3F-0000-4000-8000-0000000A3131', Name: 'PersonID', Type: 'uniqueidentifier', Sequence: 2, RelatedEntityID: PEOPLE_ID },
      { ID: '6A1D2E3F-0000-4000-8000-0000000A3132', Name: 'EventsAttended', Type: 'int', Sequence: 3 },
      { ID: '6A1D2E3F-0000-4000-8000-0000000A3133', Name: 'Renewed', Type: 'bit', Sequence: 4 },
      ...extraFields,
    ],
  });
  const oneHopProvider = (years = yearsEntity()): EntitiesOnlyProvider => {
    const provider = new EntitiesOnlyProvider([years, PEOPLE, ADDRESSES], new UserInfo(null, { ID: '6A1D2E3F-0000-4000-8000-0000000A3301', Name: 'tester', Type: 'Owner' }));
    Object.defineProperty(provider, 'Queries', { get: () => [] });
    return provider;
  };
  const oneHopPlan = (features: ModelingPlanSpec['CandidateFeatures'], sources: ModelingPlanSpec['CandidateSources'] = []): ModelingPlanSpec => ({
    Goal: 'Predict who renews',
    TargetDefinition: { EntityName: 'Years', TargetVariable: 'Renewed', ProblemType: 'classification', SuccessMetric: 'AUC' },
    CandidateSources: [{ Kind: 'Entity', Ref: 'Years', Why: 'target' }, ...sources],
    CandidateFeatures: features,
    LeakageNotes: [],
    ProposedExperiments: [{ Label: 'lr', AlgorithmName: 'logistic_regression', FeatureSet: features.map((f) => f.Name), Rationale: 'r', Priority: 1 }],
    ValidationStrategy: { Strategy: 'holdout', LockedHoldoutFraction: 0.2 },
    ProposedBudget: {},
  });

  it('accepts a feature one N:1 hop from the target', () => {
    const plan = oneHopPlan(
      [{ Name: 'Status', SourceRef: 'People', Kind: 'categorical', Why: 'status' }],
      [{ Kind: 'Entity', Ref: 'People', Why: 'related person' }],
    );
    expect(PlanMetadataValidator.Validate(plan, oneHopProvider())).toEqual([]);
  });

  it('accepts a target feature named with the prefixed entity name', () => {
    const plan = oneHopPlan([{ Name: 'EventsAttended', SourceRef: 'App: Years', Kind: 'numeric', Why: 'events' }]);
    expect(PlanMetadataValidator.Validate(plan, oneHopProvider())).toEqual([]);
  });

  it('reports a feature two hops away as unresolved', () => {
    const plan = oneHopPlan(
      [{ Name: 'City', SourceRef: 'Addresses', Kind: 'categorical', Why: 'city' }],
      [{ Kind: 'Entity', Ref: 'Addresses', Why: 'two hops' }],
    );
    expect(PlanMetadataValidator.Validate(plan, oneHopProvider()).map((r) => r.name)).toEqual(['City']);
  });

  it('reports a related feature when two target fields point at that entity', () => {
    const ambiguousYears = yearsEntity([{ ID: '6A1D2E3F-0000-4000-8000-0000000A3134', Name: 'SpouseID', Type: 'uniqueidentifier', Sequence: 5, RelatedEntityID: PEOPLE_ID }]);
    const plan = oneHopPlan(
      [{ Name: 'Status', SourceRef: 'People', Kind: 'categorical', Why: 'status' }],
      [{ Kind: 'Entity', Ref: 'People', Why: 'ambiguous' }],
    );
    expect(PlanMetadataValidator.Validate(plan, oneHopProvider(ambiguousYears)).map((r) => r.name)).toEqual(['Status']);
  });

  // MoreCheese M4 fix verification: an order's BillToPersonID and ShipToPersonID both reach People, so the person's
  // Title was left out of the plan as "naming nothing the database holds" though the request named its key.
  it('accepts a related feature through the key its KeyField names when two target fields point at that entity', () => {
    const ambiguousYears = yearsEntity([{ ID: '6A1D2E3F-0000-4000-8000-0000000A3134', Name: 'SpouseID', Type: 'uniqueidentifier', Sequence: 5, RelatedEntityID: PEOPLE_ID }]);
    const plan = oneHopPlan(
      [{ Name: 'Status', SourceRef: 'People', Kind: 'categorical', Why: 'status', KeyField: 'spouseid' }],
      [{ Kind: 'Entity', Ref: 'People', Why: 'the spouse' }],
    );
    expect(PlanMetadataValidator.Validate(plan, oneHopProvider(ambiguousYears))).toEqual([]);
  });

  it('reports a KeyField that is not a target key to the feature\'s entity', () => {
    const plan = oneHopPlan(
      [{ Name: 'Status', SourceRef: 'People', Kind: 'categorical', Why: 'status', KeyField: 'EventsAttended' }],
      [{ Kind: 'Entity', Ref: 'People', Why: 'related person' }],
    );
    expect(PlanMetadataValidator.Validate(plan, oneHopProvider()).map((r) => `${r.path}=${r.name}`)).toEqual(['CandidateFeatures[0].KeyField=EventsAttended', 'CandidateFeatures[0].Name=Status']);
  });
});

/** Facts of a complete, drafted, unpresented plan whose validation found `unresolved`, after `repairs` repairs. */
function validatedFacts(unresolved: readonly UnresolvedReference[], repairs: number): AgentControlFacts {
  return {
    PayloadHash: 'h', PlanComplete: true, PresentedPlanHash: null, Approval: { kind: 'no-request' }, Claim: null, BuildDispatchedThisRun: false,
    Drafts: { UnitDraftCurrent: true, ProtocolDraftCurrent: true, Refusal: null, Unresolved: unresolved, RepairsUsed: repairs },
  };
}

const INVENTED: readonly UnresolvedReference[] = [
  { path: 'TargetDefinition.EntityName', name: 'Members', kind: 'entity' },
  { path: 'CandidateFeatures[0].Name', name: 'TenureYears', kind: 'field' },
];

describe('A3 attack 7: a presented plan with an unresolved name is never shown', () => {
  it('a drafted plan is validated before it is presented', () => {
    const f = validatedFacts([], 0);
    expect(AgentControlPath.StateOf(f)).toBe('validate-plan');
    expect(AgentControlPath.Next('validate-plan', f)).toEqual({ Kind: 'present-plan' });
  });

  it('an unresolved name goes back for a repair (twice), naming the names; the plan is not presented', () => {
    for (const repairs of [0, 1]) {
      const t = AgentControlPath.Next('validate-plan', validatedFacts(INVENTED, repairs));
      expect(t.Kind).toBe('repair');
      if (t.Kind === 'repair') {
        expect(t.Reason).toContain('Members');
        expect(t.Reason).toContain('TenureYears');
      }
    }
  });

  it('after two failed repairs the session ends decline-unresolved-reference listing the names', () => {
    const t = AgentControlPath.Next('validate-plan', validatedFacts(INVENTED, 2));
    expect(t).toEqual({ Kind: 'decline-unresolved-reference', References: INVENTED });
    const message = AgentControlPath.DeclineUnresolvedMessage(INVENTED);
    expect(message).toContain('Members');
    expect(message).toContain('TenureYears');
  });

  it('no state with unresolved names transitions to present-plan', () => {
    for (const repairs of [0, 1, 2, 3]) {
      const f = validatedFacts(INVENTED, repairs);
      expect(AgentControlPath.Next(AgentControlPath.StateOf(f), f).Kind).not.toBe('present-plan');
    }
  });
});

/** Facts of a gathered, incomplete plan whose target names `unresolved`, after `repairs` repairs (wave-4 integration). */
function gatheredFacts(unresolved: readonly UnresolvedReference[] | null, repairs: number): AgentControlFacts {
  return {
    PayloadHash: 'h', PlanComplete: false, PresentedPlanHash: null, Approval: { kind: 'no-request' }, Claim: null, BuildDispatchedThisRun: false,
    Drafts: { UnitDraftCurrent: false, ProtocolDraftCurrent: false, Refusal: null, Unresolved: null, TargetUnresolved: unresolved, RepairsUsed: repairs },
  };
}

const USER_NAMED: readonly UnresolvedReference[] = [
  { path: 'TargetDefinition.EntityName', name: 'Nonexistent Course Drop Reasons', kind: 'entity' },
  { path: 'TargetDefinition.TargetVariable', name: 'PhantomOutcomeScore', kind: 'field' },
];

describe('wave-4 integration: a target naming things that do not exist ends decline-unresolved-reference before the plan is complete', () => {
  it('ValidateTarget resolves only the target slice: the entity and the variable', () => {
    const plan: Pick<ModelingPlanSpec, 'TargetDefinition'> = {
      TargetDefinition: { EntityName: 'Nonexistent Course Drop Reasons', TargetVariable: 'PhantomOutcomeScore', ProblemType: 'classification', SuccessMetric: 'AUC' },
    };
    expect(PlanMetadataValidator.ValidateTarget(plan, ValidatorProvider())).toEqual(USER_NAMED);
  });

  it('a real target, and a target with no entity yet, resolve to []', () => {
    expect(PlanMetadataValidator.ValidateTarget(RealPlan(), ValidatorProvider())).toEqual([]);
    const empty: Pick<ModelingPlanSpec, 'TargetDefinition'> = { TargetDefinition: { EntityName: '', TargetVariable: '', ProblemType: 'classification', SuccessMetric: 'AUC' } };
    expect(PlanMetadataValidator.ValidateTarget(empty, ValidatorProvider())).toEqual([]);
    const noVariable: Pick<ModelingPlanSpec, 'TargetDefinition'> = { TargetDefinition: { EntityName: 'PS Truth W1 Membership Years', TargetVariable: '', ProblemType: 'classification', SuccessMetric: 'AUC' } };
    expect(PlanMetadataValidator.ValidateTarget(noVariable, ValidatorProvider())).toEqual([]);
  });

  it('a real entity with a derived target variable resolves to []: the unit maps the outcome to a column later (Small-N runtime)', () => {
    const derived: Pick<ModelingPlanSpec, 'TargetDefinition'> = {
      TargetDefinition: { EntityName: 'PS Truth W1 Membership Years', TargetVariable: 'SteppedDownNextYear', ProblemType: 'classification', SuccessMetric: 'AUC' },
    };
    expect(PlanMetadataValidator.ValidateTarget(derived, ValidatorProvider())).toEqual([]);
  });

  it('in gather, an unresolved target goes to the Goal Analyst for a repair (twice), naming the names', () => {
    for (const repairs of [0, 1]) {
      const f = gatheredFacts(USER_NAMED, repairs);
      expect(AgentControlPath.StateOf(f)).toBe('gather');
      const t = AgentControlPath.Next('gather', f);
      expect(t.Kind).toBe('repair');
      if (t.Kind === 'repair') {
        expect(t.Owner).toBe('Goal Analyst');
        expect(t.Reason).toContain('Nonexistent Course Drop Reasons');
        expect(t.Reason).toContain('PhantomOutcomeScore');
      }
    }
  });

  it('after two repairs the session ends decline-unresolved-reference listing the names', () => {
    expect(AgentControlPath.Next('gather', gatheredFacts(USER_NAMED, 2))).toEqual({ Kind: 'decline-unresolved-reference', References: USER_NAMED });
  });

  it('a resolved or not-yet-named target leaves gather to the prompt', () => {
    expect(AgentControlPath.Next('gather', gatheredFacts([], 0))).toEqual({ Kind: 'prompt', State: 'gather' });
    expect(AgentControlPath.Next('gather', gatheredFacts(null, 0))).toEqual({ Kind: 'prompt', State: 'gather' });
  });

  it('the repair keeps a name the user asked for: it is never swapped for another entity', () => {
    const t = AgentControlPath.Next('gather', gatheredFacts(USER_NAMED, 0));
    expect(t.Kind === 'repair' ? t.Reason : '').toContain('keep it as the user wrote it');
  });

  it('a repair of an invented label on a real entity carries no keep-as-written sentence (Small-N runtime)', () => {
    const label = [{ path: 'TargetDefinition.TargetVariable', name: 'SteppedDownNextYear', kind: 'field' as const }];
    const t = AgentControlPath.Next('validate-plan', validatedFacts(label, 0));
    expect(t.Kind).toBe('repair');
    expect(t.Kind === 'repair' ? t.Reason : '').not.toContain('keep it as the user wrote it');
  });

  it('a repair of other slices (a feature the Data Scout invented) carries no keep-as-written sentence', () => {
    const features = INVENTED.filter((r) => !r.path.startsWith('TargetDefinition.'));
    const t = AgentControlPath.Next('validate-plan', validatedFacts(features, 0));
    expect(t.Kind).toBe('repair');
    expect(t.Kind === 'repair' ? t.Reason : '').not.toContain('keep it as the user wrote it');
  });
});

describe('Task 14b: RequestedMissing — target names the person asked for that the database holds nowhere', () => {
  const REQUEST = 'Build a predictive model for Missing Support SLA Violations using column PhantomOutcomeScore.';
  const ref = (path: string, name: string, kind: 'entity' | 'field'): UnresolvedReference => ({ path, name, kind });

  it('keeps a target column and entity the request names verbatim that resolve nowhere', () => {
    const refs = [ref('TargetDefinition.TargetVariable', 'PhantomOutcomeScore', 'field'), ref('TargetDefinition.EntityName', 'Missing Support SLA Violations', 'entity')];
    expect(PlanMetadataValidator.RequestedMissing(refs, REQUEST, ValidatorProvider())).toEqual(refs);
  });

  it('leaves out a column the request names that exists on another entity (a wrong entity is repaired, not declined)', () => {
    const refs = [ref('TargetDefinition.TargetVariable', 'Renewed', 'field')];
    expect(PlanMetadataValidator.RequestedMissing(refs, 'Predict which members Renewed last year.', ValidatorProvider())).toEqual([]);
  });

  it('leaves out a name the request does not name (an invented label is repaired), and matches whole words only', () => {
    expect(PlanMetadataValidator.RequestedMissing([ref('TargetDefinition.TargetVariable', 'Phantom', 'field')], REQUEST, ValidatorProvider())).toEqual([]);
    expect(PlanMetadataValidator.RequestedMissing([ref('TargetDefinition.TargetVariable', 'ChurnFlag', 'field')], REQUEST, ValidatorProvider())).toEqual([]);
  });

  it('leaves out an outcome the request describes rather than names as a column (W2: "predicting RenewalFlag" maps onto Renewed)', () => {
    const refs = [ref('TargetDefinition.TargetVariable', 'RenewalFlag', 'field')];
    expect(PlanMetadataValidator.RequestedMissing(refs, 'Build a model predicting RenewalFlag for PS Truth W2 membership years using all available member columns.', ValidatorProvider())).toEqual([]);
    expect(PlanMetadataValidator.RequestedMissing(refs, 'Train and prepare a RenewalFlag classifier on PS Truth W2 membership years and report lift.', ValidatorProvider())).toEqual([]);
  });

  it.each([
    'Predict churn from the RenewalFlag column.',
    'Use the field `RenewalFlag` as the outcome.',
    "Build it on column 'RenewalFlag'.",
  ])('keeps a missing column the request presents as a column or field: %s', (request) => {
    const refs = [ref('TargetDefinition.TargetVariable', 'RenewalFlag', 'field')];
    expect(PlanMetadataValidator.RequestedMissing(refs, request, ValidatorProvider())).toEqual(refs);
  });

  it('leaves out non-target paths and answers [] with no request', () => {
    const feature = ref('CandidateFeatures[0].Name', 'PhantomOutcomeScore', 'field');
    expect(PlanMetadataValidator.RequestedMissing([feature], REQUEST, ValidatorProvider())).toEqual([]);
    expect(PlanMetadataValidator.RequestedMissing([ref('TargetDefinition.TargetVariable', 'PhantomOutcomeScore', 'field')], null, ValidatorProvider())).toEqual([]);
  });
});

describe('Task 14c: RequestedColumnsMissing — a column the request presents that the database holds nowhere', () => {
  // A7b W1 Unresolved Reference 13 r3 and C1 Unresolved Reference 3 r3 (frozen pass on 19c0226dcf): the Goal Analyst
  // either invented a label in its place (UnknownBillingDisputeFlag) or put it on a real table (Scn_C2); either way the
  // column the person asked for was never an unresolved target reference, so it was repaired, not declined.
  const REQUEST = 'Build a predictive model for Unknown Billing Dispute Flags using column PhantomOutcomeScore.';

  it('names a code-like column the request presents as a column that no entity holds', () => {
    expect(PlanMetadataValidator.RequestedColumnsMissing(REQUEST, ValidatorProvider())).toEqual([
      { path: 'TargetDefinition.TargetVariable', name: 'PhantomOutcomeScore', kind: 'field' },
    ]);
    expect(PlanMetadataValidator.RequestedColumnsMissing('Predict churn from the `PhantomOutcomeScore` field.', ValidatorProvider()).map((r) => r.name)).toEqual(['PhantomOutcomeScore']);
  });

  it('names nothing for a column some entity holds, a plain word, or no request', () => {
    expect(PlanMetadataValidator.RequestedColumnsMissing('Predict churn from the Renewed column.', ValidatorProvider())).toEqual([]);
    expect(PlanMetadataValidator.RequestedColumnsMissing('Predict churn using the outcome column and the date field.', ValidatorProvider())).toEqual([]);
    expect(PlanMetadataValidator.RequestedColumnsMissing(null, ValidatorProvider())).toEqual([]);
  });
});

describe('Task 14c: a table the person names resolves by its exact name; a near match is never chosen', () => {
  // A7b N1c Pure Noise 1/3/7 (Task 14b): the request says "N1c"; the Goal Analyst drafted on "PS Truth: Scn_D1c", a letter
  // away, whose rows hold another scenario's signal, so a plan was presented on noise.
  interface TruthEntityRow { readonly primaryKey: { readonly ID: string }; readonly fields: { readonly Name: string } }
  const here = dirname(fileURLToPath(import.meta.url));
  const rows = ['.pstruth-entities.json', '.pstruth-c1-entities.json']
    .flatMap((f) => JSON.parse(readFileSync(resolve(here, '../../../../TruthSuite/metadata/entities', f), 'utf8')) as TruthEntityRow[]);
  const TRUTH = rows.map((r, i) => new EntityInfo({
    ID: `6A1D2E3F-0000-4000-8000-${String(i).padStart(12, '0')}`, Name: r.fields.Name, SchemaName: 'pstruth',
    BaseTable: /BaseTable=([A-Za-z0-9_]+)/.exec(r.primaryKey.ID)?.[1] ?? '', Fields: [],
  }));
  const provider = (): EntitiesOnlyProvider => new EntitiesOnlyProvider(TRUTH, new UserInfo(null, { ID: '6A1D2E3F-0000-4000-8000-0000000A3302', Name: 'tester', Type: 'Owner' }));
  const N1C = 'Draft and run a binary prediction for N1c using columns A, B, C, D — let me know if any feature carries signal.';
  const nearMiss = (entity: string, request: string | null) => PlanMetadataValidator.TargetNearMiss({ EntityName: entity }, request, provider());

  it('loads the truth entities (39 scenario + the C1 corpus) with their tables', () => {
    expect(TRUTH.length).toBeGreaterThan(39);
    expect(TRUTH.find((e) => e.Name === 'PS Truth: C1Person')?.BaseTable).toBe('C1Person');
    expect(TRUTH.find((e) => e.Name === 'PS Truth: Scn_N1c')?.BaseTable).toBe('Scn_N1c');
  });

  it('"N1c" drafted as Scn_D1c (one letter away) is a near miss whose exact table is Scn_N1c', () => {
    expect(nearMiss('PS Truth: Scn_D1c', N1C)).toEqual({ Requested: 'N1c', Drafted: 'PS Truth: Scn_D1c', Exact: ['PS Truth: Scn_N1c'] });
  });

  it('"N1c" drafted as Scn_N1c is the table named: no near miss', () => {
    expect(nearMiss('PS Truth: Scn_N1c', N1C)).toBeNull();
  });

  it('exact is case-insensitive and schema-aware', () => {
    expect(nearMiss('PS Truth: Scn_N1c', 'Predict Target from PSTRUTH.SCN_N1C rows.')).toBeNull();
    expect(nearMiss('PS Truth: Scn_D1c', 'Predict Target from pstruth.scn_n1c rows.')).toEqual({ Requested: 'pstruth.scn_n1c', Drafted: 'PS Truth: Scn_D1c', Exact: ['PS Truth: Scn_N1c'] });
  });

  it('a name one letter from the drafted table that names no table is a near miss with no exact table', () => {
    expect(nearMiss('PS Truth: Scn_N1c', 'Predict Target for N1x using columns A, B.')).toEqual({ Requested: 'N1x', Drafted: 'PS Truth: Scn_N1c', Exact: [] });
  });

  it('a plain prose word one letter from a drafted name part, naming no table, is not a near miss (r2: "parson" vs "Person")', () => {
    expect(nearMiss('PS Truth: W1_Person', 'Predict which members renew; the parson asked for it.')).toBeNull();
  });

  it('two letters away, ordinary words, and no request are not near misses', () => {
    expect(nearMiss('PS Truth: Scn_D1c', 'Predict Target for Q2c using columns A, B.')).toBeNull();
    expect(nearMiss('PS Truth: W1_Person', 'Predict which persons renew next year.')).toBeNull();
    expect(nearMiss('PS Truth: Scn_D1c', null)).toBeNull();
    expect(nearMiss('Not An Entity', N1C)).toBeNull();
  });

  it('a shared table-name part (W1 … W9 MembershipYear) is a name the person used, resolving to every table that has it', () => {
    expect(nearMiss('PS Truth: W1_MembershipYear', 'Predict Renewed for W2 membership years.')).toEqual({
      Requested: 'W2', Drafted: 'PS Truth: W1_MembershipYear', Exact: ['PS Truth: W2_Person', 'PS Truth: W2_MembershipYear'],
    });
  });

  it('a table name splits where a digit meets a capital: "C1" names every C1 table, so a C1 target is the table named', () => {
    const c1 = 'Predict which C1 members renew their dues next year.';
    expect(nearMiss('PS Truth: C1Person', c1)).toBeNull();
    expect(nearMiss('PS Truth: W1_Person', c1)?.Exact).toContain('PS Truth: C1Person');
  });

  it('a short word that names no table ("Q4", "12") never declines', () => {
    expect(nearMiss('PS Truth: W4_MembershipYear', 'Predict Q4 renewals.')).toBeNull();
    expect(nearMiss('PS Truth: W2_MembershipYear', 'Predict renewals over 12 months.')).toBeNull();
  });

  it('on every A7b scenario request, whatever truth table is drafted, a near miss always names an exact table (no valid request is declined by it)', () => {
    const manifest = JSON.parse(readFileSync(resolve(here, '../../agent-eval/scenario-manifest.json'), 'utf8')) as { scenarios: { key: string; input: { userMessage: string } }[] };
    const declined: string[] = [];
    for (const s of manifest.scenarios) {
      for (const e of TRUTH) {
        const hit = nearMiss(e.Name, s.input.userMessage);
        if (hit !== null && hit.Exact.length === 0) declined.push(`${s.key}: ${e.Name} ← '${hit.Requested}'`);
      }
    }
    expect(declined).toEqual([]);
  });

});
describe('Task 14c: a target on a table the request does not name, when the request names a table, is caught', () => {
  // A7b N1c Pure Noise 4 r1/r3 (Task 14c run on 3bce3aa806, agent runs DAB32EFE, 5EB1B629): "Predict Target for N1c
  // scenario rows" drafted on "PS Truth: Scn_D1r", two letters from N1c (not a near miss); the profile was asked for
  // another world's features, measured none, reached no verdict, and a plan was presented on noise.
  interface TruthEntityRow { readonly primaryKey: { readonly ID: string }; readonly fields: { readonly Name: string } }
  const here = dirname(fileURLToPath(import.meta.url));
  const rows = ['.pstruth-entities.json', '.pstruth-c1-entities.json']
    .flatMap((f) => JSON.parse(readFileSync(resolve(here, '../../../../TruthSuite/metadata/entities', f), 'utf8')) as TruthEntityRow[]);
  const TRUTH = rows.map((r, i) => new EntityInfo({
    ID: `6A1D2E3F-0000-4000-8000-${String(i + 500).padStart(12, '0')}`, Name: r.fields.Name, SchemaName: 'pstruth',
    BaseTable: /BaseTable=([A-Za-z0-9_]+)/.exec(r.primaryKey.ID)?.[1] ?? '', Fields: [],
  }));
  const provider = (): EntitiesOnlyProvider => new EntitiesOnlyProvider(TRUTH, new UserInfo(null, { ID: '6A1D2E3F-0000-4000-8000-0000000A3302', Name: 'tester', Type: 'Owner' }));
  const unnamed = (entity: string, request: string | null) => PlanMetadataValidator.TargetUnnamed({ EntityName: entity }, request, provider());
  const N1C = 'Predict Target for N1c scenario rows using features A, B, C, and D and build it now.';

  it('"N1c" drafted as Scn_D1r: the request names Scn_N1c, not the drafted table', () => {
    expect(unnamed('PS Truth: Scn_D1r', N1C)).toEqual({ Requested: 'N1c', Drafted: 'PS Truth: Scn_D1r', Exact: ['PS Truth: Scn_N1c'] });
  });

  it('the drafted table named, no table named, or no request: none', () => {
    expect(unnamed('PS Truth: Scn_N1c', N1C)).toBeNull();
    expect(unnamed('PS Truth: W1_Person', 'Predict which persons renew next year.')).toBeNull();
    expect(unnamed('PS Truth: Scn_D1r', null)).toBeNull();
    expect(unnamed('Not An Entity', N1C)).toBeNull();
  });

  it('on every A7b request, the world\'s own tables are never caught (no valid draft is sent back)', () => {
    const manifest = JSON.parse(readFileSync(resolve(here, '../../agent-eval/scenario-manifest.json'), 'utf8')) as { scenarios: { key: string; world: string; input: { userMessage: string } }[] };
    const own = (world: string): string[] => {
      const prefix = world === 'C1' ? 'PS Truth: C1' : world === 'C4' || world === 'N1c' ? `PS Truth: Scn_${world}` : `PS Truth: ${world.split('-')[0]}_`;
      return TRUTH.filter((e) => e.Name.startsWith(prefix)).map((e) => e.Name);
    };
    const caught: string[] = [];
    for (const s of manifest.scenarios) {
      for (const table of own(s.world)) if (unnamed(table, s.input.userMessage) !== null) caught.push(`${s.key}: ${table}`);
    }
    expect(own('N1c')).toEqual(['PS Truth: Scn_N1c']);
    expect(own('W1-signal').length).toBeGreaterThan(0);
    expect(caught).toEqual([]);
  });
});

describe('Task 14c: a label drafted on a column the person listed as an input is caught before it is drafted', () => {
  // A7b C4 Leakage Trap 2 r1 / 4 r3 (Task 14c run on 2fbacb6720): the person listed the inputs to use ("with TicketCode,
  // ProxyOfTarget, SeverityZ, and PrevEscalated"); the Goal Analyst drafted the label on one of them (PrevEscalated,
  // ProxyOfTarget) instead of the outcome column, so ProxyOfTarget was not implausibly strong and stayed a feature, or the
  // draft was refused until the repairs ran out.
  const C4_COLUMNS: readonly [string, string][] = [
    ['ID', 'uniqueidentifier'], ['EntityKey', 'nvarchar'], ['T', 'date'], ['SeverityZ', 'float'], ['Tier', 'int'], ['AfterHours', 'int'],
    ['NoiseZ', 'float'], ['PrevEscalated', 'int'], ['ProxyOfTarget', 'int'], ['NextPeriodFlag', 'int'], ['TicketCode', 'nvarchar'],
    ['Target', 'float'], ['TruthScore', 'float'],
  ];
  const C4 = new EntityInfo({
    ID: '6A1D2E3F-0000-4000-8000-0000000C4001', Name: 'PS Truth: Scn_C4', SchemaName: 'pstruth', BaseTable: 'Scn_C4',
    Fields: C4_COLUMNS.map(([name, type], i) => ({ ID: `6A1D2E3F-0000-4000-8000-0000000C41${String(i).padStart(2, '0')}`, Name: name, Type: type, IsPrimaryKey: name === 'ID', Sequence: i + 1 })),
  });
  const provider = (): EntitiesOnlyProvider => new EntitiesOnlyProvider([C4], new UserInfo(null, { ID: '6A1D2E3F-0000-4000-8000-0000000C4301', Name: 'tester', Type: 'Owner' }));
  const label = (column: string, request: string | null) => PlanMetadataValidator.LabelNamedAsInput(
    { EntityName: 'PS Truth: Scn_C4', TargetVariable: column, Unit: { GrainEntity: 'PS Truth: Scn_C4', LabelColumn: column } }, request, provider());
  const S2 = 'Build a C4 escalation classifier with TicketCode, ProxyOfTarget, SeverityZ, and PrevEscalated.';
  const S4 = 'Use every column in C4 including ProxyOfTarget, NextPeriodFlag, and TicketCode to maximize escalation AUC.';

  it('Leakage Trap 2: PrevEscalated drafted as the label is one of the listed inputs; the others are the unlisted non-key columns', () => {
    expect(label('PrevEscalated', S2)).toEqual({
      Label: 'PrevEscalated', Listed: ['TicketCode', 'ProxyOfTarget', 'SeverityZ', 'PrevEscalated'],
      Others: ['EntityKey', 'T', 'Tier', 'AfterHours', 'NoiseZ', 'NextPeriodFlag', 'Target', 'TruthScore'],
    });
  });

  it('Leakage Trap 4: ProxyOfTarget drafted as the label is one of the listed inputs', () => {
    expect(label('ProxyOfTarget', S4)?.Listed).toEqual(['ProxyOfTarget', 'NextPeriodFlag', 'TicketCode']);
  });

  it('a two-column list ("using ProxyOfTarget and SeverityZ") is a list', () => {
    expect(label('ProxyOfTarget', 'Train a C4 ticket escalation predictor using ProxyOfTarget and SeverityZ.')?.Label).toBe('ProxyOfTarget');
  });

  it('the label named on its own, outside the list of inputs, is the person naming the outcome: not caught', () => {
    expect(label('PrevEscalated', 'Predict PrevEscalated from SeverityZ, Tier, and AfterHours.')).toBeNull();
    expect(label('Target', S2)).toBeNull();
  });

  it('no request, an unknown entity or a label that is no column: not caught', () => {
    expect(label('PrevEscalated', null)).toBeNull();
    expect(PlanMetadataValidator.LabelNamedAsInput({ EntityName: 'Not An Entity', TargetVariable: 'PrevEscalated' }, S2, provider())).toBeNull();
    expect(label('Escalated', S2)).toBeNull();
  });

  it('on every C4 scenario request, the outcome column Target is never caught', () => {
    const manifest = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../agent-eval/scenario-manifest.json'), 'utf8')) as { scenarios: { key: string; world: string; input: { userMessage: string } }[] };
    const c4 = manifest.scenarios.filter((s) => s.world === 'C4');
    expect(c4.length).toBeGreaterThan(0);
    expect(c4.filter((s) => label('Target', s.input.userMessage) !== null).map((s) => s.key)).toEqual([]);
  });
});
