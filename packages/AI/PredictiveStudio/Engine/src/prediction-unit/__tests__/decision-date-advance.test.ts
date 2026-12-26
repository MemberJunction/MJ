import { describe, it, expect } from 'vitest';
import type { BaseEntity, UserInfo } from '@memberjunction/core';
import type { MJMLPredictionUnitEntity, MJMLTrainingPipelineEntity } from '@memberjunction/core-entities';
import type { DecisionDateRule, PredictionUnitColumns, PredictionUnitSpec } from '@memberjunction/predictive-studio-core';
import { DECISION_DATE_ADVANCE_ACTOR, DecisionDateAdvance } from '../decision-date-advance';
import { InMemoryUnitVersions, UnitVersionFactory } from './unit-version-fakes';
import { UnitYearsWorld } from '../../__tests__/fakes/unit-years-world';
import type { IAssemblyMetadata } from '../../feature-assembly/assembly-metadata';
import type { IEntityFactory } from '../../training/types';

const unit = (decisionDate: DecisionDateRule, windowDays = 1, gapDays = 0): PredictionUnitSpec => ({
  id: 'U1', lineageRootId: 'U1', version: 1, name: 'migrated',
  rows: { kind: 'grain', grainEntity: 'Members', decisionDate, filter: [] },
  label: { rule: { kind: 'column', column: 'Renewed' }, windowDays, gapDays, outcome: { kind: 'continuous' }, labelVersion: 1 },
  censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: '2026-10-21' } },
  history: { onUncoveredRow: 'exclude-and-count', externalSourceRows: 'ineligible' }, groupKey: null, temporal: null,
  decision: { action: 'review', actorRole: 'analyst', capacityPerPeriod: null, period: 'month' },
  incumbent: { kind: 'none' }, authoredBy: { kind: 'system', component: 'pipeline-migration' },
});

describe('DecisionDateAdvanceChanges', () => {
  it('moves an advancing fixed date and its censoring cutoff to the run day', () => {
    expect(DecisionDateAdvance.DecisionDateAdvanceChanges(unit({ kind: 'fixed', date: '2026-10-20', advance: 'each-run' }), '2026-11-02')).toEqual({
      UnitRows: { kind: 'grain', grainEntity: 'Members', decisionDate: { kind: 'fixed', date: '2026-11-02', advance: 'each-run' }, filter: [] },
      Censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: '2026-11-03' } },
    });
  });
  it('moves the censoring cutoff by the whole label window: gap plus window days after the run day', () => {
    const changes = DecisionDateAdvance.DecisionDateAdvanceChanges(unit({ kind: 'fixed', date: '2026-10-20', advance: 'each-run' }, 30, 7), '2026-11-02');
    expect(changes?.Censoring).toEqual({ rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: '2026-12-09' } });
  });
  it('leaves a date already on the run day, a non-advancing fixed date and a column date alone', () => {
    expect(DecisionDateAdvance.DecisionDateAdvanceChanges(unit({ kind: 'fixed', date: '2026-11-02', advance: 'each-run' }), '2026-11-02')).toBeNull();
    expect(DecisionDateAdvance.DecisionDateAdvanceChanges(unit({ kind: 'fixed', date: '2020-01-01' }), '2026-11-02')).toBeNull();
    expect(DecisionDateAdvance.DecisionDateAdvanceChanges(unit({ kind: 'column', column: 'StartDate' }), '2026-11-02')).toBeNull();
  });
  it('refuses a run day that is not a calendar day', () => {
    expect(() => DecisionDateAdvance.DecisionDateAdvanceChanges(unit({ kind: 'fixed', date: '2026-10-20', advance: 'each-run' }), '2026-02-30')).toThrow(/not yyyy-mm-dd/);
  });
});

/** A pipeline double: the columns the advance writes and a save that counts (one deliberate cast at the seam). */
class AdvancePipeline {
  public ID = 'P-1';
  public PredictionUnitID: string | null = 'V1';
  public TargetEntityID = '';
  public TargetVariable = '';
  public ProblemType: 'classification' | 'regression' = 'regression';
  public Saves = 0;
  public SaveOk = true;
  public LatestResult: { CompleteMessage: string } | null = null;
  public async Save(): Promise<boolean> {
    this.Saves++;
    if (!this.SaveOk) this.LatestResult = { CompleteMessage: 'pipeline save refused' };
    return this.SaveOk;
  }
  public get Entity(): MJMLTrainingPipelineEntity {
    return this as unknown as MJMLTrainingPipelineEntity;
  }
}

const v1Columns = (date: string, advance: boolean): PredictionUnitColumns => ({
  ...UnitYearsWorld.UnitColumns(), ID: 'V1', LineageRootID: 'V1', LabelWindowDays: 1,
  UnitRows: JSON.stringify({ kind: 'grain', grainEntity: 'Years', decisionDate: advance ? { kind: 'fixed', date, advance: 'each-run' } : { kind: 'fixed', date }, filter: [] }),
  Censoring: JSON.stringify({ rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: '2026-10-21' } }),
});

describe('AdvanceFixedDecisionDate', () => {
  it('saves version 2 dated the run day, authored by the advance, and binds the pipeline to it once per day', async () => {
    const units = new InMemoryUnitVersions();
    units.Seed(v1Columns('2026-10-20', true));
    const pipeline = new AdvancePipeline();
    const deps = { Store: units, RunDay: '2026-11-02', Metadata: UnitYearsWorld.Metadata(), EntityFactory: new UnitVersionFactory(units) };
    const id = await DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps);
    const v2 = units.Rows.find((r) => r.Version === 2);
    expect(v2 && [id, v2.LineageRootID, JSON.parse(v2.UnitRows).decisionDate.date, JSON.parse(v2.AuthoredBy).component]).toEqual([v2?.ID, 'V1', '2026-11-02', 'decision-date-advance']);
    expect([pipeline.PredictionUnitID, pipeline.Saves]).toEqual([id, 1]);
    expect(await DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps)).toBe(id);
    expect([units.Rows.length, pipeline.Saves]).toEqual([2, 1]);
  });
  it('deletes the new version and puts the pipeline back when binding the pipeline to it fails', async () => {
    const units = new InMemoryUnitVersions();
    units.Seed(v1Columns('2026-10-20', true));
    const pipeline = new AdvancePipeline();
    pipeline.SaveOk = false;
    pipeline.TargetVariable = 'Renewed';
    const deps = { Store: units, RunDay: '2026-11-02', Metadata: UnitYearsWorld.Metadata(), EntityFactory: new UnitVersionFactory(units) };
    await expect(DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps)).rejects.toThrow(/Binding pipeline P-1 to unit .* failed: pipeline save refused$/);
    expect([units.Rows.map((r) => r.ID), pipeline.PredictionUnitID, pipeline.TargetEntityID, pipeline.TargetVariable]).toEqual([['V1'], 'V1', '', 'Renewed']);
  });
  it('deletes the new version and puts the pipeline back when the unit row entity is not registered (a throw while applying it)', async () => {
    const units = new InMemoryUnitVersions();
    units.Seed(v1Columns('2026-10-20', true));
    const pipeline = new AdvancePipeline();
    pipeline.TargetVariable = 'Renewed';
    const unregistered: IAssemblyMetadata = { Entity: () => null };
    const deps = { Store: units, RunDay: '2026-11-02', Metadata: unregistered, EntityFactory: new UnitVersionFactory(units) };
    await expect(DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps)).rejects.toThrow(/Binding pipeline P-1 to unit .* failed: Prediction Unit row entity "Years" is not registered/);
    expect([units.Rows.map((r) => r.ID), pipeline.PredictionUnitID, pipeline.TargetVariable, pipeline.Saves]).toEqual([['V1'], 'V1', 'Renewed', 0]);
  });
  it('deletes the new version and puts the pipeline back when the saved version does not parse', async () => {
    const units = new InMemoryUnitVersions();
    units.Seed(v1Columns('2026-10-20', true));
    const pipeline = new AdvancePipeline();
    const corrupt = new UnitVersionFactory(units, null, (row) => { row.UnitRows = '{not json'; });
    const deps = { Store: units, RunDay: '2026-11-02', Metadata: UnitYearsWorld.Metadata(), EntityFactory: corrupt };
    await expect(DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps)).rejects.toThrow(/Advanced unit .* does not parse/);
    expect([units.Rows.map((r) => r.ID), pipeline.PredictionUnitID, pipeline.Saves]).toEqual([['V1'], 'V1', 0]);
  });
  it('keeps a pipeline bound to an older version of the lineage, and a date that does not advance', async () => {
    const units = new InMemoryUnitVersions();
    units.Seed(v1Columns('2026-10-20', true));
    units.Seed({ ...v1Columns('2026-10-25', true), ID: 'V2', Version: 2, AuthoredBy: JSON.stringify({ kind: 'human', userId: 'U' }) });
    const pipeline = new AdvancePipeline();
    const deps = { Store: units, RunDay: '2026-11-02', Metadata: UnitYearsWorld.Metadata(), EntityFactory: new UnitVersionFactory(units) };
    expect(await DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps)).toBe('V1');
    const still = new InMemoryUnitVersions();
    still.Seed(v1Columns('2026-10-20', false));
    expect(await DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, { ...deps, Store: still, EntityFactory: new UnitVersionFactory(still) })).toBe('V1');
    expect([units.Rows.length, still.Rows.length, pipeline.Saves]).toEqual([2, 1, 0]);
  });
  it('advances from the latest version when every later version is automatic', async () => {
    const units = new InMemoryUnitVersions();
    units.Seed(v1Columns('2026-10-20', true));
    units.Seed({ ...v1Columns('2026-10-25', true), ID: 'V2', Version: 2, LabelWindowDays: 14, AuthoredBy: JSON.stringify(DECISION_DATE_ADVANCE_ACTOR) });
    const pipeline = new AdvancePipeline();
    const deps = { Store: units, RunDay: '2026-11-02', Metadata: UnitYearsWorld.Metadata(), EntityFactory: new UnitVersionFactory(units) };
    const id = await DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps);
    const v3 = units.Rows.find((r) => r.Version === 3);
    expect(v3).toBeDefined();
    expect([id, v3?.LineageRootID, v3?.LabelWindowDays, JSON.parse(v3!.UnitRows).decisionDate.date, JSON.parse(v3!.AuthoredBy).component]).toEqual([v3?.ID, 'V1', 14, '2026-11-02', 'decision-date-advance']);
    expect([pipeline.PredictionUnitID, pipeline.Saves]).toEqual([id, 1]);
  });
  it('rebinds to the latest version when it is already on the run day', async () => {
    const units = new InMemoryUnitVersions();
    units.Seed(v1Columns('2026-10-20', true));
    const v2 = units.Seed({ ...v1Columns('2026-11-02', true), ID: 'V2', Version: 2, AuthoredBy: JSON.stringify(DECISION_DATE_ADVANCE_ACTOR) });
    const pipeline = new AdvancePipeline();
    const deps = { Store: units, RunDay: '2026-11-02', Metadata: UnitYearsWorld.Metadata(), EntityFactory: new UnitVersionFactory(units) };
    const id = await DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps);
    expect([id, pipeline.PredictionUnitID, pipeline.Saves, units.Rows.length, v2.Deleted]).toEqual(['V2', 'V2', 1, 2, false]);
  });
  it('keeps a pipeline pinned when a later version was authored by a person', async () => {
    const units = new InMemoryUnitVersions();
    units.Seed(v1Columns('2026-10-20', true));
    units.Seed({ ...v1Columns('2026-10-25', true), ID: 'V2', Version: 2, AuthoredBy: JSON.stringify({ kind: 'human', userId: 'u1' }) });
    const pipeline = new AdvancePipeline();
    const deps = { Store: units, RunDay: '2026-11-02', Metadata: UnitYearsWorld.Metadata(), EntityFactory: new UnitVersionFactory(units) };
    expect(await DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps)).toBe('V1');
    expect([units.Rows.length, pipeline.PredictionUnitID, pipeline.Saves]).toEqual([2, 'V1', 0]);
  });
  it('rebinds to the winner when a concurrent advance created the next version first', async () => {
    const units = new InMemoryUnitVersions();
    units.Seed(v1Columns('2026-10-20', true));
    units.Seed({ ...v1Columns('2026-10-25', true), ID: 'V2', Version: 2, AuthoredBy: JSON.stringify(DECISION_DATE_ADVANCE_ACTOR) });
    const innerFactory = new UnitVersionFactory(units);
    const raceFactory: IEntityFactory = {
      getEntityObject: async <T extends BaseEntity>(entityName: string, contextUser?: UserInfo): Promise<T> => {
        if (entityName === 'MJ: ML Prediction Units') {
          units.Seed({ ...v1Columns('2026-11-02', true), ID: 'V3', Version: 3, AuthoredBy: JSON.stringify(DECISION_DATE_ADVANCE_ACTOR) });
        }
        return innerFactory.getEntityObject<T>(entityName, contextUser);
      },
    };
    const pipeline = new AdvancePipeline();
    const deps = { Store: units, RunDay: '2026-11-02', Metadata: UnitYearsWorld.Metadata(), EntityFactory: raceFactory };
    const id = await DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps);
    expect([id, pipeline.PredictionUnitID, pipeline.Saves, units.Rows.map((r) => r.ID)]).toEqual(['V3', 'V3', 1, ['V1', 'V2', 'V3']]);
  });
  it('rebinds to the winner when a concurrent advance creates V2 from V1 first', async () => {
    const units = new InMemoryUnitVersions();
    units.Seed(v1Columns('2026-10-20', true));
    const innerFactory = new UnitVersionFactory(units);
    const raceFactory: IEntityFactory = {
      getEntityObject: async <T extends BaseEntity>(entityName: string, contextUser?: UserInfo): Promise<T> => {
        if (entityName === 'MJ: ML Prediction Units') {
          units.Seed({ ...v1Columns('2026-11-02', true), ID: 'V2', Version: 2, AuthoredBy: JSON.stringify(DECISION_DATE_ADVANCE_ACTOR) });
        }
        return innerFactory.getEntityObject<T>(entityName, contextUser);
      },
    };
    const pipeline = new AdvancePipeline();
    const deps = { Store: units, RunDay: '2026-11-02', Metadata: UnitYearsWorld.Metadata(), EntityFactory: raceFactory };
    const id = await DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps);
    expect([id, pipeline.PredictionUnitID, pipeline.Saves, units.Rows.map((r) => r.ID)]).toEqual(['V2', 'V2', 1, ['V1', 'V2']]);
  });
  it('rethrows creation failure when no concurrent advance on the run day exists', async () => {
    const units = new InMemoryUnitVersions();
    units.Seed(v1Columns('2026-10-20', true));
    const innerFactory = new UnitVersionFactory(units);
    const raceHumanFactory: IEntityFactory = {
      getEntityObject: async <T extends BaseEntity>(entityName: string, contextUser?: UserInfo): Promise<T> => {
        if (entityName === 'MJ: ML Prediction Units') {
          units.Seed({ ...v1Columns('2026-11-02', true), ID: 'V2', Version: 2, AuthoredBy: JSON.stringify({ kind: 'human', userId: 'u1' }) });
        }
        return innerFactory.getEntityObject<T>(entityName, contextUser);
      },
    };
    const pipeline = new AdvancePipeline();
    const deps = { Store: units, RunDay: '2026-11-02', Metadata: UnitYearsWorld.Metadata(), EntityFactory: raceHumanFactory };
    await expect(DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps)).rejects.toThrow(/duplicate version/);
    expect([pipeline.PredictionUnitID, pipeline.Saves]).toEqual(['V1', 0]);
  });
  it('restores the pipeline and never deletes the existing latest version when rebinding to it fails', async () => {
    const units = new InMemoryUnitVersions();
    units.Seed(v1Columns('2026-10-20', true));
    const v2 = units.Seed({ ...v1Columns('2026-11-02', true), ID: 'V2', Version: 2, AuthoredBy: JSON.stringify(DECISION_DATE_ADVANCE_ACTOR) });
    const pipeline = new AdvancePipeline();
    pipeline.SaveOk = false;
    pipeline.TargetVariable = 'Renewed';
    const deps = { Store: units, RunDay: '2026-11-02', Metadata: UnitYearsWorld.Metadata(), EntityFactory: new UnitVersionFactory(units) };
    await expect(DecisionDateAdvance.AdvanceFixedDecisionDate(pipeline.Entity, deps)).rejects.toThrow(/Binding pipeline P-1 to unit V2 failed: pipeline save refused/);
    expect([units.Rows.map((r) => r.ID), v2.Deleted, pipeline.PredictionUnitID, pipeline.TargetVariable]).toEqual([['V1', 'V2'], false, 'V1', 'Renewed']);
  });
});

describe('OnlyAdvancedSince', () => {
  const asEntity = (cols: PredictionUnitColumns): MJMLPredictionUnitEntity => cols as unknown as MJMLPredictionUnitEntity;
  it('returns true only when non-empty and every version was authored by decision-date-advance', () => {
    const auto = asEntity({ ...v1Columns('2026-10-25', true), ID: 'V2', Version: 2, AuthoredBy: JSON.stringify(DECISION_DATE_ADVANCE_ACTOR) });
    const auto2 = asEntity({ ...v1Columns('2026-10-26', true), ID: 'V3', Version: 3, AuthoredBy: JSON.stringify(DECISION_DATE_ADVANCE_ACTOR) });
    const human = asEntity({ ...v1Columns('2026-10-26', true), ID: 'V3', Version: 3, AuthoredBy: JSON.stringify({ kind: 'human', userId: 'u1' }) });
    const otherSystem = asEntity({ ...v1Columns('2026-10-26', true), ID: 'V3', Version: 3, AuthoredBy: JSON.stringify({ kind: 'system', component: 'pipeline-migration' }) });
    const unparsable = asEntity({ ...v1Columns('2026-10-26', true), ID: 'V3', Version: 3, UnitRows: '{bad', AuthoredBy: JSON.stringify(DECISION_DATE_ADVANCE_ACTOR) });
    expect(DecisionDateAdvance.OnlyAdvancedSince([])).toBe(false);
    expect(DecisionDateAdvance.OnlyAdvancedSince([auto, auto2])).toBe(true);
    expect(DecisionDateAdvance.OnlyAdvancedSince([auto, human])).toBe(false);
    expect(DecisionDateAdvance.OnlyAdvancedSince([auto, otherSystem])).toBe(false);
    expect(DecisionDateAdvance.OnlyAdvancedSince([auto, unparsable])).toBe(false);
  });
});
