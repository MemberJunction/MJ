import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { IsValidUUID, UUIDSet, UUIDsEqual } from '../../MJGlobal/dist/index.js';
import { GenerateCarryoverToken, ResolveCarryoverTokenSecret, VerifyCarryoverToken } from '../../SplitTests/dist/index.js';
import {
  MARKETING_CORE_DEMO_DOMAIN,
  MARKETING_CORE_WORLD,
  countSeededMarketingCoreWorldRecords,
} from '../world/marketing-core-world.mjs';
import {
  BuildSummitCommsAudience,
  MARKETING_CORE_ENTITY_NAMES as N,
  MARKETING_CORE_STAGES,
  SUMMIT_PARTITION_HASH_SALT,
  buildMarketingCoreContextUser,
  buildMarketingCoreWorldEntityInfos,
  collectFixtureMetadataIds,
  runMarketingCoreSlice8Check,
  runMarketingCoreWebStudioCrossPillarCheck,
  InjectMachineConversionProbe,
  RunTeamPassesBanditCheck,
  UnflagProbe,
  MARKETING_CORE_CROSS_PILLAR_ASSERTIONS,
} from './marketing-core-slice8.check.mjs';
import { BuildTraffic, CountSplitTestOutcomes, DeterministicUUID, WEB_STUDIO_WORLD } from '../world/web-studio-seed.mjs';
import { createMarketingCoreWorldProvider } from './marketing-core-slice8.provider.mjs';

const SOURCE_FILES = [
  new URL('../world/marketing-core-world.mjs', import.meta.url),
  new URL('./marketing-core-slice8.check.mjs', import.meta.url),
  new URL('./marketing-core-slice8.provider.mjs', import.meta.url),
  new URL('./marketing-core-slice8.scenarios.mjs', import.meta.url),
  new URL('./marketing-core-slice8.test.mjs', import.meta.url),
];
const SCENARIOS_FILE = fileURLToPath(new URL('./marketing-core-slice8.scenarios.mjs', import.meta.url));

/**
 * Tenant and vendor names that must never appear in synthetic fixtures. Patterns are written with
 * character classes so this file does not itself contain the literal strings it guards against.
 */
const DISALLOWED_TENANT_PATTERNS = [/b[l]ue\s*-?c[y]press/i, /c[i]matri/i, /s[o]und\s*-?post/i, /\ba[m]ith\b/i];

/** Shapes that indicate real credentials or personal data rather than synthetic placeholders. */
const SECRET_OR_PII_PATTERNS = [
  /\bsk-[A-Za-z0-9]{16,}/, // provider API keys
  /\bAKIA[0-9A-Z]{16}\b/, // cloud access keys
  /\b\d{3}-\d{2}-\d{4}\b/, // national ID numbers
  /\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/, // phone numbers
];

const MS_PER_HOUR = 60 * 60 * 1000; // Millisecond conversion for carryover TTL hours
const CARRYOVER_TTL_HOURS = 72; // Matches the world's split-test group CarryoverTokenTTLHours

/** Runs one isolated-provider scenario in a fresh Node process and returns its JSON result. */
function runScenario(name) {
  const stdout = execFileSync(process.execPath, [SCENARIOS_FILE, name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(stdout.trim().split('\n').pop());
}

function assertSnapshotsEqual(actual, expected, message) {
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), message);
}

// ---------------------------------------------------------------------------------------------
// Fixture hygiene
// ---------------------------------------------------------------------------------------------

describe('Marketing Core cross-pillar world fixture', () => {
  it('contains zero disallowed tenant names, secrets, or personal data', () => {
    for (const file of SOURCE_FILES) {
      const text = readFileSync(fileURLToPath(file), 'utf8');
      for (const pattern of DISALLOWED_TENANT_PATTERNS) {
        assert.equal(pattern.test(text), false, `${file.pathname} matches disallowed pattern ${pattern}`);
      }
      for (const pattern of SECRET_OR_PII_PATTERNS) {
        assert.equal(pattern.test(text), false, `${file.pathname} matches secret/PII pattern ${pattern}`);
      }
    }
  });

  it('uses only reserved .example addresses and URLs', () => {
    const addresses = [...MARKETING_CORE_WORLD.users, ...MARKETING_CORE_WORLD.people].map((p) => p.Email);
    assert.ok(addresses.length > 0);
    for (const email of addresses) {
      assert.ok(email.endsWith(`@${MARKETING_CORE_DEMO_DOMAIN}`), `${email} must use the reserved demo domain`);
    }
    for (const file of SOURCE_FILES) {
      const text = readFileSync(fileURLToPath(file), 'utf8');
      for (const match of text.matchAll(/https?:\/\/([A-Za-z0-9.${}_-]+)/g)) {
        const host = match[1];
        assert.ok(host.endsWith('.example') || host.includes('MARKETING_CORE_DEMO_DOMAIN'), `non-reserved host ${host}`);
      }
    }
  });

  it('seeds visitors and every source-list detail, and the seed count matches the provider tables', () => {
    const provider = createMarketingCoreWorldProvider();
    const tableTotal = Object.values(provider.CountRows()).reduce((sum, n) => sum + n, 0);
    assert.equal(countSeededMarketingCoreWorldRecords(), tableTotal);
    assert.equal(provider.GetTableRows(N.Visitors).length, MARKETING_CORE_WORLD.visitors.length);
    assert.equal(provider.GetTableRows(N.ListDetails).length, MARKETING_CORE_WORLD.people.length);
    const optedOut = MARKETING_CORE_WORLD.people.filter((p) => p.MarketingConsent !== 'Opted In');
    assert.equal(optedOut.length, 2);
    assert.equal(MARKETING_CORE_WORLD.people[0].Name, 'Elena Vance');
  });

  it('gives every fixture entity, field and permission a distinct, valid UUID', () => {
    const ids = collectFixtureMetadataIds(buildMarketingCoreWorldEntityInfos());
    assert.equal(new UUIDSet(ids).Size, ids.length);
    for (const id of ids) assert.ok(IsValidUUID(id), `${id} must be a valid UUID`);
  });
});

describe('BuildSummitCommsAudience', () => {
  it('subtracts holdout members and non-consented principals, comparing IDs case-insensitively', () => {
    const [p1, p2, p3] = MARKETING_CORE_WORLD.people;
    const optedOut = MARKETING_CORE_WORLD.people[19];
    const audience = BuildSummitCommsAudience(MARKETING_CORE_WORLD.people, [p1.ID.toUpperCase(), p2.ID, optedOut.ID], [p2.ID]);
    assert.deepEqual(
      audience.map((p) => p.ID),
      [p1.ID],
    );
    assert.equal(new UUIDSet(audience.map((p) => p.ID)).Has(p3.ID), false);
  });
});

// ---------------------------------------------------------------------------------------------
// The in-memory provider models production constraints
// ---------------------------------------------------------------------------------------------

describe('Marketing Core world provider constraints', () => {
  const user = buildMarketingCoreContextUser();

  it('refuses API creates of MJ: Engagement Events, as AllowCreateAPI: false requires', async () => {
    const provider = createMarketingCoreWorldProvider();
    assert.equal(provider.EntityByName(N.EngagementEvents).AllowCreateAPI, false);
    const event = await provider.GetEntityObject(N.EngagementEvents, user);
    event.NewRecord();
    event.EventType = 'Page View';
    event.Channel = 'Web';
    event.OccurredAt = new Date(MARKETING_CORE_WORLD.campaignNow);
    await assert.rejects(() => event.Save(), /CREATE not allowed for entity MJ: Engagement Events/);
    assert.equal(provider.GetTableRows(N.EngagementEvents).length, 0);
  });

  it('fails views with unsupported filter syntax, unknown fields, or undeclared entities', async () => {
    const provider = createMarketingCoreWorldProvider();
    const like = await provider.RunView({ EntityName: N.People, ExtraFilter: "Name LIKE 'Summit%'", ResultType: 'simple' }, user);
    const unknownField = await provider.RunView({ EntityName: N.People, ExtraFilter: "Nickname = 'x'", ResultType: 'simple' }, user);
    const unknownEntity = await provider.RunView({ EntityName: 'MJ: Not An Entity', ResultType: 'simple' }, user);
    for (const result of [like, unknownField, unknownEntity]) assert.equal(result.Success, false);
    assert.equal(provider.RejectedQueries.length, 3);
    await assert.rejects(() => provider.GetEntityObject('MJ: Not An Entity', user), /not found in metadata/);
  });

  it('parses the whole filter before evaluating rows: empty tables and unreachable branches still reject bad syntax', async () => {
    const provider = createMarketingCoreWorldProvider();
    assert.equal(provider.GetTableRows(N.SplitTests).length, 0);
    const onEmpty = await provider.RunView({ EntityName: N.SplitTests, ExtraFilter: "Slug LIKE 'x%'", ResultType: 'simple' }, user);
    const unreachableOr = await provider.RunView(
      { EntityName: N.People, ExtraFilter: "Name IS NOT NULL OR Name LIKE 'x%'", ResultType: 'simple' },
      user,
    );
    const unreachableAnd = await provider.RunView(
      { EntityName: N.People, ExtraFilter: "Name = 'nobody' AND (Email LIKE 'x%')", ResultType: 'simple' },
      user,
    );
    const unknownInBranch = await provider.RunView({ EntityName: N.People, ExtraFilter: "Name IS NULL AND Nickname = 'x'", ResultType: 'simple' }, user);
    for (const result of [onEmpty, unreachableOr, unreachableAnd, unknownInBranch]) assert.equal(result.Success, false);
    assert.equal(provider.RejectedQueries.length, 4);
    const supported = await provider.RunView({ EntityName: N.People, ExtraFilter: "(Name = 'nobody') OR Region IS NOT NULL", ResultType: 'simple' }, user);
    assert.equal(supported.Success, true);
    assert.equal(supported.Results.length, MARKETING_CORE_WORLD.people.length);
  });

  it('refuses a create whose primary key already exists instead of overwriting the row', async () => {
    const provider = createMarketingCoreWorldProvider();
    const existing = { ...provider.GetTableRows(N.People)[0] };
    const person = await provider.GetEntityObject(N.People, user);
    person.NewRecord();
    person.ID = existing.ID.toUpperCase();
    person.Name = 'Overwrite Attempt';
    person.Email = `overwrite@${MARKETING_CORE_DEMO_DOMAIN}`;
    assert.equal(await person.Save(), false);
    assert.match(person.LatestResult.CompleteMessage, /PRIMARY KEY/);
    assert.deepEqual(provider.GetTableRows(N.People)[0], existing, 'the existing row must be unchanged');
    assert.equal(provider.GetTableRows(N.People).length, MARKETING_CORE_WORLD.people.length);
  });

  it('rejects undeclared fields, missing required fields, and dangling foreign keys', async () => {
    const provider = createMarketingCoreWorldProvider();
    const detail = await provider.GetEntityObject(N.ListDetails, user);
    detail.NewRecord();
    assert.throws(() => {
      detail.Nickname = 'x';
    }, /not declared on entity MJ: List Details/);
    detail.RecordID = MARKETING_CORE_WORLD.people[0].ID;
    assert.equal(await detail.Save(), false);
    assert.match(detail.LatestResult.CompleteMessage, /ListID is required/);
    detail.ListID = 'a8ffffff-0000-4000-8000-000000000000';
    assert.equal(await detail.Save(), false);
    assert.match(detail.LatestResult.CompleteMessage, /references missing MJ: Lists/);
  });

  it('accepts engagement rows only through the parameterized server-side insert', async () => {
    const provider = createMarketingCoreWorldProvider();
    const sql = 'INSERT INTO [__mj].[EngagementEvent] ([ID], [EventType], [Channel], [IsMachineEvent], [OccurredAt]) VALUES (@p0, @p1, @p2, @p3, @p4)';
    const id = 'a8c00000-0000-4000-8000-000000000001';
    await provider.ExecuteSQL(sql, [id, 'Page View', 'Web', false, new Date(MARKETING_CORE_WORLD.campaignNow)], { isMutation: true }, user);
    assert.equal(provider.GetTableRows(N.EngagementEvents).length, 1);
    await assert.rejects(() => provider.ExecuteSQL('DELETE FROM [__mj].[EngagementEvent]', [], { isMutation: true }, user), /Unsupported SQL/);
    await assert.rejects(
      () => provider.ExecuteSQL(sql, [id, 'Page View', 'Web', false, new Date()], { isMutation: true }, user),
      /PRIMARY KEY/,
    );
  });
});

describe('Carryover tokens use explicit secrets and clocks', () => {
  it('verifies before the TTL boundary and expires one second past it', () => {
    const secret = MARKETING_CORE_WORLD.carryoverSecret;
    const signedAt = new Date(MARKETING_CORE_WORLD.campaignNow).getTime();
    const token = GenerateCarryoverToken(MARKETING_CORE_WORLD.splitTestGroup.ID, 'B', {
      Secret: secret,
      TTLHours: CARRYOVER_TTL_HOURS,
      NowMs: signedAt,
    });
    const expiresAt = signedAt + CARRYOVER_TTL_HOURS * MS_PER_HOUR;
    assert.equal(VerifyCarryoverToken(token, { Secret: secret, NowMs: expiresAt - 1 }).Valid, true);
    const expired = VerifyCarryoverToken(token, { Secret: secret, NowMs: expiresAt + 1000 });
    assert.equal(expired.Valid, false);
    assert.equal(expired.ErrorCode, 'EXPIRED_TOKEN');
    assert.equal(VerifyCarryoverToken(token, { Secret: 'a-different-synthetic-secret', NowMs: signedAt }).ErrorCode, 'INVALID_SIGNATURE');
  });
});

// ---------------------------------------------------------------------------------------------
// Cross-pillar check on the shared provider
// ---------------------------------------------------------------------------------------------

/**
 * One provider for the in-process scenarios. Like a real server, the process-wide `BrandKitEngine` binds
 * to the first provider it loads from, so in-process runs share this world; scenarios that need their own
 * world run in a child process (see `marketing-core-slice8.scenarios.mjs`). Every run must restore the
 * world exactly, which the next run also depends on.
 */
const sharedProvider = createMarketingCoreWorldProvider();
const seededSnapshot = sharedProvider.SnapshotTables();

function assertWorldRestored() {
  assertSnapshotsEqual(sharedProvider.SnapshotTables(), seededSnapshot, 'the world must be restored exactly');
  assert.deepEqual(sharedProvider.RejectedQueries, [], 'the check must only issue supported, declared queries');
}

describe('Marketing Core cross-pillar integration check', () => {
  it('passes Brand -> BrandKit -> SplitTest -> Engagement -> Comms -> Workflow and cleans up', async () => {
    const secretBefore = ResolveCarryoverTokenSecret();
    const viewsBefore = sharedProvider.ViewLog.length;
    const report = await runMarketingCoreSlice8Check(sharedProvider);
    assert.equal(report.passed, true);
    assert.deepEqual(report.stages, [...MARKETING_CORE_STAGES]);
    assert.equal(report.assertionsPassed, 13);
    assert.deepEqual(report.cleanup.failures, []);
    assert.equal(report.cleanup.verified, true);
    assert.ok(report.cleanup.deleted > 0);
    assert.match(report.execution.engagement, /synthetic entity-validated parameterized INSERT on the in-memory fixture provider/);
    assert.match(report.execution.comms, /local consent contract/);
    assert.match(report.execution.workflow, /local enrollment contract/);
    assert.equal(report.summary.HoldoutCount, 2);
    assert.equal(report.summary.ConversionsA, 2);
    assert.equal(report.summary.ConversionsB, 4);
    assert.equal(report.summary.ExcludedMachineEventCount, 3);
    assert.equal(report.summary.Workflow, 'Northstar Onboarding');
    assertMembershipInvariants(report);
    assert.equal(ResolveCarryoverTokenSecret(), secretBefore, 'the check must never change the process carryover secret');
    assertCleanupReadsUncached(viewsBefore);
    assertWorldRestored();
  });

  it('partitions identically across clean runs with different markers (stable HashSalt)', async () => {
    const first = await runMarketingCoreSlice8Check(sharedProvider);
    assertWorldRestored();
    const second = await runMarketingCoreSlice8Check(sharedProvider);
    assert.notEqual(first.runMarker, second.runMarker, 'each run gets its own marker');
    assert.ok(SUMMIT_PARTITION_HASH_SALT.length > 0);
    assert.deepEqual(second.membership, first.membership, 'arm, holdout, converter, audience and enrollment membership must be identical');
    assert.deepEqual(second.summary, first.summary);
    assert.deepEqual(second.assertions, first.assertions);
    assertWorldRestored();
  });

  it('fails when persisted conversions are attributed to different people in the same arms', async () => {
    const reassigned = { count: 0 };
    const EngagementIngestor = async (events) => {
      const principals = new UUIDSet(events.map((e) => e.PrincipalRecordID));
      for (const target of firstHumanEventPerArm(events)) {
        const replacement = armMemberNotIn(target.SplitTestVariantID, principals);
        target.PrincipalRecordID = replacement;
        principals.Add(replacement);
        reassigned.count += 1;
      }
      await insertEventsDirect(sharedProvider, events);
    };
    await assert.rejects(
      () => runMarketingCoreSlice8Check(sharedProvider, { EngagementIngestor }),
      (err) => {
        assert.match(err.message, /expected attribution tuples/);
        assert.deepEqual(err.MarketingCoreCleanup.failures, []);
        assert.equal(err.MarketingCoreCleanup.verified, true);
        return true;
      },
    );
    assert.equal(reassigned.count, 2);
    assertWorldRestored();
  });

  it('refuses the synthetic engagement insert off the fixture provider unless the entity opts in to direct SQL', async () => {
    sharedProvider.MarketingCoreFixture = false;
    try {
      await assert.rejects(
        () => runMarketingCoreSlice8Check(sharedProvider),
        (err) => {
          assert.match(err.message, /AllowDirectSQLInsert/);
          assert.match(err.message, /options\.EngagementIngestor/);
          assert.equal(err.MarketingCoreCleanup.verified, true);
          return true;
        },
      );
      assertWorldRestored();
      const info = sharedProvider.EntityByName(N.EngagementEvents);
      info.AllowDirectSQLInsert = true;
      try {
        const report = await runMarketingCoreSlice8Check(sharedProvider);
        assert.equal(report.passed, true);
        assert.match(report.execution.engagement, /opts in with AllowDirectSQLInsert/);
      } finally {
        info.AllowDirectSQLInsert = false;
      }
    } finally {
      sharedProvider.MarketingCoreFixture = true;
    }
    assertWorldRestored();
  });

  for (const stage of MARKETING_CORE_STAGES) {
    it(`cleans up every run-owned record when stage '${stage}' fails`, async () => {
      await assert.rejects(
        () => runMarketingCoreSlice8Check(sharedProvider, { InjectFailureAt: stage }),
        (err) => {
          assert.match(err.message, new RegExp(`Injected failure at stage '${stage}'`));
          assert.deepEqual(err.MarketingCoreCleanup.failures, []);
          assert.equal(err.MarketingCoreCleanup.verified, true);
          return true;
        },
      );
      assertWorldRestored();
    });
  }

  it('routes engagement, comms and workflow through post-merge hooks when supplied', async () => {
    const hooks = buildHookDoubles(sharedProvider);
    const report = await runMarketingCoreSlice8Check(sharedProvider, hooks.options);
    assert.equal(report.passed, true);
    assert.match(report.execution.engagement, /hook: options.EngagementIngestor/);
    assert.match(report.execution.comms, /hook options.CommsAudienceSender/);
    assert.match(report.execution.workflow, /hook: options.WorkflowEnroller/);
    assert.equal(hooks.calls.ingested, 9);
    assert.match(report.execution.engagement, /validated engagement ingestion adapter/);
    assert.ok(hooks.calls.sender >= 1);
    assertMembershipInvariants(report);
    assertWorldRestored();
  });
});

/** Exact-set invariants derived from the world's consent records, independent of the check's builders. */
function assertMembershipInvariants(report) {
  const { AudienceIDs, SuppressedIDs, EnrolledIDs } = report.membership;
  const optedOut = new UUIDSet(MARKETING_CORE_WORLD.people.filter((p) => p.MarketingConsent !== 'Opted In').map((p) => p.ID));
  const suppressed = new UUIDSet(SuppressedIDs);
  const audience = new UUIDSet(AudienceIDs);
  assert.equal(suppressed.Size, report.summary.HoldoutCount, 'exactly the holdout members are suppressed');
  for (const id of AudienceIDs) {
    assert.equal(suppressed.Has(id), false, 'a suppressed holdout member reached the audience');
    assert.equal(optedOut.Has(id), false, 'an opted-out principal reached the audience');
  }
  const servedOptedOut = [...optedOut].filter((id) => !suppressed.Has(id)).length;
  assert.equal(audience.Size, MARKETING_CORE_WORLD.people.length - suppressed.Size - servedOptedOut);
  assert.equal(EnrolledIDs.length, report.summary.EnrolledCount);
  const expectedEnrolled = report.membership.HumanConverterIDs.filter((id) => audience.Has(id));
  assert.deepEqual(new UUIDSet(EnrolledIDs).Size, EnrolledIDs.length);
  assert.equal(EnrolledIDs.length, expectedEnrolled.length);
  for (const id of expectedEnrolled) assert.ok(new UUIDSet(EnrolledIDs).Has(id), `consented converter ${id} must be enrolled`);
  for (const id of report.membership.MachineOnlyIDs) assert.equal(new UUIDSet(EnrolledIDs).Has(id), false, 'bot-only principal enrolled');
}

/** Cleanup and verification reads (`ID IN (...)` filters) must all bypass the cache. */
function assertCleanupReadsUncached(fromIndex) {
  const cleanupReads = sharedProvider.ViewLog.slice(fromIndex).filter((v) => String(v.ExtraFilter ?? '').startsWith('ID IN ('));
  assert.ok(cleanupReads.length > 0, 'cleanup must read the owned IDs back');
  for (const view of cleanupReads) assert.equal(view.BypassCache, true, `cleanup read on ${view.EntityName} must bypass the cache`);
}

/** The first human conversion event of each arm (same variant ID, same count — only the person changes). */
function firstHumanEventPerArm(events) {
  const humans = events.filter((e) => !e.IsMachineEvent);
  const firstA = humans[0];
  const firstB = humans.find((e) => !UUIDsEqual(e.SplitTestVariantID, firstA.SplitTestVariantID));
  return [firstA, firstB];
}

/** A member of the variant's arm (from the persisted assignments) whose ID is not yet used by any event. */
function armMemberNotIn(variantId, used) {
  const assignment = sharedProvider
    .GetTableRows(N.SplitTestAssignments)
    .find((a) => a.RecordID != null && UUIDsEqual(a.SplitTestVariantID, variantId) && !used.Has(a.RecordID));
  assert.ok(assignment, 'the arm must have an unused member to reassign to');
  return String(assignment.RecordID);
}

async function insertEventsDirect(provider, events) {
  const user = buildMarketingCoreContextUser();
  for (const event of events) {
    const columns = Object.keys(event);
    const sql = `INSERT INTO [__mj].[EngagementEvent] (${columns.map((c) => `[${c}]`).join(', ')}) VALUES (${columns.map((_, i) => `@p${i}`).join(', ')})`;
    await provider.ExecuteSQL(sql, columns.map((c) => event[c]), { isMutation: true }, user);
  }
}

/**
 * Test doubles standing in for merged services. The ingestor writes through the provider's server-side
 * insert; the sender reads the partition lists while they exist; the enroller keeps its own membership.
 */
function buildHookDoubles(provider) {
  const calls = { ingested: 0, sender: 0 };
  const enrolled = new UUIDSet();
  const EngagementIngestor = async (events) => {
    await insertEventsDirect(provider, events);
    calls.ingested += events.length;
  };
  const CommsAudienceSender = async ({ VariantListIDs, HoldoutListID }) => {
    calls.sender += 1;
    const listIds = Object.values(VariantListIDs).filter((id) => !UUIDsEqual(id, HoldoutListID));
    const rows = provider.GetTableRows(N.ListDetails).filter((d) => new UUIDSet(listIds).Has(d.ListID));
    const optedIn = new UUIDSet(MARKETING_CORE_WORLD.people.filter((p) => p.MarketingConsent === 'Opted In').map((p) => p.ID));
    return { RecipientRecordIDs: rows.map((d) => String(d.RecordID)).filter((id) => optedIn.Has(id)) };
  };
  const WorkflowEnroller = {
    async Enroll(ids) {
      let added = 0;
      for (const id of ids) {
        if (enrolled.Has(id)) continue;
        enrolled.Add(id);
        added += 1;
      }
      return { EnrolledCount: added, CreatedRecords: [] };
    },
    async Members() {
      return [...enrolled];
    },
  };
  return { calls, options: { EngagementIngestor, CommsAudienceSender, WorkflowEnroller } };
}

// ---------------------------------------------------------------------------------------------
// Isolated-provider scenarios (each in a fresh process; the shared provider stays clean)
// ---------------------------------------------------------------------------------------------

describe('Marketing Core cleanup on isolated providers', () => {
  it('leaves a pre-existing same-slug split test, its lists, and a published brand kit version untouched', () => {
    const result = runScenario('foreignRecordsSurvive');
    assert.match(result.earlyFailure.message, /Injected failure at stage 'brand'/);
    assert.deepEqual(result.earlyFailure.cleanup.failures, []);
    assertSnapshotsEqual(result.afterEarly, result.before, 'an early failure must not touch foreign records');
    assert.equal(result.passed, true);
    assertSnapshotsEqual(result.afterFull, result.before, 'a full run must not touch foreign records');
    assert.deepEqual(result.rejected, []);
  });

  it('keeps the foreign brand kit published pointer and version status', () => {
    const result = runScenario('foreignBrandKitUntouched');
    assert.equal(result.passed, true);
    assert.ok(UUIDsEqual(result.pointer, 'a8b00000-0000-4000-8000-000000000001'), 'the foreign published pointer must be unchanged');
    assert.equal(result.status, 'Published');
  });

  it('reports delete failures, fails the run, and still removes everything else', () => {
    const result = runScenario('deleteFailure');
    assert.equal(result.passed, false);
    assert.equal(result.cleanup.verified, false);
    assert.ok(result.cleanup.failures.some((f) => f.includes(N.EngagementEvents)));
    assert.ok(result.leftoverEvents > 0, 'the undeletable events remain and are reported');
    for (const entityName of [N.Brands, N.BrandKits, N.BrandKitAssets, N.BrandKitVersions]) {
      assert.equal(result.after[entityName].length, result.before[entityName].length, `${entityName} must still be cleaned up`);
    }
  });

  it('records failed cleanup reads with entity and filter context and preserves the primary error', () => {
    const result = runScenario('readFailureDuringCleanup');
    assert.equal(result.threw, true);
    assert.match(result.message, /Injected failure at stage 'workflow'/);
    assert.equal(result.cleanup.verified, false);
    assert.ok(result.cleanup.failures.some((f) => f.startsWith(`Read ${N.Lists} [ID IN (`)));
    assert.equal(result.leftoverBrands, 1, 'independent cleanup steps still ran');
  });

  it('accumulates thrown deletes without replacing the primary error or stopping later cleanup', () => {
    const result = runScenario('throwingDeleteDuringCleanup');
    assert.equal(result.threw, true);
    assert.match(result.message, /Injected failure at stage 'engagement'/);
    assert.ok(result.cleanup.failures.some((f) => f.includes('Simulated connection loss')));
    assert.equal(result.cleanup.verified, false);
    assert.equal(result.runOwnedKitsLeft, 0, 'brand cleanup still ran after the failing split-test step');
  });

  it('refuses to run, and deletes nothing, when the run-owned slug already exists', () => {
    const result = runScenario('collisionRefused');
    assert.equal(result.threw, true);
    assert.equal(result.name, 'MarketingCoreCollisionError');
    assert.equal(result.cleanup.deleted, 0);
    assert.deepEqual(result.cleanup.failures, []);
    assertSnapshotsEqual(result.after, result.before, 'a collision must leave the foreign records untouched');
  });

  it('keeps a same-slug test and same-name lists created after the collision check when the brand stage fails', () => {
    const result = runScenario('concurrentCollisionBeforeBrandFailure');
    assert.equal(result.injected, true, 'the concurrent writer must have run after the collision check');
    assert.match(result.error.message, /Injected failure at stage 'brand'/);
    assert.deepEqual(result.error.cleanup.failures, []);
    assert.equal(result.error.cleanup.verified, true);
    assert.deepEqual(result.foreign, { present: 8, total: 8 }, 'every concurrently created foreign row must survive');
    assertSnapshotsEqual(result.after, result.restored, 'cleanup must remove only the run-owned rows');
  });

  it('keeps same-name lists created after partitioning when a full run cleans up', () => {
    const result = runScenario('concurrentListsAfterPartition');
    assert.equal(result.injected, true, 'the concurrent writer must have run after partitioning');
    assert.equal(result.passed, true);
    assert.deepEqual(result.cleanup.failures, []);
    assert.deepEqual(result.foreign, { present: 6, total: 6 }, 'every concurrently created foreign list and member must survive');
    assertSnapshotsEqual(result.after, result.restored, 'cleanup must remove only the run-owned rows');
  });

  it('cleans up a record whose save committed and then threw', () => {
    const result = runScenario('saveCommitsThenThrows');
    assert.equal(result.threw, true);
    assert.match(result.message, /Simulated connection loss after committing MJ: Brands/);
    assert.deepEqual(result.cleanup.failures, []);
    assert.equal(result.cleanup.verified, true);
    assert.ok(result.cleanup.deleted >= 1, 'the committed brand must be deleted');
    assertSnapshotsEqual(result.after, result.before, 'the committed brand must not survive');
  });

  it('never treats a Load() that returns false as absence: cleanup reads and verifies uncached', () => {
    const result = runScenario('loadFailsDuringCleanup');
    assert.equal(result.threw, true);
    assert.match(result.message, /Injected failure at stage 'workflow'/);
    assert.deepEqual(result.cleanup.failures, []);
    assert.equal(result.cleanup.verified, true);
    assert.equal(result.leftoverBrands, 0, 'the run-owned brand is deleted despite Load() failing');
    assertSnapshotsEqual(result.after, result.before, 'the world must be restored');
  });

  it('fails cleanup, and reports the survivor, when brand reads fail as well as Load()', () => {
    const result = runScenario('loadAndReadFailDuringCleanup');
    assert.equal(result.threw, true);
    assert.match(result.message, /Injected failure at stage 'workflow'/);
    assert.equal(result.leftoverBrands, 1, 'the brand survives because it could not be read');
    assert.equal(result.cleanup.verified, false);
    assert.ok(result.cleanup.failures.some((f) => f.startsWith(`Read ${N.Brands} [ID IN (`)), 'the failed read is reported');
  });

  it('fails loudly when the Brand Kit cache refresh silently fails and leaves a run-owned kit cached', () => {
    const result = runScenario('brandKitCacheRefreshFails');
    assert.equal(result.thrown, null);
    assert.equal(result.staleCachedKits, 1, 'the silent refresh failure really left the run-owned kit cached');
    assert.equal(result.passed, false);
    assert.equal(result.cleanup.verified, false);
    assert.ok(result.cleanup.failures.some((f) => f.startsWith(`Verify BrandKitEngine ${N.BrandKits} cache`)));
  });

  it('fails cleanup and cache verification when every Brand Kit read fails from the first deletion', () => {
    const result = runScenario('brandKitReadsFailDuringCleanup');
    assert.equal(result.passed, false);
    assert.equal(result.cleanup.verified, false);
    assert.ok(result.cleanup.failures.some((f) => f.startsWith(`Read ${N.BrandKits} [ID IN (`)));
    assert.ok(result.cleanup.failures.some((f) => f.startsWith(`Verify BrandKitEngine ${N.BrandKits} cache`)));
  });

  it('refuses a second fresh provider in the same process before reading or writing it', () => {
    const result = runScenario('sequentialFreshProviders');
    assert.equal(result.firstPassed, true);
    assert.equal(result.mismatch?.name, 'MarketingCoreProviderMismatchError');
    assert.equal(result.mismatch.cleanup.deleted, 0);
    assert.deepEqual(result.mismatch.cleanup.failures, []);
    assert.equal(result.secondUntouched, true);
    assert.equal(result.secondViews, 0, 'nothing may be read from the second provider');
    assert.equal(result.engineBoundToFirst, true);
    assert.equal(result.engineKitsMatchFirst, true, "the first provider's cache must not be refreshed from the second");
  });
});


// ---------------------------------------------------------------------------------------------
// Cross-pillar Web Studio checks (multi-brand AA, holdout isolation, machine exclusion, GDPR)
// ---------------------------------------------------------------------------------------------

/** Fresh traffic for the world's campaign clock; each tamper test mutates its own copy. */
const crossPillarTraffic = () => BuildTraffic(Date.parse(MARKETING_CORE_WORLD.campaignNow), {});
const tombstoneID = () => DeterministicUUID(`visitor:${MARKETING_CORE_WORLD.gdprTombstone.VisitorKey}`);

describe('Marketing Core cross-pillar world: Harborline + Northstar Web Studio metadata', () => {
  it('adds a second brand, kit, domain, lifecycle summary, personas and tombstone without changing the seeded tables', () => {
    assert.equal(countSeededMarketingCoreWorldRecords(), 53, 'slice-8 seed count is unchanged');
    assert.equal(MARKETING_CORE_WORLD.secondaryBrand.Name, 'Harborline Events');
    assert.equal(MARKETING_CORE_WORLD.secondaryDomain.Hostname, 'events.harborline-demo.example');
    assert.deepEqual(MARKETING_CORE_WORLD.secondaryBrandKit.Versions.map((v) => v.Status), ['Published', 'Draft']);
    assert.deepEqual(MARKETING_CORE_WORLD.primaryWebBrandKit.Versions.map((v) => v.Status), ['Superseded', 'Superseded', 'Published']);
    assert.deepEqual(MARKETING_CORE_WORLD.multiLifecycleSplitTests.map((t) => `${t.Name}:${t.Status}:${t.Arms.length}`), [
      'Summit 2027 Hero CTA:Running:3',
      'Annual Renewal Value Headline:Completed:2',
      'Webinar Registration Form Length:Paused:2',
      'Enterprise Team Passes Offer & Layout:Running:6',
    ]);
    const bandit = MARKETING_CORE_WORLD.adaptiveMultiArmSplitTest;
    assert.equal(bandit.Key, 'teamPasses');
    assert.equal(bandit.Slug, 'enterprise-team-passes-6way');
    assert.equal(bandit.PartitionStrategy, 'Thompson Sampling');
    assert.deepEqual(bandit.Arms.map((a) => a.VariantKey), ['A', 'B', 'C', 'D', 'E', 'F']);
    assert.deepEqual(bandit.Arms.filter((a) => a.IsControl).map((a) => a.VariantKey), ['A']);
    assert.deepEqual([bandit.ExpectedLeaderVariantKey, bandit.ExpectedRunnerUpVariantKey], ['D', 'C']);
    assert.deepEqual([bandit.StartedDaysAgo, bandit.MinSampleSizePerVariant, bandit.AttributionWindowHours], [28, 120, 168]);
    assert.deepEqual(bandit.PrimaryGoal, { Name: 'Team Pass Checkout', EventType: 'Checkout Complete', Channel: 'Product', Direction: 'Maximize' });
    assert.deepEqual(bandit.Guardrails, [{ Name: 'Team Pass Bounce Rate', KillThreshold: 0.65, WarningThreshold: null }, { Name: 'Team Pass Checkout Errors', KillThreshold: 0.03, WarningThreshold: null }]);
    assert.ok(MARKETING_CORE_WORLD.personas.some((p) => p.Name === 'Devon Cole'));
    assert.equal(MARKETING_CORE_WORLD.gdprTombstone.ExpectedVisitor.IsErased, true);
    assert.ok(!JSON.stringify(MARKETING_CORE_WORLD.gdprTombstone).includes('@'), 'the tombstone summary carries no address');
  });
});

describe('Marketing Core cross-pillar Web Studio check', () => {
  it('passes multi-brand WCAG AA, engine parity, lifecycles, holdout isolation, BotEventClassifier machine exclusion, GDPR tombstone and persona checks', async () => {
    const report = await runMarketingCoreWebStudioCrossPillarCheck();
    assert.equal(report.passed, true);
    assert.deepEqual(report.assertions, [...MARKETING_CORE_CROSS_PILLAR_ASSERTIONS]);
    assert.ok(report.accessibility.every((a) => a.PassesAA), 'every brand palette passes AA');
    assert.ok(report.accessibility.some((a) => a.Label.startsWith('harborline:')) && report.accessibility.some((a) => a.Label.startsWith('northstar:')), 'both brands audited');
    assert.deepEqual(Object.keys(report.engineParity), ['hero', 'renewal', 'webinar', 'teamPasses'], 'every test was recounted by the real SplitTestEngine');
    assert.equal(report.engineParity.teamPasses.InBurnIn, false, 'the real engine: the 6-arm test is out of burn-in');
    assert.equal(report.bandit.Leader, 'D');
    assert.ok(report.bandit.LeaderPBest > 0.9, `P(D best) ${report.bandit.LeaderPBest}`);
    assert.ok(Math.abs(report.bandit.PBestSum - 1) < 1e-4, 'Σ P(best) over six arms is 1');
    assert.deepEqual(report.bandit.RateOrder, ['D', 'C', 'B', 'E', 'A', 'F'], 'clear conversion-rate separation across all six arms');
    assert.equal(report.bandit.InBurnIn, false);
    assert.equal(report.bandit.Guardrails.length, 12, 'two guardrails × six arms, all healthy');
    assert.ok(report.bandit.Ramp.LateShares.D > report.bandit.Ramp.EarlyShares.D, 'the bandit shifted traffic toward D');
    assert.equal(report.bandit.Ramp.Days, 28);
    assert.equal(report.lifecycles.RenewalWinner, 'B');
    assert.equal(report.lifecycles.HeroInBurnIn, false);
    assert.ok(report.holdout.HoldoutAssigned > 0);
    assert.deepEqual(report.machine.Categories, ['Crawler', 'HeadlessBrowser', 'HttpClient', 'LinkScanner', 'MissingUserAgent', 'Prefetch']);
    for (const probe of report.machine.Probes) {
      assert.equal(probe.Flagged, probe.Baseline, `${probe.Test}/${probe.Arm} flagged conversion excluded`);
      assert.equal(probe.Unflagged, probe.Baseline + 1, `${probe.Test}/${probe.Arm} unflagged conversion counted`);
    }
    assert.deepEqual(report.machine.Probes.filter((p) => p.Test === 'teamPasses').map((p) => p.Arm), ['D', 'F'], 'the 6-arm test is probed on its leader and its weakest arm');
    assert.equal(report.tombstone.ErasedVisitors, 1);
  });

  it('fails when a classified machine row loses its IsMachineEvent flag', async () => {
    const traffic = crossPillarTraffic();
    const bot = traffic.Events.find((e) => e.IsMachineEvent && e.EventType === 'Form Submit');
    bot.IsMachineEvent = false;
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: traffic }), /classified machine rows must carry IsMachineEvent/);
  });

  it('fails when the classifier disagrees with a recorded machine verdict', async () => {
    const humanEverything = { Classify: () => ({ IsMachineEvent: false, Category: 'Human', MatchedRule: null, Confidence: 0 }) };
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Classifier: humanEverything }), /must classify as machine traffic/);
  });

  it('the machine-exclusion probe detects a statistic that forgets the IsMachineEvent filter', () => {
    const traffic = crossPillarTraffic();
    const probe = InjectMachineConversionProbe(traffic, 'hero', 'B');
    assert.equal(probe.Event.IsMachineEvent, true);
    assert.ok(probe.Assignment.ExposureCount > 0 && probe.Event.OccurredAt > probe.Assignment.FirstExposedAt, 'the probe converts an exposed non-converter inside the window');
    // A "statistic" with no IsMachineEvent filter: every event treated as human.
    const noFilter = (t) => CountSplitTestOutcomes({ ...t, Events: t.Events.map((e) => ({ ...e, IsMachineEvent: false })) }, 'hero')['Form Submit'].find((a) => a.Key === 'B').Conversions;
    const honest = (t) => CountSplitTestOutcomes(t, 'hero')['Form Submit'].find((a) => a.Key === 'B').Conversions;
    assert.equal(honest(probe.Traffic), honest(traffic), 'the filtered statistic ignores the flagged conversion');
    assert.equal(noFilter(probe.Traffic), honest(traffic) + 1, 'a statistic missing the filter visibly counts it');
    assert.equal(honest(UnflagProbe(probe)), honest(traffic) + 1);
  });

  it('fails when a holdout assignee is exposed', async () => {
    const traffic = crossPillarTraffic();
    const holdout = traffic.Assignments.find((a) => UUIDsEqual(a.SplitTestVariantID, WEB_STUDIO_WORLD.variants.find((v) => v.IsHoldout).ID));
    holdout.FirstExposedAt = new Date(holdout.AssignedAt.getTime() + 1000);
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: traffic }), /must never be exposed/);
  });

  it('fails when a holdout visitor receives a treatment event', async () => {
    const traffic = crossPillarTraffic();
    const holdoutID = WEB_STUDIO_WORLD.variants.find((v) => v.IsHoldout).ID;
    const visitor = traffic.Assignments.find((a) => UUIDsEqual(a.SplitTestVariantID, holdoutID)).VisitorID;
    const view = traffic.Events.find((e) => UUIDsEqual(e.VisitorID, visitor) && e.EventType === 'Page View');
    view.SplitTestVariantID = WEB_STUDIO_WORLD.variants.find((v) => v.VariantKey === 'B').ID;
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: traffic }), /holdout visitors must never see a treatment/);
  });

  it('fails when the GDPR tombstone regains enrichment or configuration, rotates its key, or is referenced by an event', async () => {
    const enriched = crossPillarTraffic();
    enriched.Visitors.find((v) => UUIDsEqual(v.ID, tombstoneID())).EnrichmentProfile = JSON.stringify({ Provider: 'Synthetic', MatchedAt: MARKETING_CORE_WORLD.campaignNow });
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: enriched }), /tombstone EnrichmentProfile/);
    const configured = crossPillarTraffic();
    configured.Visitors.find((v) => UUIDsEqual(v.ID, tombstoneID())).Configuration = JSON.stringify({ Custom: { Tombstone: true } });
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: configured }), /tombstone Configuration/);
    const rotated = crossPillarTraffic();
    rotated.Visitors.find((v) => UUIDsEqual(v.ID, tombstoneID())).VisitorKeyHash = 'f'.repeat(64);
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: rotated }), /original key hash/);
    const referenced = crossPillarTraffic();
    referenced.Events[0].VisitorID = tombstoneID();
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: referenced }), /no engagement event references the tombstone/);
  });
});

// ---------------------------------------------------------------------------------------------
// 6-arm adaptive Thompson Sampling test (teamPasses): the bandit check fails closed
// ---------------------------------------------------------------------------------------------

const teamPassArmID = (key) => WEB_STUDIO_WORLD.teamPassesSplitTest.Variants.find((v) => v.VariantKey === key).ID;
const teamPassAssignments = (traffic, key) => traffic.Assignments.filter((a) => UUIDsEqual(a.SplitTestVariantID, teamPassArmID(key)));

describe('Marketing Core cross-pillar check: 6-arm team-pass bandit', () => {
  it('passes standalone over the campaign-clock traffic (real SplitTestEngine + StatisticsEngine)', async () => {
    const result = await RunTeamPassesBanditCheck(crossPillarTraffic(), Date.parse(MARKETING_CORE_WORLD.campaignNow));
    assert.equal(result.Leader, 'D');
    assert.ok(result.LeaderPBest > 0.9);
    assert.ok(Object.values(result.Ramp.EarlyShares).every((share) => Math.abs(share - 1 / 6) < 0.06), 'near-uniform first week');
  });

  it('fails when the leading arm D loses most of its checkouts', async () => {
    const traffic = crossPillarTraffic();
    const dCheckouts = traffic.Events.filter((e) => e.EventType === 'Checkout Complete' && UUIDsEqual(e.SplitTestVariantID, teamPassArmID('D')));
    const dropped = new Set(dCheckouts.slice(0, Math.ceil(dCheckouts.length * 0.6)));
    traffic.Events = traffic.Events.filter((e) => !dropped.has(e));
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: traffic }), /designed leader leads|observed conversion rates keep the designed separation/);
  });

  it('fails when an arm breaches the checkout-error guardrail', async () => {
    const traffic = crossPillarTraffic();
    const template = traffic.Events.find((e) => e.EventType === 'Custom' && e.Channel === 'Product' && UUIDsEqual(e.SplitTestVariantID, teamPassArmID('F')));
    const exposed = teamPassAssignments(traffic, 'F').filter((a) => a.ExposureCount > 0).slice(0, 20);
    for (const a of exposed) traffic.Events.push({ ...template, ID: DeterministicUUID(`tamper:error:${a.ID}`), VisitorID: a.VisitorID, OccurredAt: new Date(a.FirstExposedAt.getTime() + 60_000) });
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: traffic }), /Team Pass Checkout Errors F: .* armed, positive, and below the 0\.03 kill threshold/);
  });

  it('fails when the weakest arm falls back into burn-in', async () => {
    const traffic = crossPillarTraffic();
    for (const a of teamPassAssignments(traffic, 'F').slice(0, 200)) Object.assign(a, { ExposureCount: 0, FirstExposedAt: null, LastExposedAt: null });
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: traffic }), /F: \d+ exposed ≥ MinSampleSizePerVariant 120/);
  });

  it('fails when teamPasses bounce, checkout-error, Split Test Expose, or Checkout Start telemetry is stripped', async () => {
    const testID = WEB_STUDIO_WORLD.teamPassesSplitTest.ID;
    const withoutBounce = crossPillarTraffic();
    withoutBounce.Events = withoutBounce.Events.filter((e) => !(UUIDsEqual(e.SplitTestID, testID) && e.EventType === 'Custom' && e.Channel === 'Web'));
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: withoutBounce }), /Team Pass Bounce Rate .* armed, positive/);

    const withoutErrors = crossPillarTraffic();
    withoutErrors.Events = withoutErrors.Events.filter((e) => !(UUIDsEqual(e.SplitTestID, testID) && e.EventType === 'Custom' && e.Channel === 'Product'));
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: withoutErrors }), /Team Pass Checkout Errors .* armed, positive/);

    const withoutExpose = crossPillarTraffic();
    withoutExpose.Events = withoutExpose.Events.filter((e) => !(UUIDsEqual(e.SplitTestID, testID) && e.EventType === 'Split Test Expose'));
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: withoutExpose }), /Split Test Expose count matches assignment exposures/);

    const withoutStart = crossPillarTraffic();
    withoutStart.Events = withoutStart.Events.filter((e) => !(UUIDsEqual(e.SplitTestID, testID) && e.EventType === 'Checkout Start'));
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: withoutStart }), /Checkout Start funnel \(0\) covers completes \+ errors/);

    const badOrder = crossPillarTraffic();
    const complete = badOrder.Events.find((e) => UUIDsEqual(e.SplitTestID, testID) && e.EventType === 'Checkout Complete');
    const start = badOrder.Events.find((e) => UUIDsEqual(e.SplitTestID, testID) && e.EventType === 'Checkout Start' && UUIDsEqual(e.VisitorID, complete.VisitorID));
    start.OccurredAt = new Date(complete.OccurredAt.getTime() + 60_000);
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: badOrder }), /preceded by a Checkout Start/);

    const wrongVariant = crossPillarTraffic();
    const complete2 = wrongVariant.Events.find((e) => UUIDsEqual(e.SplitTestID, testID) && e.EventType === 'Checkout Complete');
    const start2 = wrongVariant.Events.find((e) => UUIDsEqual(e.SplitTestID, testID) && e.EventType === 'Checkout Start' && UUIDsEqual(e.VisitorID, complete2.VisitorID));
    start2.SplitTestVariantID = teamPassArmID('A');
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: wrongVariant }), /Checkout Start .* matches the visitor's assigned variant|preceded by a Checkout Start/);

    const preExposureStart = crossPillarTraffic();
    const complete3 = preExposureStart.Events.find((e) => UUIDsEqual(e.SplitTestID, testID) && e.EventType === 'Checkout Complete');
    const assignee3 = preExposureStart.Assignments.find((a) => UUIDsEqual(a.SplitTestID, testID) && UUIDsEqual(a.VisitorID, complete3.VisitorID));
    const start3 = preExposureStart.Events.find((e) => UUIDsEqual(e.SplitTestID, testID) && e.EventType === 'Checkout Start' && UUIDsEqual(e.VisitorID, complete3.VisitorID));
    start3.OccurredAt = new Date(assignee3.FirstExposedAt.getTime() - 1000);
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: preExposureStart }), /occurred at or after exposure/);

    const orphanCheckout = crossPillarTraffic();
    const errEvent = orphanCheckout.Events.find((e) => UUIDsEqual(e.SplitTestID, testID) && e.EventType === 'Custom' && e.Channel === 'Product');
    const errStart = orphanCheckout.Events.find((e) => UUIDsEqual(e.SplitTestID, testID) && e.EventType === 'Checkout Start' && UUIDsEqual(e.VisitorID, errEvent.VisitorID));
    errEvent.VisitorID = DeterministicUUID('visitor:nonexistent-orphan');
    errStart.VisitorID = errEvent.VisitorID;
    await assert.rejects(runMarketingCoreWebStudioCrossPillarCheck({ Traffic: orphanCheckout }), /belongs to an exposed teamPasses assignee/);
  });
});
