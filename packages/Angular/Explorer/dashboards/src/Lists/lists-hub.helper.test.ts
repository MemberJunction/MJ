import { describe, expect, it } from 'vitest';
import {
  BuildListsHubAgentContext,
  DEFAULT_LISTS_HUB_LAYOUT_PREFS,
  GetListsHubSectionMeta,
  IsListsHubSection,
  LISTS_HUB_DEFAULT_RAIL_WIDTH,
  LISTS_HUB_MAX_RAIL_WIDTH,
  LISTS_HUB_MIN_RAIL_WIDTH,
  LISTS_HUB_SECTIONS,
  NormalizeListsHubLayoutPrefs,
  ResolveListsHubSection,
} from './lists-hub.helper';

describe('lists-hub.helper', () => {
  describe('IsListsHubSection', () => {
    it('accepts all five canonical sections', () => {
      expect(IsListsHubSection('browse')).toBe(true);
      expect(IsListsHubSection('shared')).toBe(true);
      expect(IsListsHubSection('refreshes')).toBe(true);
      expect(IsListsHubSection('operations')).toBe(true);
      expect(IsListsHubSection('categories')).toBe(true);
    });

    it('rejects unknown strings and non-string values', () => {
      expect(IsListsHubSection('unknown')).toBe(false);
      expect(IsListsHubSection('')).toBe(false);
      expect(IsListsHubSection(null)).toBe(false);
      expect(IsListsHubSection(42)).toBe(false);
    });
  });

  describe('ResolveListsHubSection', () => {
    it('resolves canonical keys case-insensitively with whitespace', () => {
      expect(ResolveListsHubSection('  BROWSE ')).toBe('browse');
      expect(ResolveListsHubSection('Refreshes')).toBe('refreshes');
      expect(ResolveListsHubSection('operations')).toBe('operations');
      expect(ResolveListsHubSection('SHARED')).toBe('shared');
      expect(ResolveListsHubSection('categories')).toBe('categories');
    });

    it('resolves display labels, short labels, aliases, and partial matches', () => {
      expect(ResolveListsHubSection('All Lists')).toBe('browse');
      expect(ResolveListsHubSection('Shared With Me')).toBe('shared');
      expect(ResolveListsHubSection('View Refreshes')).toBe('refreshes');
      expect(ResolveListsHubSection('Set Operations')).toBe('operations');
      expect(ResolveListsHubSection('venn')).toBe('operations');
      expect(ResolveListsHubSection('folders')).toBe('categories');
      expect(ResolveListsHubSection('refresh')).toBe('refreshes');
    });

    it('returns null for empty or unrecognized inputs', () => {
      expect(ResolveListsHubSection('')).toBeNull();
      expect(ResolveListsHubSection('   ')).toBeNull();
      expect(ResolveListsHubSection(null)).toBeNull();
      expect(ResolveListsHubSection(undefined)).toBeNull();
      expect(ResolveListsHubSection('nonexistent-tab')).toBeNull();
    });
  });

  describe('NormalizeListsHubLayoutPrefs', () => {
    it('returns defaults when input is missing or empty', () => {
      expect(NormalizeListsHubLayoutPrefs(null)).toEqual(DEFAULT_LISTS_HUB_LAYOUT_PREFS);
      expect(NormalizeListsHubLayoutPrefs(undefined)).toEqual(DEFAULT_LISTS_HUB_LAYOUT_PREFS);
      expect(NormalizeListsHubLayoutPrefs({})).toEqual(DEFAULT_LISTS_HUB_LAYOUT_PREFS);
    });

    it('clamps RailWidth within min/max bounds and rounds decimals', () => {
      expect(NormalizeListsHubLayoutPrefs({ RailWidth: 50 }).RailWidth).toBe(LISTS_HUB_MIN_RAIL_WIDTH);
      expect(NormalizeListsHubLayoutPrefs({ RailWidth: 999 }).RailWidth).toBe(LISTS_HUB_MAX_RAIL_WIDTH);
      expect(NormalizeListsHubLayoutPrefs({ RailWidth: 274.6 }).RailWidth).toBe(275);
      expect(NormalizeListsHubLayoutPrefs({ RailWidth: Number.NaN }).RailWidth).toBe(LISTS_HUB_DEFAULT_RAIL_WIDTH);
    });

    it('preserves valid fields and falls back on invalid section', () => {
      const normalized = NormalizeListsHubLayoutPrefs({
        RailWidth: 300,
        RailCollapsed: true,
        ActiveSection: 'operations',
      });
      expect(normalized).toEqual({
        RailWidth: 300,
        RailCollapsed: true,
        ActiveSection: 'operations',
      });

      const invalidSection = NormalizeListsHubLayoutPrefs({
        ActiveSection: 'bogus' as unknown as 'browse',
      });
      expect(invalidSection.ActiveSection).toBe('browse');
    });
  });

  describe('GetListsHubSectionMeta & BuildListsHubAgentContext', () => {
    it('returns section metadata for each key', () => {
      for (const section of LISTS_HUB_SECTIONS) {
        expect(GetListsHubSectionMeta(section.Key).Label).toBe(section.Label);
      }
    });

    it('builds complete structured agent context', () => {
      const ctx = BuildListsHubAgentContext({
        ActiveSection: 'refreshes',
        RailCollapsed: true,
        RailWidth: 260,
        Counts: {
          AllLists: 12,
          SharedWithMe: 3,
          SelfUpdating: 4,
          AttentionCount: 1,
          Categories: 5,
        },
      });

      expect(ctx['Surface']).toBe('ListsHub');
      expect(ctx['ActiveSection']).toBe('refreshes');
      expect(ctx['ActiveSectionLabel']).toBe('View Refreshes');
      expect(ctx['RailCollapsed']).toBe(true);
      expect(ctx['RailWidth']).toBe(260);
      expect(ctx['Counts']).toEqual({
        AllLists: 12,
        SharedWithMe: 3,
        SelfUpdating: 4,
        AttentionCount: 1,
        Categories: 5,
      });
      expect(ctx['AvailableSections']).toHaveLength(5);
    });
  });
});
