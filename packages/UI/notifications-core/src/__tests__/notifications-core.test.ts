import { describe, expect, it } from 'vitest';
import {
  BuildAgentRequestFormModel,
  BuildAgentRequestSubmission,
  BuildNavigationIntentFromConfig,
  BuildNotificationInboxPath,
  ClassifyNotificationMessage,
  CompareFeedItems,
  ComputeEffectivePriority,
  ComputeNotificationBucket,
  DefaultNotificationCardRegistry,
  FormatPrimaryNavigationTarget,
  FormatRelativeNotificationTime,
  MatchesNotificationTypeFilter,
  NO_NOTIFICATION_TYPE_FILTER,
  NormalizeNotificationIconClass,
  ParseNotificationDeepLink,
  PartitionFeedByNeedsAction,
  ResolvePrimaryNotificationNavigationIntent,
  SanitizeNotificationHexColor,
  StripNotificationMarkdown,
  ValidateAgentRequestFormValues,
  ValidateSafeReturnUrl,
  type InboxFeedItem,
  type NotificationFeedRecord,
} from '../index.js';

function makeRecord(overrides: Partial<NotificationFeedRecord> = {}): NotificationFeedRecord {
  return {
    ID: '11111111-1111-4111-8111-111111111111',
    UserID: '22222222-2222-4222-8222-222222222222',
    Title: 'Sample notice',
    Message: 'Hello world',
    Unread: true,
    ReadAt: null,
    CreatedAt: '2026-12-31T18:00:00.000Z',
    UpdatedAt: null,
    Priority: 'Normal',
    EffectivePriority: 'Normal',
    NeedsAction: false,
    ActionCompletedAt: null,
    NotificationTypeID: '33333333-3333-4333-8333-333333333333',
    NotificationTypeName: 'Resource Shared',
    NotificationTypeIcon: 'fa-share-nodes',
    NotificationTypeColor: null,
    CardDriverClass: null,
    ResourceTypeID: null,
    ResourceTypeName: null,
    ResourceRecordID: null,
    ResourceConfiguration: null,
    SourceApplicationID: null,
    SourceApplicationName: null,
    SourceAgentID: null,
    SourceAgentName: null,
    SourceConversationDetailID: null,
    SourceInboxMessageID: null,
    ...overrides,
  };
}

describe('@memberjunction/notifications-core (L0)', () => {
  it('classifies HTML, Markdown, and plain text while stripping mentions and scripts safely', () => {
    const html = ClassifyNotificationMessage(
      '<html><head><style>body{}</style><script>alert(1)</script></head><body><p>Hello @{"_mode":"mention","name":"Alice"}</p></body></html>',
    );
    expect(html.Kind).toBe('html');
    expect(html.Body).not.toContain('<script');
    expect(html.Body).not.toContain('<');
    expect(html.Body).not.toContain('>');
    expect(html.Preview).toContain('Hello @Alice');

    // Regression: nested/obfuscated script & event handler payloads leave zero active markup
    const obfuscated = ClassifyNotificationMessage(
      '<div>Safe</div><scr<script>ipt>alert(1)</scr</script>ipt><img src="x" onerror="alert(2)"><script>bad()</script ><a href="javascript:alert(3)">Link</a>',
    );
    expect(obfuscated.Kind).toBe('html');
    expect(obfuscated.Body).not.toContain('<');
    expect(obfuscated.Body).not.toContain('>');
    expect(obfuscated.Body).not.toContain('onerror');
    expect(obfuscated.Body).not.toContain('javascript:');
    expect(obfuscated.Body).not.toContain('bad()');
    expect(obfuscated.Body).toContain('Safe');
    expect(obfuscated.Body).toContain('Link');

    const md = ClassifyNotificationMessage('## Heading\nCheck [Budget](https://example.com) with `code`');
    expect(md.Kind).toBe('markdown');
    expect(StripNotificationMarkdown(md.Body)).toBe('Heading Check Budget with code');

    const plain = ClassifyNotificationMessage('Simple &amp; clean &#39;message&#39;');
    expect(plain.Kind).toBe('text');
    expect(plain.Body).toBe("Simple & clean 'message'");
    expect(plain.Expandable).toBe(false);
  });

  it('parses deep links and rejects unsafe open-redirect return URLs', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(BuildNotificationInboxPath(id)).toBe(`/app/inbox?notification=${id}`);
    expect(ParseNotificationDeepLink(`/app/inbox?notification=${id}&view=notifications`)).toEqual({
      NotificationID: id,
      View: 'notifications',
      ThreadID: null,
    });
    expect(ParseNotificationDeepLink('/app/inbox?notification=not-a-uuid').NotificationID).toBeNull();

    expect(ValidateSafeReturnUrl('/app/inbox?notification=123')).toBe('/app/inbox?notification=123');
    expect(ValidateSafeReturnUrl('//evil.com/phish')).toBeNull();
    expect(ValidateSafeReturnUrl('https://evil.com/phish')).toBeNull();
    expect(ValidateSafeReturnUrl('/javascript:alert(1)')).toBeNull();
    expect(ValidateSafeReturnUrl('/app/inbox\r\nLocation: evil')).toBeNull();
    expect(ValidateSafeReturnUrl('/\t/evil.com')).toBeNull();
    expect(ValidateSafeReturnUrl('/app\\evil.com')).toBeNull();
    expect(ValidateSafeReturnUrl('/oauth/callback?code=1')).toBeNull();
  });

  it('computes effective priority, buckets, and partitions Needs you above chronological FYI (A2/A3)', () => {
    expect(
      ComputeEffectivePriority({
        UserPriority: 'High',
        NotificationPriority: 'Low',
        TypeDefaultPriority: 'Normal',
      }),
    ).toBe('High');
    expect(ComputeNotificationBucket(true, null)).toBe('needsYou');
    expect(ComputeNotificationBucket(true, '2026-12-31T18:10:00.000Z')).toBe('fyi');

    const items: InboxFeedItem[] = [
      {
        Kind: 'notification',
        ID: 'a',
        SortTimestamp: '2026-12-31T18:00:00.000Z',
        IsUnread: true,
        NeedsAction: false,
        Bucket: 'fyi',
        Priority: 'Normal',
        Title: 'FYI newer',
        Snippet: '',
        SourceAppName: null,
        IconClass: null,
        AccentColor: null,
        Notification: makeRecord({ ID: 'a' }),
        CardDriverClass: null,
        ActionCompletedAt: null,
      },
      {
        Kind: 'notification',
        ID: 'b',
        SortTimestamp: '2026-12-31T17:00:00.000Z',
        IsUnread: true,
        NeedsAction: true,
        Bucket: 'needsYou',
        Priority: 'High',
        Title: 'Needs You urgent',
        Snippet: '',
        SourceAppName: null,
        IconClass: null,
        AccentColor: null,
        Notification: makeRecord({ ID: 'b', NeedsAction: true }),
        CardDriverClass: null,
        ActionCompletedAt: null,
      },
    ];

    const partitioned = PartitionFeedByNeedsAction(items);
    expect(partitioned.NeedsYou.map((x) => x.ID)).toEqual(['b']);
    expect(partitioned.Fyi.map((x) => x.ID)).toEqual(['a']);
    expect(CompareFeedItems(items[0]!, items[1]!)).toBeLessThan(0);
  });

  it('builds and validates Agent Request forms and card models through the plugin registry', () => {
    const schema = JSON.stringify({
      questions: [
        { id: 'budget', label: 'Budget', type: 'number', required: true },
        { id: 'tier', label: 'Tier', type: { type: 'buttongroup', options: ['Gold', 'Silver'] }, required: true },
      ],
    });
    const form = BuildAgentRequestFormModel({
      RequestID: 'req-1',
      AgentName: 'Sage',
      RequestText: 'Approve Q1 spend?',
      Status: 'Requested',
      ResponseSchema: schema,
    });
    expect(form.IsOpen).toBe(true);
    expect(form.Questions).toHaveLength(2);
    expect(ValidateAgentRequestFormValues(form, {}).Valid).toBe(false);
    expect(ValidateAgentRequestFormValues(form, { budget: 500, tier: 'Gold' }).Valid).toBe(true);
    expect(BuildAgentRequestSubmission('Responded', 'Looks good', { budget: 500 }).Status).toBe('Responded');

    const shareCard = DefaultNotificationCardRegistry.BuildCardModel(
      makeRecord({
        CardDriverClass: 'ShareNotificationCard',
        ResourceTypeName: 'Projects',
        ResourceRecordID: 'proj-1',
        ResourceConfiguration: JSON.stringify({
          DomainName: 'Project',
          ResourceTypeName: 'Projects',
          ResourceName: 'Q1 Launch',
          GrantorName: 'Alice',
          PermissionLevel: 'Edit',
        }),
      }),
    );
    expect(shareCard.DriverKey).toBe('ShareNotificationCard');
    expect(shareCard.PrimaryAction?.NavigateIntent).toEqual({
      Kind: 'record',
      EntityName: 'MJ: Projects',
      RecordID: 'proj-1',
    });

    expect(MatchesNotificationTypeFilter(null, NO_NOTIFICATION_TYPE_FILTER)).toBe(true);
    expect(FormatRelativeNotificationTime('2026-12-31T17:55:00.000Z', Date.parse('2026-12-31T18:00:00.000Z'))).toBe('5m ago');
    expect(
      BuildNavigationIntentFromConfig(JSON.stringify({ type: 'tour', tourKey: 'inbox.connect-accounts' })),
    ).toEqual({ Kind: 'tour', TourKey: 'inbox.connect-accounts' });
  });

  it('normalizes Font Awesome Free icon classes and validates notification hex colors safely', () => {
    expect(NormalizeNotificationIconClass('fa-robot')).toBe('fa-solid fa-robot');
    expect(NormalizeNotificationIconClass('fa-solid fa-comment-dots')).toBe('fa-solid fa-comment-dots');
    expect(NormalizeNotificationIconClass('fa-regular fa-envelope')).toBe('fa-regular fa-envelope');
    expect(NormalizeNotificationIconClass('fa-light fa-bell')).toBe('fa-solid fa-bell');
    expect(NormalizeNotificationIconClass('fa-duotone fa-shield-halved')).toBe('fa-solid fa-shield-halved');
    expect(NormalizeNotificationIconClass('fa-sharp-duotone-solid fa-bell')).toBe('fa-solid fa-bell');
    expect(NormalizeNotificationIconClass('invalid<script>')).toBe('fa-solid fa-bell');
    expect(NormalizeNotificationIconClass(null)).toBe('fa-solid fa-bell');

    expect(SanitizeNotificationHexColor('#EA580C')).toBe('#EA580C');
    expect(SanitizeNotificationHexColor(' #0af ')).toBe('#0af');
    expect(SanitizeNotificationHexColor('red; background:url(x)')).toBeNull();
    expect(SanitizeNotificationHexColor('#12345')).toBeNull();
    expect(SanitizeNotificationHexColor(null)).toBeNull();
  });

  it('resolves a unified primary navigation intent across config, linked records, scheduled jobs, conversation detail, inbox message, and source app', () => {
    // 1. Task approval linked record (e.g. Accounting JE Batch)
    const jeTarget = ResolvePrimaryNotificationNavigationIntent(
      makeRecord({
        ResourceTypeName: 'Records',
        ResourceRecordID: 'task-1',
        SourceApplicationName: 'Tasks',
        ResourceConfiguration: JSON.stringify({
          type: 'TaskApproval',
          taskId: 'task-1',
          linkedEntityName: 'MJ_BizApps_Accounting: Journal Entry Batches',
          linkedRecordId: 'je-batch-1',
        }),
      }),
    );
    expect(jeTarget).toEqual({
      Intent: {
        Kind: 'record',
        EntityName: 'MJ_BizApps_Accounting: Journal Entry Batches',
        RecordID: 'je-batch-1',
      },
      Label: 'Open Record',
      IconClass: 'fa-solid fa-arrow-up-right-from-square',
    });

    // 2. Scheduled Job run record
    const jobTarget = ResolvePrimaryNotificationNavigationIntent(
      makeRecord({
        ResourceRecordID: 'run-1',
        ResourceConfiguration: JSON.stringify({
          type: 'ScheduledJob',
          scheduledJobId: 'job-1',
          scheduledJobRunId: 'run-1',
        }),
      }),
    );
    expect(jobTarget?.Intent).toEqual({
      Kind: 'record',
      EntityName: 'MJ: Scheduled Job Runs',
      RecordID: 'run-1',
    });

    // 3. Agent Feedback Request -> Conversation
    const convTarget = ResolvePrimaryNotificationNavigationIntent(
      makeRecord({
        ResourceTypeName: 'Conversations',
        ResourceRecordID: 'req-1',
        ResourceConfiguration: JSON.stringify({
          requestId: 'req-1',
          conversationId: 'conv-42',
        }),
      }),
    );
    expect(convTarget).toEqual({
      Intent: { Kind: 'conversation', ConversationID: 'conv-42', MessageID: undefined, ArtifactID: undefined },
      Label: 'Open Conversation',
      IconClass: 'fa-solid fa-comments',
    });

    // 4. Fallback to SourceConversationDetailID
    const detailTarget = ResolvePrimaryNotificationNavigationIntent(
      makeRecord({ SourceConversationDetailID: 'detail-77' }),
    );
    expect(detailTarget?.Intent).toEqual({ Kind: 'conversation', MessageID: 'detail-77' });
    expect(detailTarget?.Label).toBe('Open Conversation');

    // 5. Fallback to SourceInboxMessageID
    const inboxTarget = ResolvePrimaryNotificationNavigationIntent(
      makeRecord({ SourceInboxMessageID: 'msg-88' }),
    );
    expect(inboxTarget?.Intent).toEqual({ Kind: 'inbox', MessageID: 'msg-88' });
    expect(inboxTarget?.Label).toBe('Open Message');

    // 6. Fallback to SourceApplicationID + SourceApplicationName
    const appTarget = ResolvePrimaryNotificationNavigationIntent(
      makeRecord({
        SourceApplicationID: '5EFD8B97-5F08-4B13-A9E7-0598A5994A6E',
        SourceApplicationName: 'Planning',
      }),
    );
    expect(appTarget?.Intent).toEqual({
      Kind: 'app',
      AppID: '5EFD8B97-5F08-4B13-A9E7-0598A5994A6E',
      AppName: 'Planning',
    });
    expect(appTarget?.Label).toBe('Open in Planning');

    // 7. No navigable target -> null
    expect(ResolvePrimaryNotificationNavigationIntent(makeRecord())).toBeNull();

    // 8. FormatPrimaryNavigationTarget helper formats every intent kind cleanly
    expect(FormatPrimaryNavigationTarget({ Kind: 'app', AppName: 'Marketplace' }).Label).toBe(
      'Open in Marketplace',
    );
    expect(FormatPrimaryNavigationTarget({ Kind: 'dashboard', DashboardID: 'd-1' }).Label).toBe(
      'Open Dashboard',
    );
    expect(FormatPrimaryNavigationTarget({ Kind: 'view', ViewID: 'v-1' }).Label).toBe('Open View');
    expect(FormatPrimaryNavigationTarget({ Kind: 'query', QueryID: 'q-1' }).Label).toBe('Open Query');
    expect(FormatPrimaryNavigationTarget({ Kind: 'tour', TourKey: 'intro' }).Label).toBe('Start Tour');
    expect(FormatPrimaryNavigationTarget({ Kind: 'external', Url: 'https://example.com' }).Label).toBe(
      'Open Link',
    );
  });
});
