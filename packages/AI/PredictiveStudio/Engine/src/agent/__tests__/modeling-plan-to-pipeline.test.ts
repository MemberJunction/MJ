import { describe, it, expect } from 'vitest';
import { DOMINANCE_THRESHOLD_DEFAULT, InvalidMajorityBaselineRuleError, type ModelingPlanSpec } from '@memberjunction/predictive-studio-core';
import { ModelingPlanToPipelineConfig } from '../modeling-plan-to-pipeline';
import { AsOfSettingHasNoEffectError } from '../../training/as-of-refusal';

/**
 * The mapper is the deterministic heart of the agent's builder — it turns the conversation-accumulated
 * plan into the exact pipeline metadata. These tests pin that translation so the structure committed to
 * the database is correct and never depends on the LLM.
 */
function baseSpec(overrides: Partial<ModelingPlanSpec> = {}): ModelingPlanSpec {
  return {
    Goal: 'Predict which members are likely to not renew this year',
    TargetDefinition: { EntityName: 'Memberships', TargetVariable: 'Status', ProblemType: 'classification', SuccessMetric: 'AUC' },
    CandidateSources: [{ Kind: 'Entity', Ref: 'Memberships', Why: 'the membership records' }],
    CandidateFeatures: [
      { Name: 'AutoRenew', SourceRef: 'Memberships', Kind: 'numeric', Why: 'renewal intent' },
      { Name: 'MembershipType', SourceRef: 'Memberships', Kind: 'categorical', Why: 'segment' },
      { Name: 'TenureDays', SourceRef: 'Memberships', Kind: 'numeric', Why: 'loyalty' },
    ],
    LeakageNotes: [
      { Field: 'CancellationDate', Risk: 'leaks the outcome', Action: 'exclude' },
      { Field: 'AutoRenew', Risk: 'fine', Action: 'allow' },
    ],
    ProposedExperiments: [
      { Label: 'RF', AlgorithmName: 'random_forest', FeatureSet: ['AutoRenew', 'MembershipType'], Rationale: 'baseline', Priority: 2 },
      { Label: 'LR', AlgorithmName: 'logistic_regression', FeatureSet: ['AutoRenew', 'MembershipType'], Rationale: 'interpretable', Priority: 1 },
    ],
    ValidationStrategy: { Strategy: 'holdout', LockedHoldoutFraction: 0.2 },
    ProposedBudget: {},
    ...overrides,
  };
}

describe('ModelingPlanToPipelineConfig', () => {
  it('maps the plan into a concrete, trainable pipeline configuration', () => {
    const cfg = ModelingPlanToPipelineConfig(baseSpec());
    expect(cfg.targetEntityName).toBe('Memberships');
    expect(cfg.targetVariable).toBe('Status');
    expect(cfg.problemType).toBe('classification');
    expect(cfg.sourceBindings).toEqual([{ Kind: 'Entity', Ref: 'Memberships' }]);
    expect(cfg.asOf).toEqual({ Mode: 'none' });
    expect(cfg.validation).toEqual({ Strategy: 'holdout', TestSize: undefined, K: undefined });
  });

  it("does not carry the plan's LockedHoldoutFraction: the bound Evaluation Protocol decides the holdout", () => {
    const cfg = ModelingPlanToPipelineConfig(baseSpec({ ValidationStrategy: { Strategy: 'kfold', K: 5, LockedHoldoutFraction: 0.2 } }));
    expect(cfg.validation).not.toHaveProperty('LockedHoldoutFraction');
    expect(JSON.parse(JSON.stringify(cfg.validation))).toEqual({ Strategy: 'kfold', K: 5 });
  });

  it('builds a validation strategy from a plan that proposes no holdout share', () => {
    const cfg = ModelingPlanToPipelineConfig(baseSpec({ ValidationStrategy: { Strategy: 'kfold', K: 5 } }));
    expect(JSON.parse(JSON.stringify(cfg.validation))).toEqual({ Strategy: 'kfold', K: 5 });
  });

  it('chooses the highest-priority (lowest Priority number) experiment for the algorithm', () => {
    expect(ModelingPlanToPipelineConfig(baseSpec()).algorithmName).toBe('logistic_regression'); // Priority 1 beats 2
  });

  it('builds the FeatureStep DAG: select the chosen raw columns + one-hot the categoricals', () => {
    const cfg = ModelingPlanToPipelineConfig(baseSpec());
    // FeatureSet limits to AutoRenew + MembershipType (TenureDays excluded — not in the chosen experiment's set)
    expect(cfg.featureSteps.Steps).toEqual([
      { Id: 'select-raw', Kind: 'select', Columns: ['AutoRenew', 'MembershipType'] },
      { Id: 'onehot-MembershipType', Kind: 'onehot', Column: 'MembershipType' },
    ]);
  });

  it('uses ALL candidate features when the chosen experiment has no FeatureSet', () => {
    const spec = baseSpec({
      ProposedExperiments: [{ Label: 'all', AlgorithmName: 'random_forest', FeatureSet: [], Rationale: 'x', Priority: 1 }],
    });
    const cols = ModelingPlanToPipelineConfig(spec).featureSteps.Steps.find((s) => s.Kind === 'select');
    expect(cols).toEqual({ Id: 'select-raw', Kind: 'select', Columns: ['AutoRenew', 'MembershipType', 'TenureDays'] });
  });

  it('denies only the fields the plan marked exclude (leakage guard)', () => {
    // Agent-authored pipelines previously got their own private default of 0.85 —
    // a materially laxer guard than the 0.6 every other path used. Both now come
    // from the single shared constant.
    expect(ModelingPlanToPipelineConfig(baseSpec()).leakageGuard).toEqual({
      DenyFields: ['CancellationDate'],
      SingleFeatureDominanceThreshold: DOMINANCE_THRESHOLD_DEFAULT,
    });
  });

  it('throws on a plan that cannot yield a trainable pipeline', () => {
    expect(() => ModelingPlanToPipelineConfig(baseSpec({ TargetDefinition: { EntityName: '', TargetVariable: 'Status', ProblemType: 'classification', SuccessMetric: 'AUC' } }))).toThrow(/EntityName/);
    expect(() => ModelingPlanToPipelineConfig(baseSpec({ ProposedExperiments: [] }))).toThrow(/ProposedExperiment/);
  });

  it('emits structured warnings for llm-derived and embedding candidate features instead of dropping them silently', () => {
    const spec = baseSpec({
      CandidateFeatures: [
        { Name: 'AutoRenew', SourceRef: 'Memberships', Kind: 'numeric', Why: 'renewal intent' },
        { Name: 'JobTitleNormalized', SourceRef: 'Memberships', Kind: 'llm-derived', Why: 'job function from LLM' },
        { Name: 'ProfileEmbedding', SourceRef: 'Memberships', Kind: 'embedding', Why: 'dense representation' },
      ],
      ProposedExperiments: [
        { Label: 'All', AlgorithmName: 'random_forest', FeatureSet: [], Rationale: 'test warnings', Priority: 1 },
      ],
    });
    const cfg = ModelingPlanToPipelineConfig(spec);
    expect(cfg.warnings).toHaveLength(2);
    expect(cfg.warnings).toEqual([
      {
        FeatureName: 'JobTitleNormalized',
        Kind: 'llm-derived',
        Reason: expect.stringMatching(/upstream Feature Pipeline/),
      },
      {
        FeatureName: 'ProfileEmbedding',
        Kind: 'embedding',
        Reason: expect.stringMatching(/dedicated vector embedding step/),
      },
    ]);
  });

  it('produces empty warnings array when all features are numeric or categorical', () => {
    const cfg = ModelingPlanToPipelineConfig(baseSpec());
    expect(cfg.warnings).toEqual([]);
  });

  it('falls back gracefully to structured warning when an unknown kind arrives at runtime', () => {
    const spec = baseSpec({
      CandidateFeatures: [
        { Name: 'AudioFeature', SourceRef: 'Memberships', Kind: 'audio' as unknown as 'numeric', Why: 'audio signal' },
      ],
      ProposedExperiments: [
        { Label: 'All', AlgorithmName: 'random_forest', FeatureSet: [], Rationale: 'test', Priority: 1 },
      ],
    });
    const cfg = ModelingPlanToPipelineConfig(spec);
    expect(cfg.warnings).toHaveLength(1);
    expect(cfg.warnings[0]).toEqual({
      FeatureName: 'AudioFeature',
      Kind: 'audio',
      Reason: expect.stringMatching(/cannot be automatically mapped to a pipeline step/),
    });
  });

  it('resolves llm-derived candidate features referencing a FeaturePipeline source into an LLMDerivedFeatureStep with explicit Columns', () => {
    const spec = baseSpec({
      CandidateSources: [
        { Kind: 'Entity', Ref: 'Memberships', Why: 'the membership records' },
        { Kind: 'FeaturePipeline', Ref: 'JobFunctionSeniorityPipeline', Why: 'derived job function & seniority' },
      ],
      CandidateFeatures: [
        { Name: 'AutoRenew', SourceRef: 'Memberships', Kind: 'numeric', Why: 'renewal intent' },
        { Name: 'JobFunction', SourceRef: 'JobFunctionSeniorityPipeline', Kind: 'llm-derived', Why: 'normalized job function' },
        { Name: 'SeniorityLevel', SourceRef: 'JobFunctionSeniorityPipeline', Kind: 'llm-derived', Why: 'seniority tier' },
      ],
      ProposedExperiments: [
        { Label: 'All', AlgorithmName: 'random_forest', FeatureSet: [], Rationale: 'test llm-derived resolution', Priority: 1 },
      ],
    });
    const cfg = ModelingPlanToPipelineConfig(spec);
    expect(cfg.warnings).toHaveLength(0);
    const llmStep = cfg.featureSteps.Steps.find((s) => s.Kind === 'llm-derived');
    expect(llmStep).toBeDefined();
    expect(llmStep).toEqual({
      Id: 'llm-derived-JobFunctionSeniorityPipeline',
      Kind: 'llm-derived',
      FeaturePipelineRef: 'JobFunctionSeniorityPipeline',
      Columns: ['JobFunction', 'SeniorityLevel'],
    });
  });
});

describe('modelingPlanToPipelineConfig — evaluation settings and refusals (I2)', () => {
  const target = baseSpec().TargetDefinition;

  it('carries TimeIndexColumn and MajorityBaselineRule onto the pipeline validation strategy', () => {
    const cfg = ModelingPlanToPipelineConfig(baseSpec({
      ValidationStrategy: { Strategy: 'holdout', LockedHoldoutFraction: 0.2, TimeIndexColumn: 'MonthIndex', MajorityBaselineRule: 'warn' },
    }));
    expect(cfg.validation).toEqual({ Strategy: 'holdout', TestSize: undefined, K: undefined, TimeIndexColumn: 'MonthIndex', MajorityBaselineRule: 'warn' });
  });

  it('leaves both settings off when the plan does not set them', () => {
    const cfg = ModelingPlanToPipelineConfig(baseSpec());
    expect(cfg.validation).not.toHaveProperty('TimeIndexColumn');
    expect(cfg.validation).not.toHaveProperty('MajorityBaselineRule');
  });

  it('refuses an unknown MajorityBaselineRule before any pipeline row exists', () => {
    // An LLM-authored plan can carry any string; the stored JSON is not held to the union.
    const spec = baseSpec();
    spec.ValidationStrategy = JSON.parse('{"Strategy":"holdout","LockedHoldoutFraction":0.2,"MajorityBaselineRule":"off"}');
    expect(() => ModelingPlanToPipelineConfig(spec)).toThrow(InvalidMajorityBaselineRuleError);
  });

  for (const asOf of [{ Mode: 'column' as const, Column: 'StartDate' }, { Mode: 'offset' as const, OffsetDays: 30 }]) {
    it(`refuses AsOfStrategy.Mode='${asOf.Mode}' (training would ignore it) before any pipeline row exists`, () => {
      const spec = baseSpec({ TargetDefinition: { ...target, AsOfStrategy: asOf } });
      expect(() => ModelingPlanToPipelineConfig(spec)).toThrow(AsOfSettingHasNoEffectError);
      expect(() => ModelingPlanToPipelineConfig(spec)).toThrow(/modeling plan's TargetDefinition\.AsOfStrategy/);
    });
  }

  it("keeps Mode='none' and an absent AsOfStrategy", () => {
    expect(ModelingPlanToPipelineConfig(baseSpec({ TargetDefinition: { ...target, AsOfStrategy: { Mode: 'none' } } })).asOf).toEqual({ Mode: 'none' });
    expect(ModelingPlanToPipelineConfig(baseSpec()).asOf).toEqual({ Mode: 'none' });
  });

  it('emits a select step with Entity and no KeyField for non-target features', () => {
    const plan = baseSpec({
      TargetDefinition: { EntityName: 'Years', TargetVariable: 'Renewed', ProblemType: 'classification', SuccessMetric: 'AUC' },
      CandidateSources: [
        { Kind: 'Entity', Ref: 'Years', Why: 'target' },
        { Kind: 'Entity', Ref: 'People', Why: 'related' },
      ],
      CandidateFeatures: [
        { Name: 'EventsAttended', SourceRef: 'Years', Kind: 'numeric', Why: 'events' },
        { Name: 'Status', SourceRef: 'People', Kind: 'categorical', Why: 'status' },
      ],
      ProposedExperiments: [{ Label: 'LR', AlgorithmName: 'logistic_regression', FeatureSet: ['EventsAttended', 'Status'], Rationale: 'r', Priority: 1 }],
    });
    const steps = ModelingPlanToPipelineConfig(plan).featureSteps.Steps;
    expect(steps).toContainEqual(expect.objectContaining({ Kind: 'select', Entity: 'People', Columns: ['Status'] }));
    const peopleStep = steps.find((s) => s.Kind === 'select' && s.Entity === 'People');
    expect(peopleStep).not.toHaveProperty('KeyField');
  });

  it('emits one keyed select per named KeyField, so two keys to one entity read two different records', () => {
    const plan = baseSpec({
      TargetDefinition: { EntityName: 'Orders', TargetVariable: 'IsOverdue', ProblemType: 'classification', SuccessMetric: 'AUC' },
      CandidateSources: [{ Kind: 'Entity', Ref: 'Orders', Why: 'target' }, { Kind: 'Entity', Ref: 'People', Why: 'contacts' }],
      CandidateFeatures: [
        { Name: 'Title', SourceRef: 'People', Kind: 'categorical', Why: 'bill-to title', KeyField: 'BillToPersonID' },
        { Name: 'Status', SourceRef: 'People', Kind: 'categorical', Why: 'ship-to status', KeyField: 'ShipToPersonID' },
      ],
      ProposedExperiments: [{ Label: 'LR', AlgorithmName: 'logistic_regression', FeatureSet: ['Title', 'Status'], Rationale: 'r', Priority: 1 }],
    });
    const selects = ModelingPlanToPipelineConfig(plan).featureSteps.Steps.filter((s) => s.Kind === 'select');
    expect(selects).toEqual([
      { Id: 'select-People-BillToPersonID', Kind: 'select', Entity: 'People', KeyField: 'BillToPersonID', Columns: ['Title'] },
      { Id: 'select-People-ShipToPersonID', Kind: 'select', Entity: 'People', KeyField: 'ShipToPersonID', Columns: ['Status'] },
    ]);
  });
});
