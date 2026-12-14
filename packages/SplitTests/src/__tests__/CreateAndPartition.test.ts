import { describe, expect, it } from 'vitest';

import {
  BuildStratumKey,
  HashSubjectToUnitInterval,
  PartitionAudienceRecords,
  PickVariantByHash,
  SplitTestEngine,
  type StratifiableAudienceRecord,
} from '../index';
import {
  CreateInMemorySplitTestProvider,
  CreateTestContextUser,
  TEST_ENTITY_IDS,
} from './testProviderHelper';

function buildSeededContacts(): Array<Record<string, unknown>> {
  const regions = ['NA', 'EMEA', 'APAC'];
  const tiers = ['Enterprise', 'Growth'];
  const rows: Array<Record<string, unknown>> = [];
  let idx = 1;
  for (const region of regions) {
    for (const tier of tiers) {
      for (let i = 0; i < 10; i++) {
        rows.push({
          ID: `20000000-0000-0000-0000-${String(idx).padStart(12, '0')}`,
          Name: `Contact ${idx}`,
          Region: region,
          Tier: tier,
          Email: `contact${idx}@example.test`,
        });
        idx += 1;
      }
    }
  }
  return rows;
}

describe('StratifiedPartitioner', () => {
  it('HashSubjectToUnitInterval is deterministic and falls in [0, 1)', () => {
    const h1 = HashSubjectToUnitInterval('test-salt', 'p:ent-1:rec-1');
    const h2 = HashSubjectToUnitInterval('test-salt', 'p:ent-1:rec-1');
    const h3 = HashSubjectToUnitInterval('test-salt', 'p:ent-1:rec-2');
    expect(h1).toBe(h2);
    expect(h1).toBeGreaterThanOrEqual(0);
    expect(h1).toBeLessThan(1);
    expect(h3).not.toBe(h1);
  });

  it('PickVariantByHash deterministically assigns weighted variants', () => {
    const variants = [
      { VariantID: 'v1', VariantKey: 'control', TrafficWeight: 50 },
      { VariantID: 'v2', VariantKey: 'treatment', TrafficWeight: 50 },
    ];
    const first = PickVariantByHash('pricing-v1', 'v:visitor-42', variants);
    const second = PickVariantByHash('pricing-v1', 'v:visitor-42', variants);
    expect(first.VariantKey).toBe(second.VariantKey);
  });

  it('BuildStratumKey normalizes strings, nulls, and preserves field order', () => {
    expect(BuildStratumKey({ Region: ' EMEA ', Tier: null }, ['Region', 'Tier'])).toBe(
      'Region=emea|Tier=__null__',
    );
    expect(BuildStratumKey({ Region: 'NA' }, [])).toBe('*');
  });

  it('PartitionAudienceRecords stratifies deterministically regardless of input row order', () => {
    const contacts = buildSeededContacts();
    const records: StratifiableAudienceRecord[] = contacts.map((r) => ({
      RecordID: String(r['ID']),
      StrataValues: { Region: r['Region'], Tier: r['Tier'] },
    }));
    const reversed = [...records].reverse();

    const params = {
      Variants: [
        { VariantKey: 'control', IsHoldout: false, TrafficWeight: 50 },
        { VariantKey: 'roi-angle', IsHoldout: false, TrafficWeight: 50 },
      ],
      AllocationMode: 'Percentage' as const,
      PartitionStrategy: 'Stratified' as const,
      StratifyByFields: ['Region', 'Tier'],
      HoldoutPct: 10,
      HashSalt: 'q4-campaign-salt',
    };

    const run1 = PartitionAudienceRecords({ ...params, Records: records });
    const run2 = PartitionAudienceRecords({ ...params, Records: reversed });

    expect(run1.VariantRecordIDs).toEqual(run2.VariantRecordIDs);
    expect(run1.HoldoutRecordIDs).toEqual(run2.HoldoutRecordIDs);
    expect(run1.StrataBreakdown).toEqual(run2.StrataBreakdown);

    // 60 records total, 10% holdout = 6 holdout, 27 control, 27 roi-angle
    expect(run1.HoldoutRecordIDs).toHaveLength(6);
    expect(run1.VariantRecordIDs['control']).toHaveLength(27);
    expect(run1.VariantRecordIDs['roi-angle']).toHaveLength(27);
    expect(run1.UnassignedRecordIDs).toHaveLength(0);

    // Every single stratum (6 strata x 10 records) should be balanced across control and roi-angle within +/-1
    for (const counts of Object.values(run1.StrataBreakdown)) {
      const ctrl = counts['control'] ?? 0;
      const trt = counts['roi-angle'] ?? 0;
      expect(Math.abs(ctrl - trt)).toBeLessThanOrEqual(1);
    }
  });

  it('PartitionAudienceRecords respects Fixed Count quotas and reports unassigned overflow', () => {
    const records: StratifiableAudienceRecord[] = Array.from({ length: 25 }, (_, i) => ({
      RecordID: `rec-${i + 1}`,
      StrataValues: { Segment: i % 2 === 0 ? 'SMB' : 'MidMarket' },
    }));

    const result = PartitionAudienceRecords({
      Records: records,
      Variants: [
        { VariantKey: 'control', IsHoldout: false, TrafficWeight: 0, FixedCount: 8 },
        { VariantKey: 'challenger', IsHoldout: false, TrafficWeight: 0, FixedCount: 8 },
      ],
      AllocationMode: 'Fixed Count',
      PartitionStrategy: 'Stratified',
      StratifyByFields: ['Segment'],
      HoldoutCount: 4,
      HashSalt: 'fixed-quota-salt',
    });

    expect(result.VariantRecordIDs['control']).toHaveLength(8);
    expect(result.VariantRecordIDs['challenger']).toHaveLength(8);
    expect(result.HoldoutRecordIDs).toHaveLength(4);
    expect(result.UnassignedRecordIDs).toHaveLength(5);
  });
});

describe('SplitTestEngine.CreateAndPartition', () => {
  it('partitions a list AudienceSource deterministically by StratifyByFields and writes back variant + holdout MJ: Lists', async () => {
    const contacts = buildSeededContacts();
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();

    // Seed Contacts table and source MJ: List + MJ: List Details
    for (const contact of contacts) {
      provider.InsertRow('Contacts', contact);
    }
    const sourceListId = '30000000-0000-0000-0000-000000000001';
    provider.InsertRow('MJ: Lists', {
      ID: sourceListId,
      Name: 'Q4 Outreach Audience',
      EntityID: TEST_ENTITY_IDS.Contacts,
      UserID: contextUser.ID,
    });
    for (const contact of contacts) {
      provider.InsertRow('MJ: List Details', {
        ListID: sourceListId,
        RecordID: String(contact['ID']),
        Status: 'Active',
        Sequence: 0,
      });
    }

    const result = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Q4 Email Subject Split Test',
        Slug: 'q4-email-subject-split',
        TargetKind: 'Email',
        AudienceSource: {
          Kind: 'list',
          EntityName: 'Contacts',
          ListID: sourceListId,
        },
        PartitionStrategy: 'Stratified',
        StratifyByFields: ['Region', 'Tier'],
        AllocationMode: 'Percentage',
        HoldoutPct: 10,
        Variants: [
          { VariantKey: 'control', Name: 'Control Subject', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'roi-angle', Name: 'ROI Subject', TrafficWeight: 50 },
        ],
        Goals: [
          {
            Name: 'Landing Conversion',
            GoalRole: 'Primary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { EventType: 'Form Submit', Channel: 'Web' },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider },
    );

    expect(result.SplitTestID).toBeTruthy();
    expect(result.HoldoutListID).toBeTruthy();
    expect(Object.keys(result.VariantListIDs).sort()).toEqual(['control', 'roi-angle']);
    expect(result.TotalAudienceCount).toBe(60);
    expect(result.HoldoutCount).toBe(6);
    expect(result.PartitionCounts['control']).toBe(27);
    expect(result.PartitionCounts['roi-angle']).toBe(27);

    // Verify MJ: List Details were materialized for every variant list and holdout list with zero overlap
    const allDetails = provider.GetTableRows('MJ: List Details');
    const controlMembers = allDetails
      .filter((d) => d['ListID'] === result.VariantListIDs['control'])
      .map((d) => String(d['RecordID']));
    const treatmentMembers = allDetails
      .filter((d) => d['ListID'] === result.VariantListIDs['roi-angle'])
      .map((d) => String(d['RecordID']));
    const holdoutMembers = allDetails
      .filter((d) => d['ListID'] === result.HoldoutListID)
      .map((d) => String(d['RecordID']));

    expect(controlMembers).toHaveLength(27);
    expect(treatmentMembers).toHaveLength(27);
    expect(holdoutMembers).toHaveLength(6);

    const combined = new Set([...controlMembers, ...treatmentMembers, ...holdoutMembers]);
    expect(combined.size).toBe(60);

    // Verify TargetListID was written back to variants and HoldoutListID onto SplitTest
    const savedTest = provider.GetTableRows('MJ: Split Tests').find((t) => t['ID'] === result.SplitTestID);
    expect(savedTest?.['HoldoutListID']).toBe(result.HoldoutListID);

    const savedVariants = provider
      .GetTableRows('MJ: Split Test Variants')
      .filter((v) => v['SplitTestID'] === result.SplitTestID);
    const controlRow = savedVariants.find((v) => v['VariantKey'] === 'control');
    const holdoutRow = savedVariants.find((v) => v['IsHoldout'] === true);
    expect(controlRow?.['TargetListID']).toBe(result.VariantListIDs['control']);
    expect(holdoutRow?.['TargetListID']).toBe(result.HoldoutListID);

    // Verify pre-partitioned assignments are sticky when Assign is subsequently called
    const assignedControlMember = controlMembers[0];
    const stickyLookup = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: result.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: assignedControlMember,
        },
      },
      { ContextUser: contextUser, Provider: provider },
    );
    expect(stickyLookup.WasExisting).toBe(true);
    expect(stickyLookup.VariantKey).toBe('control');
    expect(stickyLookup.AssignmentSource).toBe('Audience Partition');
  });

  it('rejects invalid inputs such as duplicate VariantKeys or Control+Holdout conflict', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Invalid Test',
          Slug: 'invalid-test',
          TargetKind: 'Page',
          Variants: [
            { VariantKey: 'dup', Name: 'A', IsControl: true, IsHoldout: true, TrafficWeight: 50 },
          ],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/IsControl and IsHoldout/);

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Dup Keys',
          Slug: 'dup-keys',
          TargetKind: 'Page',
          Variants: [
            { VariantKey: 'same', Name: 'A', TrafficWeight: 50 },
            { VariantKey: 'SAME', Name: 'B', TrafficWeight: 50 },
          ],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/Duplicate VariantKey/);

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Holdout Key Collision',
          Slug: 'holdout-key-collision',
          TargetKind: 'Page',
          HoldoutPct: 10,
          Variants: [
            { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
            { VariantKey: 'holdout', Name: 'Accidental Non-Holdout', IsHoldout: false, TrafficWeight: 50 },
          ],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/reserved when auto-creating a holdout arm/);

    // Rejects VariantKey containing ':' and whitespace-only VariantKey / empty variant Name / negative weight / invalid GoalKind
    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Colon Key Test',
          Slug: 'colon-key-test',
          TargetKind: 'Page',
          Variants: [{ VariantKey: 'tier:pro', Name: 'Pro', TrafficWeight: 100 }],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/must not contain ':'/);

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Whitespace Key Test',
          Slug: 'ws-key-test',
          TargetKind: 'Page',
          Variants: [{ VariantKey: '   ', Name: 'Blank', TrafficWeight: 100 }],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/non-empty VariantKey/);

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Empty Variant Name Test',
          Slug: 'empty-vname-test',
          TargetKind: 'Page',
          Variants: [{ VariantKey: 'control', Name: '   ', TrafficWeight: 50 }],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/non-empty Name/);

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Negative Weight Test',
          Slug: 'neg-weight-test',
          TargetKind: 'Page',
          Variants: [{ VariantKey: 'control', Name: 'Control', TrafficWeight: -10 }],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/TrafficWeight/);

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Invalid Goal Test',
          Slug: 'invalid-goal-test',
          TargetKind: 'Page',
          Variants: [{ VariantKey: 'control', Name: 'Control', TrafficWeight: 100 }],
          Goals: [
            {
              Name: '   ',
              GoalKind: 'Engagement Event',
            },
          ],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/non-empty Name/);

    // Zero rows must be persisted after any rejected create
    expect(provider.GetTableRows('MJ: Split Tests')).toHaveLength(0);
    expect(provider.GetTableRows('MJ: Split Test Variants')).toHaveLength(0);
    expect(provider.GetTableRows('MJ: Split Test Goals')).toHaveLength(0);
  });

  it('rolls back parent test, variants, goals, lists, and assignments atomically when a mid-create save fails', async () => {
    const provider = CreateInMemorySplitTestProvider({
      FailSaveOnEntities: ['MJ: Split Test Goals'],
    });
    const contextUser = CreateTestContextUser();

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Atomic Rollback Test',
          Slug: 'atomic-rollback-test',
          TargetKind: 'Page',
          Variants: [
            { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
            { VariantKey: 'challenger', Name: 'Challenger', TrafficWeight: 50 },
          ],
          Goals: [
            { Name: 'Primary Goal', GoalRole: 'Primary', GoalKind: 'Manual', Direction: 'Maximize' },
          ],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/Simulated save failure on MJ: Split Test Goals/);

    expect(provider.GetTableRows('MJ: Split Tests')).toHaveLength(0);
    expect(provider.GetTableRows('MJ: Split Test Variants')).toHaveLength(0);
    expect(provider.GetTableRows('MJ: Split Test Goals')).toHaveLength(0);
    expect(provider.GetTableRows('MJ: Lists')).toHaveLength(0);
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(0);
  });

  it('preserves distinct strata for case-sensitive non-UUID primary keys during CreateAndPartition', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();

    provider.InsertRow('Contacts', { ID: 'Key-Alpha', Name: 'Alpha Upper', Region: 'NA', Tier: 'Enterprise' });
    provider.InsertRow('Contacts', { ID: 'key-alpha', Name: 'Alpha Lower', Region: 'EMEA', Tier: 'Growth' });

    const res = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Case Sensitive Strata Test',
        Slug: 'case-sensitive-strata',
        TargetKind: 'Email',
        AudienceSource: {
          Kind: 'adhoc',
          EntityName: 'Contacts',
          RecordIDs: ['Key-Alpha', 'key-alpha'],
        },
        PartitionStrategy: 'Stratified',
        StratifyByFields: ['Region', 'Tier'],
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'variant-b', Name: 'Variant B', TrafficWeight: 50 },
        ],
      },
      { ContextUser: contextUser, Provider: provider },
    );

    expect(res.TotalAudienceCount).toBe(2);
    expect(Object.keys(res.StrataBreakdown).sort()).toEqual([
      'Region=emea|Tier=growth',
      'Region=na|Tier=enterprise',
    ]);
  });

  it('invokes the Predictive Studio scorer before opening any transaction and chunks large assignment writes across bounded transactions', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();

    let activeTransactions = 0;
    let totalTransactionsStarted = 0;
    const origBegin = provider.BeginEntityTransaction.bind(provider);
    provider.BeginEntityTransaction = async () => {
      activeTransactions += 1;
      totalTransactionsStarted += 1;
      const scope = await origBegin();
      return {
        IsNested: scope.IsNested,
        async Commit() {
          await scope.Commit();
          activeTransactions -= 1;
        },
        async Rollback() {
          await scope.Rollback();
          activeTransactions -= 1;
        },
      };
    };

    const scorerTxDepths: number[] = [];
    const audienceIds = Array.from(
      { length: 240 },
      (_, i) => `21000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
    );
    for (const id of audienceIds) {
      provider.InsertRow('Contacts', { ID: id, Name: `Bulk Contact ${id}`, Region: 'NA', Tier: 'Growth' });
    }

    const result = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Chunked Pre-Scored Partition Test',
        Slug: 'chunked-pre-scored-partition',
        TargetKind: 'Email',
        AudienceSource: {
          Kind: 'adhoc',
          EntityName: 'Contacts',
          RecordIDs: audienceIds,
        },
        PartitionStrategy: 'Stratified',
        StratifyByFields: ['Region'],
        Configuration: { PredictiveModelID: 'ml-model-tx-boundary' },
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'challenger', Name: 'Challenger', TrafficWeight: 50 },
        ],
      },
      {
        ContextUser: contextUser,
        Provider: provider,
        PredictiveScorer: {
          async ScoreVariant(input) {
            scorerTxDepths.push(activeTransactions);
            return { PredictedScore: input.VariantKey === 'challenger' ? 0.65 : 0.45 };
          },
        },
      },
    );

    // Predictive scorer MUST have executed completely outside any database transaction
    expect(scorerTxDepths).toEqual([0, 0]);
    expect(activeTransactions).toBe(0);
    // 1 metadata+lists transaction + 3 assignment write chunks (100 + 100 + 40) = 4 transactions
    expect(totalTransactionsStarted).toBe(4);
    expect(result.TotalAudienceCount).toBe(240);
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(240);
  });

  it('rejects multiple IsHoldout or multiple IsControl variants before persisting any rows and succeeds with single explicit holdout under EnforceUniqueAssignments', async () => {
    const provider = CreateInMemorySplitTestProvider({ EnforceUniqueAssignments: true });
    const contextUser = CreateTestContextUser();
    const audienceIds = Array.from(
      { length: 20 },
      (_, i) => `22000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
    );

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Multiple Holdouts',
          Slug: 'multiple-holdouts',
          TargetKind: 'Email',
          HoldoutPct: 20,
          AudienceSource: { Kind: 'adhoc', EntityName: 'Contacts', RecordIDs: audienceIds },
          Variants: [
            { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 80 },
            { VariantKey: 'holdout-a', Name: 'Holdout A', IsHoldout: true, TrafficWeight: 10 },
            { VariantKey: 'holdout-b', Name: 'Holdout B', IsHoldout: true, TrafficWeight: 10 },
          ],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/At most one variant may have IsHoldout/);

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Multiple Controls',
          Slug: 'multiple-controls',
          TargetKind: 'Email',
          Variants: [
            { VariantKey: 'control-a', Name: 'Control A', IsControl: true, TrafficWeight: 50 },
            { VariantKey: 'control-b', Name: 'Control B', IsControl: true, TrafficWeight: 50 },
          ],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/At most one variant may have IsControl/);

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Holdout Only',
          Slug: 'holdout-only',
          TargetKind: 'Email',
          Variants: [{ VariantKey: 'holdout-a', Name: 'Holdout A', IsHoldout: true, TrafficWeight: 100 }],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/At least one non-holdout variant/);

    expect(provider.GetTableRows('MJ: Split Tests')).toHaveLength(0);
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(0);
    expect(provider.GetTableRows('MJ: Lists')).toHaveLength(0);

    // Single explicit IsHoldout variant partitions cleanly without duplicate assignments or duplicate holdout lists
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Single Explicit Holdout',
        Slug: 'single-explicit-holdout',
        TargetKind: 'Email',
        HoldoutPct: 20,
        AudienceSource: { Kind: 'adhoc', EntityName: 'Contacts', RecordIDs: audienceIds },
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50 },
          { VariantKey: 'custom-holdout', Name: 'Custom Holdout', IsHoldout: true, TrafficWeight: 20 },
        ],
      },
      { ContextUser: contextUser, Provider: provider },
    );

    expect(created.HoldoutListID).toBeTruthy();
    expect(created.HoldoutCount).toBe(4);
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(20);
    // 2 active variant lists + 1 holdout list = 3 lists total
    expect(provider.GetTableRows('MJ: Lists')).toHaveLength(3);
  });

  it('stages CreateAndPartition in Draft until all assignment chunks commit and keeps test in Draft on mid-sequence chunk failure', async () => {
    let assignmentSavesSeen = 0;
    const observedStatusesDuringChunks: string[] = [];
    const provider = CreateInMemorySplitTestProvider({
      BeforeSaveHook(entityName) {
        if (entityName === 'MJ: Split Test Assignments') {
          assignmentSavesSeen += 1;
          const testRow = provider.GetTableRows('MJ: Split Tests')[0];
          if (testRow && assignmentSavesSeen === 1) {
            observedStatusesDuringChunks.push(String(testRow['Status']));
          }
          // Fail mid-way through chunk 2 of 3 (after chunk 1's 100 assignments committed)
          if (assignmentSavesSeen === 150) {
            throw new Error('Simulated mid-sequence assignment chunk failure');
          }
        }
      },
    });
    const contextUser = CreateTestContextUser();
    const audienceIds = Array.from(
      { length: 240 },
      (_, i) => `23000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
    );

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Chunk Failure Staging Test',
          Slug: 'chunk-failure-staging-test',
          TargetKind: 'Email',
          Status: 'Running',
          AudienceSource: { Kind: 'adhoc', EntityName: 'Contacts', RecordIDs: audienceIds },
          Variants: [
            { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
            { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50 },
          ],
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/chunk 2\/3.*committed 100\/240.*'Draft' status/i);

    // During chunk 1, the test was staged in Draft (not yet Running)
    expect(observedStatusesDuringChunks).toEqual(['Draft']);

    // After chunk 2 failed and rolled back, the test MUST remain in Draft with only chunk 1's 100 assignments committed
    const savedTest = provider.GetTableRows('MJ: Split Tests')[0];
    expect(savedTest?.['Status']).toBe('Draft');
    expect(savedTest?.['StartedAt']).toBeNull();
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(100);

    // Live Assign against the failed test must treat it as Draft (non-serving) and not persist new assignments
    const assignAttempt = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: String(savedTest['ID']),
        Subject: { SubjectKind: 'Visitor', VisitorID: '55000000-0000-0000-0000-000000000001' },
      },
      { ContextUser: contextUser, Provider: provider },
    );
    expect(assignAttempt.SplitTestStatus).toBe('Draft');
    expect(assignAttempt.LifecycleOverridden).toBe(true);
    expect(assignAttempt.VariantKey).toBe('control');
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(100);
  });

  it('rejects CreateAndPartition inputs that violate SplitTest/Variant SQL CHECK constraints before writing any rows', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };
    const baseVariants = [
      { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
      { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50 },
    ];

    // MinSampleSizePerVariant must be a positive integer (> 0)
    for (const badMin of [0, -1, 10.5]) {
      await expect(
        SplitTestEngine.Instance.CreateAndPartition(
          {
            Name: 'Bad Min Sample',
            Slug: `bad-min-${badMin}`,
            TargetKind: 'Page',
            MinSampleSizePerVariant: badMin,
            Variants: baseVariants,
          },
          opts,
        ),
      ).rejects.toThrow(/MinSampleSizePerVariant must be a positive integer/);
    }

    // AttributionWindowHours must be a positive integer (> 0)
    for (const badHours of [0, -24, 12.5]) {
      await expect(
        SplitTestEngine.Instance.CreateAndPartition(
          {
            Name: 'Bad Attribution Hours',
            Slug: `bad-hours-${badHours}`,
            TargetKind: 'Page',
            AttributionWindowHours: badHours,
            Variants: baseVariants,
          },
          opts,
        ),
      ).rejects.toThrow(/AttributionWindowHours must be a positive integer/);
    }

    // HoldoutCount must be a non-negative integer
    for (const badHoldout of [-1, 3.5]) {
      await expect(
        SplitTestEngine.Instance.CreateAndPartition(
          {
            Name: 'Bad Holdout Count',
            Slug: `bad-holdout-${badHoldout}`,
            TargetKind: 'Page',
            HoldoutCount: badHoldout,
            Variants: baseVariants,
          },
          opts,
        ),
      ).rejects.toThrow(/HoldoutCount must be a non-negative integer/);
    }

    // Variant FixedCount must be a non-negative integer
    for (const badFixed of [-2, 4.25]) {
      await expect(
        SplitTestEngine.Instance.CreateAndPartition(
          {
            Name: 'Bad Fixed Count',
            Slug: `bad-fixed-${badFixed}`,
            TargetKind: 'Page',
            AllocationMode: 'Fixed Count',
            Variants: [
              { VariantKey: 'control', Name: 'Control', IsControl: true, FixedCount: badFixed },
              { VariantKey: 'alt', Name: 'Alt', FixedCount: 10 },
            ],
          },
          opts,
        ),
      ).rejects.toThrow(/FixedCount must be a non-negative integer/);
    }

    // OwnerEntityID and OwnerRecordID must either both be set or both be omitted (CK_SplitTest_OwnerPair)
    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Owner Entity Only',
          Slug: 'owner-entity-only',
          TargetKind: 'Email',
          OwnerEntityID: TEST_ENTITY_IDS.Contacts,
          Variants: baseVariants,
        },
        opts,
      ),
    ).rejects.toThrow(/OwnerEntityID and OwnerRecordID/);

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Owner Record Only',
          Slug: 'owner-record-only',
          TargetKind: 'Email',
          OwnerRecordID: 'rec-123',
          Variants: baseVariants,
        },
        opts,
      ),
    ).rejects.toThrow(/OwnerEntityID and OwnerRecordID/);

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Owner Whitespace Partner',
          Slug: 'owner-whitespace-partner',
          TargetKind: 'Email',
          OwnerEntityID: TEST_ENTITY_IDS.Contacts,
          OwnerRecordID: '   ',
          Variants: baseVariants,
        },
        opts,
      ),
    ).rejects.toThrow(/OwnerEntityID and OwnerRecordID/);

    expect(provider.GetTableRows('MJ: Split Tests')).toHaveLength(0);

    // Valid paired OwnerEntityID + OwnerRecordID and integer INT-backed values succeed cleanly
    const valid = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Valid Schema Constraints',
        Slug: 'valid-schema-constraints',
        TargetKind: 'Email',
        OwnerEntityID: TEST_ENTITY_IDS.Contacts,
        OwnerRecordID: 'owner-rec-1',
        HoldoutCount: 0,
        AttributionWindowHours: 48,
        MinSampleSizePerVariant: 25,
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50, FixedCount: 0 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50, FixedCount: 10 },
        ],
      },
      opts,
    );
    expect(valid.SplitTestID).toBeTruthy();
    const persisted = provider.GetTableRows('MJ: Split Tests').find((r) => r['ID'] === valid.SplitTestID)!;
    expect(persisted['OwnerEntityID']).toBe(TEST_ENTITY_IDS.Contacts);
    expect(persisted['OwnerRecordID']).toBe('owner-rec-1');
  });
});
