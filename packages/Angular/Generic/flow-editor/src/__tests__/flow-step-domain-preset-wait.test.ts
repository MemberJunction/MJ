/**
 * N4 — a Wait preset's timing must be something the Flow compiler reads and the task-graph
 * validator accepts. The compiler copies ONLY `durationSeconds` (seconds) and `until` (an ISO-8601
 * timestamp or `payload.<path>`) onto the wait, so any other key, or a value the runtime refuses,
 * must be refused when the preset is validated — not discovered when the flow fails to compile.
 */
import { describe, expect, it } from 'vitest';
import {
  ApplyFlowStepDomainPreset,
  ValidateFlowStepDomainPreset,
  type FlowStepDomainPreset,
} from '../lib/presets/flow-step-domain-preset';

/** The base Wait step's own starting configuration (see `DefaultWaitingStepConfiguration`). */
const BASE_WAIT_CONFIGURATION = JSON.stringify({ durationSeconds: 3600 });

function waitPreset(cfg: Record<string, unknown>): FlowStepDomainPreset {
  return {
    Key: 'unit.wait',
    Domain: 'Timing',
    Label: 'Unit Wait',
    Icon: 'fa-clock',
    Color: 'var(--mj-status-info)',
    BaseStepType: 'Wait',
    DefaultConfiguration: cfg,
  };
}

describe('ValidateFlowStepDomainPreset — Wait timing', () => {
  it('refuses the unsupported "duration" key and names the key to use instead', () => {
    const problems = ValidateFlowStepDomainPreset(waitPreset({ duration: 60 }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('"duration"');
    expect(problems[0]).toContain('durationSeconds');
  });

  it.each([
    ['empty', ''],
    ['whitespace', '   '],
    ['unparseable', 'not-a-date'],
    ['a bare number string Date.parse would accept', '1'],
    ['an impossible calendar date', '2027-13-45T00:00:00Z'],
    ['February 30 (Date.parse rolls it over to March 2)', '2027-02-30T00:00:00Z'],
    ['February 29 of a non-leap year', '2027-02-29'],
    ['April 31', '2027-04-31T09:00:00+02:00'],
    ['day zero', '2027-01-00'],
    ['month zero', '2027-00-10'],
    ['hour 24', '2027-01-01T24:00:00Z'],
    ['minute 60', '2027-01-01T09:60:00Z'],
    ['second 60', '2027-01-01T09:30:60Z'],
    ['an offset beyond 23:59', '2027-01-01T09:30:00+24:00'],
    ['bare "payload" (the whole payload object, never a moment)', 'payload'],
    ['"payload." with an empty path', 'payload.'],
    ['a payload path with a trailing dot', 'payload.at.'],
    ['a payload path with an empty segment', 'payload..at'],
  ])('refuses an until that is %s', (_label, until) => {
    expect(ValidateFlowStepDomainPreset(waitPreset({ until }))).toEqual([expect.stringContaining('"until" must be an ISO-8601 timestamp')]);
  });

  it.each([
    ['a number', 1767225600000],
    ['null', null],
    ['an object', { at: '2027-01-01' }],
  ])('refuses an until that is not a string (%s)', (_label, until) => {
    expect(ValidateFlowStepDomainPreset(waitPreset({ until }))).toEqual([expect.stringContaining('"until" must be an ISO-8601 timestamp')]);
  });

  it.each([
    ['negative', -1],
    ['zero', 0],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a numeric string', '60'],
    ['null', null],
  ])('refuses a durationSeconds that is %s', (_label, durationSeconds) => {
    expect(ValidateFlowStepDomainPreset(waitPreset({ durationSeconds }))).toEqual([
      expect.stringContaining('"durationSeconds" must be a finite number of seconds greater than zero'),
    ]);
  });

  it.each([
    ['a positive durationSeconds', { durationSeconds: 60 }],
    ['a fractional durationSeconds', { durationSeconds: 0.5 }],
    ['a UTC ISO until', { until: '2027-01-01T00:00:00Z' }],
    ['an offset ISO until with milliseconds', { until: '2027-01-01T09:30:00.000+02:00' }],
    ['a date-only ISO until', { until: '2027-01-01' }],
    ['a payload-path until', { until: 'payload.RenewalDate' }],
    ['a nested payload-path until', { until: 'payload.subscription.renewsAt' }],
    ['February 29 of a leap year', { until: '2028-02-29T00:00:00Z' }],
    ['the last second of a month', { until: '2027-04-30T23:59:59-05:00' }],
    ['no timing at all (inherits the base duration)', {}],
  ])('accepts %s', (_label, cfg) => {
    expect(ValidateFlowStepDomainPreset(waitPreset(cfg))).toEqual([]);
  });

  it('still refuses setting both until and durationSeconds', () => {
    expect(ValidateFlowStepDomainPreset(waitPreset({ until: '2027-01-01T00:00:00Z', durationSeconds: 60 }))).toEqual([
      expect.stringContaining('either "until" or a duration'),
    ]);
  });

  it('reports every timing problem at once', () => {
    expect(ValidateFlowStepDomainPreset(waitPreset({ duration: 60, until: '', durationSeconds: -1 }))).toHaveLength(4);
  });

  it('does not apply Wait timing rules to other base types', () => {
    expect(ValidateFlowStepDomainPreset({ ...waitPreset({ duration: 60 }), BaseStepType: 'External' })).toEqual([]);
  });
});

describe('ApplyFlowStepDomainPreset — Wait timing merge', () => {
  it('a valid until preset does not inherit the base durationSeconds', () => {
    const applied = JSON.parse(ApplyFlowStepDomainPreset(waitPreset({ until: '2027-01-01T00:00:00Z' }), BASE_WAIT_CONFIGURATION).Configuration);
    expect(applied).toEqual({ until: '2027-01-01T00:00:00Z', domainPreset: 'unit.wait' });
  });

  it('a valid durationSeconds preset replaces the base length and drops a base until', () => {
    expect(JSON.parse(ApplyFlowStepDomainPreset(waitPreset({ durationSeconds: 60 }), BASE_WAIT_CONFIGURATION).Configuration))
      .toEqual({ durationSeconds: 60, domainPreset: 'unit.wait' });
    expect(JSON.parse(ApplyFlowStepDomainPreset(waitPreset({ durationSeconds: 60 }), JSON.stringify({ until: '2027-01-01T00:00:00Z' })).Configuration))
      .toEqual({ durationSeconds: 60, domainPreset: 'unit.wait' });
  });
});
