import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  AgentsSurfaceAdapter,
  AppendCarryoverTokenToURL,
  CheckoutSurfaceAdapter,
  CommsSurfaceAdapter,
  CreateDefaultSurfaceAdapterRegistry,
  ExtractCarryoverTokenFromURL,
  FormatCanonicalSubjectKey,
  GuidedToursSurfaceAdapter,
  PagesSurfaceAdapter,
  ParseCarryoverTokenParts,
  PromptsSurfaceAdapter,
  SPLIT_TEST_CARRYOVER_QUERY_PARAM,
  type SplitTestAssignmentSummary,
} from '../index';

const baseAssignment: SplitTestAssignmentSummary = {
  AssignmentID: 'assign-1',
  SplitTestID: 'test-1',
  SplitTestSlug: 'hero-pricing-test',
  SplitTestGroupID: 'group-1',
  VariantID: 'var-b',
  VariantKey: 'variant-b',
  VariantName: 'ROI Angle',
  IsControl: false,
  IsHoldout: false,
  SubjectKey: 'v:vis-123',
  AssignmentSource: 'Hash',
  CarryoverToken: 'grp1:variant-b:sig123',
  Configuration: {
    PageVersionID: 'pv-variant-b',
    TemplateID: 'tpl-variant-b',
    SubjectOverride: 'Save 30% this quarter',
    PromptID: 'prompt-variant-b',
    Payload: {
      HeroTitle: 'Faster ROI',
      AgentID: 'agent-variant-b',
      ConfigurationID: 'cfg-variant-b',
      OfferCode: 'SAVE30',
      TourID: 'tour-variant-b',
      Steps: [{ StepKey: 'welcome', Title: 'Welcome Variant B' }],
    },
  },
};

describe('@memberjunction/split-tests-client', () => {
  describe('package isolation (zero server dependencies)', () => {
    it('declares zero runtime dependencies in package.json', () => {
      const currentDir = dirname(fileURLToPath(import.meta.url));
      const pkgJsonPath = resolve(currentDir, '../../package.json');
      const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
        dependencies?: Record<string, string>;
      };
      expect(Object.keys(pkg.dependencies ?? {})).toHaveLength(0);
    });
  });

  describe('Carryover URL and canonical SubjectKey helpers', () => {
    it('formats collation-independent canonical subject keys for Visitor, Principal, and User', () => {
      expect(FormatCanonicalSubjectKey({ SubjectKind: 'Visitor', VisitorID: 'VIS-ABC' })).toBe('v:vis-abc');

      // Pure lowercase non-UUID keys remain clean and readable
      expect(
        FormatCanonicalSubjectKey({
          SubjectKind: 'Principal',
          EntityID: 'ENT-1',
          RecordID: 'key-alpha',
        }),
      ).toBe('p:ent-1:key-alpha');

      // Mixed/upper-case non-UUID keys carry a lowercase case-sensitive hash suffix so CI SQL collations never collide
      const mixedKey = FormatCanonicalSubjectKey({
        SubjectKind: 'Principal',
        EntityID: 'ENT-1',
        RecordID: 'Key-Alpha',
      });
      const upperKey = FormatCanonicalSubjectKey({
        SubjectKind: 'Principal',
        EntityID: 'ENT-1',
        RecordID: 'KEY-ALPHA',
      });
      expect(mixedKey).toMatch(/^p:ent-1:key-alpha~[0-9a-f]{16}$/);
      expect(upperKey).toMatch(/^p:ent-1:key-alpha~[0-9a-f]{16}$/);
      expect(mixedKey).toBe(mixedKey.toLowerCase());
      expect(mixedKey.toLowerCase()).not.toBe('p:ent-1:key-alpha');
      expect(mixedKey.toLowerCase()).not.toBe(upperKey.toLowerCase());

      // UUID RecordIDs collapse case-insensitively
      expect(
        FormatCanonicalSubjectKey({
          SubjectKind: 'Principal',
          EntityID: '10000000-0000-0000-0000-000000000012',
          RecordID: 'AABBCCDD-1122-3344-5566-778899AABBCC',
        }),
      ).toBe('p:10000000-0000-0000-0000-000000000012:aabbccdd-1122-3344-5566-778899aabbcc');

      const mixedUserKey = FormatCanonicalSubjectKey({ SubjectKind: 'User', RecordID: 'Usr-9' });
      const lowerUserKey = FormatCanonicalSubjectKey({ SubjectKind: 'User', RecordID: 'usr-9' });
      expect(lowerUserKey).toBe('u:usr-9');
      expect(mixedUserKey).toMatch(/^u:usr-9~[0-9a-f]{16}$/);
      expect(mixedUserKey.toLowerCase()).not.toBe(lowerUserKey.toLowerCase());

      expect(
        FormatCanonicalSubjectKey({
          SubjectKind: 'User',
          RecordID: 'DEADBEEF-0000-0000-0000-000000000001',
        }),
      ).toBe('u:deadbeef-0000-0000-0000-000000000001');
      expect(
        FormatCanonicalSubjectKey({
          SubjectKind: 'User',
          EntityID: 'ENT-USERS',
          RecordID: 'DEADBEEF-0000-0000-0000-000000000001',
        }),
      ).toBe('u:ent-users:deadbeef-0000-0000-0000-000000000001');
    });

    it('throws on missing required subject fields', () => {
      expect(() => FormatCanonicalSubjectKey({ SubjectKind: 'Visitor' })).toThrow();
      expect(() => FormatCanonicalSubjectKey({ SubjectKind: 'Principal', EntityID: 'e1' })).toThrow();
      expect(() => FormatCanonicalSubjectKey({ SubjectKind: 'User' })).toThrow();
    });

    it('appends, extracts, and parses ?mj_stg=<groupId>:<variantKey>:<sig> preserving existing query params', () => {
      const token = 'grp1:variant-b:abc_123';
      const url = AppendCarryoverTokenToURL('https://example.com/landing?utm_source=email#cta', token);
      expect(url).toContain(`${SPLIT_TEST_CARRYOVER_QUERY_PARAM}=`);
      expect(url).toContain('utm_source=email');
      expect(url).toContain('#cta');

      const extracted = ExtractCarryoverTokenFromURL(url);
      expect(extracted).toBe(token);

      const relativeUrl = AppendCarryoverTokenToURL('/pricing?plan=pro', token);
      expect(relativeUrl.startsWith('/pricing?')).toBe(true);
      expect(ExtractCarryoverTokenFromURL(relativeUrl)).toBe(token);
      expect(ExtractCarryoverTokenFromURL(`?${SPLIT_TEST_CARRYOVER_QUERY_PARAM}=${encodeURIComponent(token)}`)).toBe(
        token,
      );

      const parts = ParseCarryoverTokenParts(token);
      expect(parts).toEqual({
        GroupID: 'grp1',
        VariantKey: 'variant-b',
        Signature: 'abc_123',
      });
      expect(ParseCarryoverTokenParts('bad-token')).toBeNull();
      expect(ParseCarryoverTokenParts('a:b:c:d')).toBeNull();
    });
  });

  describe('ISplitTestSurfaceAdapter implementations for all 6 surfaces', () => {
    it('registers Pages, Comms, Prompts, Agents, Checkout, and Guided Tours in default registry', () => {
      const registry = CreateDefaultSurfaceAdapterRegistry();
      const kinds = registry.ListAdapters().map((a) => a.SurfaceKind).sort();
      expect(kinds).toEqual(['Agent', 'Checkout', 'Email', 'Page', 'Prompt', 'Tour']);
    });

    it('PagesSurfaceAdapter resolves subject, extracts ?mj_stg=, and applies PageVersionID + block overrides', () => {
      const adapter = new PagesSurfaceAdapter();
      const ctx = {
        PageID: 'page-1',
        DefaultPageVersionID: 'pv-default',
        RequestURL: 'https://site.test/offer?mj_stg=grp1:variant-b:sig123',
        VisitorID: 'vis-123',
        BaseBlockOverrides: { Theme: 'light' },
      };

      expect(adapter.ResolveSubject(ctx)).toEqual({ SubjectKind: 'Visitor', VisitorID: 'vis-123' });
      expect(adapter.ExtractCarryoverToken(ctx)).toBe('grp1:variant-b:sig123');

      const applied = adapter.ApplyVariant(ctx, baseAssignment);
      expect(applied.PageVersionID).toBe('pv-variant-b');
      expect(applied.BlockOverrides).toMatchObject({ Theme: 'light', HeroTitle: 'Faster ROI' });
      expect(applied.IsHoldout).toBe(false);

      const holdoutApplied = adapter.ApplyVariant(ctx, { ...baseAssignment, IsHoldout: true, VariantKey: 'holdout' });
      expect(holdoutApplied.PageVersionID).toBe('pv-default');
      expect(holdoutApplied.BlockOverrides).toEqual({ Theme: 'light' });
    });

    it('CommsSurfaceAdapter decorates outbound links with ?mj_stg= and suppresses sends for holdout', () => {
      const adapter = new CommsSurfaceAdapter();
      const ctx = {
        PrincipalEntityID: 'ent-people',
        PrincipalRecordID: 'person-7',
        DefaultTemplateID: 'tpl-default',
        DefaultSubject: 'Default Subject',
        OutboundLinks: ['https://site.test/offer?utm_medium=email'],
      };

      expect(adapter.ResolveSubject(ctx)).toEqual({
        SubjectKind: 'Principal',
        EntityID: 'ent-people',
        RecordID: 'person-7',
        VisitorID: null,
      });

      const applied = adapter.ApplyVariant(ctx, baseAssignment);
      expect(applied.SuppressSend).toBe(false);
      expect(applied.TemplateID).toBe('tpl-variant-b');
      expect(applied.Subject).toBe('Save 30% this quarter');
      expect(applied.DecoratedLinks[0]).toContain('mj_stg=grp1%3Avariant-b%3Asig123');

      const holdout = adapter.ApplyVariant(ctx, { ...baseAssignment, IsHoldout: true, VariantKey: 'holdout' });
      expect(holdout.SuppressSend).toBe(true);
      expect(holdout.DecoratedLinks).toEqual(ctx.OutboundLinks);
    });

    it('PromptsSurfaceAdapter applies PromptID and merged parameters', () => {
      const adapter = new PromptsSurfaceAdapter();
      const applied = adapter.ApplyVariant(
        { DefaultPromptID: 'prompt-default', UserID: 'user-1', BaseParameters: { Temperature: 0.2 } },
        baseAssignment,
      );
      expect(applied.PromptID).toBe('prompt-variant-b');
      expect(applied.Parameters).toMatchObject({ Temperature: 0.2, HeroTitle: 'Faster ROI' });
    });

    it('AgentsSurfaceAdapter applies AgentID, ConfigurationID, and runtime options', () => {
      const adapter = new AgentsSurfaceAdapter();
      const applied = adapter.ApplyVariant(
        { DefaultAgentID: 'agent-default', UserID: 'user-1', BaseOptions: { MaxTurns: 5 } },
        baseAssignment,
      );
      expect(applied.AgentID).toBe('agent-variant-b');
      expect(applied.ConfigurationID).toBe('cfg-variant-b');
      expect(applied.Options).toMatchObject({ MaxTurns: 5 });
    });

    it('CheckoutSurfaceAdapter extracts carryover token and applies OfferCode + checkout config', () => {
      const adapter = new CheckoutSurfaceAdapter();
      const ctx = {
        CheckoutSessionID: 'chk-1',
        CheckoutURL: 'https://shop.test/checkout?mj_stg=grp1:variant-b:sig123',
        VisitorID: 'vis-123',
      };
      expect(adapter.ExtractCarryoverToken(ctx)).toBe('grp1:variant-b:sig123');
      const applied = adapter.ApplyVariant(ctx, baseAssignment);
      expect(applied.OfferCode).toBe('SAVE30');
    });

    it('GuidedToursSurfaceAdapter applies tour steps, suppresses holdout, and builds Tour Step/Complete events', () => {
      const adapter = new GuidedToursSurfaceAdapter();
      const ctx = {
        DefaultTourID: 'tour-default',
        UserID: 'user-42',
        CurrentURL: 'https://app.test/home?mj_stg=grp1:variant-b:sig123',
      };
      expect(adapter.ResolveSubject(ctx)).toEqual({
        SubjectKind: 'User',
        EntityID: null,
        RecordID: 'user-42',
        VisitorID: null,
      });
      expect(adapter.ExtractCarryoverToken(ctx)).toBe('grp1:variant-b:sig123');

      const applied = adapter.ApplyVariant(ctx, baseAssignment);
      expect(applied.TourID).toBe('tour-variant-b');
      expect(applied.SuppressTour).toBe(false);
      expect(applied.Steps).toEqual([{ StepKey: 'welcome', Title: 'Welcome Variant B' }]);

      const holdout = adapter.ApplyVariant(ctx, { ...baseAssignment, IsHoldout: true, VariantKey: 'holdout' });
      expect(holdout.SuppressTour).toBe(true);
      expect(holdout.Steps).toEqual([]);

      const event = adapter.BuildTourEngagementEvent(baseAssignment, 'Tour Complete', applied.TourID, 'welcome');
      expect(event).toMatchObject({
        EventType: 'Tour Complete',
        Channel: 'Product',
        SplitTestID: 'test-1',
        SplitTestVariantID: 'var-b',
        Properties: { TourID: 'tour-variant-b', VariantKey: 'variant-b', StepKey: 'welcome' },
      });
    });

    it('GuidedToursSurfaceAdapter filters malformed step entries and drops non-finite Sequence fields', () => {
      const adapter = new GuidedToursSurfaceAdapter();
      const applied = adapter.ApplyVariant(
        { DefaultTourID: 'tour-default', UserID: 'user-42' },
        {
          ...baseAssignment,
          Configuration: {
            Payload: {
              TourID: 'tour-sanitized',
              Steps: [
                null,
                'not-an-object',
                { StepKey: '' },
                {
                  StepKey: 'intro',
                  Title: 'Intro',
                  Body: 'Hello',
                  TargetSelector: '#hero',
                  Sequence: 1,
                },
                {
                  StepKey: 'bad-seq',
                  Title: 'Valid Step With Bad Sequence',
                  Sequence: Number.NaN,
                },
              ],
            },
          },
        },
      );

      expect(applied.TourID).toBe('tour-sanitized');
      expect(applied.Steps).toEqual([
        {
          StepKey: 'intro',
          Title: 'Intro',
          Body: 'Hello',
          TargetSelector: '#hero',
          Sequence: 1,
        },
        {
          StepKey: 'bad-seq',
          Title: 'Valid Step With Bad Sequence',
        },
      ]);
    });
  });

  describe('AppendCarryoverTokenToURL preserves protocol-relative, non-HTTP, relative, anchor, and template links', () => {
    it('preserves host on protocol-relative URLs and leaves mailto:/tel:/anchor/template links uncorrupted', () => {
      const adapter = new CommsSurfaceAdapter();
      const applied = adapter.ApplyVariant(
        {
          PrincipalEntityID: 'ent-1',
          PrincipalRecordID: 'rec-1',
          OutboundLinks: [
            '//cdn.meridian.test/offer?utm_source=email',
            'mailto:support@meridian.test',
            'tel:+18005551234',
            '#pricing-section',
            '{{UnsubscribeURL}}',
          ],
        },
        {
          AssignmentID: 'assign-1',
          SplitTestID: 'test-1',
          VariantID: 'var-1',
          VariantKey: 'roi-angle',
          VariantName: 'ROI Angle',
          IsControl: false,
          IsHoldout: false,
          SubjectKey: 'p:ent-1:rec-1',
          AssignmentSource: 'Audience Partition',
          CarryoverToken: 'grp1:roi-angle:sig123',
        },
      );

      expect(applied.DecoratedLinks[0]).toBe('//cdn.meridian.test/offer?utm_source=email&mj_stg=grp1%3Aroi-angle%3Asig123');
      expect(ExtractCarryoverTokenFromURL(applied.DecoratedLinks[0])).toBe('grp1:roi-angle:sig123');
      expect(applied.DecoratedLinks[1]).toBe('mailto:support@meridian.test');
      expect(applied.DecoratedLinks[2]).toBe('tel:+18005551234');
      expect(applied.DecoratedLinks[3]).toBe('#pricing-section');
      expect(applied.DecoratedLinks[4]).toBe('{{UnsubscribeURL}}');
      expect(AppendCarryoverTokenToURL('../pricing?plan=pro', 'grp1:roi-angle:sig123')).toBe(
        '../pricing?plan=pro&mj_stg=grp1%3Aroi-angle%3Asig123',
      );
    });

    it('handles sms:, javascript:, data:, ./relative, query-only, and malformed URLs safely without throwing', () => {
      const token = 'grp1:roi-angle:sig123';
      expect(AppendCarryoverTokenToURL('sms:+18005551234', token)).toBe('sms:+18005551234');
      expect(AppendCarryoverTokenToURL('javascript:void(0)', token)).toBe('javascript:void(0)');
      expect(AppendCarryoverTokenToURL('data:text/plain,hello', token)).toBe('data:text/plain,hello');
      expect(AppendCarryoverTokenToURL('https://[invalid-host', token)).toBe('https://[invalid-host');
      expect(AppendCarryoverTokenToURL('', token)).toBe('');
      expect(AppendCarryoverTokenToURL('./pricing?plan=pro#cta', token)).toBe(
        './pricing?plan=pro&mj_stg=grp1%3Aroi-angle%3Asig123#cta',
      );
      expect(AppendCarryoverTokenToURL('../../pricing?mj_stg=old#sec', token)).toBe(
        '../../pricing?mj_stg=grp1%3Aroi-angle%3Asig123#sec',
      );
      expect(AppendCarryoverTokenToURL('?plan=pro', token)).toBe('?plan=pro&mj_stg=grp1%3Aroi-angle%3Asig123');
      expect(AppendCarryoverTokenToURL('//cdn.meridian.test:8443/offer#top', token)).toBe(
        '//cdn.meridian.test:8443/offer?mj_stg=grp1%3Aroi-angle%3Asig123#top',
      );
      expect(ExtractCarryoverTokenFromURL('//cdn.meridian.test:8443/offer?mj_stg=grp1%3Aroi-angle%3Asig123#top')).toBe(
        token,
      );
      expect(ExtractCarryoverTokenFromURL('mailto:support@meridian.test')).toBeNull();
      expect(ExtractCarryoverTokenFromURL('{{UnsubscribeURL}}')).toBeNull();
    });
  });
});
