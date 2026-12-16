import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { IsValidUUID, UUIDSet } from '../../MJGlobal/dist/index.js';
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
  MarketingCoreCollisionError,
  buildMarketingCoreContextUser,
  buildMarketingCoreWorldEntityInfos,
  collectFixtureMetadataIds,
  runMarketingCoreSlice8Check,
} from './marketing-core-slice8.check.mjs';
import { createMarketingCoreWorldProvider } from './marketing-core-slice8.provider.mjs';
import { buildForeignSplitTestSeeds } from './marketing-core-slice8.scenarios.mjs';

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
    const report = await runMarketingCoreSlice8Check(sharedProvider);
    assert.equal(report.passed, true);
    assert.deepEqual(report.stages, [...MARKETING_CORE_STAGES]);
    assert.equal(report.assertionsPassed, 12);
    assert.deepEqual(report.cleanup.failures, []);
    assert.equal(report.cleanup.verified, true);
    assert.ok(report.cleanup.deleted > 0);
    assert.match(report.execution.engagement, /server-side parameterized ExecuteSQL ingestion/);
    assert.match(report.execution.comms, /local consent contract/);
    assert.match(report.execution.workflow, /local enrollment contract/);
    assert.equal(report.summary.HoldoutCount, 2);
    assert.equal(report.summary.ConversionsA, 2);
    assert.equal(report.summary.ConversionsB, 4);
    assert.equal(report.summary.ExcludedMachineEventCount, 3);
    assert.equal(report.summary.Workflow, 'Northstar Onboarding');
    assertMembershipInvariants(report);
    assert.equal(ResolveCarryoverTokenSecret(), secretBefore, 'the check must never change the process carryover secret');
    assertWorldRestored();
  });

  it('is deterministic across repeated runs on the restored world', async () => {
    const first = await runMarketingCoreSlice8Check(sharedProvider);
    const second = await runMarketingCoreSlice8Check(sharedProvider);
    assert.notEqual(first.runMarker, second.runMarker, 'each run gets its own marker');
    assert.deepEqual(second.summary, first.summary);
    assert.deepEqual(second.assertions, first.assertions);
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
    assert.ok(hooks.calls.sender >= 1);
    assertMembershipInvariants(report);
    assertWorldRestored();
  });

  it('refuses to run, and deletes nothing, when the run-owned slug already exists', async () => {
    const tag = 'collide-01';
    const provider = createMarketingCoreWorldProvider({
      ExtraSeeds: buildForeignSplitTestSeeds(`${MARKETING_CORE_WORLD.splitTest.Slug}-${tag}`),
    });
    const before = provider.SnapshotTables();
    await assert.rejects(
      () => runMarketingCoreSlice8Check(provider, { RunTag: tag }),
      (err) => {
        assert.ok(err instanceof MarketingCoreCollisionError);
        assert.equal(err.MarketingCoreCleanup.deleted, 0);
        assert.deepEqual(err.MarketingCoreCleanup.failures, []);
        return true;
      },
    );
    assertSnapshotsEqual(provider.SnapshotTables(), before, 'a collision must leave the foreign records untouched');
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

/**
 * Test doubles standing in for merged services. The ingestor writes through the provider's server-side
 * insert; the sender reads the partition lists while they exist; the enroller keeps its own membership.
 */
function buildHookDoubles(provider) {
  const calls = { ingested: 0, sender: 0 };
  const user = buildMarketingCoreContextUser();
  const enrolled = new UUIDSet();
  const EngagementIngestor = async (events) => {
    for (const event of events) {
      const columns = Object.keys(event);
      const sql = `INSERT INTO [__mj].[EngagementEvent] (${columns.map((c) => `[${c}]`).join(', ')}) VALUES (${columns.map((_, i) => `@p${i}`).join(', ')})`;
      await provider.ExecuteSQL(sql, columns.map((c) => event[c]), { isMutation: true }, user);
      calls.ingested += 1;
    }
  };
  const CommsAudienceSender = async ({ VariantListIDs, HoldoutListID }) => {
    calls.sender += 1;
    const listIds = Object.values(VariantListIDs).filter((id) => id !== HoldoutListID);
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
    assert.equal(result.pointer, 'a8b00000-0000-4000-8000-000000000001');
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
    assert.ok(result.cleanup.failures.some((f) => f.startsWith(`Read ${N.Lists} [Name IN (`)));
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
});
