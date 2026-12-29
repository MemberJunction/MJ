import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { NavigationService } from '@memberjunction/ng-shared';
import { WorkspaceStateManager } from '@memberjunction/ng-base-application';
import { ResourceData } from '@memberjunction/core-entities';
import { BuildRecordCommentDeepLink, RecordCommentDeepLinksEqual } from './record-comment-deep-link';
import { EntityRecordResource } from './record-resource.component';

describe('BuildRecordCommentDeepLink', () => {
  it('returns null when no comment anchor query params are present', () => {
    expect(BuildRecordCommentDeepLink({})).toBeNull();
    expect(BuildRecordCommentDeepLink({ form: 'standard' })).toBeNull();
    expect(BuildRecordCommentDeepLink({ conversationId: '   ' })).toBeNull();
  });

  it('extracts all canonical comment deep-link params', () => {
    expect(
      BuildRecordCommentDeepLink({
        conversationId: 'conv-1',
        conversationDetailId: 'detail-2',
        anchorType: 'Field',
        anchorKey: 'Status',
        suggestionId: 'sug-3',
      })
    ).toEqual({
      ConversationID: 'conv-1',
      ConversationDetailID: 'detail-2',
      AnchorType: 'Field',
      AnchorKey: 'Status',
      SuggestionID: 'sug-3',
    });
  });

  it('compares deep-link equality cleanly', () => {
    const a = { ConversationID: 'conv-1', AnchorType: 'Field', AnchorKey: 'Status' };
    const b = { ConversationID: 'conv-1', AnchorType: 'Field', AnchorKey: 'Status' };
    const c = { ConversationID: 'conv-2', AnchorType: 'Field', AnchorKey: 'Status' };
    expect(RecordCommentDeepLinksEqual(a, b)).toBe(true);
    expect(RecordCommentDeepLinksEqual(a, c)).toBe(false);
    expect(RecordCommentDeepLinksEqual(null, null)).toBe(true);
    expect(RecordCommentDeepLinksEqual(a, null)).toBe(false);
  });
});

describe('EntityRecordResource comment deep-link round-trip', () => {
  let tabParams$: BehaviorSubject<Record<string, string>>;
  let tabIdentity: { Entity: string | undefined; RecordId: string } | null;
  let resource: EntityRecordResource;

  beforeEach(() => {
    tabParams$ = new BehaviorSubject<Record<string, string>>({});
    tabIdentity = { Entity: 'Accounts', RecordId: '7' };
    const nav = {
      AppContextSnapshot$: new BehaviorSubject(null),
      ResourceReattached$: new Subject<unknown>(),
      QueryParamChanged$: new Subject<unknown>(),
      ObserveTabQueryParams: () => tabParams$.asObservable(),
      GetTabRecordIdentity: () => tabIdentity,
      IsResourceDetached: () => false,
      SetAgentContext: vi.fn(),
    };
    const workspace = { GetActiveTabId: () => 'tab-accounts' };

    TestBed.configureTestingModule({
      providers: [
        { provide: NavigationService, useValue: nav },
        { provide: WorkspaceStateManager, useValue: workspace },
      ],
    });
    resource = TestBed.runInInjectionContext(() => new EntityRecordResource());
  });

  afterEach(() => {
    resource?.ngOnDestroy();
    TestBed.resetTestingModule();
  });

  it('reads comment deep link on Data init and updates on OnQueryParamsChanged', () => {
    tabParams$.next({
      conversationId: 'conv-init',
      conversationDetailId: 'detail-init',
      anchorType: 'Field',
      anchorKey: 'Status',
    });
    resource.Data = new ResourceData({
      ResourceRecordID: '7',
      Configuration: { Entity: 'Accounts', tabId: 'tab-accounts' },
    });
    resource.ngOnInit();

    expect(resource.CommentDeepLink).toEqual({
      ConversationID: 'conv-init',
      ConversationDetailID: 'detail-init',
      AnchorType: 'Field',
      AnchorKey: 'Status',
    });

    tabParams$.next({
      conversationId: 'conv-next',
      anchorType: 'Section',
      anchorKey: 'Details',
      suggestionId: 'sug-9',
    });

    expect(resource.CommentDeepLink).toEqual({
      ConversationID: 'conv-next',
      AnchorType: 'Section',
      AnchorKey: 'Details',
      SuggestionID: 'sug-9',
    });
  });

  it('ignores param updates when another record has reused the tab and resyncs on same-id RebindTabId', () => {
    resource.Data = new ResourceData({
      ResourceRecordID: '7',
      Configuration: { Entity: 'Accounts', tabId: 'tab-accounts' },
    });
    resource.ngOnInit();

    // Another record reuses tab-accounts
    tabIdentity = { Entity: 'Accounts', RecordId: '999' };
    tabParams$.next({ conversationId: 'conv-other' });
    expect(resource.CommentDeepLink).toBeNull();

    // Record 7 returns to the same tab id with a fresh deep link
    tabIdentity = { Entity: 'Accounts', RecordId: '7' };
    tabParams$.next({ conversationId: 'conv-return', anchorType: 'Record', anchorKey: '7' });
    resource.RebindTabId('tab-accounts');

    expect(resource.CommentDeepLink).toEqual({
      ConversationID: 'conv-return',
      AnchorType: 'Record',
      AnchorKey: '7',
    });
  });
});
