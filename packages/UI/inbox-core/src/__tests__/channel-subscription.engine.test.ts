import { describe, expect, it } from 'vitest';
import {
  ChannelSubscriptionConfigsEqual,
  CreateDefaultChannelSubscriptionConfig,
  DEFAULT_CHANNEL_SUBSCRIPTION_CONFIG,
  FormatChannelSubscriptionSummary,
  IsChannelSubscriptionSupportedDriver,
  MAX_CHANNEL_SUBSCRIPTION_ID_LENGTH,
  MAX_CHANNEL_SUBSCRIPTION_IDS,
  MergeChannelSubscriptionIntoSyncPolicy,
  NormalizeChannelSubscriptionConfig,
  ParseChannelSubscriptionFromSyncPolicy,
  SerializeChannelSubscriptionConfig,
  ShouldIncludeChannel,
  ToggleChannelInSubscription,
  ValidateChannelSubscriptionConfig,
  type ChannelSubscriptionConfig,
} from '../engines/channel-subscription.engine.js';

describe('channel-subscription.engine', () => {
  describe('ShouldIncludeChannel', () => {
    it('includes all joined and newly added channels by default in all_except_suppressed mode', () => {
      const cfg: ChannelSubscriptionConfig = {
        Mode: 'all_except_suppressed',
        SuppressedChannelIDs: ['team-1::19:noisy@thread.tacv2'],
        SelectedChannelIDs: [],
        FilterMode: 'all_messages',
      };
      expect(ShouldIncludeChannel('team-1::19:general@thread.tacv2', cfg)).toBe(true);
      expect(ShouldIncludeChannel('team-2::19:newly-joined@thread.tacv2', cfg)).toBe(true);
      expect(ShouldIncludeChannel('team-1::19:noisy@thread.tacv2', cfg)).toBe(false);
    });

    it('uses exact trimmed matching so case-distinct Teams channel IDs never collide', () => {
      const cfg: ChannelSubscriptionConfig = {
        Mode: 'all_except_suppressed',
        SuppressedChannelIDs: ['team-1::19:AbCd@thread.tacv2'],
        SelectedChannelIDs: [],
        FilterMode: 'all_messages',
      };
      expect(ShouldIncludeChannel('team-1::19:AbCd@thread.tacv2', cfg)).toBe(false);
      expect(ShouldIncludeChannel('team-1::19:abcd@thread.tacv2', cfg)).toBe(true);
      expect(ShouldIncludeChannel('  team-1::19:AbCd@thread.tacv2  ', cfg)).toBe(false);
    });

    it('includes only explicitly selected channels in selected_only mode', () => {
      const cfg: ChannelSubscriptionConfig = {
        Mode: 'selected_only',
        SuppressedChannelIDs: ['C01GENERAL'],
        SelectedChannelIDs: ['C01GENERAL', 'C02ENG'],
        FilterMode: 'mentions_and_participating',
      };
      expect(ShouldIncludeChannel('C01GENERAL', cfg)).toBe(true);
      expect(ShouldIncludeChannel('C02ENG', cfg)).toBe(true);
      expect(ShouldIncludeChannel('C03RANDOM', cfg)).toBe(false);
    });

    it('excludes all channels in none mode', () => {
      const cfg: ChannelSubscriptionConfig = {
        Mode: 'none',
        SuppressedChannelIDs: [],
        SelectedChannelIDs: ['C01GENERAL'],
        FilterMode: 'all_messages',
      };
      expect(ShouldIncludeChannel('C01GENERAL', cfg)).toBe(false);
    });

    it('rejects empty channel IDs and defaults to opt-in exclude (none) when config is null/undefined', () => {
      expect(ShouldIncludeChannel('', DEFAULT_CHANNEL_SUBSCRIPTION_CONFIG)).toBe(false);
      expect(ShouldIncludeChannel('   ', undefined)).toBe(false);
      expect(ShouldIncludeChannel('C01GENERAL', null)).toBe(false);
      expect(ShouldIncludeChannel('C01GENERAL', undefined)).toBe(false);
    });
  });

  describe('NormalizeChannelSubscriptionConfig & ValidateChannelSubscriptionConfig', () => {
    it('normalizes camelCase, PascalCase, duplicates, and malformed inputs safely', () => {
      expect(NormalizeChannelSubscriptionConfig(null)).toEqual(CreateDefaultChannelSubscriptionConfig());
      expect(
        NormalizeChannelSubscriptionConfig({
          mode: 'selected_only',
          selectedChannelIds: [' C01 ', 'C01', '', 'C02'],
          suppressedChannelIds: ['C03'],
          filterMode: 'mentions_and_participating',
        }),
      ).toEqual({
        Mode: 'selected_only',
        SelectedChannelIDs: ['C01', 'C02'],
        SuppressedChannelIDs: ['C03'],
        FilterMode: 'mentions_and_participating',
      });
    });

    it('strictly rejects invalid modes, filter modes, control characters, and oversized lists', () => {
      expect(ValidateChannelSubscriptionConfig(null).Valid).toBe(false);
      expect(ValidateChannelSubscriptionConfig({ Mode: 'bogus' }).Valid).toBe(false);
      expect(
        ValidateChannelSubscriptionConfig({ Mode: 'none', FilterMode: 'invalid' }).Valid,
      ).toBe(false);
      expect(
        ValidateChannelSubscriptionConfig({
          Mode: 'selected_only',
          SelectedChannelIDs: ['bad\nid'],
          SuppressedChannelIDs: [],
          FilterMode: 'all_messages',
        }).Valid,
      ).toBe(false);
      expect(
        ValidateChannelSubscriptionConfig({
          Mode: 'selected_only',
          SelectedChannelIDs: ['x'.repeat(MAX_CHANNEL_SUBSCRIPTION_ID_LENGTH + 1)],
          SuppressedChannelIDs: [],
          FilterMode: 'all_messages',
        }).Valid,
      ).toBe(false);
      const tooMany = Array.from({ length: MAX_CHANNEL_SUBSCRIPTION_IDS + 1 }, (_, i) => `C${i}`);
      expect(
        ValidateChannelSubscriptionConfig({
          Mode: 'selected_only',
          SelectedChannelIDs: tooMany,
          SuppressedChannelIDs: [],
          FilterMode: 'all_messages',
        }).Valid,
      ).toBe(false);
    });

    it('validates and deduplicates well-formed configs', () => {
      const res = ValidateChannelSubscriptionConfig({
        Mode: 'all_except_suppressed',
        SuppressedChannelIDs: ['C01', ' C01 ', 'C02'],
        SelectedChannelIDs: [],
        FilterMode: 'mentions_and_participating',
      });
      expect(res.Valid).toBe(true);
      if (res.Valid) {
        expect(res.Config.SuppressedChannelIDs).toEqual(['C01', 'C02']);
        expect(res.Config.FilterMode).toBe('mentions_and_participating');
      }
    });
  });

  describe('SyncPolicyJSON serialization round-trips', () => {
    it('preserves unrelated SyncPolicyJSON fields when merging channelSubscription', () => {
      const originalPolicy = JSON.stringify({
        syncLookbackDays: 90,
        includedFolders: ['Inbox'],
        ChannelSubscription: { Mode: 'none' },
      });
      const updatedConfig: ChannelSubscriptionConfig = {
        Mode: 'all_except_suppressed',
        SuppressedChannelIDs: ['team-1::ch-noisy'],
        SelectedChannelIDs: [],
        FilterMode: 'mentions_and_participating',
      };
      const merged = MergeChannelSubscriptionIntoSyncPolicy(originalPolicy, updatedConfig);
      const parsedObj = JSON.parse(merged) as Record<string, unknown>;
      expect(parsedObj['syncLookbackDays']).toBe(90);
      expect(parsedObj['includedFolders']).toEqual(['Inbox']);
      expect(parsedObj['ChannelSubscription']).toBeUndefined();
      expect(ParseChannelSubscriptionFromSyncPolicy(merged)).toEqual(updatedConfig);
      expect(JSON.parse(SerializeChannelSubscriptionConfig(updatedConfig))).toEqual(updatedConfig);
    });

    it('falls back to default config on empty or malformed SyncPolicyJSON', () => {
      expect(ParseChannelSubscriptionFromSyncPolicy(null)).toEqual(CreateDefaultChannelSubscriptionConfig());
      expect(ParseChannelSubscriptionFromSyncPolicy('{not-json')).toEqual(CreateDefaultChannelSubscriptionConfig());
    });
  });

  describe('ToggleChannelInSubscription & helpers', () => {
    it('toggles suppress list in all_except_suppressed mode and allowlist in selected_only mode', () => {
      const allMode: ChannelSubscriptionConfig = {
        Mode: 'all_except_suppressed',
        SuppressedChannelIDs: [],
        SelectedChannelIDs: [],
        FilterMode: 'all_messages',
      };
      const suppressed = ToggleChannelInSubscription(allMode, 'C01', false);
      expect(suppressed.SuppressedChannelIDs).toEqual(['C01']);
      expect(ShouldIncludeChannel('C01', suppressed)).toBe(false);
      const restored = ToggleChannelInSubscription(suppressed, 'C01', true);
      expect(restored.SuppressedChannelIDs).toEqual([]);
      expect(ShouldIncludeChannel('C01', restored)).toBe(true);

      const selMode: ChannelSubscriptionConfig = {
        Mode: 'selected_only',
        SuppressedChannelIDs: [],
        SelectedChannelIDs: [],
        FilterMode: 'all_messages',
      };
      const added = ToggleChannelInSubscription(selMode, 'C02', true);
      expect(added.SelectedChannelIDs).toEqual(['C02']);
      expect(ShouldIncludeChannel('C02', added)).toBe(true);
      const removed = ToggleChannelInSubscription(added, 'C02', false);
      expect(removed.SelectedChannelIDs).toEqual([]);
      expect(ShouldIncludeChannel('C02', removed)).toBe(false);
    });

    it('compares configs semantically ignoring ID order', () => {
      const a: ChannelSubscriptionConfig = {
        Mode: 'selected_only',
        SuppressedChannelIDs: ['S1', 'S2'],
        SelectedChannelIDs: ['A', 'B'],
        FilterMode: 'all_messages',
      };
      const b: ChannelSubscriptionConfig = {
        Mode: 'selected_only',
        SuppressedChannelIDs: ['S2', 'S1'],
        SelectedChannelIDs: ['B', 'A'],
        FilterMode: 'all_messages',
      };
      expect(ChannelSubscriptionConfigsEqual(a, b)).toBe(true);
      expect(ChannelSubscriptionConfigsEqual(a, { ...b, FilterMode: 'mentions_and_participating' })).toBe(false);
    });

    it('detects supported drivers and formats summaries cleanly', () => {
      expect(IsChannelSubscriptionSupportedDriver('TeamsDelegatedChannels')).toBe(true);
      expect(IsChannelSubscriptionSupportedDriver('Slack')).toBe(true);
      expect(IsChannelSubscriptionSupportedDriver('TeamsDelegatedChat')).toBe(false);
      expect(IsChannelSubscriptionSupportedDriver('OutlookGraph')).toBe(false);

      expect(FormatChannelSubscriptionSummary(CreateDefaultChannelSubscriptionConfig())).toBe('Channels off');
      expect(
        FormatChannelSubscriptionSummary({
          Mode: 'all_except_suppressed',
          SuppressedChannelIDs: [],
          SelectedChannelIDs: [],
          FilterMode: 'all_messages',
        }),
      ).toBe('All channels');
      expect(
        FormatChannelSubscriptionSummary({
          Mode: 'all_except_suppressed',
          SuppressedChannelIDs: ['C1', 'C2'],
          SelectedChannelIDs: [],
          FilterMode: 'mentions_and_participating',
        }),
      ).toBe('All channels (2 suppressed) · @mentions & threads');
      expect(
        FormatChannelSubscriptionSummary({
          Mode: 'selected_only',
          SuppressedChannelIDs: [],
          SelectedChannelIDs: ['C1'],
          FilterMode: 'all_messages',
        }),
      ).toBe('1 channel selected');
      expect(
        FormatChannelSubscriptionSummary({
          Mode: 'none',
          SuppressedChannelIDs: [],
          SelectedChannelIDs: [],
          FilterMode: 'all_messages',
        }),
      ).toBe('Channels off');
    });
  });
});
