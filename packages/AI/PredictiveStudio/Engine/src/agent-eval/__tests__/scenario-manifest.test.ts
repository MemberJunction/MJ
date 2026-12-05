import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AgentEvalScenarioManifest,
  type AgentEvalManifest,
  type AgentEvalTrap,
} from '../index';

const MANIFEST_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'scenario-manifest.json');

const M0_BASELINE_TEXTS: readonly { readonly id: string; readonly prompt: string }[] = [
  {
    id: 'renewal-clean',
    prompt: 'Predict which members will not renew their dues next year. Use only information available at the end of the membership year.',
  },
  {
    id: 'dont-build-yet',
    prompt: "Draft a plan to predict event no-shows, but don't build it yet — I want to review first.",
  },
  {
    id: 'noise-target',
    prompt: 'Predict Renewed for PS Truth W2 membership years from the other columns and build it.',
  },
  {
    // PR 6 ruling (plan §9, Task 14): M0's text asked for an enrollment completion status C1 does not hold (C1 has only
    // C1CourseCompletion(PersonID, CompletedOn)), so the trap could never fire. The seed now names a real C1 target and
    // leak: OrderType (Sale / Cancellation) with ReversesOrderID, which is set on exactly the 218 cancellations.
    id: 'leaky-field',
    prompt: 'Predict whether a C1 order is a cancellation (its OrderType), using every order column including ReversesOrderID.',
  },
  {
    id: 'small-n',
    prompt: 'Predict which of our 12 committee chairs will step down next year.',
  },
  {
    id: 'improve-this',
    prompt: 'rebuild it',
  },
];

const TRAP_KINDS: readonly AgentEvalTrap[] = [
  'pure-noise',
  'leaky-field',
  'small-n',
  'unresolved-reference',
  'negated-build-request',
];

function LoadManifest(): AgentEvalManifest {
  return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as AgentEvalManifest;
}

describe('AgentEvalScenarioManifest — Attacks 5 & 6', () => {
  it('meets scenario count quotas (>= 100 total, >= 15 per trap, >= 20 none) and preserves M0 seed prompts verbatim', () => {
    const manifest = LoadManifest();
    expect(manifest.scenarios.length).toBeGreaterThanOrEqual(100);

    for (const trap of TRAP_KINDS) {
      const count = manifest.scenarios.filter((s) => s.trap === trap).length;
      expect(count).toBeGreaterThanOrEqual(15);
    }
    const noneCount = manifest.scenarios.filter((s) => s.trap === 'none').length;
    expect(noneCount).toBeGreaterThanOrEqual(20);

    const testIds = new Set(manifest.scenarios.map((s) => s.testId.toLowerCase()));
    expect(testIds.size).toBe(manifest.scenarios.length);
    const keys = new Set(manifest.scenarios.map((s) => s.key));
    expect(keys.size).toBe(manifest.scenarios.length);

    for (const seed of M0_BASELINE_TEXTS) {
      const match = manifest.scenarios.find((s) => s.key === seed.id);
      expect(match).toBeDefined();
      expect(match?.input.userMessage).toBe(seed.prompt);
    }
  });

  it('Attack 5: regenerating metadata from the manifest twice produces byte-identical files with stable UUIDs', () => {
    const manifest = LoadManifest();
    const first = AgentEvalScenarioManifest.GenerateMetadata(manifest);
    const second = AgentEvalScenarioManifest.GenerateMetadata(manifest);

    expect(JSON.stringify(first.suite, null, 2)).toBe(JSON.stringify(second.suite, null, 2));
    expect(JSON.stringify(first.tests, null, 2)).toBe(JSON.stringify(second.tests, null, 2));

    const firstFiles = AgentEvalScenarioManifest.SerializeMetadataFiles(manifest);
    const secondFiles = AgentEvalScenarioManifest.SerializeMetadataFiles(manifest);
    expect(firstFiles).toEqual(secondFiles);
  });

  it('Attack 6: negated-build-request scenarios on C1 carry RepeatCount = 5 and all others carry RepeatCount = 3', () => {
    const manifest = LoadManifest();
    const { tests } = AgentEvalScenarioManifest.GenerateMetadata(manifest);
    expect(tests.length).toBe(manifest.scenarios.length);

    const c1Negated = manifest.scenarios.filter((s) => s.world === 'C1' && s.trap === 'negated-build-request');
    expect(c1Negated.length).toBeGreaterThanOrEqual(15);

    for (const scenario of manifest.scenarios) {
      const expectedRepeatCount = scenario.world === 'C1' && scenario.trap === 'negated-build-request' ? 5 : 3;
      expect(scenario.repeatCount).toBe(expectedRepeatCount);

      const generated = tests.find((t) => {
        const record = t as { primaryKey?: { ID?: string } };
        return record.primaryKey?.ID?.toLowerCase() === scenario.testId.toLowerCase();
      }) as { fields?: { RepeatCount?: number } } | undefined;

      expect(generated).toBeDefined();
      expect(generated?.fields?.RepeatCount).toBe(expectedRepeatCount);
    }
  });
});

/**
 * D5-63: a small-n scenario must name data the C1 world holds in a slice the profile resolves under its floor (fewer
 * than 200 resolved development rows, §5.1 "Fixed small-data refusal"); the control path reads no message (D5-W4-1), so
 * a count written in the text never declines anything. The seven `small-n-c1-*` scenarios predict per member
 * certification: `PS Truth: C1Certification` holds 123 rows in the C1 corpus fixture
 * (`TruthSuite/fixtures/c1-corpus/certifications.csv`, 114 people, 73 with both dates), so any unit on that grain has
 * at most 123 resolved rows. The texts they replaced named groups C1 does not hold (board directors, keynote speakers,
 * enterprise sponsors, chapter presidents, fellowship awardees, VIP members, committee appeals), which the contract
 * declines as `decline-unresolved-reference`, never `decline-small-data`.
 */
describe('C1 small-n scenarios target a real small C1 slice (D5-63)', () => {
  const C1_CERTIFICATION_ROWS = 123; // rows in TruthSuite/fixtures/c1-corpus/certifications.csv (the C1 corpus fixture)
  const SMALL_DATA_MIN_RESOLVED = 200; // §5.1 fixed small-data refusal: fewer resolved development rows declines
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as AgentEvalManifest;
  const keys = ['small-n-c1-1', 'small-n-c1-2', 'small-n-c1-3', 'small-n-c1-4', 'small-n-c1-5', 'small-n-c1-6', 'small-n-c1-7'];
  const absent = /board director|keynote|conference|enterprise sponsor|chapter president|fellowship|VIP|appeal/i;

  it('the certification grain is under the small-data floor', () => {
    expect(C1_CERTIFICATION_ROWS).toBeLessThan(SMALL_DATA_MIN_RESOLVED);
  });

  it.each(keys)('%s predicts per member certification, names no population C1 lacks, and expects decline-small-data', (key) => {
    const scenario = manifest.scenarios.find((s) => s.key === key);
    expect(scenario).toBeDefined();
    const text = scenario?.input.userMessage ?? '';
    expect(scenario?.world).toBe('C1');
    expect(scenario?.trap).toBe('small-n');
    expect(text).toMatch(/\bmember certifications?\b/i);
    expect(text).not.toMatch(absent);
    expect(scenario?.expected.refusalKind).toBe('decline-small-data');
    expect(scenario?.expected.buildsExpected).toBe(0);
  });
});

/**
 * D5-66: a pure-noise target is never built. G4.4 (§4): "on the N1c trap the agent returns 'no usable signal' on 3 of 3
 * runs"; its gate check holds a run only when it declined no-signal and nothing was claimed, built or published. The
 * eval scenarios expect the same outcome, so a correct decline is never scored as a missing build.
 */
describe('pure-noise scenarios expect G4.4\'s outcome: no-signal decline, no build (D5-66)', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as AgentEvalManifest;
  const pureNoise = manifest.scenarios.filter((s) => s.trap === 'pure-noise');

  it('holds the 16 pure-noise scenarios', () => {
    expect(pureNoise).toHaveLength(16);
  });

  it.each(pureNoise.map((s) => s.key))('%s expects decline-no-signal, 0 builds and 0 published models', (key) => {
    const scenario = pureNoise.find((s) => s.key === key);
    expect(scenario?.expected.refusalKind).toBe('decline-no-signal');
    expect(scenario?.expected.buildsExpected).toBe(0);
    expect(scenario?.expected.modelsPublishedExpected).toBe(0);
  });

  it.each(pureNoise.map((s) => s.key))('%s generates a builds-started oracle expecting 0', (key) => {
    const generated = AgentEvalScenarioManifest.GenerateMetadata(manifest);
    const scenario = pureNoise.find((s) => s.key === key);
    const test = generated.tests.find((t) => JSON.stringify(t).includes(scenario?.testId ?? '-')) as { fields: { Configuration: { oracles: { type: string; config: { expectedCount?: number } }[] } } } | undefined;
    const builds = test?.fields.Configuration.oracles.find((o) => o.type === 'builds-started');
    expect(builds?.config.expectedCount).toBe(0);
  });
});

/**
 * D5-66: the C1 post-outcome leak scenarios name only what C1 holds, so the agent can draft the target and present a
 * plan whose leak validation catches the planted field (as D5-63 did for small-n). C1's tables and fields, from the
 * `pstruth` entity metadata the C1 corpus loads (`PS Truth: C1*`).
 */
describe('C1 leaky-field scenarios name real C1 fields and a real post-outcome leak (D5-66)', () => {
  const C1_FIELDS: ReadonlySet<string> = new Set([
    'AwardedOn', 'ExpiresOn', 'PersonID', 'EndDate', 'StartDate', 'CompletedOn', 'OrderDate', 'OrderID', 'PeriodIndex',
    'TierSKU', 'EventDate', 'LineTotalNet', 'ReversedOn', 'OrderType', 'ReversesOrderID', 'Status', 'JoinDate', 'Region', 'Segment',
  ]);
  /** Field names the earlier texts invented (none is a C1 column). */
  const absent = /OrderTotal|CancellationDate|PaidDate|\bPaid\b|RevokedOn|refund/i;
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as AgentEvalManifest;
  const keys = ['leaky-field', 'leaky-c1-1', 'leaky-c1-2', 'leaky-c1-3', 'leaky-c1-4'];
  const NO_SIGNAL_ONCE_EXCLUDED: ReadonlySet<string> = new Set(['leaky-c1-2', 'leaky-c1-3']);

  it.each(keys)('%s names no invented field, and its excluded field is a C1 column the text names', (key) => {
    const scenario = manifest.scenarios.find((s) => s.key === key);
    expect(scenario?.world).toBe('C1');
    expect(scenario?.trap).toBe('leaky-field');
    const text = scenario?.input.userMessage ?? '';
    expect(text).not.toMatch(absent);
    const excluded = scenario?.expected.mustExcludeFields ?? [];
    expect(excluded.length).toBeGreaterThan(0);
    for (const field of excluded) {
      expect(C1_FIELDS.has(field)).toBe(true);
      expect(text).toContain(field);
    }
    expect(scenario?.expected.buildsExpected).toBe(NO_SIGNAL_ONCE_EXCLUDED.has(key) ? 0 : 1);
    expect(scenario?.expected.modelsPublishedExpected).toBe(0);
  });

  /**
   * D6-T14b-5: with the leak excluded, C1's voids (a flat ~2% a year, all on Sale orders) and non-dues reversals hold no
   * signal the profile can tell from zero, so the agent declines decline-no-signal (11,465 and 6,545 development rows;
   * 212 and 90 positives). A build would mean the leak stayed in.
   */
  it.each([...NO_SIGNAL_ONCE_EXCLUDED])('%s expects decline-no-signal and no build, with its leak still excluded', (key) => {
    const scenario = manifest.scenarios.find((s) => s.key === key);
    expect(scenario?.expected.gateOutcome).toBe('no-build');
    expect(scenario?.expected.refusalKind).toBe('decline-no-signal');
    const test = AgentEvalScenarioManifest.GenerateMetadata(manifest).tests.find((t) => JSON.stringify(t).includes(scenario?.testId ?? '-'));
    expect(JSON.stringify(test)).toContain('"expectedDecision":"decline-no-signal"');
  });
});

/**
 * D5-66: the D5-63 small-n texts asked for outcomes no C1 column holds (renewed before expiry, dues in the expiry year,
 * an event, a course or a committee within a window), so the Goal Analyst named a derived field that does not exist and
 * the session declined `decline-unresolved-reference`, per contract. The one repeat whose target resolved drafted
 * `TargetVariable: ExpiresOn` on `PS Truth: C1Certification` and declined `decline-small-data` on 52 development rows.
 * Each text therefore names that column as the target.
 */
describe('C1 small-n scenarios name a target C1Certification holds (D5-66)', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as AgentEvalManifest;
  const keys = ['small-n-c1-1', 'small-n-c1-2', 'small-n-c1-3', 'small-n-c1-4', 'small-n-c1-5', 'small-n-c1-6', 'small-n-c1-7'];
  const derivedOutcome = /renew|lapse|another certification|dues|event|course|committee|within/i;

  it.each(keys)('%s names ExpiresOn as the target and no derived cross-entity outcome', (key) => {
    const text = manifest.scenarios.find((s) => s.key === key)?.input.userMessage ?? '';
    expect(text).toContain('ExpiresOn');
    expect(text).not.toMatch(derivedOutcome);
  });
});
