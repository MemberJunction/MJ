import { describe, expect, it } from 'vitest';
import {
  BuildDuplicateInboxViewName,
  BuildInboxViewStarterDraft,
  CoerceInboxViewRuleValue,
  DescribeInboxCustomView,
  GetAllowedInboxViewOperators,
  GetInboxViewFilterFieldMeta,
  GetInboxViewSortDirectionLabels,
  INBOX_VIEW_FILTER_FIELDS,
  INBOX_VIEW_SMART_STARTERS,
  IsServerAllowedInboxViewOperator,
  ParseInboxSmartFilterPreview,
  ParseInboxViewBooleanValue,
  ResolveCanonicalInboxViewField,
} from '../engines/user-view-smart-filter.engine.js';
import type { InboxUserViewModel } from '../types/inbox-models.js';

function makeCustomView(overrides: Partial<InboxUserViewModel> = {}): InboxUserViewModel {
  return {
    ID: 'view-1',
    Name: 'Board Follow-Ups',
    Description: null,
    IsStandard: false,
    StandardViewKey: null,
    IsCustom: true,
    IsShared: false,
    IsDefault: false,
    HasSentOnly: false,
    SmartFilterEnabled: false,
    SmartFilterPrompt: null,
    FilterStateJSON: null,
    WhereClause: null,
    SortStateJSON: null,
    CanEdit: true,
    ...overrides,
  };
}

describe('user-view-smart-filter.engine', () => {
  describe('Field metadata, aliases, operators, and coercion', () => {
    it('resolves canonical field names and aliases case-insensitively', () => {
      expect(ResolveCanonicalInboxViewField('needsreply')).toBe('NeedsReply');
      expect(ResolveCanonicalInboxViewField('createdat')).toBe('__mj_CreatedAt');
      expect(ResolveCanonicalInboxViewField('__mj_createdat')).toBe('__mj_CreatedAt');
      expect(ResolveCanonicalInboxViewField('UnknownColumn')).toBeNull();
    });

    it('restricts operators strictly by field kind', () => {
      expect(GetAllowedInboxViewOperators('NeedsReply').map((o) => o.Value)).toEqual(['eq', 'neq']);
      expect(GetAllowedInboxViewOperators('TriagePriority').map((o) => o.Value)).toEqual(['eq', 'neq']);
      expect(GetAllowedInboxViewOperators('Subject').map((o) => o.Value)).toEqual([
        'eq',
        'neq',
        'contains',
        'startswith',
      ]);
      expect(GetAllowedInboxViewOperators('UnreadCount').map((o) => o.Value)).toEqual([
        'eq',
        'neq',
        'gt',
        'lt',
      ]);
      expect(GetAllowedInboxViewOperators('LastMessageAt').map((o) => o.Value)).toEqual([
        'gt',
        'lt',
      ]);
      // Legacy saved date `eq`/`neq` remain accepted by server loader and surfaced when present
      expect(IsServerAllowedInboxViewOperator('LastMessageAt', 'eq')).toBe(true);
      expect(GetAllowedInboxViewOperators('LastMessageAt', 'eq').map((o) => o.Value)).toEqual([
        'gt',
        'lt',
        'eq',
      ]);
    });

    it('exposes clean human labels without parenthetical type hints', () => {
      for (const field of INBOX_VIEW_FILTER_FIELDS) {
        expect(field.Label).not.toMatch(/true\s*\/\s*false/i);
        expect(field.Label).not.toMatch(/\(ISO\)/i);
      }
      expect(GetInboxViewFilterFieldMeta('TriagePriority')?.EnumOptions?.map((o) => o.Value)).toEqual([
        'Urgent',
        'High',
        'Normal',
        'Low',
      ]);
      expect(GetInboxViewFilterFieldMeta('Status')?.EnumOptions?.map((o) => o.Value)).toEqual([
        'Open',
        'Snoozed',
        'Archived',
        'Trash',
      ]);
    });

    it('coerces values cleanly when switching between field kinds', () => {
      expect(ParseInboxViewBooleanValue(true)).toBe(true);
      expect(ParseInboxViewBooleanValue('true')).toBe(true);
      expect(ParseInboxViewBooleanValue('false')).toBe(false);
      expect(ParseInboxViewBooleanValue(0)).toBe(false);

      // Boolean -> String resets 'true' to empty string instead of carrying over "true"
      expect(CoerceInboxViewRuleValue('Subject', true, 'NeedsReply')).toBe('');
      // String -> Enum adopts enum default
      expect(CoerceInboxViewRuleValue('TriagePriority', 'hello', 'Subject')).toBe('Urgent');
      // String -> Boolean adopts boolean default
      expect(CoerceInboxViewRuleValue('IsRead', 'anything', 'Subject')).toBe(false);
      // Boolean -> Boolean preserves boolean value
      expect(CoerceInboxViewRuleValue('IsStarred', false, 'NeedsReply')).toBe(false);
      // Date preserves valid date when switching between date fields, defaults to today otherwise
      expect(CoerceInboxViewRuleValue('__mj_CreatedAt', '2026-12-27', 'LastMessageAt')).toBe('2026-12-27');
      expect(CoerceInboxViewRuleValue('LastMessageAt', true, 'NeedsReply', '2026-12-29')).toBe('2026-12-29');
    });

    it('returns context-aware sort direction labels for dates, text, priority, numbers, and fallback fields', () => {
      expect(GetInboxViewSortDirectionLabels('LastMessageAt')).toEqual({
        DescLabel: 'Newest first',
        AscLabel: 'Oldest first',
      });
      expect(GetInboxViewSortDirectionLabels('Subject')).toEqual({
        DescLabel: 'Z → A',
        AscLabel: 'A → Z',
      });
      expect(GetInboxViewSortDirectionLabels('TriagePriority')).toEqual({
        DescLabel: 'Z → A',
        AscLabel: 'A → Z',
      });
      expect(GetInboxViewSortDirectionLabels('UnreadCount')).toEqual({
        DescLabel: 'High → Low',
        AscLabel: 'Low → High',
      });
      expect(GetInboxViewSortDirectionLabels('IsStarred')).toEqual({
        DescLabel: 'Yes first',
        AscLabel: 'No first',
      });
    });
  });

  describe('ParseInboxSmartFilterPreview', () => {
    it('returns empty state for blank prompt', () => {
      const res = ParseInboxSmartFilterPreview('   ');
      expect(res.IsEmpty).toBe(true);
      expect(res.IsValid).toBe(true);
      expect(res.Tokens).toEqual([]);
    });

    it('parses compound natural-language prompts with fillers, parentheses, quotes, and negation', () => {
      const res = ParseInboxSmartFilterPreview(
        'show urgent external threads that need reply and not archived',
      );
      expect(res.IsValid).toBe(true);
      expect(res.SummaryText).toBe(
        'Priority is Urgent AND External Audience is Yes AND Needs Reply is Yes AND Archived is No',
      );

      const orRes = ParseInboxSmartFilterPreview(
        'unread and (subject contains "Teams" or subject contains "Slack")',
      );
      expect(orRes.IsValid).toBe(true);
      expect(orRes.SummaryText).toBe(
        'Read is No AND (Subject contains "Teams" OR Subject contains "Slack")',
      );

      const negatedSubject = ParseInboxSmartFilterPreview('open and not subject contains "digest"');
      expect(negatedSubject.IsValid).toBe(true);
      expect(negatedSubject.SummaryText).toBe('Status is Open AND Subject does not contain "digest"');
    });

    it('returns helpful non-throwing hint for unrecognized tokens or unclosed quotes', () => {
      const badToken = ParseInboxSmartFilterPreview('urgent foobar');
      expect(badToken.IsValid).toBe(false);
      expect(badToken.HintMessage).toContain('foobar');

      const badQuote = ParseInboxSmartFilterPreview('subject contains "renewal');
      expect(badQuote.IsValid).toBe(false);
      expect(badQuote.HintMessage).toMatch(/quote/i);
    });
  });

  describe('Curated Smart Starter Templates', () => {
    it('builds valid dynamic drafts (zero frozen calendar dates) for every declared starter template', () => {
      expect(INBOX_VIEW_SMART_STARTERS.length).toBeGreaterThanOrEqual(4);
      for (const starter of INBOX_VIEW_SMART_STARTERS) {
        const draft = BuildInboxViewStarterDraft(starter.ID);
        expect(draft).not.toBeNull();
        expect(draft!.Name.trim().length).toBeGreaterThan(0);
        expect(draft!.Rules).toEqual([]);
        expect(draft!.SmartFilterPrompt.trim().length).toBeGreaterThan(0);
        const preview = ParseInboxSmartFilterPreview(draft!.SmartFilterPrompt);
        expect(preview.IsValid).toBe(true);
        expect(preview.Tokens.length).toBeGreaterThan(0);
      }
    });

    it('populates Unread High Priority with dynamic compound Smart Filter syntax', () => {
      const draft = BuildInboxViewStarterDraft('unread-priority')!;
      expect(draft.FilterMode).toBe('smart');
      expect(draft.SmartFilterPrompt).toBe('unread open and (urgent or high)');
      expect(draft.Rules).toEqual([]);
    });
  });

  describe('DescribeInboxCustomView & BuildDuplicateInboxViewName', () => {
    it('classifies Smart, Rules, Smart + Rules, and Legacy views accurately', () => {
      expect(
        DescribeInboxCustomView(
          makeCustomView({ SmartFilterEnabled: true, SmartFilterPrompt: 'urgent external' }),
        ),
      ).toMatchObject({ BadgeKind: 'smart', BadgeLabel: 'Smart', SummaryLine: 'urgent external' });

      expect(
        DescribeInboxCustomView(
          makeCustomView({
            FilterStateJSON: JSON.stringify({
              logic: 'and',
              filters: [
                { field: 'NeedsReply', operator: 'eq', value: true },
                { field: 'IsStarred', operator: 'eq', value: true },
              ],
            }),
          }),
        ),
      ).toMatchObject({ BadgeKind: 'rules', BadgeLabel: '2 Rules', RuleCount: 2 });

      expect(
        DescribeInboxCustomView(
          makeCustomView({
            SmartFilterEnabled: true,
            SmartFilterPrompt: 'unread',
            FilterStateJSON: JSON.stringify({
              logic: 'and',
              filters: [{ field: 'LastMessageAt', operator: 'gt', value: '2026-12-29' }],
            }),
          }),
        ),
      ).toMatchObject({ BadgeKind: 'both', BadgeLabel: 'Smart + Rules', RuleCount: 1 });

      expect(
        DescribeInboxCustomView(
          makeCustomView({ HasUnstructuredWhereClause: true, WhereClause: 'IsStarred = 1' }),
        ),
      ).toMatchObject({ BadgeKind: 'legacy', BadgeLabel: 'Custom SQL' });
    });

    it('avoids colliding duplicate names cleanly in linear time', () => {
      expect(BuildDuplicateInboxViewName('Urgent External', ['Urgent External'])).toBe(
        'Urgent External (Copy)',
      );
      expect(
        BuildDuplicateInboxViewName('Urgent External (Copy)', [
          'Urgent External',
          'Urgent External (Copy)',
        ]),
      ).toBe('Urgent External (Copy 2)');
      expect(
        BuildDuplicateInboxViewName('Urgent External (Copy 2)', [
          'Urgent External',
          'Urgent External (Copy)',
          'Urgent External (Copy 2)',
        ]),
      ).toBe('Urgent External (Copy 3)');
      expect(BuildDuplicateInboxViewName('Board (Notes)', ['Board (Notes)'])).toBe(
        'Board (Notes) (Copy)',
      );
      // Whitespace-heavy input must resolve immediately without ReDoS backtracking
      const tabHeavy = `View${'\t'.repeat(5000)}End`;
      expect(BuildDuplicateInboxViewName(tabHeavy, [])).toBe(`${tabHeavy} (Copy)`);
    });
  });
});
