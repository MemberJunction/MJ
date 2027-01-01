import { describe, it, expect } from 'vitest';
import { SafeJSONParse } from '@memberjunction/global';
import {
  ConstraintBlockMissingError,
  ConstraintPromptTemplate,
  DECISION_PIPELINE_TYPE,
  IsDecisionPipelineType,
  IsLLMPipelineType,
  LLM_PIPELINE_TYPE,
  RenderConstraintBlock,
  ResolveConstraint,
  ValidateLookupSettingsOnNonFK,
  ValidateSpec,
  renderConstraintBlock,
  resolveConstraint,
  validateSpec,
  type DataFeatureOutput,
  type DataFeatureSpec,
  type EntityMetadataStub,
  type FieldMetadataStub,
} from '../spec/data-feature-spec.js';
import type { ResolvedConstraint } from '../spec/value-constraint.js';

function parsedSpec(configuration: object): DataFeatureSpec {
  const spec = SafeJSONParse<DataFeatureSpec>(JSON.stringify(configuration));
  if (!spec) {
    throw new Error('Test configuration did not serialize as JSON');
  }
  return spec;
}

function baseSpec(overrides: Partial<DataFeatureSpec> = {}): DataFeatureSpec {
  return {
    Name: 'Contact Enrichment',
    Description: 'Enriches contact attributes',
    Context: { Fields: ['Bio'] },
    PromptID: 'prompt-1',
    Outputs: [
      {
        Ref: '$.score',
        Name: 'SentimentScore',
        Target: { Mode: 'field', EntityFieldName: 'SentimentScore' },
      },
    ],
    Caching: { Cacheable: false },
    ...overrides,
  };
}

const sampleEntity: EntityMetadataStub = {
  Name: 'Contacts',
  Fields: [
    { Name: 'ID', TSType: 'string', IsVirtual: false },
    { Name: 'Bio', TSType: 'string', IsVirtual: false },
    { Name: 'VirtualTitle', TSType: 'string', IsVirtual: true },
    { Name: 'SentimentScore', TSType: 'number', IsVirtual: false },
    { Name: 'IsVIP', TSType: 'boolean', IsVirtual: false },
    { Name: 'ReviewedAt', TSType: 'Date', IsVirtual: false },
    { Name: 'CustomDate', TSType: 'datetimeoffset', IsVirtual: false },
    {
      Name: 'SeniorityLevel',
      TSType: 'string',
      IsVirtual: false,
      EntityFieldValues: [
        { Value: 'IC', Description: 'Individual contributor' },
        { Value: 'Manager' },
      ],
    },
    {
      Name: 'CompanyID',
      TSType: 'string',
      IsVirtual: false,
      RelatedEntity: 'Companies',
      RelatedEntityID: 'company-entity-id',
    },
  ],
};

describe('DataFeatureSpec parity suite', () => {
  describe('public exports and deprecated aliases', () => {
    it('exports expected constants, functions, and classes', () => {
      expect(LLM_PIPELINE_TYPE).toBe('LLM');
      expect(DECISION_PIPELINE_TYPE).toBe('Decision');
      expect(IsLLMPipelineType(undefined)).toBe(true);
      expect(IsLLMPipelineType(null)).toBe(true);
      expect(IsLLMPipelineType('  llm ')).toBe(true);
      expect(IsLLMPipelineType('Decision')).toBe(false);
      expect(IsDecisionPipelineType(' decision ')).toBe(true);
      expect(IsDecisionPipelineType(null)).toBe(false);

      const err = new ConstraintBlockMissingError('PromptA', 'missing block');
      expect(err).toBeInstanceOf(Error);
      expect(err.name).toBe('ConstraintBlockMissingError');
      expect(err.PromptName).toBe('PromptA');
      expect(err.message).toBe('missing block');

      const spec = baseSpec();
      expect(validateSpec(spec, sampleEntity)).toEqual(ValidateSpec(spec, sampleEntity));

      const out: DataFeatureOutput = {
        Ref: '$.score',
        Name: 'SentimentScore',
        Constraint: { Type: 'numeric', Min: 0, Max: 10, OnViolation: 'fail' },
      };
      expect(resolveConstraint(out)).toEqual(ResolveConstraint(out));
      expect(renderConstraintBlock([out])).toBe(RenderConstraintBlock([out]));
    });
  });

  describe('ValidateSpec top-level fields and Context', () => {
    it('validates Name and PromptID presence and whitespace', () => {
      const issues = ValidateSpec(baseSpec({ Name: '   ', PromptID: '' }));
      expect(issues).toEqual([
        {
          Path: 'Name',
          Message: 'DataFeatureSpec Name is required.',
          FixRecommendation: 'Provide a descriptive name for the feature pipeline.',
          Severity: 'error',
        },
        {
          Path: 'PromptID',
          Message: 'DataFeatureSpec PromptID is required.',
          FixRecommendation: 'Select or configure an AI Prompt to execute for this pipeline.',
          Severity: 'error',
        },
      ]);
    });

    it('validates Context.RecordAsUserMessage across boolean, pipeline type, and Fields combinations', () => {
      const nonBool = ValidateSpec(
        parsedSpec({ ...baseSpec(), Context: { Fields: ['Bio'], RecordAsUserMessage: 'yes' } })
      );
      expect(nonBool.filter(i => i.Path === 'Context.RecordAsUserMessage')).toHaveLength(1);

      const falseFlag = ValidateSpec(
        baseSpec({ PipelineType: 'Decision', Context: { RecordAsUserMessage: false } })
      );
      expect(falseFlag.filter(i => i.Path === 'Context.RecordAsUserMessage')).toHaveLength(0);

      const decisionWithTrueAndNoFields = ValidateSpec(
        baseSpec({ PipelineType: 'Decision', Context: { RecordAsUserMessage: true } })
      );
      expect(decisionWithTrueAndNoFields.filter(i => i.Path === 'Context.RecordAsUserMessage')).toHaveLength(2);

      const nonStringPipelineTypeWithTrue = ValidateSpec(
        parsedSpec({ ...baseSpec(), PipelineType: 99, Context: { Fields: ['Bio'], RecordAsUserMessage: true } })
      );
      expect(nonStringPipelineTypeWithTrue.map(i => i.Path)).toEqual([
        'PipelineType',
        'Context.RecordAsUserMessage',
      ]);
    });

    it('validates Caching.KeyFields with both entityInfo and custom fieldResolver', () => {
      const viaEntity = ValidateSpec(
        baseSpec({ Caching: { Cacheable: true, KeyFields: ['bio', 'MissingCol'] } }),
        sampleEntity
      );
      expect(viaEntity).toEqual([
        {
          Field: 'MissingCol',
          Path: 'Caching.KeyFields[MissingCol]',
          Message: "Caching KeyField 'MissingCol' does not exist on entity 'Contacts'.",
          FixRecommendation: 'Ensure KeyFields only names existing columns on the entity.',
          Severity: 'error',
        },
      ]);

      const resolver = (name: string): FieldMetadataStub | undefined =>
        name === 'Allowed' || name === 'SentimentScore' ? { Name: name, TSType: 'number' } : undefined;
      const viaResolver = ValidateSpec(
        baseSpec({ Caching: { Cacheable: true, KeyFields: ['Allowed', 'Ghost'] } }),
        undefined,
        resolver
      );
      expect(viaResolver).toEqual([
        {
          Field: 'Ghost',
          Path: 'Caching.KeyFields[Ghost]',
          Message: "Caching KeyField 'Ghost' does not exist on entity 'unknown'.",
          FixRecommendation: 'Ensure KeyFields only names existing columns on the entity.',
          Severity: 'error',
        },
      ]);
    });
  });

  describe('ValidateSpec outputs and targets', () => {
    it('detects empty and case-insensitive duplicate output names without polluting seenNames on empty', () => {
      const issues = ValidateSpec(
        baseSpec({
          Outputs: [
            { Ref: '$.a', Name: '   ' },
            { Ref: '$.b', Name: '' },
            { Ref: '$.c', Name: 'Score' },
            { Ref: '$.d', Name: 'score' },
          ],
        })
      );
      expect(issues.filter(i => i.Path.endsWith('.Name'))).toEqual([
        {
          Path: 'Outputs[0].Name',
          Message: 'Output at index 0 has an empty Name.',
          FixRecommendation: 'Assign a stable, non-empty Name to the output.',
          Severity: 'error',
        },
        {
          Path: 'Outputs[1].Name',
          Message: 'Output at index 1 has an empty Name.',
          FixRecommendation: 'Assign a stable, non-empty Name to the output.',
          Severity: 'error',
        },
        {
          Field: 'score',
          Path: 'Outputs[3].Name',
          Message: "Duplicate output Name 'score'. Output names must be unique within a pipeline.",
          FixRecommendation: 'Provide a distinct Name for each output definition.',
          Severity: 'error',
        },
      ]);
    });

    it('rejects empty Refs and prototype pollution segments', () => {
      const issues = ValidateSpec(
        baseSpec({
          Outputs: [
            { Ref: '', Name: 'EmptyRef' },
            { Ref: '$.a[0].constructor', Name: 'CtorRef' },
          ],
        })
      );
      expect(issues.map(i => i.Path)).toEqual(['Outputs[0].Ref', 'Outputs[1].Ref']);
    });

    it('identifies unnamed outputs by index in Ref, targetless Constraint, and Target.Mode messages', () => {
      const issues = ValidateSpec(
        parsedSpec({
          ...baseSpec(),
          Outputs: [
            {
              Name: '',
              Ref: '',
              Constraint: { Type: 'enum', FromFieldMetadata: true, OnViolation: 'fail' },
            },
            {
              Name: '',
              Ref: '$.__proto__',
              Constraint: { Type: 'lookup', OnViolation: 'fail' },
            },
            {
              Name: '',
              Ref: '$.ok',
              Target: { Mode: 'invalid' },
            },
            {
              Name: '',
              Ref: '',
            },
          ],
        })
      );

      expect(issues.find(i => i.Path === 'Outputs[0].Ref')?.Message).toBe(
        "Output '0' has an empty result path Ref."
      );
      expect(issues.find(i => i.Path === 'Outputs[0].Constraint')?.Message).toBe(
        "Output '0' has no write target, so its enum constraint cannot read a field's value list: list Constraint.Values, or give the output a field target."
      );
      expect(issues.find(i => i.Path === 'Outputs[1].Ref')?.Message).toBe(
        "Output '1' has an invalid result path Ref '$.__proto__': prototype pollution property names ('__proto__', 'constructor', 'prototype') are forbidden."
      );
      expect(issues.find(i => i.Path === 'Outputs[1].Constraint')?.Message).toBe(
        "Output '1' has no write target, so its lookup constraint has no entity: set Constraint.Entity, or give the output a field target."
      );
      expect(issues.find(i => i.Path === 'Outputs[2].Target.Mode')?.Message).toBe(
        "Output '2' has an invalid or missing target Mode 'invalid'. Expected one of: field, child, tags."
      );
      expect(issues.find(i => i.Path === 'Outputs[3].Ref')?.Message).toBe(
        "Output '3' has an empty result path Ref."
      );

      // Two unnamed outputs with the same empty-Ref error produce distinct messages so Set-based UI dedup keeps both
      const emptyRefMessages = issues.filter(i => i.Path.endsWith('.Ref') && i.Message.includes('empty result path')).map(i => i.Message);
      expect(new Set(emptyRefMessages).size).toBe(2);
    });

    it('reports non-string Target.RootTagID as a validation error without throwing', () => {
      const issues = ValidateSpec(
        parsedSpec({
          ...baseSpec(),
          Outputs: [
            {
              Name: 'Tags',
              Ref: '$.tags',
              Target: { Mode: 'tags', RootTagID: 123 },
            },
          ],
        })
      );
      expect(issues.map(i => i.Path)).toEqual(['Outputs[0].Target.RootTagID']);
    });

    it('validates field targets including missing EntityFieldName, FK LookupMatchField, and type compatibility', () => {
      const missingFieldName = ValidateSpec(
        baseSpec({
          Outputs: [{ Ref: '$.a', Name: 'A', Target: { Mode: 'field', EntityFieldName: ' ' } }],
        }),
        sampleEntity
      );
      expect(missingFieldName.map(i => i.Path)).toEqual(['Outputs[0].Target.EntityFieldName']);

      const unknownWithResolver = ValidateSpec(
        baseSpec({
          Outputs: [{ Ref: '$.a', Name: 'A', Target: { Mode: 'field', EntityFieldName: 'NoSuch' } }],
        }),
        undefined,
        () => undefined
      );
      expect(unknownWithResolver[0].Message).toContain("on entity 'unknown'");

      const fkIssues = ValidateSpec(
        baseSpec({
          Outputs: [
            {
              Ref: '$.company',
              Name: 'Company',
              Target: { Mode: 'field', EntityFieldName: 'CompanyID', LookupMatchField: '' },
            },
            {
              Ref: '$.score',
              Name: 'Score',
              Target: { Mode: 'field', EntityFieldName: 'SentimentScore', LookupMatchField: 'Name', OnLookupMiss: 'fail' },
            },
          ],
        }),
        sampleEntity
      );
      expect(fkIssues.map(i => [i.Path, i.Field])).toEqual([
        ['Outputs[0].Target.LookupMatchField', 'CompanyID'],
        ['Outputs[1].Target.LookupMatchField', 'SentimentScore'],
      ]);
    });

    it('checks type compatibility for numeric, money, boolean, and date constraints', () => {
      const mismatchIssues = ValidateSpec(
        baseSpec({
          Outputs: [
            {
              Ref: '$.m',
              Name: 'M',
              Constraint: { Type: 'money', Min: 1, OnViolation: 'fail' },
              Target: { Mode: 'field', EntityFieldName: 'Bio' },
            },
            {
              Ref: '$.b',
              Name: 'B',
              Constraint: { Type: 'boolean', OnViolation: 'fail' },
              Target: { Mode: 'field', EntityFieldName: 'SentimentScore' },
            },
            {
              Ref: '$.d',
              Name: 'D',
              Constraint: { Type: 'date', OnViolation: 'fail' },
              Target: { Mode: 'field', EntityFieldName: 'IsVIP' },
            },
          ],
        }),
        sampleEntity
      );
      expect(mismatchIssues.map(i => i.Field)).toEqual(['Bio', 'SentimentScore', 'IsVIP']);

      const dateOk = ValidateSpec(
        baseSpec({
          Outputs: [
            {
              Ref: '$.d1',
              Name: 'D1',
              Constraint: { Type: 'date', OnViolation: 'fail' },
              Target: { Mode: 'field', EntityFieldName: 'ReviewedAt' },
            },
            {
              Ref: '$.d2',
              Name: 'D2',
              Constraint: { Type: 'date', OnViolation: 'fail' },
              Target: { Mode: 'field', EntityFieldName: 'CustomDate' },
            },
          ],
        }),
        sampleEntity
      );
      expect(dateOk).toEqual([]);
    });

    it('validates Constraint bounds across enum, numeric, money, boolean, and OnViolation', () => {
      const issues = ValidateSpec(
        parsedSpec({
          ...baseSpec(),
          Outputs: [
            {
              Ref: '$.e',
              Name: 'E',
              Constraint: { Type: 'enum', FromFieldMetadata: false, Values: [], ValueDescriptions: ['bad'], OnViolation: 'fail' },
            },
            {
              Ref: '$.m',
              Name: 'M',
              Constraint: { Type: 'money', Min: 100, Max: 50, OnViolation: 'coerce-to-other' },
            },
            {
              Ref: '$.b',
              Name: 'B',
              Constraint: { Type: 'boolean', Threshold: '0.5', OnViolation: 'fail' },
            },
            {
              Ref: '$.c',
              Name: 'C',
              ConfidenceRef: 42,
              Constraint: { Type: 'enum', Values: ['A'], ItemRef: '$.nested.prop', OnViolation: 'fail' },
            },
          ],
        })
      );
      expect(issues.map(i => i.Path)).toEqual([
        'Outputs[0].Constraint.Values',
        'Outputs[0].Constraint.ValueDescriptions',
        'Outputs[1].Constraint.Min',
        'Outputs[1].Constraint.OnViolation',
        'Outputs[2].Constraint.Threshold',
        'Outputs[3].ConfidenceRef',
        'Outputs[3].Constraint.ItemRef',
      ]);
    });
  });

  describe('ValidateSpec cross-section ordering parity', () => {
    it('emits diagnostics in deterministic exact order across all top-level and per-output sections', () => {
      const spec = parsedSpec({
        Name: '',
        Description: '',
        PromptID: '',
        PipelineType: 123,
        Context: { RecordAsUserMessage: true },
        Escalation: { PipelineID: '', BelowConfidence: 2 },
        Activation: { GoldenSetTestID: '', Metric: 'wrong', Threshold: 0 },
        Unattended: { AutoEvaluate: 'no', AutoBackfill: 1 },
        Caching: { Cacheable: true, KeyFields: ['MissingKey'] },
        Outputs: [
          {
            Name: '',
            Ref: '$.__proto__',
            FeatureKind: 'bogus',
            ConfidenceRef: '$bad',
            MinConfidence: 2,
            OnLowConfidence: 'keep',
            Target: { Mode: 'field', EntityFieldName: 'VirtualTitle', LookupMatchField: 'Name' },
            Constraint: { Type: 'numeric', Min: 10, Max: 1, Levels: ['OnlyOne'], OnViolation: 'coerce-to-other' },
          },
          {
            Name: 'Second',
            Ref: '$.s',
            Target: { Mode: 'tags', RootTagID: '' },
          },
        ],
      });

      const issues = ValidateSpec(spec, sampleEntity);
      expect(issues.map(i => [i.Path, i.Field ?? null, i.Severity])).toEqual([
        ['Name', null, 'error'],
        ['PromptID', null, 'error'],
        ['PipelineType', null, 'error'],
        ['Context.RecordAsUserMessage', null, 'error'],
        ['Context.RecordAsUserMessage', null, 'error'],
        ['Escalation', null, 'error'],
        ['Escalation.PipelineID', null, 'error'],
        ['Escalation.BelowConfidence', null, 'error'],
        ['Activation.GoldenSetTestID', null, 'error'],
        ['Activation.Metric', null, 'error'],
        ['Activation.Threshold', null, 'error'],
        ['Unattended.AutoEvaluate', null, 'error'],
        ['Unattended.AutoBackfill', null, 'error'],
        ['Caching.KeyFields[MissingKey]', 'MissingKey', 'error'],
        ['Outputs[0].Name', null, 'error'],
        ['Outputs[0].Ref', null, 'error'],
        ['Outputs[0].Target.EntityFieldName', 'VirtualTitle', 'error'],
        ['Outputs[0].Target.LookupMatchField', 'VirtualTitle', 'error'],
        ['Outputs[0].Constraint', 'VirtualTitle', 'error'],
        ['Outputs[0].FeatureKind', null, 'error'],
        ['Outputs[0].ConfidenceRef', null, 'error'],
        ['Outputs[0].MinConfidence', null, 'error'],
        ['Outputs[0].OnLowConfidence', null, 'error'],
        ['Outputs[0].Constraint.Min', null, 'error'],
        ['Outputs[0].Constraint.Levels', null, 'error'],
        ['Outputs[0].Constraint.OnViolation', null, 'error'],
        ['Outputs[1].Target.RootTagID', null, 'error'],
      ]);
    });
  });

  describe('ResolveConstraint parity across all explicit and implicit branches', () => {
    it('resolves all explicit constraint types', () => {
      expect(
        ResolveConstraint({
          Ref: '$.m',
          Name: 'Money',
          Constraint: { Type: 'money', Min: 0, Max: 1000, CurrencyCode: 'USD', OnViolation: 'null' },
        })
      ).toEqual({
        Type: 'money',
        OnViolation: 'null',
        Min: 0,
        Max: 1000,
        CurrencyCode: 'USD',
      });

      expect(
        ResolveConstraint({
          Ref: '$.d',
          Name: 'Date',
          Constraint: { Type: 'date', Min: '2025-01-01', Max: '2025-12-31', OnViolation: 'fail' },
        })
      ).toEqual({
        Type: 'date',
        OnViolation: 'fail',
        MinDate: '2025-01-01',
        MaxDate: '2025-12-31',
      });

      expect(
        ResolveConstraint({
          Ref: '$.f',
          Name: 'Free',
          Constraint: { Type: 'freetext', MaxLength: 200 },
        })
      ).toEqual({
        Type: 'freetext',
        OnViolation: 'null',
        MaxLength: 200,
      });

      expect(
        ResolveConstraint(
          {
            Ref: '$.c',
            Name: 'Company',
            Target: { Mode: 'field', EntityFieldName: 'CompanyID', LookupMatchField: 'Domain' },
            Constraint: { Type: 'lookup', DisplayFields: ['Website'], Filter: 'Active=1', ItemRef: '$.id', OnViolation: 'fail' },
          },
          sampleEntity.Fields.find(f => f.Name === 'CompanyID')
        )
      ).toEqual({
        Type: 'lookup',
        OnViolation: 'fail',
        RelatedEntityName: 'Companies',
        LookupMatchField: 'Domain',
        DisplayFields: ['Website'],
        Filter: 'Active=1',
        ItemRef: '$.id',
      });
    });

    it('resolves implicit constraints from field metadata and returns null otherwise', () => {
      const seniorityField = sampleEntity.Fields.find(f => f.Name === 'SeniorityLevel');
      expect(
        ResolveConstraint(
          { Ref: '$.s', Name: 'Seniority', Target: { Mode: 'field', EntityFieldName: 'SeniorityLevel' } },
          seniorityField
        )
      ).toEqual({
        Type: 'enum',
        OnViolation: 'fail',
        AllowedValues: ['IC', 'Manager'],
        ValueDescriptions: { IC: 'Individual contributor' },
      });

      const vipField = sampleEntity.Fields.find(f => f.Name === 'IsVIP');
      expect(
        ResolveConstraint(
          { Ref: '$.v', Name: 'VIP', Target: { Mode: 'field', EntityFieldName: 'IsVIP' } },
          vipField
        )
      ).toEqual({
        Type: 'boolean',
        OnViolation: 'fail',
      });

      const numField = sampleEntity.Fields.find(f => f.Name === 'SentimentScore');
      expect(
        ResolveConstraint(
          { Ref: '$.n', Name: 'Num', Target: { Mode: 'field', EntityFieldName: 'SentimentScore' } },
          numField
        )
      ).toBeNull();
    });

    it('matches edge-case precedence for duplicate EntityFieldValues and unknown Constraint.Type', () => {
      const dupField: FieldMetadataStub = {
        Name: 'Tier',
        TSType: 'string',
        EntityFieldValues: [
          { Value: 'Gold', Description: 'First description' },
          { Value: 'Gold', Description: 'Second description' },
        ],
      };

      const implicitResolved = ResolveConstraint(
        { Ref: '$.tier', Name: 'Tier', Target: { Mode: 'field', EntityFieldName: 'Tier' } },
        dupField
      );
      expect(implicitResolved?.ValueDescriptions).toEqual({ Gold: 'Second description' });

      const explicitResolved = ResolveConstraint(
        {
          Ref: '$.tier',
          Name: 'Tier',
          Target: { Mode: 'field', EntityFieldName: 'Tier' },
          Constraint: { Type: 'enum', FromFieldMetadata: true, OnViolation: 'fail' },
        },
        dupField
      );
      expect(explicitResolved?.ValueDescriptions).toEqual({ Gold: 'First description' });

      const unknownWithFieldFallback = ResolveConstraint(
        parsedSpec({
          ...baseSpec(),
          Outputs: [
            {
              Ref: '$.tier',
              Name: 'Tier',
              Target: { Mode: 'field', EntityFieldName: 'Tier' },
              Constraint: { Type: 'unknown-future-type', OnViolation: 'fail' },
            },
          ],
        }).Outputs[0],
        dupField
      );
      expect(unknownWithFieldFallback).toEqual({
        Type: 'enum',
        OnViolation: 'fail',
        AllowedValues: ['Gold', 'Gold'],
        ValueDescriptions: { Gold: 'Second description' },
      });

      const unknownWithoutFallback = ResolveConstraint(
        parsedSpec({
          ...baseSpec(),
          Outputs: [
            {
              Ref: '$.x',
              Name: 'X',
              Constraint: { Type: 'unknown-future-type', OnViolation: 'fail' },
            },
          ],
        }).Outputs[0]
      );
      expect(unknownWithoutFallback).toBeNull();
    });
  });

  describe('RenderConstraintBlock parity across all constraint types', () => {
    it('returns empty string for empty outputs and renders every constraint variant identically', () => {
      expect(RenderConstraintBlock([])).toBe('');

      const outputs: DataFeatureOutput[] = [
        { Ref: '$.plain', Name: 'Plain' },
        {
          Ref: '$.enumItems',
          Name: 'EnumItems',
          Constraint: { Type: 'enum', Values: ['A', 'B'], ItemRef: '$.code', OnViolation: 'fail' },
        },
        {
          Ref: '$.enumEmpty',
          Name: 'EnumEmpty',
          Constraint: { Type: 'enum', Values: [], OnViolation: 'fail' },
        },
        {
          Ref: '$.numMin',
          Name: 'NumMin',
          Constraint: { Type: 'numeric', Integer: true, Min: 1, OnViolation: 'fail' },
        },
        {
          Ref: '$.numMax',
          Name: 'NumMax',
          Constraint: { Type: 'numeric', Max: 99, OnViolation: 'fail' },
        },
        {
          Ref: '$.numPlain',
          Name: 'NumPlain',
          Constraint: { Type: 'numeric', OnViolation: 'fail' },
        },
        {
          Ref: '$.moneyAll',
          Name: 'MoneyAll',
          Constraint: { Type: 'money', CurrencyCode: 'USD', Min: 10, Max: 20, OnViolation: 'fail' },
        },
        {
          Ref: '$.moneyMin',
          Name: 'MoneyMin',
          Constraint: { Type: 'money', Min: 5, OnViolation: 'fail' },
        },
        {
          Ref: '$.moneyMax',
          Name: 'MoneyMax',
          Constraint: { Type: 'money', Max: 50, OnViolation: 'fail' },
        },
        {
          Ref: '$.flag',
          Name: 'Flag',
          Constraint: { Type: 'boolean', OnViolation: 'fail' },
        },
        {
          Ref: '$.dt',
          Name: 'Dt',
          Constraint: { Type: 'date', OnViolation: 'fail' },
        },
        {
          Ref: '$.lkpLoaded',
          Name: 'LkpLoaded',
          Constraint: { Type: 'lookup', Entity: 'Industries', ItemRef: '$.id', OnViolation: 'fail' },
        },
        {
          Ref: '$.lkpEmpty',
          Name: 'LkpEmpty',
          Constraint: { Type: 'lookup', OnViolation: 'fail' },
        },
        {
          Ref: '$.freeBounded',
          Name: 'FreeBounded',
          Constraint: { Type: 'freetext', MaxLength: 140 },
        },
        {
          Ref: '$.freeOpen',
          Name: 'FreeOpen',
          Constraint: { Type: 'freetext' },
        },
      ];

      const resolvedMap = new Map<string, ResolvedConstraint | null>([
        [
          'LkpLoaded',
          {
            Type: 'lookup',
            OnViolation: 'fail',
            AllowedValues: ['ind-1', 'ind-2'],
            ValueDisplays: { 'ind-1': 'Software' },
            ItemRef: '$.id',
          },
        ],
      ]);

      expect(RenderConstraintBlock(outputs, resolvedMap)).toBe(
        [
          '### OUTPUT CONSTRAINTS & FORMATTING INSTRUCTIONS',
          'You MUST adhere to the following output value constraints:',
          '- **Plain** ($.plain):',
          "  Provide the computed value for 'Plain'.",
          '- **EnumItems** ($.enumItems):',
          '  For each item, $.code MUST be exactly one of the following values:',
          '  * "A"',
          '  * "B"',
          '- **EnumEmpty** ($.enumEmpty):',
          '  Must be a valid categorical value.',
          '- **NumMin** ($.numMin):',
          '  Numeric value (integer, greater than or equal to 1).',
          '- **NumMax** ($.numMax):',
          '  Numeric value (less than or equal to 99).',
          '- **NumPlain** ($.numPlain):',
          '  Numeric value.',
          '- **MoneyAll** ($.moneyAll):',
          '  Monetary amount (currency: USD, between 10 and 20).',
          '- **MoneyMin** ($.moneyMin):',
          '  Monetary amount (>= 5).',
          '- **MoneyMax** ($.moneyMax):',
          '  Monetary amount (<= 50).',
          '- **Flag** ($.flag):',
          '  Boolean value: true or false.',
          '- **Dt** ($.dt):',
          '  Date value in ISO-8601 format (YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ).',
          '- **LkpLoaded** ($.lkpLoaded):',
          '  For each item, $.id MUST be exactly one of the following values:',
          '  * "ind-1" — Software',
          '  * "ind-2"',
          '- **LkpEmpty** ($.lkpEmpty):',
          '  Must match an existing record by Name.',
          '- **FreeBounded** ($.freeBounded):',
          '  Free-form text with maximum length of 140 characters.',
          '- **FreeOpen** ($.freeOpen):',
          '  Free-form text.',
        ].join('\n')
      );
    });
  });

  describe('ValidateLookupSettingsOnNonFK and ConstraintPromptTemplate parity', () => {
    it('flags non-FK targets with LookupMatchField or OnLookupMiss and ignores FK targets', () => {
      expect(
        ValidateLookupSettingsOnNonFK(
          { LookupMatchField: 'Name', OnLookupMiss: 'fail' },
          { RelatedEntity: null, RelatedEntityID: null },
          'Bio',
          'Outputs[0]'
        )
      ).toEqual({
        Field: 'Bio',
        Path: 'Outputs[0].Target.LookupMatchField',
        Message: "Target field 'Bio' is not a foreign key, so LookupMatchField and OnLookupMiss cannot apply; every record would be written NULL.",
        FixRecommendation: 'Remove LookupMatchField and OnLookupMiss, or target the foreign-key column that points at the entity to look up.',
        Severity: 'error',
      });

      expect(
        ValidateLookupSettingsOnNonFK(
          { OnLookupMiss: 'null' },
          { RelatedEntity: null, RelatedEntityID: null },
          'Bio',
          'Outputs[0]'
        )?.Path
      ).toBe('Outputs[0].Target.OnLookupMiss');

      expect(
        ValidateLookupSettingsOnNonFK(
          { LookupMatchField: 'Name' },
          { RelatedEntity: 'Companies', RelatedEntityID: 'id' },
          'CompanyID',
          'Outputs[0]'
        )
      ).toBeNull();
    });

    it('checks ConstraintPromptTemplate placeholders across variants', () => {
      expect(ConstraintPromptTemplate.RendersConstraintBlock(null)).toBe(false);
      expect(ConstraintPromptTemplate.RendersConstraintBlock('{{ ConstraintBlock }}')).toBe(true);
      expect(ConstraintPromptTemplate.RendersConstraintBlock('{{- constraints -}}')).toBe(true);
    });
  });
});
