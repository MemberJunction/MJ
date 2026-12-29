import { afterEach, describe, expect, it } from 'vitest';
import type { MJEngagementEventEntity, MJSplitTestAssignmentEntity } from '@memberjunction/core-entities';
import { CommsSurfaceAdapter, PagesSurfaceAdapter, PromptsSurfaceAdapter } from '@memberjunction/split-tests-client';

import {
  BuildCarryoverURL,
  GenerateCarryoverToken,
  SetCarryoverTokenSecret,
  SplitTestEngine,
  VerifyCarryoverToken,
  VerifyCarryoverURL,
} from '../index';
import {
  CreateInMemorySplitTestProvider,
  CreateTestContextUser,
  TEST_ENTITY_IDS,
} from './testProviderHelper';

const TEST_SECRET = 'unit-test-hmac-secret-key-2026-meridian';

describe('CarryoverToken (?mj_stg=<groupId>:<variantKey>:<sig>)', () => {
  afterEach(() => {
    SetCarryoverTokenSecret(undefined);
  });

  it('generates and verifies canonical <groupId>:<variantKey>:<sig> tokens', () => {
    const token = GenerateCarryoverToken('grp-q4', 'roi-angle', { Secret: TEST_SECRET });
    const parts = token.split(':');
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBe('grp-q4');
    expect(parts[1]).toBe('roi-angle');

    const verified = VerifyCarryoverToken(token, { Secret: TEST_SECRET });
    expect(verified.Valid).toBe(true);
    expect(verified.GroupID).toBe('grp-q4');
    expect(verified.VariantKey).toBe('roi-angle');
    expect(verified.ExpiresAtMs).toBeNull();
  });

  it('rejects tampered groupId, tampered variantKey, tampered signature, wrong secret, and malformed strings', () => {
    const valid = GenerateCarryoverToken('grp-q4', 'roi-angle', { Secret: TEST_SECRET });
    const [groupId, variantKey, sig] = valid.split(':');

    // Tamper groupId
    expect(VerifyCarryoverToken(`grp-other:${variantKey}:${sig}`, { Secret: TEST_SECRET })).toMatchObject({
      Valid: false,
      ErrorCode: 'INVALID_SIGNATURE',
    });

    // Tamper variantKey
    expect(VerifyCarryoverToken(`${groupId}:control:${sig}`, { Secret: TEST_SECRET })).toMatchObject({
      Valid: false,
      ErrorCode: 'INVALID_SIGNATURE',
    });

    // Tamper signature bit
    const flippedLast = sig.endsWith('A') ? `${sig.slice(0, -1)}B` : `${sig.slice(0, -1)}A`;
    expect(VerifyCarryoverToken(`${groupId}:${variantKey}:${flippedLast}`, { Secret: TEST_SECRET })).toMatchObject({
      Valid: false,
      ErrorCode: 'INVALID_SIGNATURE',
    });

    // Wrong secret
    expect(VerifyCarryoverToken(valid, { Secret: 'wrong-secret' })).toMatchObject({
      Valid: false,
      ErrorCode: 'INVALID_SIGNATURE',
    });

    // Malformed strings
    expect(VerifyCarryoverToken('not-a-valid-token', { Secret: TEST_SECRET }).ErrorCode).toBe('MALFORMED_TOKEN');
    expect(VerifyCarryoverToken('a:b:c:d', { Secret: TEST_SECRET }).ErrorCode).toBe('MALFORMED_TOKEN');
  });

  it('enforces TTL expiration and rejects tampered expiration timestamps while keeping 3-part wire format', () => {
    const t0 = Date.UTC(2026, 11, 14, 12, 0, 0);
    const token = GenerateCarryoverToken('grp-ttl', 'variant-b', {
      Secret: TEST_SECRET,
      TTLHours: 2,
      NowMs: t0,
    });
    expect(token.split(':')).toHaveLength(3);

    // Valid at +1h
    const ok = VerifyCarryoverToken(token, { Secret: TEST_SECRET, NowMs: t0 + 60 * 60 * 1000 });
    expect(ok.Valid).toBe(true);
    expect(ok.VariantKey).toBe('variant-b');

    // Expired at +3h
    const expired = VerifyCarryoverToken(token, { Secret: TEST_SECRET, NowMs: t0 + 3 * 60 * 60 * 1000 });
    expect(expired.Valid).toBe(false);
    expect(expired.ErrorCode).toBe('EXPIRED_TOKEN');

    // Tampered expiration hex
    const [g, v, expSig] = token.split(':');
    const [, rawSig] = expSig.split('.');
    const forgedFutureHex = Math.floor((t0 + 999 * 60 * 60 * 1000) / 1000).toString(16);
    const tampered = VerifyCarryoverToken(`${g}:${v}:${forgedFutureHex}.${rawSig}`, {
      Secret: TEST_SECRET,
      NowMs: t0 + 3 * 60 * 60 * 1000,
    });
    expect(tampered.Valid).toBe(false);
    expect(tampered.ErrorCode).toBe('INVALID_SIGNATURE');
  });

  it('rejects every single-character signature mutation including base64url trailing padding-bit malleability', () => {
    const token = GenerateCarryoverToken('grp-malleability', 'variant-a', { Secret: TEST_SECRET });
    const [groupId, variantKey, sig] = token.split(':');
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

    // Sweep every character position in the signature including the final 43rd char whose low 2 bits are base64 padding.
    for (let pos = 0; pos < sig.length; pos++) {
      const originalChar = sig[pos];
      const nextChar = alphabet[(alphabet.indexOf(originalChar) + 1) % alphabet.length];
      const mutatedSig = `${sig.slice(0, pos)}${nextChar}${sig.slice(pos + 1)}`;
      const res = VerifyCarryoverToken(`${groupId}:${variantKey}:${mutatedSig}`, { Secret: TEST_SECRET });
      expect(res.Valid).toBe(false);
      expect(res.ErrorCode).toBe('INVALID_SIGNATURE');
    }
  });

  it('builds and verifies ?mj_stg= URLs cleanly', () => {
    const url = BuildCarryoverURL('https://meridian.test/demo?utm_source=email', 'grp-demo', 'variant-b', {
      Secret: TEST_SECRET,
    });
    expect(url).toContain('mj_stg=');
    const verified = VerifyCarryoverURL(url, { Secret: TEST_SECRET });
    expect(verified.Valid).toBe(true);
    expect(verified.GroupID).toBe('grp-demo');
    expect(verified.VariantKey).toBe('variant-b');
  });
});

describe('SplitTestEngine Assign, RecordExposure, Visitor Promotion & Cross-Channel Carryover', () => {
  afterEach(() => {
    SetCarryoverTokenSecret(undefined);
  });

  it('preserves sticky (SplitTestID, SubjectKey) assignment and tracks confirmed non-machine exposures', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T10:05:00.000Z');

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Landing Hero Test',
        Slug: 'landing-hero-test',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'bold-cta', Name: 'Bold CTA', TrafficWeight: 50 },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );

    const visitorSubject = { SubjectKind: 'Visitor' as const, VisitorID: '55555555-0000-0000-0000-000000000001' };

    const first = await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: visitorSubject },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );
    expect(first.WasExisting).toBe(false);
    expect(first.SubjectKey).toBe('v:55555555-0000-0000-0000-000000000001');

    // Re-calling Assign returns the exact same sticky AssignmentID and VariantID
    const second = await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: visitorSubject },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(second.WasExisting).toBe(true);
    expect(second.AssignmentID).toBe(first.AssignmentID);
    expect(second.VariantID).toBe(first.VariantID);

    // RecordExposure skips bot/machine events without incrementing ExposureCount
    const botExposure = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: first.AssignmentID, IsMachineEvent: true, Channel: 'Web' },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );
    expect(botExposure.Recorded).toBe(false);
    expect(botExposure.SkippedAsMachineEvent).toBe(true);
    expect(botExposure.SkipReason).toBe('MachineEvent');
    expect(botExposure.SplitTestStatus).toBe('Running');
    expect(botExposure.ExposureCount).toBe(0);
    expect(botExposure.FirstExposedAt).toBeNull();

    // Human exposure increments ExposureCount and preserves FirstExposedAt across repeated exposures
    const exp1 = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: first.AssignmentID, Channel: 'Web' },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );
    expect(exp1.Recorded).toBe(true);
    expect(exp1.SkipReason).toBeNull();
    expect(exp1.SplitTestStatus).toBe('Running');
    expect(exp1.ExposureCount).toBe(1);
    expect(exp1.FirstExposedAt).toEqual(t0);

    const exp2 = await SplitTestEngine.Instance.RecordExposure(
      { SplitTestID: created.SplitTestID, Subject: visitorSubject, Channel: 'Web' },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(exp2.ExposureCount).toBe(2);
    expect(exp2.FirstExposedAt).toEqual(t0);
    expect(exp2.LastExposedAt).toEqual(t1);
  });

  it('promotes anonymous visitor assignment to principal preserving variant and setting PromotedFromVisitorID', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Checkout Promotion Test',
        Slug: 'checkout-promotion-test',
        TargetKind: 'Checkout',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'annual-bundle', Name: 'Annual Bundle', TrafficWeight: 50 },
        ],
      },
      { ContextUser: contextUser, Provider: provider },
    );

    const visitorId = '66666666-0000-0000-0000-000000000001';
    const anonAssign = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: visitorId },
        RecordExposureImmediately: true,
      },
      { ContextUser: contextUser, Provider: provider },
    );

    // Same person logs in / submits checkout as a Principal carrying AnonymousVisitorID
    const promoted = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: 'contact-promoted-1',
        },
        AnonymousVisitorID: visitorId,
      },
      { ContextUser: contextUser, Provider: provider },
    );

    expect(promoted.WasPromoted).toBe(true);
    expect(promoted.AssignmentID).toBe(anonAssign.AssignmentID);
    expect(promoted.VariantID).toBe(anonAssign.VariantID);
    expect(promoted.VariantKey).toBe(anonAssign.VariantKey);
    expect(promoted.PromotedFromVisitorID).toBe(visitorId);
    expect(promoted.SubjectKey).toBe(`p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:contact-promoted-1`);

    // Subsequent principal lookups remain sticky
    const stickyAfter = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: 'contact-promoted-1',
        },
      },
      { ContextUser: contextUser, Provider: provider },
    );
    expect(stickyAfter.WasExisting).toBe(true);
    expect(stickyAfter.VariantID).toBe(anonAssign.VariantID);
    expect(stickyAfter.PromotedFromVisitorID).toBe(visitorId);
  });

  it('carries variant across Email -> Page in the same SplitTestGroup via HMAC ?mj_stg= and rejects tampered tokens', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const groupId = '77777777-0000-0000-0000-000000000001';

    provider.InsertRow('MJ: Split Test Groups', {
      ID: groupId,
      Name: 'Q4 Launch Cross-Channel Group',
      CohesionKey: 'q4-launch',
      Status: 'Active',
      Configuration: JSON.stringify({ CarryoverTokenTTLHours: 48, MissingVariantFallback: 'control' }),
    });

    const emailTest = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Q4 Launch Email',
        Slug: 'q4-launch-email',
        SplitTestGroupID: groupId,
        TargetKind: 'Email',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 0 },
          { VariantKey: 'roi-angle', Name: 'ROI Angle', TrafficWeight: 100 },
        ],
      },
      { ContextUser: contextUser, Provider: provider },
    );

    const pageTest = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Q4 Launch Landing Page',
        Slug: 'q4-launch-page',
        SplitTestGroupID: groupId,
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control Page', IsControl: true, TrafficWeight: 100 },
          { VariantKey: 'roi-angle', Name: 'ROI Landing Page', TrafficWeight: 0 },
        ],
      },
      { ContextUser: contextUser, Provider: provider },
    );

    // Email recipient gets assigned roi-angle + receives signed CarryoverToken
    const emailAssign = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: emailTest.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: 'contact-email-1',
        },
      },
      { ContextUser: contextUser, Provider: provider, CarryoverSecret: TEST_SECRET },
    );
    expect(emailAssign.VariantKey).toBe('roi-angle');
    expect(emailAssign.CarryoverToken).toBeTruthy();
    expect(emailAssign.CarryoverToken?.startsWith('q4-launch:roi-angle:')).toBe(true);

    // Anonymous visitor lands on page with valid ?mj_stg= token -> MUST receive roi-angle despite 100% control weight
    const pageAssign = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: pageTest.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '88888888-0000-0000-0000-000000000001' },
        CarryoverToken: emailAssign.CarryoverToken,
      },
      { ContextUser: contextUser, Provider: provider, CarryoverSecret: TEST_SECRET },
    );
    expect(pageAssign.VariantKey).toBe('roi-angle');
    expect(pageAssign.AssignmentSource).toBe('Group Carryover');
    expect(pageAssign.CarryoverTokenStatus).toBe('Applied');

    // Another visitor arrives with a TAMPERED token -> rejected, falls back to normal assignment (control)
    const tamperedToken = `${emailAssign.CarryoverToken}X`;
    const tamperedAssign = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: pageTest.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '88888888-0000-0000-0000-000000000002' },
        CarryoverToken: tamperedToken,
      },
      { ContextUser: contextUser, Provider: provider, CarryoverSecret: TEST_SECRET },
    );
    expect(tamperedAssign.CarryoverTokenStatus).toBe('InvalidSignature');
    expect(tamperedAssign.VariantKey).toBe('control');
    expect(tamperedAssign.AssignmentSource).toBe('Hash');

    // And when ThrowOnInvalidCarryoverToken is true, tampered token explicitly throws
    await expect(
      SplitTestEngine.Instance.Assign(
        {
          SplitTestID: pageTest.SplitTestID,
          Subject: { SubjectKind: 'Visitor', VisitorID: '88888888-0000-0000-0000-000000000003' },
          CarryoverToken: tamperedToken,
          ThrowOnInvalidCarryoverToken: true,
        },
        { ContextUser: contextUser, Provider: provider, CarryoverSecret: TEST_SECRET },
      ),
    ).rejects.toThrow(/INVALID_SIGNATURE/);

    // O(1) DB-backed SplitTestGroupID carryover without a URL token for the same principal
    const dbCarryover = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: pageTest.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: 'contact-email-1',
        },
      },
      { ContextUser: contextUser, Provider: provider, CarryoverSecret: TEST_SECRET },
    );
    expect(dbCarryover.VariantKey).toBe('roi-angle');
    expect(dbCarryover.AssignmentSource).toBe('Group Carryover');
    expect(dbCarryover.CarryoverTokenStatus).toBe('Applied');
  });

  it('bulk-promotes visitor assignments and merges duplicate principal assignments without double-counting', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const visitorId = '66666666-0000-0000-0000-000000000099';

    const testA = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Bulk Promote Test A',
        Slug: 'bulk-promote-test-a',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'v2', Name: 'V2', TrafficWeight: 50 },
        ],
      },
      { ContextUser: contextUser, Provider: provider },
    );
    const testB = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Bulk Promote Test B',
        Slug: 'bulk-promote-test-b',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'v2', Name: 'V2', TrafficWeight: 50 },
        ],
      },
      { ContextUser: contextUser, Provider: provider },
    );

    // Visitor assigned & exposed on both tests
    await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: testA.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: visitorId },
        RecordExposureImmediately: true,
      },
      { ContextUser: contextUser, Provider: provider },
    );
    await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: testB.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: visitorId },
        RecordExposureImmediately: true,
      },
      { ContextUser: contextUser, Provider: provider },
    );

    // Principal ALREADY has an assignment on testB (simulate cross-device login)
    await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: testB.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: 'contact-bulk-1',
        },
        RecordExposureImmediately: true,
      },
      { ContextUser: contextUser, Provider: provider },
    );

    const promoRes = await SplitTestEngine.Instance.PromoteVisitorAssignments(
      {
        VisitorID: visitorId,
        PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
        PrincipalRecordID: 'contact-bulk-1',
      },
      { ContextUser: contextUser, Provider: provider },
    );

    expect(promoRes.PromotedCount).toBe(1);
    expect(promoRes.MergedCount).toBe(1);
    expect(promoRes.AssignmentIDs).toHaveLength(2);

    // Verify merged testB assignment has combined ExposureCount = 2 and PromotedFromVisitorID set
    const testBAssignments = provider
      .GetTableRows('MJ: Split Test Assignments')
      .filter((a) => a['SplitTestID'] === testB.SplitTestID);
    expect(testBAssignments).toHaveLength(1);
    expect(testBAssignments[0]['ExposureCount']).toBe(2);
    expect(testBAssignments[0]['PromotedFromVisitorID']).toBe(visitorId);
  });

  it('does not carry a subject into a non-control variant of a Killed test via token or DB group lookup', async () => {
    SetCarryoverTokenSecret('s3cret');
    const groupId = '77777777-0000-0000-0000-000000000051';
    const provider = CreateInMemorySplitTestProvider();
    provider.InsertRow('MJ: Split Test Groups', {
      ID: groupId,
      Name: 'Killed Carryover Group',
      CohesionKey: 'grp',
      Status: 'Active',
    });
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };

    const activeUpstream = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Upstream',
        Slug: 'upstream-active',
        SplitTestGroupID: groupId,
        TargetKind: 'Email',
        Status: 'Running',
        Variants: [
          { VariantKey: 'control', Name: 'C', IsControl: true, TrafficWeight: 0 },
          { VariantKey: 'bad', Name: 'B', TrafficWeight: 100 },
        ],
      },
      opts,
    );

    const killedTest = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'K',
        Slug: 'k',
        SplitTestGroupID: groupId,
        TargetKind: 'Page',
        Status: 'Killed',
        Variants: [
          { VariantKey: 'control', Name: 'C', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'bad', Name: 'B', TrafficWeight: 50 },
        ],
      },
      opts,
    );

    // Token carryover branch on Killed test
    const token = GenerateCarryoverToken('grp', 'bad');
    const viaToken = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: killedTest.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '52000001-0000-0000-0000-000000000001' },
        CarryoverToken: token,
      },
      opts,
    );
    expect(viaToken.VariantKey).toBe('control');
    expect(viaToken.CarryoverTokenStatus).toBe('IgnoredLifecycle');

    // DB group-lookup carryover branch on Killed test
    const principal = {
      SubjectKind: 'Principal' as const,
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: 'contact-killed-db-1',
    };
    const upstreamAssign = await SplitTestEngine.Instance.Assign(
      { SplitTestID: activeUpstream.SplitTestID, Subject: principal },
      opts,
    );
    expect(upstreamAssign.VariantKey).toBe('bad');

    const viaDb = await SplitTestEngine.Instance.Assign(
      { SplitTestID: killedTest.SplitTestID, Subject: principal },
      opts,
    );
    expect(viaDb.VariantKey).toBe('control');
    expect(viaDb.CarryoverTokenStatus).toBe('IgnoredLifecycle');
  });

  it('ignores carryover on Paused (routes to control) and Promoted tests (routes to WinnerVariantID)', async () => {
    SetCarryoverTokenSecret('s3cret');
    const groupId = '77777777-0000-0000-0000-000000000052';
    const provider = CreateInMemorySplitTestProvider();
    provider.InsertRow('MJ: Split Test Groups', {
      ID: groupId,
      Name: 'Lifecycle Group',
      CohesionKey: 'life-grp',
      Status: 'Active',
    });
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };

    const upstream = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Upstream Active',
        Slug: 'life-upstream',
        SplitTestGroupID: groupId,
        TargetKind: 'Email',
        Variants: [
          { VariantKey: 'control', Name: 'C', IsControl: true, TrafficWeight: 0 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 100 },
        ],
      },
      opts,
    );

    const pausedTest = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Paused Test',
        Slug: 'life-paused',
        SplitTestGroupID: groupId,
        TargetKind: 'Page',
        Status: 'Paused',
        Variants: [
          { VariantKey: 'control', Name: 'C', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50 },
        ],
      },
      opts,
    );

    const promotedTest = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Promoted Test',
        Slug: 'life-promoted',
        SplitTestGroupID: groupId,
        TargetKind: 'Page',
        Status: 'Promoted',
        Variants: [
          { VariantKey: 'control', Name: 'C', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 25 },
          { VariantKey: 'champ', Name: 'Champion', TrafficWeight: 25 },
        ],
      },
      opts,
    );
    const savedPromoted = provider.GetTableRows('MJ: Split Tests').find((r) => r['ID'] === promotedTest.SplitTestID)!;
    savedPromoted['WinnerVariantID'] = promotedTest.VariantIDsByKey['champ'];

    const altToken = GenerateCarryoverToken('life-grp', 'alt');
    const pausedTokenRes = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: pausedTest.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '52000001-0000-0000-0000-000000000002' },
        CarryoverToken: altToken,
      },
      opts,
    );
    expect(pausedTokenRes.VariantKey).toBe('control');
    expect(pausedTokenRes.CarryoverTokenStatus).toBe('IgnoredLifecycle');

    const promotedTokenRes = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: promotedTest.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '52000001-0000-0000-0000-000000000003' },
        CarryoverToken: altToken,
      },
      opts,
    );
    expect(promotedTokenRes.VariantKey).toBe('champ');
    expect(promotedTokenRes.CarryoverTokenStatus).toBe('IgnoredLifecycle');

    // Also verify DB group-lookup branch on Paused and Promoted tests
    const principal = {
      SubjectKind: 'Principal' as const,
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: 'contact-life-db-1',
    };
    await SplitTestEngine.Instance.Assign({ SplitTestID: upstream.SplitTestID, Subject: principal }, opts);

    const pausedDbRes = await SplitTestEngine.Instance.Assign(
      { SplitTestID: pausedTest.SplitTestID, Subject: principal },
      opts,
    );
    expect(pausedDbRes.VariantKey).toBe('control');
    expect(pausedDbRes.CarryoverTokenStatus).toBe('IgnoredLifecycle');

    const promotedDbRes = await SplitTestEngine.Instance.Assign(
      { SplitTestID: promotedTest.SplitTestID, Subject: principal },
      opts,
    );
    expect(promotedDbRes.VariantKey).toBe('champ');
    expect(promotedDbRes.CarryoverTokenStatus).toBe('IgnoredLifecycle');
  });

  it('degrades CarryoverToken to null without throwing when group CohesionKey contains colon characters', async () => {
    SetCarryoverTokenSecret(TEST_SECRET);
    const groupId = '77777777-0000-0000-0000-000000000053';
    const provider = CreateInMemorySplitTestProvider();
    provider.InsertRow('MJ: Split Test Groups', {
      ID: groupId,
      Name: 'Colon Cohesion Group',
      CohesionKey: 'campaign:q4',
      Status: 'Active',
    });
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Colon Cohesion Test',
        Slug: 'colon-cohesion-test',
        SplitTestGroupID: groupId,
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 100 },
        ],
      },
      opts,
    );

    const assigned = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '52000001-0000-0000-0000-000000000053' },
      },
      opts,
    );
    expect(assigned.VariantKey).toBe('control');
    expect(assigned.CarryoverToken).toBeNull();
  });

  it('recovers cleanly from concurrent Assign race on (SplitTestID, SubjectKey) returning the winner as WasExisting=true', async () => {
    // Synchronize two concurrent assignment saves so both pass the initial lookup before either persists.
    let arrivedAtSave = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    const provider = CreateInMemorySplitTestProvider({
      EnforceUniqueAssignments: true,
      async BeforeSaveHook(entityName) {
        if (entityName === 'MJ: Split Test Assignments') {
          arrivedAtSave += 1;
          if (arrivedAtSave === 2) {
            releaseBarrier();
          }
          await barrier;
        }
      },
    });
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Concurrent Assign Race Test',
        Slug: 'concurrent-assign-race',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'challenger', Name: 'Challenger', TrafficWeight: 50 },
        ],
      },
      opts,
    );

    const subject = {
      SubjectKind: 'Visitor' as const,
      VisitorID: '52000001-0000-0000-0000-000000000099',
    };

    const [first, second] = await Promise.all([
      SplitTestEngine.Instance.Assign({ SplitTestID: created.SplitTestID, Subject: subject }, opts),
      SplitTestEngine.Instance.Assign({ SplitTestID: created.SplitTestID, Subject: subject }, opts),
    ]);

    expect(first.AssignmentID).toBe(second.AssignmentID);
    expect(first.VariantID).toBe(second.VariantID);
    expect([first.WasExisting, second.WasExisting].sort()).toEqual([false, true]);
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(1);
  });

  it('canonicalises UUID-shaped RecordID case in SubjectKey so upper- and lower-case principal UUIDs remain sticky', async () => {
    const provider = CreateInMemorySplitTestProvider({ EnforceUniqueAssignments: true });
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'UUID Case Stickiness Test',
        Slug: 'uuid-case-stickiness-test',
        TargetKind: 'Email',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'treatment', Name: 'Treatment', TrafficWeight: 50 },
        ],
      },
      opts,
    );

    const upperRecordId = 'AABBCCDD-1122-3344-5566-778899AABBCC';
    const lowerRecordId = upperRecordId.toLowerCase();

    const first = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts.toUpperCase(),
          RecordID: upperRecordId,
        },
      },
      opts,
    );
    expect(first.WasExisting).toBe(false);
    expect(first.SubjectKey).toBe(`p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${lowerRecordId}`);

    const second = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts.toLowerCase(),
          RecordID: lowerRecordId,
        },
      },
      opts,
    );
    expect(second.WasExisting).toBe(true);
    expect(second.AssignmentID).toBe(first.AssignmentID);
    expect(second.VariantID).toBe(first.VariantID);
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(1);
  });

  it('keeps non-UUID RecordIDs differing only by case distinct under case-insensitive SQL SubjectKey uniqueness', async () => {
    const provider = CreateInMemorySplitTestProvider({
      EnforceUniqueAssignments: true,
      CaseInsensitiveSubjectKeyUniqueness: true,
    });
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'CI Collation Case Keys Test',
        Slug: 'ci-collation-case-keys-test',
        TargetKind: 'Email',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'treatment', Name: 'Treatment', TrafficWeight: 50 },
        ],
      },
      opts,
    );

    const upper = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: 'Acct-AbC' },
      },
      opts,
    );
    const mixed = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: 'Acct-abc' },
      },
      opts,
    );
    const lower = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: 'acct-abc' },
      },
      opts,
    );

    // All three must persist as distinct assignments without colliding under CI collation
    expect(upper.WasExisting).toBe(false);
    expect(mixed.WasExisting).toBe(false);
    expect(lower.WasExisting).toBe(false);
    expect(new Set([upper.AssignmentID, mixed.AssignmentID, lower.AssignmentID]).size).toBe(3);
    expect(
      new Set([
        upper.SubjectKey.toLowerCase(),
        mixed.SubjectKey.toLowerCase(),
        lower.SubjectKey.toLowerCase(),
      ]).size,
    ).toBe(3);
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(3);

    // Re-calling Assign for each exact-case key returns its own sticky assignment
    const stickyUpper = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: 'Acct-AbC' },
      },
      opts,
    );
    const stickyMixed = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: 'Acct-abc' },
      },
      opts,
    );
    expect(stickyUpper.WasExisting).toBe(true);
    expect(stickyUpper.AssignmentID).toBe(upper.AssignmentID);
    expect(stickyMixed.WasExisting).toBe(true);
    expect(stickyMixed.AssignmentID).toBe(mixed.AssignmentID);
  });

  it('overrides pre-partitioned treatment subjects to control after guardrail kill while preserving persisted assignment for analysis', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T10:15:00.000Z');

    const contactIds = Array.from({ length: 12 }, (_, i) => `20000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`);
    for (const id of contactIds) {
      provider.InsertRow('Contacts', { ID: id, Name: `Person ${id}`, Region: 'NA', Tier: 'Enterprise' });
    }

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Pre-Partition Kill Switch Test',
        Slug: 'pre-partition-kill-switch',
        TargetKind: 'Page',
        AudienceSource: {
          Kind: 'adhoc',
          EntityName: 'Contacts',
          RecordIDs: contactIds,
        },
        PartitionStrategy: 'Stratified',
        StratifyByFields: ['Region'],
        MinSampleSizePerVariant: 2,
        Variants: [
          {
            VariantKey: 'control',
            Name: 'Control',
            IsControl: true,
            TrafficWeight: 50,
            Configuration: { PageVersionID: 'pv-control' },
          },
          {
            VariantKey: 'treatment',
            Name: 'Risky Treatment',
            TrafficWeight: 50,
            Configuration: { PageVersionID: 'pv-risky-treatment' },
          },
        ],
        Goals: [
          {
            Name: 'Error Rate Guardrail',
            GoalRole: 'Guardrail',
            GoalKind: 'Engagement Event',
            Direction: 'Minimize',
            GuardrailKillThreshold: 0.2,
            Configuration: { EventType: 'Custom' },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: t0 },
    );

    const treatmentId = created.VariantIDsByKey['treatment'];
    const controlId = created.VariantIDsByKey['control'];
    const treatmentAssignments = provider
      .GetTableRows('MJ: Split Test Assignments')
      .filter((a) => a['SplitTestVariantID'] === treatmentId);
    expect(treatmentAssignments.length).toBeGreaterThanOrEqual(3);

    // Expose 3 treatment subjects and breach the 20% error guardrail (2/3 = 66.7%)
    for (let i = 0; i < 3; i++) {
      await SplitTestEngine.Instance.RecordExposure(
        { AssignmentID: String(treatmentAssignments[i]['ID']), Channel: 'Web' },
        { ContextUser: contextUser, Provider: provider, Now: t0 },
      );
    }
    for (let i = 0; i < 2; i++) {
      provider.InsertRow('MJ: Engagement Events', {
        SplitTestID: created.SplitTestID,
        SplitTestVariantID: treatmentId,
        PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
        PrincipalRecordID: String(treatmentAssignments[i]['RecordID']),
        EventType: 'Custom',
        Channel: 'Web',
        IsMachineEvent: false,
        OccurredAt: t1,
      });
    }

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: t1, Seed: 7 },
    );
    expect(snap.Killed).toBe(true);
    expect(snap.Status).toBe('Killed');

    // Now Assign a pre-partitioned treatment subject after the kill-switch fired
    const targetAssignment = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((a) => a['ID'] === treatmentAssignments[0]['ID'])!;
    const exposureCountBefore = Number(targetAssignment['ExposureCount']);
    expect(exposureCountBefore).toBe(1);
    const afterKill = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: String(targetAssignment['RecordID']),
        },
        RecordExposureImmediately: true,
      },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );

    expect(afterKill.WasExisting).toBe(true);
    expect(afterKill.SplitTestStatus).toBe('Killed');
    expect(afterKill.LifecycleOverridden).toBe(true);
    expect(afterKill.VariantKey).toBe('control');
    expect(afterKill.VariantID).toBe(controlId);
    expect(afterKill.IsControl).toBe(true);
    expect(afterKill.PersistedVariantKey).toBe('treatment');
    expect(afterKill.PersistedVariantID).toBe(treatmentId);
    expect(afterKill.CarryoverToken).toBeNull();

    // Persisted DB row MUST remain treatment with unchanged ExposureCount for post-hoc analysis
    const persistedRow = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((a) => a['ID'] === targetAssignment['ID'])!;
    expect(persistedRow['SplitTestVariantID']).toBe(treatmentId);
    expect(persistedRow['ExposureCount']).toBe(exposureCountBefore);

    // Surface adapter receives the effective control variant and override metadata, suppressing the killed treatment
    const pagesEval = await SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(
      new PagesSurfaceAdapter(),
      {
        PageID: 'page-checkout',
        PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
        PrincipalRecordID: String(targetAssignment['RecordID']),
      },
      { SplitTestID: created.SplitTestID, RecordExposureImmediately: true },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(pagesEval.Applied.VariantKey).toBe('control');
    expect(pagesEval.Applied.PageVersionID).toBe('pv-control');
    expect(pagesEval.ExposureMetadata['SplitTestStatus']).toBe('Killed');
    expect(pagesEval.ExposureMetadata['LifecycleOverridden']).toBe(true);

    // Also verify Promoted override for an already-assigned control subject
    const testRow = provider.GetTableRows('MJ: Split Tests').find((r) => r['ID'] === created.SplitTestID)!;
    testRow['Status'] = 'Promoted';
    testRow['WinnerVariantID'] = treatmentId;

    const controlAssignment = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((a) => a['SplitTestVariantID'] === controlId)!;
    const afterPromote = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: String(controlAssignment['RecordID']),
        },
      },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(afterPromote.WasExisting).toBe(true);
    expect(afterPromote.SplitTestStatus).toBe('Promoted');
    expect(afterPromote.LifecycleOverridden).toBe(true);
    expect(afterPromote.VariantKey).toBe('treatment');
    expect(afterPromote.PersistedVariantKey).toBe('control');
    const persistedControlRow = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((a) => a['ID'] === controlAssignment['ID'])!;
    expect(persistedControlRow['SplitTestVariantID']).toBe(controlId);
  });

  it('handles every non-Running lifecycle status explicitly (Draft, Scheduled, Completed, Paused, Killed, Promoted, and unknown default) without persisting new assignments or exposures', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };

    const createTestWithStatus = async (slug: string, status: 'Draft' | 'Scheduled' | 'Completed' | 'Paused' | 'Killed' | 'Promoted') =>
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: `Lifecycle ${slug}`,
          Slug: slug,
          TargetKind: 'Page',
          Status: status,
          Variants: [
            { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 0 },
            { VariantKey: 'winner', Name: 'Winner', TrafficWeight: 100 },
          ],
        },
        opts,
      );

    const draftTest = await createTestWithStatus('status-draft', 'Draft');
    const scheduledTest = await createTestWithStatus('status-scheduled', 'Scheduled');
    const completedNoWinner = await createTestWithStatus('status-completed-no-winner', 'Completed');
    const completedWithWinner = await createTestWithStatus('status-completed-winner', 'Completed');
    const promotedNoWinner = await createTestWithStatus('status-promoted-no-winner', 'Promoted');
    const futureStatusTest = await createTestWithStatus('status-future-unknown', 'Draft');

    provider.GetTableRows('MJ: Split Tests').find((r) => r['ID'] === completedWithWinner.SplitTestID)!['WinnerVariantID'] =
      completedWithWinner.VariantIDsByKey['winner'];
    // Simulate a future CodeGen-added Status literal to verify the default branch fails safe to control
    provider.GetTableRows('MJ: Split Tests').find((r) => r['ID'] === futureStatusTest.SplitTestID)!['Status'] =
      'Archived';

    const cases: Array<{
      SplitTestID: string;
      ExpectedVariantKey: string;
      ExpectedStatus: string;
      VisitorID: string;
    }> = [
      {
        SplitTestID: draftTest.SplitTestID,
        ExpectedVariantKey: 'control',
        ExpectedStatus: 'Draft',
        VisitorID: '53000001-0000-0000-0000-000000000001',
      },
      {
        SplitTestID: scheduledTest.SplitTestID,
        ExpectedVariantKey: 'control',
        ExpectedStatus: 'Scheduled',
        VisitorID: '53000001-0000-0000-0000-000000000002',
      },
      {
        SplitTestID: completedNoWinner.SplitTestID,
        ExpectedVariantKey: 'control',
        ExpectedStatus: 'Completed',
        VisitorID: '53000001-0000-0000-0000-000000000003',
      },
      {
        SplitTestID: completedWithWinner.SplitTestID,
        ExpectedVariantKey: 'winner',
        ExpectedStatus: 'Completed',
        VisitorID: '53000001-0000-0000-0000-000000000004',
      },
      {
        SplitTestID: promotedNoWinner.SplitTestID,
        ExpectedVariantKey: 'control',
        ExpectedStatus: 'Promoted',
        VisitorID: '53000001-0000-0000-0000-000000000005',
      },
      {
        SplitTestID: futureStatusTest.SplitTestID,
        ExpectedVariantKey: 'control',
        ExpectedStatus: 'Archived',
        VisitorID: '53000001-0000-0000-0000-000000000006',
      },
    ];

    for (const testCase of cases) {
      const assigned = await SplitTestEngine.Instance.Assign(
        {
          SplitTestID: testCase.SplitTestID,
          Subject: { SubjectKind: 'Visitor', VisitorID: testCase.VisitorID },
          RecordExposureImmediately: true,
        },
        opts,
      );
      expect(assigned.VariantKey).toBe(testCase.ExpectedVariantKey);
      expect(assigned.SplitTestStatus).toBe(testCase.ExpectedStatus);
      expect(assigned.LifecycleOverridden).toBe(true);
      expect(assigned.WasExisting).toBe(false);
      expect(assigned.PersistedVariantID).toBeNull();
      expect(assigned.CarryoverToken).toBeNull();
    }

    // None of the non-Running tests may persist assignments or exposure engagement events
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(0);
    expect(provider.GetTableRows('MJ: Engagement Events')).toHaveLength(0);
  });
});

describe('lifecycle override must not expose holdout subjects', () => {
  it('keeps a persisted holdout recipient suppressed when the test is Paused', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `41000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`);
    const provider = CreateInMemorySplitTestProvider();
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Holdout Pause', Slug: 'holdout-pause', TargetKind: 'Email', HoldoutPct: 20,
        AudienceSource: { Kind: 'adhoc', EntityName: 'Contacts', RecordIDs: ids },
        Variants: [
          { VariantKey: 'control', Name: 'C', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50 },
        ],
      },
      opts,
    );
    const holdoutRow = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((a) => a['SplitTestVariantID'] === created.VariantIDsByKey['holdout'])!;
    provider.GetTableRows('MJ: Split Tests').find((t) => t['ID'] === created.SplitTestID)!['Status'] = 'Paused';

    const res = await SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(
      new CommsSurfaceAdapter(),
      { PrincipalEntityID: TEST_ENTITY_IDS.Contacts, PrincipalRecordID: String(holdoutRow['RecordID']), OutboundLinks: [] },
      { SplitTestID: created.SplitTestID },
      opts,
    );
    expect(res.Assignment.PersistedVariantKey).toBe('holdout');
    expect(res.Assignment.IsHoldout).toBe(true);
    expect(res.Applied.SuppressSend).toBe(true);
  });

  it('keeps persisted holdout subjects suppressed across Killed, Draft, Scheduled, Completed, unknown, and winnerless Promoted, and releases only on Promoted with WinnerVariantID', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `41100000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`);
    const provider = CreateInMemorySplitTestProvider();
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Holdout Lifecycle Matrix',
        Slug: 'holdout-lifecycle-matrix',
        TargetKind: 'Email',
        HoldoutPct: 20,
        AudienceSource: { Kind: 'adhoc', EntityName: 'Contacts', RecordIDs: ids },
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50 },
        ],
      },
      opts,
    );
    const holdoutRow = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((a) => a['SplitTestVariantID'] === created.VariantIDsByKey['holdout'])!;
    const testRow = provider.GetTableRows('MJ: Split Tests').find((t) => t['ID'] === created.SplitTestID)!;

    for (const status of ['Paused', 'Killed', 'Draft', 'Scheduled', 'Completed', 'Archived', 'Promoted']) {
      testRow['Status'] = status;
      testRow['WinnerVariantID'] = null;
      const res = await SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(
        new CommsSurfaceAdapter(),
        { PrincipalEntityID: TEST_ENTITY_IDS.Contacts, PrincipalRecordID: String(holdoutRow['RecordID']), OutboundLinks: [] },
        { SplitTestID: created.SplitTestID, RecordExposureImmediately: true },
        opts,
      );
      expect(res.Assignment.VariantKey).toBe('holdout');
      expect(res.Assignment.PersistedVariantKey).toBe('holdout');
      expect(res.Assignment.IsHoldout).toBe(true);
      expect(res.Assignment.LifecycleOverridden).toBe(false);
      expect(res.Applied.SuppressSend).toBe(true);
    }

    // Explicitly promoting a WinnerVariantID releases holdout subjects into the promoted winner rollout
    testRow['Status'] = 'Promoted';
    testRow['WinnerVariantID'] = created.VariantIDsByKey['alt'];
    const promotedRes = await SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(
      new CommsSurfaceAdapter(),
      { PrincipalEntityID: TEST_ENTITY_IDS.Contacts, PrincipalRecordID: String(holdoutRow['RecordID']), OutboundLinks: [] },
      { SplitTestID: created.SplitTestID },
      opts,
    );
    expect(promotedRes.Assignment.VariantKey).toBe('alt');
    expect(promotedRes.Assignment.PersistedVariantKey).toBe('holdout');
    expect(promotedRes.Assignment.IsHoldout).toBe(false);
    expect(promotedRes.Assignment.LifecycleOverridden).toBe(true);
    expect(promotedRes.Applied.SuppressSend).toBe(false);
  });

  it('returns CarryoverTokenStatus IgnoredSticky when a supplied carryover token is superseded by an existing or promoted assignment, and batches independent Assign loads through RunViews', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider, CarryoverSecret: TEST_SECRET };
    const groupId = '77777777-0000-0000-0000-000000000088';
    provider.InsertRow('MJ: Split Test Groups', {
      ID: groupId,
      Name: 'Sticky Carryover Group',
      CohesionKey: 'sticky-grp',
      Status: 'Active',
    });

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Sticky Supersedes Token',
        Slug: 'sticky-supersedes-token',
        SplitTestGroupID: groupId,
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 100 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 0 },
        ],
      },
      opts,
    );

    const visitorId = '57000001-0000-0000-0000-000000000001';
    const altToken = GenerateCarryoverToken('sticky-grp', 'alt', { Secret: TEST_SECRET });

    // Initial assign places visitor in control and batches variants + assignment + group via RunViews
    const batchesBefore = provider.RecordedRunViewBatches.length;
    const first = await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: { SubjectKind: 'Visitor', VisitorID: visitorId } },
      opts,
    );
    expect(first.VariantKey).toBe('control');
    expect(first.CarryoverTokenStatus).toBe('NotProvided');
    const assignBatch = provider.RecordedRunViewBatches[batchesBefore];
    expect(assignBatch.map((q) => q.EntityName)).toEqual([
      'MJ: Split Test Variants',
      'MJ: Split Test Assignments',
      'MJ: Split Test Groups',
    ]);

    // Subsequent call with a valid token for 'alt' keeps sticky 'control' and reports 'IgnoredSticky'
    const second = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: visitorId },
        CarryoverToken: altToken,
      },
      opts,
    );
    expect(second.WasExisting).toBe(true);
    expect(second.VariantKey).toBe('control');
    expect(second.CarryoverTokenStatus).toBe('IgnoredSticky');

    // Promoting that anonymous visitor to a Principal while also passing a carryover token keeps 'control' and reports 'IgnoredSticky'
    const promoted = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: 'contact-sticky-promo',
        },
        AnonymousVisitorID: visitorId,
        CarryoverToken: altToken,
      },
      opts,
    );
    expect(promoted.WasPromoted).toBe(true);
    expect(promoted.VariantKey).toBe('control');
    expect(promoted.CarryoverTokenStatus).toBe('IgnoredSticky');
  });
});

describe('visitor stickiness after promotion', () => {
  it('returns the promoted assignment when the same VisitorID comes back anonymously', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const opts = { ContextUser: contextUser, Provider: provider };
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Promoted Visitor Stickiness',
        Slug: 'promoted-visitor-stickiness',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'B', TrafficWeight: 50 },
        ],
      },
      opts,
    );
    const visitorId = '66666666-0000-0000-0000-0000000000aa';
    const anon = await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: { SubjectKind: 'Visitor', VisitorID: visitorId }, RecordExposureImmediately: true },
      opts,
    );
    const promoted = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: 'contact-sticky-1' },
        AnonymousVisitorID: visitorId,
      },
      opts,
    );
    expect(promoted.WasPromoted).toBe(true);
    expect(promoted.AssignmentID).toBe(anon.AssignmentID);

    const batchesBefore = provider.RecordedRunViewBatches.length;
    const returning = await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: { SubjectKind: 'Visitor', VisitorID: visitorId }, RecordExposureImmediately: true },
      opts,
    );
    expect(returning.WasExisting).toBe(true);
    expect(returning.AssignmentID).toBe(promoted.AssignmentID);
    expect(returning.VariantID).toBe(anon.VariantID);
    expect(returning.PromotedFromVisitorID).toBe(visitorId);
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(1);
    // Lookup must be folded into the single loadAssignContext RunViews batch without adding an extra query
    const returningBatch = provider.RecordedRunViewBatches[batchesBefore];
    expect(returningBatch.map((q) => q.EntityName)).toEqual([
      'MJ: Split Test Variants',
      'MJ: Split Test Assignments',
    ]);
  });

  it('attributes a VisitorID-bearing conversion event to exactly one variant after promotion and respects lifecycle overrides when returning anonymously', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T10:15:00.000Z');
    const opts = { ContextUser: contextUser, Provider: provider, Now: t0 };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Promoted Visitor Single Attribution',
        Slug: 'promoted-visitor-single-attribution',
        TargetKind: 'Page',
        MinSampleSizePerVariant: 1,
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 0 },
          { VariantKey: 'challenger', Name: 'Challenger', TrafficWeight: 100 },
        ],
        Goals: [
          {
            Name: 'Signup',
            GoalRole: 'Primary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { EventType: 'Checkout Complete', ValuePropertyPath: 'Amount' },
          },
        ],
      },
      opts,
    );

    const visitorId = '66666666-0000-0000-0000-0000000000bb';
    const anon = await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: { SubjectKind: 'Visitor', VisitorID: visitorId }, RecordExposureImmediately: true },
      opts,
    );
    expect(anon.VariantKey).toBe('challenger');

    const promoted = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: 'contact-sticky-attr' },
        AnonymousVisitorID: visitorId,
      },
      opts,
    );
    expect(promoted.WasPromoted).toBe(true);

    // Flip variant weights so any accidental fresh anonymous assignment would land on control instead of challenger
    const variantRows = provider.GetTableRows('MJ: Split Test Variants');
    variantRows.find((v) => v['VariantKey'] === 'control')!['TrafficWeight'] = 100;
    variantRows.find((v) => v['VariantKey'] === 'challenger')!['TrafficWeight'] = 0;

    // Returning anonymously MUST stay sticky on challenger and not create a second assignment row
    const returning = await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: { SubjectKind: 'Visitor', VisitorID: visitorId }, RecordExposureImmediately: true },
      opts,
    );
    expect(returning.WasExisting).toBe(true);
    expect(returning.AssignmentID).toBe(promoted.AssignmentID);
    expect(returning.VariantKey).toBe('challenger');
    expect(returning.SubjectKey).toBe(`v:${visitorId.toLowerCase()}`);
    expect(returning.SubjectKey).not.toContain('contact-sticky-promo-2');
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(1);

    // EvaluateWithSurfaceAdapter must pass the masked visitor SubjectKey in SplitTestAssignmentSummary
    const pagesAdapter = new PagesSurfaceAdapter();
    let capturedSummarySubjectKey: string | undefined;
    const observingAdapter: typeof pagesAdapter = {
      SurfaceKind: pagesAdapter.SurfaceKind,
      AdapterName: pagesAdapter.AdapterName,
      ResolveSubject: (c) => pagesAdapter.ResolveSubject(c),
      ExtractCarryoverToken: (c) => pagesAdapter.ExtractCarryoverToken(c),
      ApplyVariant: (c, summary) => {
        capturedSummarySubjectKey = summary.SubjectKey;
        return pagesAdapter.ApplyVariant(c, summary);
      },
      BuildExposureMetadata: (c, summary) => pagesAdapter.BuildExposureMetadata(c, summary),
    };
    const adapterEval = await SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(
      observingAdapter,
      { PageID: 'page-promo-privacy', VisitorID: visitorId },
      { SplitTestID: created.SplitTestID },
      opts,
    );
    expect(adapterEval.Assignment.SubjectKey).toBe(`v:${visitorId.toLowerCase()}`);
    expect(capturedSummarySubjectKey).toBe(`v:${visitorId.toLowerCase()}`);
    expect(JSON.stringify(adapterEval.ExposureMetadata)).not.toContain('contact-sticky-promo-2');

    // A conversion event bearing only VisitorID must attribute to exactly one variant (challenger = 1, control = 0)
    provider.InsertRow('MJ: Engagement Events', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: null,
      VisitorID: visitorId,
      PrincipalEntityID: null,
      PrincipalRecordID: null,
      EventType: 'Checkout Complete',
      Channel: 'Web',
      IsMachineEvent: false,
      Properties: JSON.stringify({ Amount: 149 }),
      OccurredAt: t1,
    });

    const snap = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: t1, Seed: 11 },
    );
    const challengerSnap = snap.Snapshots.find((s) => s.VariantKey === 'challenger')!;
    const controlSnap = snap.Snapshots.find((s) => s.VariantKey === 'control')!;
    expect(challengerSnap.ExposedCount).toBe(1);
    expect(challengerSnap.ConversionsCount).toBe(1);
    expect(challengerSnap.ValueSum).toBe(149);
    expect(controlSnap.ExposedCount).toBe(0);
    expect(controlSnap.ConversionsCount).toBe(0);

    // When the test is Killed, returning anonymously via the promoted VisitorID applies the same lifecycle override
    provider.GetTableRows('MJ: Split Tests').find((t) => t['ID'] === created.SplitTestID)!['Status'] = 'Killed';
    const afterKill = await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: { SubjectKind: 'Visitor', VisitorID: visitorId } },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(afterKill.WasExisting).toBe(true);
    expect(afterKill.AssignmentID).toBe(promoted.AssignmentID);
    expect(afterKill.LifecycleOverridden).toBe(true);
    expect(afterKill.VariantKey).toBe('control');
    expect(afterKill.PersistedVariantKey).toBe('challenger');
    expect(afterKill.SubjectKey).toBe(`v:${visitorId.toLowerCase()}`);
    expect(afterKill.SubjectKey).not.toContain('contact-sticky-promo-2');
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(1);
  });
});

describe('RecordExposure lifecycle gating', () => {
  it('skips exposure mutation and engagement event emission on Killed and other non-Running tests by AssignmentID and by Subject', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T10:10:00.000Z');
    const opts = { ContextUser: contextUser, Provider: provider, Now: t0 };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Exposure Lifecycle Gate Test',
        Slug: 'exposure-lifecycle-gate-test',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 0 },
          { VariantKey: 'treatment', Name: 'Treatment', TrafficWeight: 100 },
        ],
      },
      opts,
    );

    const subject = {
      SubjectKind: 'Principal' as const,
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: 'contact-lifecycle-exp-1',
    };
    const assigned = await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: subject, RecordExposureImmediately: true },
      opts,
    );
    expect(assigned.VariantKey).toBe('treatment');

    const eventsBeforeKill = provider.GetTableRows('MJ: Engagement Events').length;
    expect(eventsBeforeKill).toBe(1);

    // Kill the test and verify RecordExposure by AssignmentID and by Subject both no-op
    const testRow = provider.GetTableRows('MJ: Split Tests').find((t) => t['ID'] === created.SplitTestID)!;
    testRow['Status'] = 'Killed';

    const byId = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: assigned.AssignmentID, Channel: 'Web' },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(byId.Recorded).toBe(false);
    expect(byId.SkippedAsMachineEvent).toBe(false);
    expect(byId.SkipReason).toBe('LifecycleNotRunning');
    expect(byId.SplitTestStatus).toBe('Killed');
    expect(byId.ExposureCount).toBe(1);
    expect(byId.LastExposedAt).toEqual(t0);

    const byIdMachine = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: assigned.AssignmentID, Channel: 'Web', IsMachineEvent: true },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(byIdMachine.Recorded).toBe(false);
    expect(byIdMachine.SkippedAsMachineEvent).toBe(false);
    expect(byIdMachine.SkipReason).toBe('LifecycleNotRunning');
    expect(byIdMachine.SplitTestStatus).toBe('Killed');
    expect(byIdMachine.ExposureCount).toBe(1);

    const bySubject = await SplitTestEngine.Instance.RecordExposure(
      { SplitTestID: created.SplitTestID, Subject: subject, Channel: 'Web' },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(bySubject.Recorded).toBe(false);
    expect(bySubject.SkippedAsMachineEvent).toBe(false);
    expect(bySubject.SkipReason).toBe('LifecycleNotRunning');
    expect(bySubject.SplitTestStatus).toBe('Killed');
    expect(bySubject.ExposureCount).toBe(1);
    expect(bySubject.LastExposedAt).toEqual(t0);

    // Verify all other non-Running statuses also block exposure mutation and event emission
    for (const status of ['Paused', 'Draft', 'Scheduled', 'Completed', 'Promoted']) {
      testRow['Status'] = status;
      const res = await SplitTestEngine.Instance.RecordExposure(
        { Slug: created.Slug, Subject: subject, Channel: 'Web' },
        { ContextUser: contextUser, Provider: provider, Now: t1 },
      );
      expect(res.Recorded).toBe(false);
      expect(res.SkipReason).toBe('LifecycleNotRunning');
      expect(res.SplitTestStatus).toBe(status);
      expect(res.ExposureCount).toBe(1);
    }

    // Persisted ExposureCount and engagement event count must remain completely unchanged
    const persistedAssignment = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((a) => a['ID'] === assigned.AssignmentID)!;
    expect(persistedAssignment['ExposureCount']).toBe(1);
    expect(persistedAssignment['LastExposedAt']).toEqual(t0);
    expect(provider.GetTableRows('MJ: Engagement Events')).toHaveLength(eventsBeforeKill);
  });

  it('reloads the assignment before incrementing ExposureCount so a concurrent exposure increment is preserved', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T10:05:00.000Z');
    const opts = { ContextUser: contextUser, Provider: provider, Now: t0 };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Exposure Reload Test',
        Slug: 'exposure-reload-test',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 100 },
        ],
      },
      opts,
    );
    const assigned = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '77777777-0000-0000-0000-000000000088' },
        RecordExposureImmediately: true,
      },
      opts,
    );

    // Intercept RunViews for 'MJ: Split Tests' status check to simulate a concurrent exposure bumping ExposureCount 1 -> 2
    // after the initial assignment load but right before RecordExposure reloads & increments.
    const originalRunViews = provider.RunViews.bind(provider);
    let injected = false;
    provider.RunViews = async (paramsList) => {
      const res = await originalRunViews(paramsList);
      if (
        !injected &&
        paramsList.some((p) => p.EntityName === 'MJ: Split Tests' && p.Fields?.includes('Status'))
      ) {
        injected = true;
        const row = provider
          .GetTableRows('MJ: Split Test Assignments')
          .find((a) => a['ID'] === assigned.AssignmentID)!;
        row['ExposureCount'] = 2;
      }
      return res;
    };

    const recorded = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: assigned.AssignmentID, Channel: 'Web' },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );

    expect(recorded.Recorded).toBe(true);
    expect(recorded.ExposureCount).toBe(3);
    const persisted = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((a) => a['ID'] === assigned.AssignmentID)!;
    expect(persisted['ExposureCount']).toBe(3);
  });
});

describe('concurrent visitor promotion race recovery', () => {
  it('recovers and merges cleanly when Assign promotion races with a concurrent principal Assign on (SplitTestID, SubjectKey)', async () => {
    const visitorId = '66666666-0000-0000-0000-0000000000cc';
    const principalRecordId = 'contact-promo-race-1';
    const principalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${principalRecordId}`;

    let raceArmed = false;
    let arrivedAtPrincipalSave = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    const provider = CreateInMemorySplitTestProvider({
      EnforceUniqueAssignments: true,
      async BeforeSaveHook(entityName, state) {
        if (
          raceArmed &&
          entityName === 'MJ: Split Test Assignments' &&
          state['SubjectKey'] === principalKey &&
          arrivedAtPrincipalSave < 2
        ) {
          arrivedAtPrincipalSave += 1;
          if (arrivedAtPrincipalSave === 2) {
            releaseBarrier();
          }
          await barrier;
          // Ensure the non-promotion principal insert saves before the promotion update so the promotion hits unique-key conflict
          if (state['PromotedFromVisitorID'] === visitorId) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
        }
      },
    });
    const contextUser = CreateTestContextUser();
    const opts = { ContextUser: contextUser, Provider: provider };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Concurrent Promotion Race Test',
        Slug: 'concurrent-promotion-race-test',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'variant-b', Name: 'Variant B', TrafficWeight: 50 },
        ],
      },
      opts,
    );

    // Pre-existing anonymous visitor assignment with 2 exposures
    const anon = await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: { SubjectKind: 'Visitor', VisitorID: visitorId }, RecordExposureImmediately: true },
      opts,
    );
    await SplitTestEngine.Instance.RecordExposure({ AssignmentID: anon.AssignmentID }, opts);

    // Arm the race barrier: concurrent plain principal Assign + visitor-promoting Assign
    raceArmed = true;
    const principalSubject = {
      SubjectKind: 'Principal' as const,
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: principalRecordId,
    };

    const [plainRes, promoRes] = await Promise.all([
      SplitTestEngine.Instance.Assign(
        { SplitTestID: created.SplitTestID, Subject: principalSubject, RecordExposureImmediately: true },
        opts,
      ),
      SplitTestEngine.Instance.Assign(
        {
          SplitTestID: created.SplitTestID,
          Subject: principalSubject,
          AnonymousVisitorID: visitorId,
        },
        opts,
      ),
    ]);

    expect(promoRes.AssignmentID).toBe(plainRes.AssignmentID);
    expect(promoRes.VariantID).toBe(plainRes.VariantID);
    expect(promoRes.PromotedFromVisitorID).toBe(visitorId);

    // Only one surviving merged row with combined exposure count (1 from plain + 2 from visitor = 3)
    const rows = provider.GetTableRows('MJ: Split Test Assignments');
    expect(rows).toHaveLength(1);
    expect(rows[0]['ID']).toBe(plainRes.AssignmentID);
    expect(rows[0]['PromotedFromVisitorID']).toBe(visitorId);
    expect(rows[0]['ExposureCount']).toBe(3);
  });

  it('recovers and merges cleanly when PromoteVisitorAssignments races with a concurrent principal Assign', async () => {
    const visitorId = '66666666-0000-0000-0000-0000000000dd';
    const principalRecordId = 'contact-bulk-promo-race-1';
    const principalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${principalRecordId}`;

    let raceArmed = false;
    let arrivedAtPrincipalSave = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    const provider = CreateInMemorySplitTestProvider({
      EnforceUniqueAssignments: true,
      async BeforeSaveHook(entityName, state) {
        if (
          raceArmed &&
          entityName === 'MJ: Split Test Assignments' &&
          state['SubjectKey'] === principalKey &&
          arrivedAtPrincipalSave < 2
        ) {
          arrivedAtPrincipalSave += 1;
          if (arrivedAtPrincipalSave === 2) {
            releaseBarrier();
          }
          await barrier;
          if (state['PromotedFromVisitorID'] === visitorId) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
        }
      },
    });
    const contextUser = CreateTestContextUser();
    const opts = { ContextUser: contextUser, Provider: provider };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Bulk Concurrent Promotion Race',
        Slug: 'bulk-concurrent-promotion-race',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'variant-b', Name: 'Variant B', TrafficWeight: 50 },
        ],
      },
      opts,
    );

    await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: { SubjectKind: 'Visitor', VisitorID: visitorId }, RecordExposureImmediately: true },
      opts,
    );

    raceArmed = true;
    const [plainRes, bulkRes] = await Promise.all([
      SplitTestEngine.Instance.Assign(
        {
          SplitTestID: created.SplitTestID,
          Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: principalRecordId },
          RecordExposureImmediately: true,
        },
        opts,
      ),
      SplitTestEngine.Instance.PromoteVisitorAssignments(
        {
          VisitorID: visitorId,
          PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
          PrincipalRecordID: principalRecordId,
          SplitTestID: created.SplitTestID,
        },
        opts,
      ),
    ]);

    expect(bulkRes.MergedCount).toBe(1);
    expect(bulkRes.PromotedCount).toBe(0);
    expect(bulkRes.AssignmentIDs).toEqual([plainRes.AssignmentID]);
    const rows = provider.GetTableRows('MJ: Split Test Assignments');
    expect(rows).toHaveLength(1);
    expect(rows[0]['PromotedFromVisitorID']).toBe(visitorId);
    expect(rows[0]['ExposureCount']).toBe(2);
  });
});

describe('User subject persistence honours CK_SplitTestAssignment_EntityRecordPair', () => {
  it('persists EntityID and RecordID as a pair for a UserID-only adapter context', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Prompt User Pair Test',
        Slug: 'prompt-user-pair-test',
        TargetKind: 'Prompt',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'B', TrafficWeight: 50 },
        ],
      },
      { ContextUser: contextUser, Provider: provider },
    );
    const res = await SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(
      new PromptsSurfaceAdapter(),
      { DefaultPromptID: 'prompt-default', UserID: contextUser.ID },
      { SplitTestID: created.SplitTestID, RecordExposureImmediately: true },
      { ContextUser: contextUser, Provider: provider },
    );
    const row = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((a) => a['ID'] === res.Assignment.AssignmentID)!;
    // DB CHECK: (EntityID IS NULL AND RecordID IS NULL) OR (EntityID IS NOT NULL AND RecordID IS NOT NULL)
    expect(row['EntityID'] == null).toBe(row['RecordID'] == null);
    const expose = provider
      .GetTableRows('MJ: Engagement Events')
      .find((e) => e['SplitTestID'] === created.SplitTestID && e['EventType'] === 'Split Test Expose')!;
    expect(expose['PrincipalEntityID'] == null).toBe(expose['PrincipalRecordID'] == null);
    expect(row['EntityID']).toBe(TEST_ENTITY_IDS.Users);
    expect(row['RecordID']).toBe(contextUser.ID);
    expect(res.Assignment.SubjectKey).toBe(`u:${TEST_ENTITY_IDS.Users.toLowerCase()}:${contextUser.ID.toLowerCase()}`);
    expect(expose['PrincipalEntityID']).toBe(TEST_ENTITY_IDS.Users);
    expect(expose['PrincipalRecordID']).toBe(contextUser.ID);
  });

  it('fails loudly when assigning a UserID-only subject and MJ: Users entity metadata is missing', async () => {
    const provider = CreateInMemorySplitTestProvider({ OmitUsersEntity: true });
    const contextUser = CreateTestContextUser();
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Missing Users Entity Test',
        Slug: 'missing-users-entity-test',
        TargetKind: 'Prompt',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'B', TrafficWeight: 50 },
        ],
      },
      { ContextUser: contextUser, Provider: provider },
    );

    await expect(
      SplitTestEngine.Instance.Assign(
        {
          SplitTestID: created.SplitTestID,
          Subject: { SubjectKind: 'User', RecordID: contextUser.ID },
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/MJ: Users/);
  });

  it('normalizes User subjects consistently across RecordExposure, single promotion, and PromoteVisitorAssignments', async () => {
    const provider = CreateInMemorySplitTestProvider({ EnforceUniqueAssignments: true });
    const contextUser = CreateTestContextUser();
    const opts = { ContextUser: contextUser, Provider: provider };
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'User Normalization Consistency Test',
        Slug: 'user-normalization-consistency-test',
        TargetKind: 'Prompt',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'B', TrafficWeight: 50 },
        ],
      },
      opts,
    );

    // 1. Visitor -> User single promotion via Assign without EntityID
    const visitor1 = '77777777-0000-0000-0000-000000000001';
    const user1 = '99999999-0000-0000-0000-000000000011';
    const anon1 = await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: { SubjectKind: 'Visitor', VisitorID: visitor1 } },
      opts,
    );
    const promoted1 = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'User', RecordID: user1 },
        AnonymousVisitorID: visitor1,
      },
      opts,
    );
    expect(promoted1.WasPromoted).toBe(true);
    expect(promoted1.VariantID).toBe(anon1.VariantID);
    expect(promoted1.SubjectKey).toBe(`u:${TEST_ENTITY_IDS.Users.toLowerCase()}:${user1}`);

    // RecordExposure by User subject without EntityID finds the promoted row and writes paired EngagementEvent
    const exposed1 = await SplitTestEngine.Instance.RecordExposure(
      { SplitTestID: created.SplitTestID, Subject: { SubjectKind: 'User', RecordID: user1 }, Channel: 'Product' },
      opts,
    );
    expect(exposed1.Recorded).toBe(true);
    expect(exposed1.AssignmentID).toBe(promoted1.AssignmentID);
    expect(exposed1.ExposureCount).toBe(1);

    // 2. Bulk PromoteVisitorAssignments with TargetSubjectKind: 'User' and omitted PrincipalEntityID
    const visitor2 = '77777777-0000-0000-0000-000000000002';
    const user2 = '99999999-0000-0000-0000-000000000022';
    await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: { SubjectKind: 'Visitor', VisitorID: visitor2 } },
      opts,
    );
    const bulkRes = await SplitTestEngine.Instance.PromoteVisitorAssignments(
      {
        VisitorID: visitor2,
        TargetSubjectKind: 'User',
        PrincipalRecordID: user2,
        SplitTestID: created.SplitTestID,
      },
      opts,
    );
    expect(bulkRes.PromotedCount).toBe(1);
    const row2 = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((r) => r['ID'] === bulkRes.AssignmentIDs[0])!;
    expect(row2['EntityID']).toBe(TEST_ENTITY_IDS.Users);
    expect(row2['RecordID']).toBe(user2);
    expect(row2['SubjectKey']).toBe(`u:${TEST_ENTITY_IDS.Users.toLowerCase()}:${user2}`);

    // Follow-up Assign for user2 without EntityID hits the sticky promoted row
    const sticky2 = await SplitTestEngine.Instance.Assign(
      { SplitTestID: created.SplitTestID, Subject: { SubjectKind: 'User', RecordID: user2 } },
      opts,
    );
    expect(sticky2.WasExisting).toBe(true);
    expect(sticky2.AssignmentID).toBe(bulkRes.AssignmentIDs[0]);
  });

  it('rejects direct saves violating CK_SplitTestAssignment_EntityRecordPair, CK_SplitTestAssignment_HasSubject, and CK_EngagementEvent_PrincipalPair', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();

    const unpairedAssignment = await provider.GetEntityObject<MJSplitTestAssignmentEntity>(
      'MJ: Split Test Assignments',
      contextUser,
    );
    unpairedAssignment.NewRecord();
    unpairedAssignment.EntityID = null;
    unpairedAssignment.RecordID = 'user-without-entity';
    expect(await unpairedAssignment.Save()).toBe(false);
    expect(unpairedAssignment.LatestResult?.CompleteMessage).toContain('CK_SplitTestAssignment_EntityRecordPair');

    const subjectlessAssignment = await provider.GetEntityObject<MJSplitTestAssignmentEntity>(
      'MJ: Split Test Assignments',
      contextUser,
    );
    subjectlessAssignment.NewRecord();
    subjectlessAssignment.EntityID = null;
    subjectlessAssignment.RecordID = null;
    subjectlessAssignment.VisitorID = null;
    expect(await subjectlessAssignment.Save()).toBe(false);
    expect(subjectlessAssignment.LatestResult?.CompleteMessage).toContain('CK_SplitTestAssignment_HasSubject');

    const unpairedEvent = await provider.GetEntityObject<MJEngagementEventEntity>(
      'MJ: Engagement Events',
      contextUser,
    );
    unpairedEvent.NewRecord();
    unpairedEvent.PrincipalEntityID = null;
    unpairedEvent.PrincipalRecordID = 'user-without-entity';
    expect(await unpairedEvent.Save()).toBe(false);
    expect(unpairedEvent.LatestResult?.CompleteMessage).toContain('CK_EngagementEvent_PrincipalPair');
  });

  it('never records exposures or emits Split Test Expose when Assign with RecordExposureImmediately lands in holdout or when RecordExposure is called directly on holdout', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T10:15:00.000Z');
    const opts = { ContextUser: contextUser, Provider: provider, Now: t0 };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Holdout No Exposure Test',
        Slug: 'holdout-no-exposure-test',
        TargetKind: 'Page',
        HoldoutPct: 50,
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'Variant B', TrafficWeight: 50 },
        ],
      },
      opts,
    );

    // Find a visitor that deterministically lands in the holdout arm when assigned with RecordExposureImmediately: true
    let holdoutVisitorId: string | null = null;
    let holdoutAssign: Awaited<ReturnType<typeof SplitTestEngine.Instance.Assign>> | null = null;
    for (let i = 1; i <= 50; i++) {
      const candidateVisitorId = `77000001-0000-0000-0000-${String(i).padStart(12, '0')}`;
      const res = await SplitTestEngine.Instance.Assign(
        {
          SplitTestID: created.SplitTestID,
          Subject: { SubjectKind: 'Visitor', VisitorID: candidateVisitorId },
          RecordExposureImmediately: true,
        },
        opts,
      );
      if (res.IsHoldout) {
        holdoutVisitorId = candidateVisitorId;
        holdoutAssign = res;
        break;
      }
    }

    expect(holdoutVisitorId).not.toBeNull();
    expect(holdoutAssign).not.toBeNull();

    // Verify fresh holdout assignment has ExposureCount=0, FirstExposedAt=null, LastExposedAt=null, and zero Split Test Expose events
    const findHoldoutRow = () =>
      provider
        .GetTableRows('MJ: Split Test Assignments')
        .find((r) => r['ID'] === holdoutAssign!.AssignmentID)!;
    expect(findHoldoutRow()['ExposureCount']).toBe(0);
    expect(findHoldoutRow()['FirstExposedAt']).toBeNull();
    expect(findHoldoutRow()['LastExposedAt']).toBeNull();

    const countHoldoutExposeEvents = () =>
      provider
        .GetTableRows('MJ: Engagement Events')
        .filter(
          (e) =>
            e['EventType'] === 'Split Test Expose' &&
            e['SplitTestVariantID'] === holdoutAssign!.VariantID,
        ).length;
    expect(countHoldoutExposeEvents()).toBe(0);

    // Repeat sticky Assign with RecordExposureImmediately: true on the holdout assignment must remain unexposed
    const repeatHoldout = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: holdoutVisitorId! },
        RecordExposureImmediately: true,
      },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(repeatHoldout.WasExisting).toBe(true);
    expect(repeatHoldout.IsHoldout).toBe(true);
    expect(findHoldoutRow()['ExposureCount']).toBe(0);
    expect(findHoldoutRow()['FirstExposedAt']).toBeNull();
    expect(countHoldoutExposeEvents()).toBe(0);

    // Direct RecordExposure by AssignmentID must skip with SkipReason: 'Holdout'
    const directById = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: holdoutAssign!.AssignmentID, Channel: 'Web' },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(directById.Recorded).toBe(false);
    expect(directById.SkipReason).toBe('Holdout');
    expect(directById.SkippedAsMachineEvent).toBe(false);
    expect(directById.SplitTestStatus).toBe('Running');
    expect(directById.ExposureCount).toBe(0);
    expect(directById.FirstExposedAt).toBeNull();
    expect(directById.LastExposedAt).toBeNull();
    expect(countHoldoutExposeEvents()).toBe(0);

    // Direct RecordExposure by Subject (including IsMachineEvent: true) must also skip with SkipReason: 'Holdout' and emit no event
    const directBySubject = await SplitTestEngine.Instance.RecordExposure(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: holdoutVisitorId! },
        IsMachineEvent: true,
      },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(directBySubject.Recorded).toBe(false);
    expect(directBySubject.SkipReason).toBe('Holdout');
    expect(directBySubject.SkippedAsMachineEvent).toBe(false);
    expect(directBySubject.ExposureCount).toBe(0);
    expect(countHoldoutExposeEvents()).toBe(0);

    // Promoting the holdout visitor with RecordExposureImmediately: true must keep holdout unexposed
    const promotedHoldout = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: 'contact-holdout-promoted-1',
        },
        AnonymousVisitorID: holdoutVisitorId!,
        RecordExposureImmediately: true,
      },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(promotedHoldout.WasPromoted).toBe(true);
    expect(promotedHoldout.IsHoldout).toBe(true);
    expect(findHoldoutRow()['ExposureCount']).toBe(0);
    expect(findHoldoutRow()['FirstExposedAt']).toBeNull();
    expect(countHoldoutExposeEvents()).toBe(0);
  });

  it('merges orphaned visitor assignment into existing principal row on Running Assign (via AnonymousVisitorID or Subject.VisitorID) and carries exposures only when variants match', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T10:10:00.000Z');
    const t2 = new Date('2026-12-14T10:20:00.000Z');
    const opts = { ContextUser: contextUser, Provider: provider, Now: t0 };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Orphan Visitor Merge Test',
        Slug: 'orphan-visitor-merge-test',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'Variant B', TrafficWeight: 50 },
        ],
      },
      opts,
    );

    const controlId = created.VariantIDsByKey['control'];
    const variantBId = created.VariantIDsByKey['b'];

    // Case 1: Principal and visitor share the SAME variant -> merge deletes visitor row and carries over exposures & earliest/latest timestamps
    const sameVisitorId = '88000001-0000-0000-0000-000000000001';
    const samePrincipalRecordId = 'contact-same-variant-1';
    const samePrincipalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${samePrincipalRecordId}`;
    const samePrincipalRow = provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: controlId,
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: samePrincipalRecordId,
      VisitorID: null,
      SubjectKey: samePrincipalKey,
      AssignmentSource: 'Audience Partition',
      PromotedFromVisitorID: null,
      AssignedAt: t1,
      FirstExposedAt: t1,
      LastExposedAt: t1,
      ExposureCount: 1,
    });
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: controlId,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: sameVisitorId,
      SubjectKey: `v:${sameVisitorId}`,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t2,
      ExposureCount: 2,
    });

    const sameMergeRes = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: samePrincipalRecordId,
        },
        AnonymousVisitorID: sameVisitorId,
      },
      { ContextUser: contextUser, Provider: provider, Now: t2 },
    );

    expect(sameMergeRes.WasExisting).toBe(true);
    expect(sameMergeRes.WasPromoted).toBe(true);
    expect(sameMergeRes.AssignmentID).toBe(samePrincipalRow['ID']);
    expect(sameMergeRes.VariantID).toBe(controlId);
    expect(sameMergeRes.PromotedFromVisitorID).toBe(sameVisitorId);

    const sameRows = provider
      .GetTableRows('MJ: Split Test Assignments')
      .filter((r) => r['SubjectKey'] === samePrincipalKey || r['SubjectKey'] === `v:${sameVisitorId}`);
    expect(sameRows).toHaveLength(1);
    expect(sameRows[0]['ID']).toBe(samePrincipalRow['ID']);
    expect(sameRows[0]['PromotedFromVisitorID']).toBe(sameVisitorId);
    expect(sameRows[0]['VisitorID']).toBe(sameVisitorId);
    expect(sameRows[0]['ExposureCount']).toBe(3);
    expect(sameRows[0]['FirstExposedAt']).toEqual(t0);
    expect(sameRows[0]['LastExposedAt']).toEqual(t2);

    // Case 2: Principal and visitor are on DIFFERENT variants (via non-Visitor Subject.VisitorID) -> merge deletes visitor row
    // and links PromotedFromVisitorID/VisitorID, but MUST NOT carry over exposures from the other variant
    const diffVisitorId = '88000001-0000-0000-0000-000000000002';
    const diffPrincipalRecordId = 'contact-diff-variant-2';
    const diffPrincipalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${diffPrincipalRecordId}`;
    const diffPrincipalRow = provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: controlId,
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: diffPrincipalRecordId,
      VisitorID: null,
      SubjectKey: diffPrincipalKey,
      AssignmentSource: 'Audience Partition',
      PromotedFromVisitorID: null,
      AssignedAt: t1,
      FirstExposedAt: null,
      LastExposedAt: null,
      ExposureCount: 0,
    });
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: variantBId,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: diffVisitorId,
      SubjectKey: `v:${diffVisitorId}`,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t2,
      ExposureCount: 4,
    });

    const diffMergeRes = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: diffPrincipalRecordId,
          VisitorID: diffVisitorId,
        },
      },
      { ContextUser: contextUser, Provider: provider, Now: t2 },
    );

    expect(diffMergeRes.WasExisting).toBe(true);
    expect(diffMergeRes.WasPromoted).toBe(true);
    expect(diffMergeRes.AssignmentID).toBe(diffPrincipalRow['ID']);
    expect(diffMergeRes.VariantID).toBe(controlId);
    expect(diffMergeRes.PromotedFromVisitorID).toBe(diffVisitorId);

    const diffRows = provider
      .GetTableRows('MJ: Split Test Assignments')
      .filter((r) => r['SubjectKey'] === diffPrincipalKey || r['SubjectKey'] === `v:${diffVisitorId}`);
    expect(diffRows).toHaveLength(1);
    expect(diffRows[0]['ID']).toBe(diffPrincipalRow['ID']);
    expect(diffRows[0]['PromotedFromVisitorID']).toBe(diffVisitorId);
    expect(diffRows[0]['VisitorID']).toBe(diffVisitorId);
    expect(diffRows[0]['ExposureCount']).toBe(0);
    expect(diffRows[0]['FirstExposedAt']).toBeNull();
    expect(diffRows[0]['LastExposedAt']).toBeNull();

    // Case 3: PromoteVisitorAssignments across DIFFERENT variants also leaves principal exposure counts untouched
    const bulkVisitorId = '88000001-0000-0000-0000-000000000003';
    const bulkPrincipalRecordId = 'contact-bulk-diff-3';
    const bulkPrincipalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${bulkPrincipalRecordId}`;
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: controlId,
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: bulkPrincipalRecordId,
      VisitorID: null,
      SubjectKey: bulkPrincipalKey,
      AssignmentSource: 'Audience Partition',
      PromotedFromVisitorID: null,
      AssignedAt: t1,
      FirstExposedAt: t1,
      LastExposedAt: t1,
      ExposureCount: 1,
    });
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: variantBId,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: bulkVisitorId,
      SubjectKey: `v:${bulkVisitorId}`,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t2,
      ExposureCount: 5,
    });

    const bulkPromo = await SplitTestEngine.Instance.PromoteVisitorAssignments(
      {
        VisitorID: bulkVisitorId,
        PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
        PrincipalRecordID: bulkPrincipalRecordId,
        SplitTestID: created.SplitTestID,
      },
      { ContextUser: contextUser, Provider: provider },
    );
    expect(bulkPromo.MergedCount).toBe(1);
    const bulkRows = provider
      .GetTableRows('MJ: Split Test Assignments')
      .filter((r) => r['SubjectKey'] === bulkPrincipalKey || r['SubjectKey'] === `v:${bulkVisitorId}`);
    expect(bulkRows).toHaveLength(1);
    expect(bulkRows[0]['PromotedFromVisitorID']).toBe(bulkVisitorId);
    expect(bulkRows[0]['ExposureCount']).toBe(1);
    expect(bulkRows[0]['FirstExposedAt']).toEqual(t1);
    expect(bulkRows[0]['LastExposedAt']).toEqual(t1);

    // Case 4: Non-Running (Paused) test does NOT merge or delete the visitor row
    const testRow = provider.GetTableRows('MJ: Split Tests').find((t) => t['ID'] === created.SplitTestID)!;
    testRow['Status'] = 'Paused';
    const pausedVisitorId = '88000001-0000-0000-0000-000000000004';
    const pausedPrincipalRecordId = 'contact-paused-4';
    const pausedPrincipalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${pausedPrincipalRecordId}`;
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: controlId,
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: pausedPrincipalRecordId,
      VisitorID: null,
      SubjectKey: pausedPrincipalKey,
      AssignmentSource: 'Audience Partition',
      PromotedFromVisitorID: null,
      AssignedAt: t1,
      FirstExposedAt: null,
      LastExposedAt: null,
      ExposureCount: 0,
    });
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: controlId,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: pausedVisitorId,
      SubjectKey: `v:${pausedVisitorId}`,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t0,
      ExposureCount: 1,
    });

    const pausedRes = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: TEST_ENTITY_IDS.Contacts,
          RecordID: pausedPrincipalRecordId,
        },
        AnonymousVisitorID: pausedVisitorId,
      },
      { ContextUser: contextUser, Provider: provider, Now: t2 },
    );
    expect(pausedRes.WasPromoted).toBe(false);
    const pausedRows = provider
      .GetTableRows('MJ: Split Test Assignments')
      .filter((r) => r['SubjectKey'] === pausedPrincipalKey || r['SubjectKey'] === `v:${pausedVisitorId}`);
    expect(pausedRows).toHaveLength(2);
  });

  it('serves the sticky principal assignment without throwing or inflating exposures when the orphan visitor Delete fails', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const now = new Date('2026-12-14T10:00:00.000Z');
    const opts = { ContextUser: contextUser, Provider: provider, Now: now };
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Merge Delete Race',
        Slug: 'merge-delete-race',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'B', TrafficWeight: 50 },
        ],
      },
      opts,
    );
    const controlId = created.VariantIDsByKey['control'];
    const visitorId = '88000009-0000-0000-0000-000000000001';
    const recordId = 'contact-race-1';
    const principalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${recordId}`;
    const base = {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: controlId,
      PromotedFromVisitorID: null,
      AssignedAt: now,
      FirstExposedAt: now,
      LastExposedAt: now,
    };
    provider.InsertRow('MJ: Split Test Assignments', {
      ...base,
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: recordId,
      VisitorID: null,
      SubjectKey: principalKey,
      AssignmentSource: 'Audience Partition',
      ExposureCount: 1,
    });
    provider.InsertRow('MJ: Split Test Assignments', {
      ...base,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: visitorId,
      SubjectKey: `v:${visitorId}`,
      AssignmentSource: 'Hash',
      ExposureCount: 2,
    });

    // Emulate the real provider: Delete() returns false when a concurrent merge already removed the row or delete is denied.
    const patchVisitorDeleteFail = (row: MJSplitTestAssignmentEntity): void => {
      if (typeof row?.SubjectKey === 'string' && row.SubjectKey.startsWith('v:') && typeof row.Delete === 'function') {
        row.Delete = async () => false;
      }
    };
    const failVisitorDelete = <T, R extends { Results: T[] }>(res: R): R => {
      for (const row of res.Results as MJSplitTestAssignmentEntity[]) {
        patchVisitorDeleteFail(row);
      }
      return res;
    };
    const origRunView = provider.RunView.bind(provider);
    const origRunViews = provider.RunViews.bind(provider);
    const origGetEntity = provider.GetEntityObject.bind(provider);
    provider.RunView = (async (...args: Parameters<typeof origRunView>) =>
      failVisitorDelete(await origRunView(...args))) as typeof provider.RunView;
    provider.RunViews = (async (...args: Parameters<typeof origRunViews>) =>
      (await origRunViews(...args)).map(failVisitorDelete)) as typeof provider.RunViews;
    provider.GetEntityObject = (async (...args: Parameters<typeof origGetEntity>) => {
      const entity = await origGetEntity(...args);
      if (args[0] === 'MJ: Split Test Assignments') {
        const assignmentEntity = entity as MJSplitTestAssignmentEntity;
        const origLoad = assignmentEntity.Load.bind(assignmentEntity);
        assignmentEntity.Load = async (...loadArgs: Parameters<typeof origLoad>) => {
          const loaded = await origLoad(...loadArgs);
          if (loaded) {
            patchVisitorDeleteFail(assignmentEntity);
          }
          return loaded;
        };
      }
      return entity;
    }) as typeof provider.GetEntityObject;

    const input = {
      SplitTestID: created.SplitTestID,
      Subject: { SubjectKind: 'Principal' as const, EntityID: TEST_ENTITY_IDS.Contacts, RecordID: recordId },
      AnonymousVisitorID: visitorId,
    };
    // Must resolve with the sticky variant without throwing.
    const first = await SplitTestEngine.Instance.Assign(input, opts);
    expect(first.WasExisting).toBe(true);
    expect(first.VariantID).toBe(controlId);
    await SplitTestEngine.Instance.Assign(input, opts);
    const principalRow = provider.GetTableRows('MJ: Split Test Assignments').find((r) => r['SubjectKey'] === principalKey);
    // Exposures must never be transferred more than once (and never committed when delete rolls back).
    expect(Number(principalRow?.['ExposureCount'])).toBeLessThanOrEqual(3);
  });

  it('recovers from already-deleted visitor races across Assign, PromoteVisitorAssignments, and savePromotedAssignmentOrRecoverRace without inflating exposures, and rolls back failed deletes/saves atomically', async () => {
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T10:15:00.000Z');

    // (a) Verify InMemorySplitTestProvider.Delete() returns false with LatestResult.CompleteMessage when row is absent
    // and honors FailDeleteOnEntities.
    const deleteCheckProvider = CreateInMemorySplitTestProvider({
      FailDeleteOnEntities: ['MJ: Split Test Assignments'],
    });
    const missingRow = await deleteCheckProvider.GetEntityObject<MJSplitTestAssignmentEntity>(
      'MJ: Split Test Assignments',
      contextUser,
    );
    missingRow.ID = '99000001-0000-0000-0000-000000000001';
    expect(await missingRow.Delete()).toBe(false);
    expect(missingRow.LatestResult?.CompleteMessage).toContain('Simulated delete failure');

    const absentCheckProvider = CreateInMemorySplitTestProvider();
    const absentRow = await absentCheckProvider.GetEntityObject<MJSplitTestAssignmentEntity>(
      'MJ: Split Test Assignments',
      contextUser,
    );
    absentRow.ID = '99000001-0000-0000-0000-000000000002';
    expect(await absentRow.Delete()).toBe(false);
    expect(absentRow.LatestResult?.CompleteMessage).toContain('not found');

    // Verify Delete() clears all entity field state (including ID) after a successful delete, mirroring BaseEntity.NewRecord().
    const insertedForDelete = absentCheckProvider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: '99000001-0000-0000-0000-000000000010',
      SplitTestVariantID: '99000001-0000-0000-0000-000000000011',
      SubjectKind: 'Visitor',
      VisitorID: '99000001-0000-0000-0000-000000000012',
      SubjectKey: 'v:99000001-0000-0000-0000-000000000012',
      ExposureCount: 4,
      FirstExposedAt: t0,
      LastExposedAt: t1,
    });
    const loadedForDelete = await absentCheckProvider.GetEntityObject<MJSplitTestAssignmentEntity>(
      'MJ: Split Test Assignments',
      contextUser,
    );
    expect(await loadedForDelete.Load(String(insertedForDelete['ID']))).toBe(true);
    expect(await loadedForDelete.Delete()).toBe(true);
    expect(loadedForDelete.ID).toBeUndefined();
    expect(loadedForDelete.SplitTestVariantID).toBeUndefined();
    expect(loadedForDelete.ExposureCount).toBeUndefined();
    expect(loadedForDelete.FirstExposedAt).toBeUndefined();
    expect(loadedForDelete.LastExposedAt).toBeUndefined();

    // (b) FailDeleteOnEntities on Assign fails open (serves sticky principal, WasPromoted: false, no exposure inflation)
    // while PromoteVisitorAssignments rolls back ExposureCount and rejects.
    const failDeleteProvider = CreateInMemorySplitTestProvider({
      FailDeleteOnEntities: ['MJ: Split Test Assignments'],
    });
    const failDeleteOpts = { ContextUser: contextUser, Provider: failDeleteProvider, Now: t0 };
    const failDeleteTest = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'FailDelete Atomicity',
        Slug: 'fail-delete-atomicity',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'Variant B', TrafficWeight: 50 },
        ],
      },
      failDeleteOpts,
    );
    const fdControlId = failDeleteTest.VariantIDsByKey['control'];
    const fdVisitorId = '88000010-0000-0000-0000-000000000001';
    const fdRecordId = 'contact-fail-del-1';
    const fdPrincipalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${fdRecordId}`;
    failDeleteProvider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: failDeleteTest.SplitTestID,
      SplitTestVariantID: fdControlId,
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: fdRecordId,
      VisitorID: null,
      SubjectKey: fdPrincipalKey,
      AssignmentSource: 'Audience Partition',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t0,
      ExposureCount: 1,
    });
    failDeleteProvider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: failDeleteTest.SplitTestID,
      SplitTestVariantID: fdControlId,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: fdVisitorId,
      SubjectKey: `v:${fdVisitorId}`,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t1,
      ExposureCount: 3,
    });

    const assignFailOpen = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: failDeleteTest.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: fdRecordId },
        AnonymousVisitorID: fdVisitorId,
      },
      failDeleteOpts,
    );
    expect(assignFailOpen.WasExisting).toBe(true);
    expect(assignFailOpen.WasPromoted).toBe(false);
    expect(assignFailOpen.VariantID).toBe(fdControlId);
    expect(assignFailOpen.PromotedFromVisitorID).toBeNull();
    const fdPrincipalAfterAssign = failDeleteProvider
      .GetTableRows('MJ: Split Test Assignments')
      .find((r) => r['SubjectKey'] === fdPrincipalKey);
    expect(fdPrincipalAfterAssign?.['ExposureCount']).toBe(1);

    await expect(
      SplitTestEngine.Instance.PromoteVisitorAssignments(
        {
          VisitorID: fdVisitorId,
          PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
          PrincipalRecordID: fdRecordId,
          SplitTestID: failDeleteTest.SplitTestID,
        },
        failDeleteOpts,
      ),
    ).rejects.toThrow(/Failed to delete merged visitor assignment/);
    const fdPrincipalAfterPromote = failDeleteProvider
      .GetTableRows('MJ: Split Test Assignments')
      .find((r) => r['SubjectKey'] === fdPrincipalKey);
    expect(fdPrincipalAfterPromote?.['ExposureCount']).toBe(1);

    // (c) Save failure after Delete succeeds rolls back the Delete atomically (visitor row remains intact)
    let failPrincipalSaveOnce = false;
    const rollbackProvider = CreateInMemorySplitTestProvider({
      BeforeSaveHook: (entityName, state) => {
        if (entityName === 'MJ: Split Test Assignments' && state['SubjectKind'] === 'Principal' && failPrincipalSaveOnce) {
          failPrincipalSaveOnce = false;
          throw new Error('Simulated principal save abort after visitor delete');
        }
      },
    });
    const rbOpts = { ContextUser: contextUser, Provider: rollbackProvider, Now: t0 };
    const rbTest = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Save Rollback Atomicity',
        Slug: 'save-rollback-atomicity',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'Variant B', TrafficWeight: 50 },
        ],
      },
      rbOpts,
    );
    const rbControlId = rbTest.VariantIDsByKey['control'];
    const rbVisitorId = '88000010-0000-0000-0000-000000000002';
    const rbRecordId = 'contact-rb-2';
    const rbPrincipalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${rbRecordId}`;
    rollbackProvider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: rbTest.SplitTestID,
      SplitTestVariantID: rbControlId,
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: rbRecordId,
      VisitorID: null,
      SubjectKey: rbPrincipalKey,
      AssignmentSource: 'Audience Partition',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t0,
      ExposureCount: 1,
    });
    rollbackProvider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: rbTest.SplitTestID,
      SplitTestVariantID: rbControlId,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: rbVisitorId,
      SubjectKey: `v:${rbVisitorId}`,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t1,
      ExposureCount: 2,
    });
    failPrincipalSaveOnce = true;
    const rbAssign = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: rbTest.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: rbRecordId },
        AnonymousVisitorID: rbVisitorId,
      },
      rbOpts,
    );
    expect(rbAssign.WasExisting).toBe(true);
    expect(rbAssign.WasPromoted).toBe(false);
    expect(rbAssign.VariantID).toBe(rbControlId);
    // Visitor row must have been restored by transaction rollback and principal ExposureCount left at 1
    expect(
      rollbackProvider.GetTableRows('MJ: Split Test Assignments').find((r) => r['SubjectKey'] === `v:${rbVisitorId}`),
    ).toBeDefined();
    expect(
      rollbackProvider.GetTableRows('MJ: Split Test Assignments').find((r) => r['SubjectKey'] === rbPrincipalKey)?.['ExposureCount'],
    ).toBe(1);

    // (d) Concurrent-delete race recovery across ALL THREE callers:
    //     1) Assign (handleExistingAssignment), 2) PromoteVisitorAssignments, 3) savePromotedAssignmentOrRecoverRace.
    let simulateConcurrentMergeOnDeleteForVisitor: string | null = null;
    let concurrentMergeTargetPrincipalKey: string | null = null;
    let simulateRaceInsertPrincipalForKey: {
      SplitTestID: string;
      VariantID: string;
      RecordID: string;
      PrincipalKey: string;
      VisitorID: string;
    } | null = null;
    const raceProvider = CreateInMemorySplitTestProvider({
      EnforceUniqueAssignments: true,
      BeforeSaveHook: (entityName, state) => {
        if (
          entityName === 'MJ: Split Test Assignments' &&
          simulateRaceInsertPrincipalForKey &&
          state['SubjectKey'] === simulateRaceInsertPrincipalForKey.PrincipalKey
        ) {
          const spec = simulateRaceInsertPrincipalForKey;
          simulateRaceInsertPrincipalForKey = null;
          // Concurrent request inserts principal already merged with the visitor and deletes the visitor row
          raceProvider.InsertRow('MJ: Split Test Assignments', {
            SplitTestID: spec.SplitTestID,
            SplitTestVariantID: spec.VariantID,
            SubjectKind: 'Principal',
            EntityID: TEST_ENTITY_IDS.Contacts,
            RecordID: spec.RecordID,
            VisitorID: spec.VisitorID,
            SubjectKey: spec.PrincipalKey,
            AssignmentSource: 'Hash',
            PromotedFromVisitorID: spec.VisitorID,
            AssignedAt: t0,
            FirstExposedAt: t0,
            LastExposedAt: t1,
            ExposureCount: 3,
          });
          const rows = raceProvider.GetTableRows('MJ: Split Test Assignments');
          const vIdx = rows.findIndex((r) => r['SubjectKey'] === `v:${spec.VisitorID}`);
          if (vIdx >= 0) {
            rows.splice(vIdx, 1);
          }
        }
      },
    });
    const origBeginTx = raceProvider.BeginEntityTransaction.bind(raceProvider);
    raceProvider.BeginEntityTransaction = async () => {
      // Simulate another connection committing the merge right before our transaction starts
      // so our rollback does not undo the other connection's committed rows.
      if (simulateConcurrentMergeOnDeleteForVisitor) {
        const visitorToRemove = simulateConcurrentMergeOnDeleteForVisitor;
        const principalKeyToBump = concurrentMergeTargetPrincipalKey;
        simulateConcurrentMergeOnDeleteForVisitor = null;
        concurrentMergeTargetPrincipalKey = null;
        const rows = raceProvider.GetTableRows('MJ: Split Test Assignments');
        const vIdx = rows.findIndex((r) => r['SubjectKey'] === `v:${visitorToRemove}`);
        if (vIdx >= 0) {
          rows.splice(vIdx, 1);
        }
        const pRow = rows.find((r) => r['SubjectKey'] === principalKeyToBump);
        if (pRow) {
          pRow['PromotedFromVisitorID'] = visitorToRemove;
          pRow['VisitorID'] = visitorToRemove;
          pRow['ExposureCount'] = Number(pRow['ExposureCount'] ?? 0) + 2;
        }
      }
      return origBeginTx();
    };
    const raceOpts = { ContextUser: contextUser, Provider: raceProvider, Now: t0 };
    const raceTest = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Concurrent Delete Recovery',
        Slug: 'concurrent-delete-recovery',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'Variant B', TrafficWeight: 50 },
        ],
      },
      raceOpts,
    );
    const raceControlId = raceTest.VariantIDsByKey['control'];

    // Caller 1: Assign (handleExistingAssignment)
    const c1Visitor = '88000011-0000-0000-0000-000000000001';
    const c1Record = 'contact-c1';
    const c1PrincipalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${c1Record}`;
    raceProvider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: raceTest.SplitTestID,
      SplitTestVariantID: raceControlId,
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: c1Record,
      VisitorID: null,
      SubjectKey: c1PrincipalKey,
      AssignmentSource: 'Audience Partition',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t0,
      ExposureCount: 1,
    });
    raceProvider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: raceTest.SplitTestID,
      SplitTestVariantID: raceControlId,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: c1Visitor,
      SubjectKey: `v:${c1Visitor}`,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t1,
      ExposureCount: 2,
    });
    simulateConcurrentMergeOnDeleteForVisitor = c1Visitor;
    concurrentMergeTargetPrincipalKey = c1PrincipalKey;
    const c1Res = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: raceTest.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: c1Record },
        AnonymousVisitorID: c1Visitor,
      },
      raceOpts,
    );
    expect(c1Res.WasExisting).toBe(true);
    expect(c1Res.VariantID).toBe(raceControlId);
    expect(c1Res.PromotedFromVisitorID).toBe(c1Visitor);
    expect(
      raceProvider.GetTableRows('MJ: Split Test Assignments').find((r) => r['SubjectKey'] === c1PrincipalKey)?.['ExposureCount'],
    ).toBe(3);

    // Caller 2: PromoteVisitorAssignments
    const c2Visitor = '88000011-0000-0000-0000-000000000002';
    const c2Record = 'contact-c2';
    const c2PrincipalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${c2Record}`;
    raceProvider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: raceTest.SplitTestID,
      SplitTestVariantID: raceControlId,
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: c2Record,
      VisitorID: null,
      SubjectKey: c2PrincipalKey,
      AssignmentSource: 'Audience Partition',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t0,
      ExposureCount: 1,
    });
    raceProvider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: raceTest.SplitTestID,
      SplitTestVariantID: raceControlId,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: c2Visitor,
      SubjectKey: `v:${c2Visitor}`,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t1,
      ExposureCount: 2,
    });
    simulateConcurrentMergeOnDeleteForVisitor = c2Visitor;
    concurrentMergeTargetPrincipalKey = c2PrincipalKey;
    const c2Promo = await SplitTestEngine.Instance.PromoteVisitorAssignments(
      {
        VisitorID: c2Visitor,
        PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
        PrincipalRecordID: c2Record,
        SplitTestID: raceTest.SplitTestID,
      },
      raceOpts,
    );
    // Concurrent connection already merged c2Visitor ('AlreadyMerged' no-op -> not double-counted in MergedCount/AssignmentIDs)
    expect(c2Promo.PromotedCount).toBe(0);
    expect(c2Promo.MergedCount).toBe(0);
    expect(c2Promo.AssignmentIDs).toEqual([]);
    expect(
      raceProvider.GetTableRows('MJ: Split Test Assignments').find((r) => r['SubjectKey'] === c2PrincipalKey)?.['ExposureCount'],
    ).toBe(3);

    // Caller 3: savePromotedAssignmentOrRecoverRace (visitor promotion Save races with concurrent principal insert + visitor delete)
    const c3Visitor = '88000011-0000-0000-0000-000000000003';
    const c3Record = 'contact-c3';
    const c3PrincipalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${c3Record}`;
    raceProvider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: raceTest.SplitTestID,
      SplitTestVariantID: raceControlId,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: c3Visitor,
      SubjectKey: `v:${c3Visitor}`,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t1,
      ExposureCount: 2,
    });
    simulateRaceInsertPrincipalForKey = {
      SplitTestID: raceTest.SplitTestID,
      VariantID: raceControlId,
      RecordID: c3Record,
      PrincipalKey: c3PrincipalKey,
      VisitorID: c3Visitor,
    };
    const c3Promo = await SplitTestEngine.Instance.PromoteVisitorAssignments(
      {
        VisitorID: c3Visitor,
        PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
        PrincipalRecordID: c3Record,
        SplitTestID: raceTest.SplitTestID,
      },
      raceOpts,
    );
    // Concurrent connection already merged c3Visitor ('AlreadyMerged' no-op -> not double-counted in MergedCount/AssignmentIDs)
    expect(c3Promo.PromotedCount).toBe(0);
    expect(c3Promo.MergedCount).toBe(0);
    expect(c3Promo.AssignmentIDs).toEqual([]);
    expect(
      raceProvider.GetTableRows('MJ: Split Test Assignments').find((r) => r['SubjectKey'] === c3PrincipalKey)?.['ExposureCount'],
    ).toBe(3);
  });

  it('keeps a second merged visitor sticky when principal already carries a different PromotedFromVisitorID (V1 promoted, V2 merged, V2 returning anonymously)', async () => {
    const provider = CreateInMemorySplitTestProvider({ EnforceUniqueAssignments: true });
    const contextUser = CreateTestContextUser();
    const t0 = new Date('2026-12-14T10:00:00.000Z');
    const t1 = new Date('2026-12-14T10:10:00.000Z');
    const t2 = new Date('2026-12-14T10:20:00.000Z');
    const opts = { ContextUser: contextUser, Provider: provider, Now: t0 };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Multi-Visitor Stickiness',
        Slug: 'multi-visitor-stickiness',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'Variant B', TrafficWeight: 50 },
        ],
      },
      opts,
    );
    const controlId = created.VariantIDsByKey['control'];
    const variantBId = created.VariantIDsByKey['b'];

    // Scenario A (cross-variant second visitor): V1 promoted to P on control, V2 assigned to B & exposed, V2 merged via Assign
    const v1 = '88000020-0000-0000-0000-000000000001';
    const v2 = '88000020-0000-0000-0000-000000000002';
    const recordA = 'contact-multi-v-a';
    const principalKeyA = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${recordA}`;

    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: controlId,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: v1,
      SubjectKey: `v:${v1}`,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t0,
      ExposureCount: 1,
    });
    const promotedV1 = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: recordA },
        AnonymousVisitorID: v1,
      },
      { ContextUser: contextUser, Provider: provider, Now: t1 },
    );
    expect(promotedV1.WasPromoted).toBe(true);
    expect(promotedV1.VariantID).toBe(controlId);
    expect(promotedV1.PromotedFromVisitorID).toBe(v1);

    // V2 arrives anonymously on Variant B with 3 exposures
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: variantBId,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: v2,
      SubjectKey: `v:${v2}`,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      AssignedAt: t1,
      FirstExposedAt: t1,
      LastExposedAt: t1,
      ExposureCount: 3,
    });

    // V2 identifies as Principal A -> merged into P without overwriting V1's link or losing V2's stickiness
    const mergeV2 = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: recordA },
        AnonymousVisitorID: v2,
      },
      { ContextUser: contextUser, Provider: provider, Now: t2 },
    );
    expect(mergeV2.WasExisting).toBe(true);
    expect(mergeV2.WasPromoted).toBe(true);
    expect(mergeV2.VariantID).toBe(controlId);
    expect(mergeV2.PromotedFromVisitorID).toBe(v1);

    const rowsAfterMergeA = provider
      .GetTableRows('MJ: Split Test Assignments')
      .filter((r) => r['SubjectKey'] === principalKeyA || r['SubjectKey'] === `v:${v2}` || r['SubjectKey'] === `v:${v1}`);
    expect(rowsAfterMergeA).toHaveLength(2);
    const principalRowA = rowsAfterMergeA.find((r) => r['SubjectKey'] === principalKeyA)!;
    const keptV2Row = rowsAfterMergeA.find((r) => r['SubjectKey'] === `v:${v2}`)!;
    // Cross-variant exposures MUST NOT transfer to P, and kept V2 row is re-pointed to control with 0 exposures
    expect(principalRowA['ExposureCount']).toBe(1);
    expect(principalRowA['PromotedFromVisitorID']).toBe(v1);
    expect(keptV2Row['SplitTestVariantID']).toBe(controlId);
    expect(keptV2Row['ExposureCount']).toBe(0);
    expect(keptV2Row['FirstExposedAt']).toBeNull();

    // V2 returns anonymously -> MUST get P's variant (control), WasExisting = true, and NO new row created
    const rowCountBeforeReturn = provider.GetTableRows('MJ: Split Test Assignments').length;
    const v2Returning = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: v2 },
      },
      { ContextUser: contextUser, Provider: provider, Now: t2 },
    );
    expect(v2Returning.WasExisting).toBe(true);
    expect(v2Returning.VariantID).toBe(controlId);
    expect(v2Returning.SubjectKey).toBe(`v:${v2}`);
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(rowCountBeforeReturn);

    // V1 returning anonymously STILL resolves to P with control and no new row
    const v1Returning = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: v1 },
      },
      { ContextUser: contextUser, Provider: provider, Now: t2 },
    );
    expect(v1Returning.WasExisting).toBe(true);
    expect(v1Returning.VariantID).toBe(controlId);
    expect(v1Returning.SubjectKey).toBe(`v:${v1}`);
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(rowCountBeforeReturn);

    // Scenario B (same-variant second visitor via PromoteVisitorAssignments): exposures transfer ONCE and V2 stays sticky
    const v3 = '88000020-0000-0000-0000-000000000003';
    const v4 = '88000020-0000-0000-0000-000000000004';
    const recordB = 'contact-multi-v-b';
    const principalKeyB = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:${recordB}`;
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: variantBId,
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: recordB,
      VisitorID: v3,
      SubjectKey: principalKeyB,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: v3,
      AssignedAt: t0,
      FirstExposedAt: t1,
      LastExposedAt: t1,
      ExposureCount: 1,
    });
    provider.InsertRow('MJ: Split Test Assignments', {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: variantBId,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: v4,
      SubjectKey: `v:${v4}`,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      AssignedAt: t0,
      FirstExposedAt: t0,
      LastExposedAt: t2,
      ExposureCount: 2,
    });

    const promoB = await SplitTestEngine.Instance.PromoteVisitorAssignments(
      {
        VisitorID: v4,
        PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
        PrincipalRecordID: recordB,
        SplitTestID: created.SplitTestID,
      },
      { ContextUser: contextUser, Provider: provider, Now: t2 },
    );
    expect(promoB.MergedCount).toBe(1);

    const principalRowB = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((r) => r['SubjectKey'] === principalKeyB)!;
    const keptV4Row = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((r) => r['SubjectKey'] === `v:${v4}`)!;
    expect(principalRowB['ExposureCount']).toBe(3);
    expect(principalRowB['FirstExposedAt']).toEqual(t0);
    expect(principalRowB['LastExposedAt']).toEqual(t2);
    expect(principalRowB['PromotedFromVisitorID']).toBe(v3);
    expect(keptV4Row['SplitTestVariantID']).toBe(variantBId);
    expect(keptV4Row['ExposureCount']).toBe(0);

    // Repeated PromoteVisitorAssignments for the already-aligned secondary alias MUST be a no-op (MergedCount: 0, AssignmentIDs: [])
    const repeatPromoB = await SplitTestEngine.Instance.PromoteVisitorAssignments(
      {
        VisitorID: v4,
        PrincipalEntityID: TEST_ENTITY_IDS.Contacts,
        PrincipalRecordID: recordB,
        SplitTestID: created.SplitTestID,
      },
      { ContextUser: contextUser, Provider: provider, Now: t2 },
    );
    expect(repeatPromoB.PromotedCount).toBe(0);
    expect(repeatPromoB.MergedCount).toBe(0);
    expect(repeatPromoB.AssignmentIDs).toEqual([]);

    // Repeated Assign with AnonymousVisitorID: v4 MUST NOT double-count exposures and is an idempotent no-op
    const repeatV4Assign = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: recordB },
        AnonymousVisitorID: v4,
      },
      { ContextUser: contextUser, Provider: provider, Now: t2 },
    );
    expect(repeatV4Assign.WasExisting).toBe(true);
    expect(repeatV4Assign.WasPromoted).toBe(false);
    const principalRowBAfterRepeat = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((r) => r['SubjectKey'] === principalKeyB)!;
    expect(principalRowBAfterRepeat['ExposureCount']).toBe(3);

    const countBeforeV4Return = provider.GetTableRows('MJ: Split Test Assignments').length;
    const v4Returning = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: v4 },
      },
      { ContextUser: contextUser, Provider: provider, Now: t2 },
    );
    expect(v4Returning.WasExisting).toBe(true);
    expect(v4Returning.VariantID).toBe(variantBId);
    expect(provider.GetTableRows('MJ: Split Test Assignments')).toHaveLength(countBeforeV4Return);
  });

  it('transfers same-variant visitor exposures when Delete() resets the entity like real BaseEntity', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const now = new Date('2026-12-14T10:00:00.000Z');
    const earlier = new Date('2026-12-14T09:00:00.000Z');
    const later = new Date('2026-12-14T11:00:00.000Z');
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider, Now: now };
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Merge Reset',
        Slug: 'merge-reset',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'B', TrafficWeight: 50 },
        ],
      },
      opts,
    );
    const controlId = created.VariantIDsByKey['control'];
    const visitorId = '88000009-0000-0000-0000-000000000001';
    const principalKey = `p:${TEST_ENTITY_IDS.Contacts.toLowerCase()}:c1`;
    const base = {
      SplitTestID: created.SplitTestID,
      SplitTestVariantID: controlId,
      PromotedFromVisitorID: null,
      AssignedAt: now,
    };
    provider.InsertRow('MJ: Split Test Assignments', {
      ...base,
      SubjectKind: 'Principal',
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: 'c1',
      VisitorID: null,
      SubjectKey: principalKey,
      AssignmentSource: 'Audience Partition',
      FirstExposedAt: now,
      LastExposedAt: now,
      ExposureCount: 1,
    });
    provider.InsertRow('MJ: Split Test Assignments', {
      ...base,
      SubjectKind: 'Visitor',
      EntityID: null,
      RecordID: null,
      VisitorID: visitorId,
      SubjectKey: `v:${visitorId}`,
      AssignmentSource: 'Hash',
      FirstExposedAt: earlier,
      LastExposedAt: later,
      ExposureCount: 2,
    });

    // Emulate real BaseEntity.Delete(): a successful delete calls NewRecord(), wiping field state
    // on entities returned by RunView/RunViews AND GetEntityObject+Load.
    const patchDeleteReset = (row: MJSplitTestAssignmentEntity): void => {
      if (typeof row?.SubjectKey === 'string' && row.SubjectKey.startsWith('v:') && typeof row.Delete === 'function') {
        const orig = row.Delete.bind(row);
        row.Delete = async () => {
          const ok = await orig();
          if (ok) {
            Object.assign(row, {
              ID: '',
              SplitTestVariantID: null,
              ExposureCount: 0,
              FirstExposedAt: null,
              LastExposedAt: null,
            });
          }
          return ok;
        };
      }
    };
    const emulateReset = <T, R extends { Results: T[] }>(res: R): R => {
      for (const row of res.Results as MJSplitTestAssignmentEntity[]) {
        patchDeleteReset(row);
      }
      return res;
    };
    const origRunView = provider.RunView.bind(provider);
    const origRunViews = provider.RunViews.bind(provider);
    const origGetEntity = provider.GetEntityObject.bind(provider);
    provider.RunView = (async (...a: Parameters<typeof origRunView>) =>
      emulateReset(await origRunView(...a))) as typeof provider.RunView;
    provider.RunViews = (async (...a: Parameters<typeof origRunViews>) =>
      (await origRunViews(...a)).map(emulateReset)) as typeof provider.RunViews;
    provider.GetEntityObject = (async (...a: Parameters<typeof origGetEntity>) => {
      const entity = await origGetEntity(...a);
      if (a[0] === 'MJ: Split Test Assignments') {
        const assignmentEntity = entity as MJSplitTestAssignmentEntity;
        const origLoad = assignmentEntity.Load.bind(assignmentEntity);
        assignmentEntity.Load = async (...loadArgs: Parameters<typeof origLoad>) => {
          const loaded = await origLoad(...loadArgs);
          if (loaded) {
            patchDeleteReset(assignmentEntity);
          }
          return loaded;
        };
      }
      return entity;
    }) as typeof provider.GetEntityObject;

    // Also verify fresh in-transaction reload picks up a concurrent visitor exposure recorded right before the tx starts.
    const origBeginTx = provider.BeginEntityTransaction.bind(provider);
    let bumpVisitorOnce = true;
    provider.BeginEntityTransaction = async () => {
      if (bumpVisitorOnce) {
        bumpVisitorOnce = false;
        const vRow = provider
          .GetTableRows('MJ: Split Test Assignments')
          .find((r) => r['SubjectKey'] === `v:${visitorId}`);
        if (vRow) {
          vRow['ExposureCount'] = Number(vRow['ExposureCount'] ?? 0) + 1;
        }
      }
      return origBeginTx();
    };

    const res = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: created.SplitTestID,
        Subject: { SubjectKind: 'Principal', EntityID: TEST_ENTITY_IDS.Contacts, RecordID: 'c1' },
        AnonymousVisitorID: visitorId,
      },
      opts,
    );
    expect(res.WasPromoted).toBe(true);
    const rows = provider.GetTableRows('MJ: Split Test Assignments');
    expect(rows.filter((r) => r['SubjectKey'] === `v:${visitorId}`)).toHaveLength(0);
    const principalRow = rows.find((r) => r['SubjectKey'] === principalKey);
    // Principal started at 1, visitor started at 2 + 1 concurrent exposure before tx = 4 total exposures preserved.
    expect(Number(principalRow?.['ExposureCount'])).toBe(4);
    expect(principalRow?.['FirstExposedAt']).toEqual(earlier);
    expect(principalRow?.['LastExposedAt']).toEqual(later);
    expect(principalRow?.['PromotedFromVisitorID']).toBe(visitorId);
  });
});

describe('Non-running new subject CarryoverTokenStatus accuracy', () => {
  it('returns NotProvided on grouped non-running tests when no token is supplied and no DB group carryover would apply', async () => {
    SetCarryoverTokenSecret(TEST_SECRET);
    const groupId = '77777777-0000-0000-0000-000000000091';
    const provider = CreateInMemorySplitTestProvider();
    provider.InsertRow('MJ: Split Test Groups', {
      ID: groupId,
      Name: 'Non-Running Carryover Group',
      CohesionKey: 'non-running-grp',
      Status: 'Active',
    });
    const opts = { ContextUser: CreateTestContextUser(), Provider: provider };

    const upstream = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Upstream Running',
        Slug: 'non-running-upstream',
        SplitTestGroupID: groupId,
        TargetKind: 'Email',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 0 },
          { VariantKey: 'exclusive-upstream', Name: 'Exclusive Upstream', TrafficWeight: 100 },
        ],
      },
      opts,
    );

    const pausedGrouped = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Paused Grouped Test',
        Slug: 'paused-grouped-no-carryover',
        SplitTestGroupID: groupId,
        TargetKind: 'Page',
        Status: 'Paused',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'alt', Name: 'Alt', TrafficWeight: 50 },
        ],
      },
      opts,
    );

    // 1. Brand-new subject with no token and no prior assignment in the group -> NotProvided
    const freshNoToken = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: pausedGrouped.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '52000091-0000-0000-0000-000000000001' },
      },
      opts,
    );
    expect(freshNoToken.VariantKey).toBe('control');
    expect(freshNoToken.CarryoverTokenStatus).toBe('NotProvided');

    // 2. Subject with prior group assignment on a variant key missing from this test (default MissingVariantFallback = 'reassign') -> DB carryover would not apply -> NotProvided
    const mismatchedPrincipal = {
      SubjectKind: 'Principal' as const,
      EntityID: TEST_ENTITY_IDS.Contacts,
      RecordID: 'contact-non-running-mismatch-1',
    };
    const upstreamAssigned = await SplitTestEngine.Instance.Assign(
      { SplitTestID: upstream.SplitTestID, Subject: mismatchedPrincipal },
      opts,
    );
    expect(upstreamAssigned.VariantKey).toBe('exclusive-upstream');

    const mismatchNoToken = await SplitTestEngine.Instance.Assign(
      { SplitTestID: pausedGrouped.SplitTestID, Subject: mismatchedPrincipal },
      opts,
    );
    expect(mismatchNoToken.VariantKey).toBe('control');
    expect(mismatchNoToken.CarryoverTokenStatus).toBe('NotProvided');

    // 3. Explicit CarryoverToken on non-running test still reports IgnoredLifecycle
    const token = GenerateCarryoverToken('non-running-grp', 'alt');
    const withToken = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: pausedGrouped.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '52000091-0000-0000-0000-000000000002' },
        CarryoverToken: token,
      },
      opts,
    );
    expect(withToken.VariantKey).toBe('control');
    expect(withToken.CarryoverTokenStatus).toBe('IgnoredLifecycle');
  });

  it('converts nested variant Configuration Payload and Custom objects into strongly-typed JSON payloads for surface adapters', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const opts = { ContextUser: contextUser, Provider: provider };

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Nested Config Surface Adapter Test',
        Slug: 'nested-config-surface-adapter-test',
        TargetKind: 'Page',
        Variants: [
          {
            VariantKey: 'control',
            Name: 'Control',
            IsControl: true,
            TrafficWeight: 100,
            Configuration: {
              PageVersionID: 'pv-nested',
              Payload: {
                Hero: { Headline: 'Save More', Badges: ['SOC2', 'HIPAA'], DiscountPct: 25 },
                FeatureFlags: [true, false, null],
              },
              Custom: {
                ExperimentOwner: 'growth-team',
              },
            },
          },
        ],
      },
      opts,
    );

    const adapter = new PagesSurfaceAdapter();
    const evaluated = await SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(
      adapter,
      {
        PageID: 'page-nested',
        VisitorID: '52000099-0000-0000-0000-000000000001',
        BaseBlockOverrides: { Theme: 'light' },
      },
      { SplitTestID: created.SplitTestID, RecordExposureImmediately: true },
      opts,
    );

    expect(evaluated.Applied.PageVersionID).toBe('pv-nested');
    expect(evaluated.Applied.BlockOverrides).toEqual({
      Theme: 'light',
      Hero: { Headline: 'Save More', Badges: ['SOC2', 'HIPAA'], DiscountPct: 25 },
      FeatureFlags: [true, false, null],
    });
    expect(evaluated.ExposureMetadata).toMatchObject({
      SurfaceKind: 'Page',
      PageID: 'page-nested',
      VariantKey: 'control',
    });
  });
});
